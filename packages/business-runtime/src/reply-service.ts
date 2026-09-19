import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { ConversationOccupancy } from '@opensupport/shared';
import type {
  AssistCard,
  AssistMaterial,
  OperatorContext,
  ReplyDraft,
  RequeryRequest,
  WorkItem,
} from './types.js';
import { WorkflowService, requireWorkOwnership } from './service.js';
import {
  BusinessError,
  choice,
  integer,
  stableHash,
  text,
} from './validation.js';
import type { CommandPayload } from './executor.js';

/**
 * 回复路径的权限串。发送回复不再需要业务授权,也不是业务动作。
 * 旧的 `conversation.reply.approve` 在过渡期作为等价权限保留,避免已发放的
 * 会话在重构后立即失效;新发放的权限应使用 `conversation.reply.send`。
 */
export const REPLY_SEND_ROLE = 'conversation.reply.send';
export const LEGACY_REPLY_ROLE = 'conversation.reply.approve';

export const MAX_DRAFT_BODY_LENGTH = 20000;

/**
 * 回复路径服务(指令 §4.1、§4.2)。
 *
 * 核心边界:
 * - 辅助卡片是**读模型**,展示资料,不对客发送,也没有审批/退回拟案操作。
 * - 草稿是**唯一被发送的内容**,客服编辑后点击发送,经 Adapter 发到原会话。
 * - 发送只推进回复状态,不推进业务执行状态,也不构成业务动作授权。
 * - 辅助卡纠错是给 AI 的调查反馈,不直接覆盖已确认的外部事实。
 */
export class ReplyService {
  constructor(readonly flow: WorkflowService) {}

  /**
   * 推导会话沟通占用(指令 §11.3)。
   *
   * 由"人工接管控制态 + 待回复工作项 + 编辑中的草稿"推导,不新增可变列,
   * 避免占用状态与控制态漂移。业务审批**不**产生占用。
   */
  async occupancy(
    tenant: string,
    connectionId: string,
    conversationId: string,
    tx: Pool | PoolClient = this.flow.db.pool,
  ): Promise<ConversationOccupancy> {
    const conversation = await tx.query<{ control: string }>(
      'SELECT control FROM business_conversations WHERE tenant_id=$1 AND connection_id=$2 AND conversation_id=$3',
      [tenant, connectionId, conversationId],
    );
    if (!conversation.rows[0]) return 'none';
    if (conversation.rows[0].control !== 'bot_active') return 'human_owned';
    const pending = await tx.query(
      `SELECT 1 FROM business_work_items
        WHERE tenant_id=$1 AND connection_id=$2 AND conversation_id=$3 AND state='waiting_reply'
       UNION ALL
       SELECT 1 FROM business_reply_drafts d
         JOIN business_work_items w ON w.tenant_id=d.tenant_id AND w.id=d.work_item_id
        WHERE d.tenant_id=$1 AND w.connection_id=$2 AND w.conversation_id=$3
          AND d.state IN ('editing','sending')
       LIMIT 1`,
      [tenant, connectionId, conversationId],
    );
    return pending.rows.length > 0 ? 'reply_pending' : 'none';
  }

  /**
   * 回复辅助卡片(指令 §4.1)。
   *
   * 派生读模型:区分已确认事实、客户陈述和待核实信息,并保留来源与查询时间。
   * 内容不会对客发送,该模板不提供审批或"退回拟案"。
   */
  async assistCard(
    tenant: string,
    workId: string,
    tx: Pool | PoolClient = this.flow.db.pool,
  ): Promise<AssistCard> {
    const work = await this.flow.db.work(tenant, workId, tx);
    const facts = this.flow.facts(work);
    const observations = await tx.query<{
      source_ref: string;
      source_kind: 'live' | 'cache';
      fetched_at: Date;
    }>(
      'SELECT source_ref,source_kind,fetched_at FROM business_observations WHERE tenant_id=$1 AND work_item_id=$2 ORDER BY fetched_at DESC LIMIT 20',
      [tenant, workId],
    ).catch(() => ({ rows: [] as { source_ref: string; source_kind: 'live' | 'cache'; fetched_at: Date }[] }));
    const open = await this.listRequery(tenant, workId, tx);
    const materials: AssistMaterial[] = [];
    if (facts.order_locator || facts.order_id)
      materials.push({
        label: 'order',
        value: facts.order_id ?? facts.order_locator ?? '',
        certainty: facts.order_id ? 'confirmed' : 'customer_stated',
        source_ref: facts.source_refs?.[0] ?? null,
        observed_at: observations.rows[0]?.fetched_at?.toISOString() ?? null,
      });
    if (facts.line_id || facts.description)
      materials.push({
        label: 'item',
        value: [facts.description, facts.line_id].filter(Boolean).join(' / '),
        certainty: 'confirmed',
        source_ref: facts.source_refs?.[1] ?? null,
        observed_at: null,
      });
    if (facts.request_id)
      materials.push({
        label: 'existing_aftersales',
        value: facts.request_id,
        certainty: 'confirmed',
        source_ref: facts.source_refs?.[2] ?? null,
        observed_at: null,
      });
    if (facts.reply_draft)
      materials.push({
        label: 'customer_request',
        value: facts.reply_draft,
        certainty: 'customer_stated',
        source_ref: null,
        observed_at: null,
      });
    return {
      work_item_id: workId,
      version: work.revision,
      customer: { contact_id: work.contact_id, display: null },
      request: { summary: facts.description ?? facts.order_locator ?? '', kind: work.kind },
      materials,
      // 待核实事项:缺失字段 + 尚未完成的重新核实请求。
      to_verify: [
        ...new Set([
          ...(facts.missing_fields ?? []),
          ...open
            .filter((r) => r.state === 'queued' || r.state === 'running')
            .map((r) => r.note),
        ]),
      ],
      sources: observations.rows.map((o) => ({
        ref: o.source_ref,
        kind: o.source_kind,
        fetched_at: o.fetched_at.toISOString(),
      })),
      updated_at: new Date().toISOString(),
    };
  }

