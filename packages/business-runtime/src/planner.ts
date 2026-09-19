import type { PoolClient } from 'pg';
import { WorkflowOperatorService } from './operator-service.js';
import { BusinessError, stableHash } from './validation.js';
import { unwrap } from './service.js';
import type { ConversationRow, PlanSnapshot, SupportEvent, WorkFacts, WorkItem } from './types.js';

/** Durable event jobs also own readonly planning. A restart after classification
 * resumes from work/event links; only the existing approval path can write. */
export class WorkflowPlanner {
  constructor(readonly operator: WorkflowOperatorService) {}
  get flow() { return this.operator.flow; }

  async processEvent(tenant: string, eventId: string): Promise<void> {
    const event = (await this.flow.db.pool.query(
      "SELECT * FROM business_events WHERE tenant_id=$1 AND id=$2 AND state='processed'",
      [tenant, eventId],
    )).rows[0];
    if (!event) return;
    const works = (await this.flow.db.pool.query<WorkItem>(
      `SELECT w.* FROM business_work_items w JOIN business_work_events e ON e.tenant_id=w.tenant_id AND e.work_item_id=w.id
       WHERE e.tenant_id=$1 AND e.event_id=$2 ORDER BY w.created_at,w.id`, [tenant, eventId],
    )).rows;
    const input = this.flow.db.open<SupportEvent>(tenant, `event:${eventId}`, event.payload_ciphertext);
    for (const work of works) {
      if (work.state !== 'collecting' || work.next_action !== 'review_input' || work.generation !== event.generation) continue;
      const conv = await this.flow.conversation(work);
      if (conv.generation !== event.generation || conv.control !== 'bot_active') continue;
      // An operator's waiting question has its own bounded resume checkpoint.
      const question = await this.flow.db.pool.query(
        "SELECT q.id FROM business_questions q JOIN business_instructions i ON i.tenant_id=q.tenant_id AND i.id=q.instruction_id WHERE q.tenant_id=$1 AND q.work_item_id=$2 AND q.state IN ('pending','waiting','answered') AND i.state IN ('queued','running','waiting_customer')", [tenant, work.id],
      );
      if (question.rows.length) continue;
      try { await this.prepare(work, conv, input); }
      catch (error) {
        if (!(error instanceof BusinessError) || error.statusCode >= 500) throw error;
        await this.flow.db.transaction(tenant, async tx => {
          if (!await this.current(tx, work, conv)) return;
          if (conv.mode === 'shadow') {
            await tx.query('UPDATE business_work_items SET reason_code=$3,next_action=$4 WHERE tenant_id=$1 AND id=$2',
              [tenant, work.id, error.code, 'review_shadow_observation']);
            await this.flow.closeInTransaction(tx, work, 'shadow_recorded', 'service:planner', null);
          } else await this.flow.attention(tx, work, error.code, nextAction(error.code));
          await this.flow.db.audit(tx, tenant, 'planning.blocked', work.id, { reason_code: error.code });
        });
      }
    }
  }

  private async current(tx: PoolClient, work: WorkItem, conv: ConversationRow): Promise<boolean> {
    const now = await this.flow.db.work(work.tenant_id, work.id, tx), control = await this.flow.conversation(now, tx);
    return now.revision === work.revision && now.state === 'collecting' &&
      control.generation === conv.generation && control.ownership_epoch === conv.ownership_epoch &&
      control.mode === conv.mode && control.control === 'bot_active';
  }

  private async prepare(work: WorkItem, conv: ConversationRow, event: SupportEvent) {
    const tenant = work.tenant_id;
    const facts: WorkFacts = { ...this.flow.facts(work), source_refs: [], missing_fields: [] };
    let snapshot: PlanSnapshot | null = null;
    let reply = '';
    let readonlyContext: PlanSnapshot['readonly_context'];
    if (!work.store_scope_id) throw new BusinessError('route_not_found', 422);
    if (work.kind === 'unknown' || work.kind === 'unsupported')
      throw new BusinessError(work.kind === 'unknown' ? 'intent_clarification_required' : 'unsupported_semantics', 422);
    if (work.kind === 'policy_answer') {
      if (!this.flow.ports.answerPolicy) throw new BusinessError('policy_unavailable', 422);
      const answer = await this.flow.ports.answerPolicy(tenant, work.store_scope_id, event.text);
      if (!answer.text.trim() || !answer.sources.length || !answer.policy_version)
        throw new BusinessError('policy_unavailable', 422);
      reply = answer.text;
      facts.source_refs = answer.sources;
      facts.query_result = { policy_version: answer.policy_version, sources: answer.sources };
    } else {
      if (!facts.order_locator && !facts.order_id) {
        facts.missing_fields = ['order_locator'];
      } else {
        const read = await this.flow.inspectOrder(work);
        readonlyContext = { connection_id: read.connection.id, config_version: read.connection.config_version,
          identity_binding_id: read.identity.id, customer_id: read.identity.customer_id,
          order_id: read.order.order_ref.external_id };
        facts.source_refs = [read.order.observation_id];
        facts.query_result = { order: read.order };
        if (work.kind === 'order_lookup') {
          reply = `订单 ${read.order.display_number}：订单状态 ${read.order.order_status}，付款状态 ${read.order.payment_status}，发货状态 ${read.order.fulfillment_status}。查询时间：${read.order.fetched_at}。`;
        } else if (work.kind === 'logistics_lookup' || work.kind === 'damage_request') {
          const shipments = unwrap(await read.port.getShipments(read.ctx, read.authorized));
          if (shipments.has_more) throw new BusinessError('query_incomplete', 422);
          facts.query_result = { order: read.order, shipments: shipments.items };
          facts.source_refs.push(...shipments.items.map(s => s.observation_id));
          if (work.kind === 'logistics_lookup') {
            reply = shipments.items.length
              ? `订单 ${read.order.display_number} 的物流记录：${shipments.items.map(s => `${s.status}（${s.carrier ?? '承运商未知'}，查询时间 ${s.fetched_at}）`).join('；')}。`
              : `订单 ${read.order.display_number} 暂无可查询的物流记录。查询时间：${read.order.fetched_at}。`;
          } else {
            facts.missing_fields = ['line_id', 'quantity', 'description', 'request_kind'].filter(key => !facts[key as keyof WorkFacts]);
            if (!facts.missing_fields.length) snapshot = await this.flow.prepareBusinessPlan(tenant, work.id);
          }
        } else if (work.kind === 'aftersales_followup') {
          const requests = unwrap(await read.port.findRequests(read.ctx, read.authorized));
          if (requests.has_more) throw new BusinessError('query_incomplete', 422);
          const candidates = requests.items.filter(r => !facts.request_id || r.request_ref.external_id === facts.request_id);
          if (candidates.length !== 1) throw new BusinessError('request_selection_required', 422);
          const request = candidates[0]!;
          facts.query_result = { order: read.order, request };
          facts.source_refs.push(request.observation_id);
          reply = `订单 ${read.order.display_number} 的售后申请${request.customer_visible_number ? ` ${request.customer_visible_number}` : ''}当前状态为 ${request.source_status}。查询时间：${request.fetched_at}。此状态不代表退款到账。`;
        }
      }
    }
    if (facts.missing_fields?.length) facts.reply_draft = `请补充：${facts.missing_fields.map(field => fieldLabels[field] ?? field).join('、')}。`;
    if (reply) {
      facts.reply_draft = reply;
      // 自动回复走"回复派发"快照:不是业务方案,不进入审批(指令 §4.1)。
      snapshot = await this.flow.replyDispatchSnapshot(work, reply, {
        execution_origin: 'autonomous',
        policy_version: work.kind === 'policy_answer'
          ? (facts.query_result as { policy_version: string }).policy_version
          : 'verified-facts-v1',
      });
      snapshot.facts_hash = stableHash(facts);
      snapshot.facts_observations = facts.source_refs ?? [];
      if (readonlyContext) snapshot.readonly_context = readonlyContext;
      if (work.kind === 'policy_answer') snapshot.policy_context = { policy_version: snapshot.policy_version };
    }
    await this.flow.db.transaction(tenant, async tx => {
      if (!await this.current(tx, work, conv)) return;
      await tx.query('UPDATE business_work_items SET facts_ciphertext=$3,revision=revision+1,next_action=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2',
        [tenant, work.id, this.flow.db.seal(tenant, `work:${work.id}`, facts),
          snapshot ? (snapshot.kind === 'business_action_plan' ? 'review_proposal' : 'edit_and_send_reply') : 'ask_customer']);
      if (conv.mode === 'shadow') {
        await this.flow.closeInTransaction(tx, work, 'shadow_recorded', 'service:planner', null);
      } else if (snapshot) {
        await this.flow.invalidate(tx, work, 'autonomous_plan_prepared');
        if (snapshot.kind === 'business_action_plan') {
          // 业务动作方案:落库待审,由有权限者批准后执行(指令 §5 A2)。
          await this.operator.savePlan(tx, work, snapshot, 'service:planner');
        } else {
          // 回复:不是业务方案。L0 直接发送,L1 转为待回复由客服编辑草稿(指令 §4)。
          await this.flow.dispatchReplyInTransaction(tx, work, snapshot, conv);
        }
      }
      await this.flow.db.audit(tx, tenant, 'planning.prepared', work.id, {
        kind: work.kind, mode: conv.mode, observations: facts.source_refs,
        missing_fields: facts.missing_fields, plan_kind: snapshot?.kind ?? null,
      });
    });
  }
}

const fieldLabels: Record<string, string> = {
  order_locator: '订单号', line_id: '需要售后的具体商品行', quantity: '数量',
  description: '破损情况描述', request_kind: '希望申请的售后类型',
};
function nextAction(code: string) {
  if (['identity_unverified', 'identity_changed'].includes(code)) return 'verify_customer_identity';
  if (['evidence_required', 'evidence_unavailable', 'missing_fields'].includes(code)) return 'collect_required_material';
  if (['route_not_found', 'route_ambiguous', 'connection_inactive', 'permission_denied', 'profile_required'].includes(code)) return 'contact_integration_owner';
  if (code === 'existing_request_conflict') return 'review_existing_request';
  return 'review_queried_facts';
}