  /** 当前未发出的草稿(若有)。 */
  async activeDraft(
    tenant: string,
    workId: string,
    tx: Pool | PoolClient = this.flow.db.pool,
  ): Promise<ReplyDraft | null> {
    const row = (
      await tx.query<ReplyDraftRow>(
        "SELECT * FROM business_reply_drafts WHERE tenant_id=$1 AND work_item_id=$2 AND state IN ('editing','sending') ORDER BY version DESC LIMIT 1",
        [tenant, workId],
      )
    ).rows[0];
    return row ? this.toDraft(row) : null;
  }

  async listDrafts(
    tenant: string,
    workId: string,
    tx: Pool | PoolClient = this.flow.db.pool,
  ): Promise<ReplyDraft[]> {
    const rows = await tx.query<ReplyDraftRow>(
      'SELECT * FROM business_reply_drafts WHERE tenant_id=$1 AND work_item_id=$2 ORDER BY version DESC LIMIT 20',
      [tenant, workId],
    );
    return rows.rows.map((row) => this.toDraft(row));
  }

  /**
   * 保存草稿(指令 §4.1)。
   *
   * 客服在编辑区组织对客文字。该操作**不进入审批**,也不适用业务方案的修订次数上限。
   * 保存草稿只把工作项标为"待回复",不会自动发送。
   */
  async saveDraft(
    ctx: OperatorContext,
    workId: string,
    input: { body: string; expected_draft_version?: number | null },
  ) {
    const body = text(input.body, MAX_DRAFT_BODY_LENGTH);
    const bodyHash = stableHash(body);
    return this.flow.db.operator(
      ctx,
      'reply.draft.save',
      workId,
      { ...input, body_hash: bodyHash },
      this.replyRole(ctx),
      async (tx) => {
        const work = await this.flow.db.work(ctx.tenant_id, workId, tx);
        if (work.state === 'closed') throw new BusinessError('work_closed');
        const conv = await this.flow.conversation(work, tx);
        if (conv.mode === 'shadow')
          throw new BusinessError('shadow_write_disabled', 403);
        if (conv.control === 'paused')
          throw new BusinessError('control_blocked', 403);
        const existing = (
          await tx.query<ReplyDraftRow>(
            "SELECT * FROM business_reply_drafts WHERE tenant_id=$1 AND work_item_id=$2 AND state IN ('editing','sending') ORDER BY version DESC LIMIT 1 FOR UPDATE",
            [ctx.tenant_id, workId],
          )
        ).rows[0];
        if (existing) {
          // 不能覆盖别人的草稿(指令 §11.4)。持有改派权限的主管可代为处理。
          if (
            existing.author_id !== ctx.actor_id &&
            !ctx.roles.includes('work_items.reassign')
          )
            throw new BusinessError('draft_owned_by_other', 409);
          // 陈旧操作必须停止并提示刷新,不能静默覆盖别人的草稿(指令 §11.4)。
          if (
            input.expected_draft_version !== undefined &&
            input.expected_draft_version !== null &&
            existing.version !== input.expected_draft_version
          )
            throw new BusinessError('version_conflict');
          const updated = (
            await tx.query<ReplyDraftRow>(
              'UPDATE business_reply_drafts SET body_ciphertext=$3,body_hash=$4,version=version+1,author_id=$5,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *',
              [
                ctx.tenant_id,
                existing.id,
                this.flow.db.seal(ctx.tenant_id, `draft:${existing.id}`, body),
                bodyHash,
                ctx.actor_id,
              ],
            )
          ).rows[0]!;
          return { draft: this.toDraft(updated), work_state: 'waiting_reply' };
        }
        const id = randomUUID();
        const inserted = (
          await tx.query<ReplyDraftRow>(
            `INSERT INTO business_reply_drafts(id,tenant_id,work_item_id,connection_id,body_ciphertext,body_hash,author_id,base_generation,base_ownership_epoch,base_connection_version)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
            [
              id,
              ctx.tenant_id,
              workId,
              work.connection_id,
              this.flow.db.seal(ctx.tenant_id, `draft:${id}`, body),
              bodyHash,
              ctx.actor_id,
              conv.generation,
              conv.ownership_epoch,
              (await this.flow.connection(ctx.tenant_id, work.connection_id, tx))
                .config_version,
            ],
          )
        ).rows[0]!;
        // 待回复占用:L1 期间暂停同会话其他 Case 的自动对客发送,
        // 但继续允许已授权查询与业务执行(指令 §11.3)。
        await tx.query(
          "UPDATE business_work_items SET state='waiting_reply',pending_action_kind='reply',revision=revision+1,next_action='edit_and_send_reply',due_at=now()+interval '24 hours',reason_code=NULL,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND state<>'closed'",
          [ctx.tenant_id, workId],
        );
        return { draft: this.toDraft(inserted), work_state: 'waiting_reply' };
      },
    );
  }

  /** 丢弃草稿。释放 L1 占用,不发送任何内容。 */
  async discardDraft(
    ctx: OperatorContext,
    workId: string,
    input: { expected_draft_version: number },
  ) {
    integer(input.expected_draft_version, 1);
    return this.flow.db.operator(
      ctx,
      'reply.draft.discard',
      workId,
      input,
      this.replyRole(ctx),
      async (tx) => {
        const work = await this.flow.db.work(ctx.tenant_id, workId, tx);
        const draft = (
          await tx.query<ReplyDraftRow>(
            "SELECT * FROM business_reply_drafts WHERE tenant_id=$1 AND work_item_id=$2 AND state IN ('editing','sending') FOR UPDATE",
            [ctx.tenant_id, workId],
          )
        ).rows[0];
        if (!draft) throw new BusinessError('draft_not_found', 404);
        if (
          draft.author_id !== ctx.actor_id &&
          !ctx.roles.includes('work_items.reassign')
        )
          throw new BusinessError('draft_owned_by_other', 409);
        if (draft.version !== input.expected_draft_version)
          throw new BusinessError('version_conflict');
        await tx.query(
          "UPDATE business_reply_drafts SET state='discarded',updated_at=now() WHERE tenant_id=$1 AND id=$2",
          [ctx.tenant_id, draft.id],
        );
        await this.releaseReplyState(tx, work);
        return { work_item_id: workId, discarded: draft.id };
      },
    );
  }

  /**
   * 发送草稿(指令 §4.1、§9)。
   *
   * 发送的是**草稿文字**,经 Adapter 发到原 Chatwoot 会话。
   * 只推进回复状态;不推进业务执行状态,也不构成业务动作授权。
   */
  async sendDraft(
    ctx: OperatorContext,
    workId: string,
    input: { expected_draft_version: number; expected_draft_hash: string },
  ) {
    integer(input.expected_draft_version, 1);
    text(input.expected_draft_hash, 64);
    return this.flow.db.operator(
      ctx,
      'reply.draft.send',
      workId,
      input,
      this.replyRole(ctx),
      async (tx) => {
        const work = await this.flow.db.work(ctx.tenant_id, workId, tx);
        if (work.state === 'closed') throw new BusinessError('work_closed');
        // 发送前校验负责人与草稿归属(指令 §11.4)。
        requireWorkOwnership(work, ctx);
        const draft = (
          await tx.query<ReplyDraftRow>(
            "SELECT * FROM business_reply_drafts WHERE tenant_id=$1 AND work_item_id=$2 AND state='editing' ORDER BY version DESC LIMIT 1 FOR UPDATE",
            [ctx.tenant_id, workId],
          )
        ).rows[0];
        if (!draft) throw new BusinessError('draft_not_found', 404);
        if (
          draft.author_id !== ctx.actor_id &&
          !ctx.roles.includes('work_items.reassign')
        )
          throw new BusinessError('draft_owned_by_other', 409);
        // 两个客服同时操作时,已失效的后到操作应停止并提示刷新(指令 §11.4)。
        if (
          draft.version !== input.expected_draft_version ||
          draft.body_hash !== input.expected_draft_hash
        )
          throw new BusinessError('version_conflict');
        const conv = await this.flow.conversation(work, tx);
        if (conv.mode === 'shadow')
          throw new BusinessError('shadow_write_disabled', 403);
        if (conv.control === 'paused')
          throw new BusinessError('control_blocked', 403);
        // 会话上下文在草稿创建后变化(接管 / 新事件)时拒绝发送。
        if (
          conv.generation !== draft.base_generation ||
          conv.ownership_epoch !== draft.base_ownership_epoch
        )
          throw new BusinessError('context_changed');
        const connection = await this.flow.connection(
          ctx.tenant_id,
          work.connection_id,
          tx,
        );
        if (
          connection.status !== 'active' ||
          !connection.write_enabled ||
          connection.config_version !== draft.base_connection_version
        )
          throw new BusinessError('write_disabled', 403);
        // 发送的是草稿文字,而不是辅助卡片内容(指令 §4.1)。
        const body = this.flow.db.open<string>(
          ctx.tenant_id,
          `draft:${draft.id}`,
          draft.body_ciphertext,
        );
        const commandId = randomUUID();
        // 与自动回复共用同一构造:草稿发送同样不是业务方案,不进入审批。
        const snapshot = await this.flow.replyDispatchSnapshot(work, body, {
          execution_origin: 'operator_directed',
          policy_version: 'operator-draft-v1',
        });
        const payload: CommandPayload & { reply_draft_id: string } = {
          snapshot,
          plan_hash: stableHash(snapshot),
          origin_ref: randomUUID().replaceAll('-', ''),
          reply_draft_id: draft.id,
        };
        await tx.query(
          `INSERT INTO business_commands(id,tenant_id,work_item_id,connection_id,operation,logical_key,input_hash,payload_ciphertext,reconcile_deadline)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '15 minutes')`,
          [
            commandId,
            ctx.tenant_id,
            workId,
            work.connection_id,
            'conversation.message.create',
            `draft:${draft.id}`,
            stableHash(payload),
            this.flow.db.seal(ctx.tenant_id, `command:${commandId}`, payload),
          ],
        );
        await tx.query(
          "UPDATE business_reply_drafts SET state='sending',command_id=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2",
          [ctx.tenant_id, draft.id, commandId],
        );
        await tx.query(
          "UPDATE business_work_items SET pending_action_kind=NULL,revision=revision+1,next_action='await_reply_delivery',updated_at=now() WHERE tenant_id=$1 AND id=$2",
          [ctx.tenant_id, workId],
        );
        await this.flow.db.enqueue(
          tx,
          ctx.tenant_id,
          'command',
          commandId,
          `command:${commandId}`,
        );
        return {
          work_item_id: workId,
          draft_id: draft.id,
          command_id: commandId,
          state: 'sending',
          // 发送回复只推进回复状态;业务状态由批准业务单独推进(指令 §4.3)。
          advances: 'reply_only' as const,
        };
      },
    );
  }

  /**
   * 重新核实请求(指令 §4.2)。
   *
   * 辅助卡纠错入口的输入:"哪里不准确、需要重新查什么"。
   * 这是给 AI 的调查反馈——不是对客回复,也不直接修改已确认的订单数据。
   * 该过程不需要批准/不通过,也不进入业务方案 V1/V2 的退回拟案循环。
   */
  async requestRequery(
    ctx: OperatorContext,
    workId: string,
    input: { note: string; focus?: string | null },
  ) {
    const note = text(input.note, 2000);
    const focus =
      input.focus === undefined || input.focus === null
        ? null
        : text(input.focus, 200);
    return this.flow.db.operator(
      ctx,
      'reply.requery.request',
      workId,
      { note, focus },
      'aftersales.propose',
      async (tx) => {
        const work = await this.flow.db.work(ctx.tenant_id, workId, tx);
        if (work.state === 'closed') throw new BusinessError('work_closed');
        const id = randomUUID();
        const row = (
          await tx.query<RequeryRow>(
            `INSERT INTO business_requery_requests(id,tenant_id,work_item_id,author_id,note,focus)
             VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
            [id, ctx.tenant_id, workId, ctx.actor_id, note, focus],
          )
        ).rows[0]!;
        // 辅助资料需要重新获取;已有业务方案的依据可能过期。
        // 这里不修改已确认事实——由调查结果决定是否更新。
        await this.flow.invalidate(tx, work, 'requery_requested');
        await this.flow.attention(
          tx,
          work,
          'requery_requested',
          'reinvestigate',
        );
        return this.toRequery(row);
      },
    );
  }

  async listRequery(
    tenant: string,
    workId: string,
    tx: Pool | PoolClient = this.flow.db.pool,
  ): Promise<RequeryRequest[]> {
    const rows = await tx.query<RequeryRow>(
      'SELECT * FROM business_requery_requests WHERE tenant_id=$1 AND work_item_id=$2 ORDER BY created_at DESC LIMIT 50',
      [tenant, workId],
    );
    return rows.rows.map((row) => this.toRequery(row));
  }

  /** 完成一次重新核实调查,记录结果。 */
  async completeRequery(
    tx: PoolClient,
    tenant: string,
    workId: string,
    requeryId: string,
    outcome: 'completed' | 'failed',
    summary: string,
  ): Promise<void> {
    await tx.query(
      'UPDATE business_requery_requests SET state=$4,outcome=$5,completed_at=now() WHERE tenant_id=$1 AND work_item_id=$2 AND id=$3 AND state IN ($6,$7)',
      [tenant, workId, requeryId, outcome, summary, 'queued', 'running'],
    );
  }

  /** 发送/丢弃后释放"待回复"占用,并保留仍未解决的业务状态。 */
  private async releaseReplyState(tx: PoolClient, work: WorkItem) {
    if (work.state !== 'waiting_reply') return;
    const pendingPlan = (
      await tx.query(
        "SELECT 1 FROM business_plans WHERE tenant_id=$1 AND work_item_id=$2 AND state='pending' LIMIT 1",
        [work.tenant_id, work.id],
      )
    ).rows.length;
    // 发送回复只推进回复状态:仍有待审批方案时回到待业务审批,
    // 否则回到调查态继续,绝不因发送消息而关闭任务(指令 §4.3)。
    await tx.query(
      "UPDATE business_work_items SET state=$3,next_action=$4,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND state='waiting_reply'",
      [
        work.tenant_id,
        work.id,
        pendingPlan ? 'waiting_approval' : 'collecting',
        pendingPlan ? 'approve_or_revise' : 'review_current_context',
      ],
    );
  }

  /** 释放占用(供执行器在发送完成后调用)。 */
  async releaseReplyStateForWork(
    tenant: string,
    workId: string,
  ): Promise<void> {
    await this.flow.db.transaction(tenant, async (tx) => {
      const work = await this.flow.db.work(tenant, workId, tx);
      await this.releaseReplyState(tx, work);
    });
  }

  private replyRole(ctx: OperatorContext): string {
    return ctx.roles.includes(REPLY_SEND_ROLE) ? REPLY_SEND_ROLE : LEGACY_REPLY_ROLE;
  }

  private toDraft(row: ReplyDraftRow): ReplyDraft {
    return {
      id: row.id,
      work_item_id: row.work_item_id,
      connection_id: row.connection_id,
      version: row.version,
      body: this.flow.db.open<string>(
        row.tenant_id,
        `draft:${row.id}`,
        row.body_ciphertext,
      ),
      body_hash: row.body_hash,
      state: row.state,
      author_id: row.author_id,
      command_id: row.command_id,
      sent_at: row.sent_at ? row.sent_at.toISOString() : null,
      created_at: row.created_at.toISOString(),
      updated_at: row.updated_at.toISOString(),
    };
  }

  private toRequery(row: RequeryRow): RequeryRequest {
    return {
      id: row.id,
      work_item_id: row.work_item_id,
      author_id: row.author_id,
      note: row.note,
      focus: row.focus,
      state: choice(row.state, ['queued', 'running', 'completed', 'failed']),
      outcome: row.outcome,
      created_at: row.created_at.toISOString(),
      completed_at: row.completed_at ? row.completed_at.toISOString() : null,
    };
  }
}

interface ReplyDraftRow {
  id: string;
  tenant_id: string;
  work_item_id: string;
  connection_id: string;
  version: number;
  body_ciphertext: string;
  body_hash: string;
  state: ReplyDraft['state'];
  author_id: string;
  base_generation: string;
  base_ownership_epoch: string;
  base_connection_version: number;
  command_id: string | null;
  sent_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface RequeryRow {
  id: string;
  tenant_id: string;
  work_item_id: string;
  author_id: string;
  note: string;
  focus: string | null;
  state: 'queued' | 'running' | 'completed' | 'failed';
  outcome: string | null;
  created_at: Date;
  completed_at: Date | null;
}
