import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import type {
  ConnectorQueryResult,
  ConversationPlatformPort,
  ExternalRef,
  PlatformConversationContext,
  SubmissionReceipt,
} from '@opensupport/shared';
import { resolveOperatorGrants } from '@opensupport/shared';
import { createBusinessWorkflow } from './composition.js';
import { WorkflowStorage } from './storage.js';
import { WorkflowService, isNonMaterialThanks } from './service.js';
import { WorkflowOperatorService } from './operator-service.js';
import { ReplyService } from './reply-service.js';
import { WorkflowExecutor } from './executor.js';
import { WorkflowInstructionService } from './instructions.js';
import { BusinessWorkflowWorker } from './worker.js';
import { WorkflowPlanner } from './planner.js';
import { stableHash } from './validation.js';
import type {
  AftersalesSnapshot,
  BusinessPort,
  BusinessProfile,
  BusinessSubmission,
  OperatorContext,
  SupportEvent,
  TaskProposal,
} from './types.js';

const integration = process.env.AGENTOPS_RUN_INTEGRATION === '1';
const ok = <T>(data: T): ConnectorQueryResult<T> => ({
  ok: true,
  data,
  observation_id: randomUUID(),
});

async function planEvent(f: Awaited<ReturnType<typeof fixture>>, facts: TaskProposal['facts'] = {}, kind: TaskProposal['kind'] = 'damage_request') {
  await f.pool.query('UPDATE business_work_items SET kind=$3 WHERE tenant_id=$1 AND id=$2', [f.tenant, f.workId, kind]);
  f.setProposals([{ kind, issue_key: 'damage', work_item_id: f.workId, intent: 'supplement', facts }]);
  const event = await f.flow.ingest(f.event());
  await f.flow.processEvent(f.tenant, event.event_id);
  return event.event_id;
}

test('autonomous damage planning resumes a persisted event and never authorizes a write', { skip: !integration }, async t => {
  const f = await fixture(t), event = await planEvent(f);
  const planner = new WorkflowPlanner(f.operator);
  await Promise.all([planner.processEvent(f.tenant, event), planner.processEvent(f.tenant, event)]);
  await planner.processEvent(f.tenant, event);
  const detail = await f.flow.detail(f.tenant, f.workId);
  assert.equal(detail.work.state, 'waiting_approval');
  assert.equal(detail.plans.length, 1);
  assert.equal(detail.commands.length, 0);
  assert.equal(f.creates, 0);
  assert.equal(f.messages, 0);
  assert.ok(detail.work.facts.query_result);
  assert.ok(detail.work.facts.source_refs?.length);
  const plan = detail.plans[0]!;
  const approved = await f.operator.decide(f.actor(), plan.id, {
    expected_plan_version: plan.version, expected_snapshot_hash: plan.snapshot_hash, decision: 'approve', reason: 'Review generated business plan',
  });
  await f.executor.run(f.tenant, approved.command_id!);
  await f.executor.reconcile(f.tenant, approved.command_id!);
  assert.equal(f.creates, 1);
  assert.equal((await f.executor.get(f.tenant, approved.command_id!)).state, 'succeeded');
});

test('readonly reply is not an approvable plan: assist card plus operator draft', { skip: !integration }, async t => {
  const f = await fixture(t), event = await planEvent(f, {}, 'order_lookup');
  await new WorkflowPlanner(f.operator).processEvent(f.tenant, event);
  const detail = await f.flow.detail(f.tenant, f.workId);
  // 回复不再产生方案、不进入审批(指令 §4.1)。
  assert.equal(detail.plans.length, 0);
  assert.equal(detail.commands.length, 0);
  assert.equal(detail.work.state, 'waiting_reply');
  // 辅助卡片是读模型:区分已确认事实并保留来源,不对客发送。
  const card = await f.reply.assistCard(f.tenant, f.workId);
  assert.ok(card.materials.some(m => m.label === 'order' && m.certainty === 'confirmed'));
  assert.ok(card.sources.length > 0);
  // 待回复占用:L1 暂停同会话其他 Case 的自动发送。
  assert.equal(await f.reply.occupancy(f.tenant, f.chat, 'conversation'), 'reply_pending');
  // 客服编辑草稿并发送:发送的是草稿文字,不是辅助卡片内容。
  const saved = await f.reply.saveDraft(f.actor(), f.workId, { body: 'Order O-1 is on its way.' });
  const sent = await f.reply.sendDraft(f.actor(), f.workId, {
    expected_draft_version: saved.draft.version, expected_draft_hash: saved.draft.body_hash,
  });
  assert.equal(sent.advances, 'reply_only');
  await f.executor.run(f.tenant, sent.command_id);
  assert.equal(f.messages, 1);
  assert.equal(f.creates, 0);
  // 发送回复只推进回复状态:不关闭任务,也不推进业务执行状态(指令 §4.3)。
  const after = await f.flow.detail(f.tenant, f.workId);
  assert.notEqual(after.work.state, 'closed');
  assert.equal((await f.pool.query('SELECT state FROM business_reply_drafts WHERE tenant_id=$1', [f.tenant])).rows[0].state, 'sent');
  assert.equal(await f.reply.occupancy(f.tenant, f.chat, 'conversation'), 'none');
});

test('stale draft send and overwriting another operator draft are rejected', { skip: !integration }, async t => {
  const f = await fixture(t);
  const saved = await f.reply.saveDraft(f.actor(), f.workId, { body: 'First draft' });
  // 陈旧版本被拒绝,不静默覆盖(指令 §11.4)。
  await assert.rejects(
    f.reply.saveDraft(f.actor(), f.workId, { body: 'Other text', expected_draft_version: saved.draft.version + 1 }),
    { code: 'version_conflict' },
  );
  const updated = await f.reply.saveDraft(f.actor(), f.workId, { body: 'Second draft', expected_draft_version: saved.draft.version });
  await assert.rejects(
    f.reply.sendDraft(f.actor(), f.workId, { expected_draft_version: saved.draft.version, expected_draft_hash: saved.draft.body_hash }),
    { code: 'version_conflict' },
  );
  assert.equal(updated.draft.body, 'Second draft');
});

test('shadow reads and records observations without executable approvals or questions', { skip: !integration }, async t => {
  const f = await fixture(t);
  await f.pool.query("UPDATE business_conversations SET mode='shadow' WHERE tenant_id=$1", [f.tenant]);
  const event = await planEvent(f, {}, 'logistics_lookup');
  await new WorkflowPlanner(f.operator).processEvent(f.tenant, event);
  const detail = await f.flow.detail(f.tenant, f.workId);
  assert.equal(detail.work.resolution_code, 'shadow_recorded');
  assert.ok(detail.work.facts.query_result);
  assert.match(detail.work.facts.reply_draft!, /暂无/);
  assert.equal(detail.plans.length, 0);
  assert.equal(detail.questions.length, 0);
  assert.equal(f.messages + f.creates, 0);
});
test('unknown notification recovery only reconciles the original command', { skip: !integration }, async t => {
  const f = await fixture(t);
  const i = await f.instructions.submit(f.actor(), f.workId, { expected_revision: (await f.db.work(f.tenant, f.workId)).revision,
    action: 'send_reply_once', reason: 'Reviewed message', parameters: { text: 'Reviewed reply' } });
  await f.instructions.run(f.tenant, i.id);
  const command = (await f.pool.query('SELECT id FROM business_commands WHERE instruction_id=$1', [i.id])).rows[0];
  await f.pool.query("UPDATE business_commands SET state='outcome_unknown',sent_at=now() WHERE id=$1", [command.id]);
  const retry = await f.instructions.submit(f.actor(), f.workId, { expected_revision: (await f.db.work(f.tenant, f.workId)).revision,
    action: 'retry_notification', reason: 'Check unknown outcome', parameters: { command_id: command.id, expected_text_hash: stableHash('Reviewed reply') } });
  await f.instructions.run(f.tenant, retry.id);
  assert.equal((await f.pool.query('SELECT id FROM business_commands WHERE tenant_id=$1', [f.tenant])).rowCount, 1);
  assert.equal(f.messages + f.creates, 0);
  assert.notEqual((await f.executor.get(f.tenant, command.id)).state, 'queued');
});

test('protected evidence is tenant and task scoped and rejects changed, expired or revoked material', { skip: !integration }, async t => {
  const f = await fixture(t);
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=', 'base64');
  await assert.rejects(f.operator.uploadEvidence({ ...f.actor(), roles: ['work_items.read'] }, f.workId, bytes, 'image/png'), { code: 'forbidden' });
  await assert.rejects(f.operator.uploadEvidence(f.actor(), f.workId, bytes, 'image/jpeg'), { code: 'evidence_type_invalid' });
  const ctx = f.actor(), saved = await f.operator.uploadEvidence(ctx, f.workId, bytes, 'image/png');
  assert.deepEqual(await f.operator.uploadEvidence(ctx, f.workId, bytes, 'image/png'), saved);
  assert.equal((await f.flow.evidence(f.tenant, f.workId, [saved.id])).length, 1);
  await assert.rejects(f.flow.evidence(randomUUID(), f.workId, [saved.id]), { code: 'evidence_unavailable' });
  await assert.rejects(f.flow.evidence(f.tenant, randomUUID(), [saved.id]), { code: 'evidence_unavailable' });
  await f.pool.query('UPDATE business_evidence SET ciphertext=$2 WHERE id=$1', [saved.id, f.db.seal(f.tenant, `evidence:${saved.id}`, Buffer.from('changed').toString('base64'))]);
  await assert.rejects(f.flow.evidence(f.tenant, f.workId, [saved.id]), { code: 'evidence_hash_mismatch' });
  await f.pool.query("UPDATE business_evidence SET ciphertext=$2,expires_at=now()-interval '1 second' WHERE id=$1", [saved.id, f.db.seal(f.tenant, `evidence:${saved.id}`, bytes.toString('base64'))]);
  await assert.rejects(f.flow.evidence(f.tenant, f.workId, [saved.id]), { code: 'evidence_unavailable' });
  await f.pool.query("UPDATE business_evidence SET expires_at=now()+interval '1 day',revoked_at=now() WHERE id=$1", [saved.id]);
  await assert.rejects(f.flow.evidence(f.tenant, f.workId, [saved.id]), { code: 'evidence_unavailable' });
  assert.equal(f.messages + f.creates, 0);
});

test('missing damage fields produce an explicit collection draft without waiting timer', { skip: !integration }, async t => {
  const f = await fixture(t);
  await f.pool.query('UPDATE business_work_items SET facts_ciphertext=$3 WHERE tenant_id=$1 AND id=$2',
    [f.tenant, f.workId, f.db.seal(f.tenant, `work:${f.workId}`, { description: 'Broken item' })]);
  let reads = 0;
  f.business.verifyOrderAccess = async () => { reads++; throw new Error('unexpected access'); };
  const event = await planEvent(f);
  await new WorkflowPlanner(f.operator).processEvent(f.tenant, event);
  const detail = await f.flow.detail(f.tenant, f.workId);
  assert.deepEqual(detail.work.facts.missing_fields, ['order_locator']);
  assert.equal(detail.work.next_action, 'ask_customer');
  assert.equal(detail.work.state, 'collecting');
  assert.equal(detail.questions.length, 0);
  assert.equal(reads + f.creates + f.messages, 0);
});

test('new input or takeover during readonly planning discards the stale result', { skip: !integration }, async t => {
  for (const takeover of [false, true]) {
    const f = await fixture(t), event = await planEvent(f, {}, 'logistics_lookup');
    f.business.getShipments = async () => {
      await f.flow.ingest(f.event(takeover ? { actor: 'operator', text: 'I will handle this' } : { text: 'Use another order' }));
      return ok({ items: [], next_cursor: null, has_more: false });
    };
    await new WorkflowPlanner(f.operator).processEvent(f.tenant, event);
    const detail = await f.flow.detail(f.tenant, f.workId);
    assert.equal(detail.plans.length, 0);
    assert.equal(detail.work.facts.query_result, undefined);
    assert.equal(f.creates + f.messages, 0);
  }
});

test('incomplete logistics and ambiguous existing requests stop with operator action', { skip: !integration }, async t => {
  for (const kind of ['logistics_lookup', 'aftersales_followup'] as const) {
    const f = await fixture(t), event = await planEvent(f, {}, kind);
    f.business.getShipments = async () => ok({ items: [], next_cursor: 'more', has_more: true });
    f.business.findRequests = async () => ok({ items: [f.request(), f.request()], next_cursor: null, has_more: false });
    await new WorkflowPlanner(f.operator).processEvent(f.tenant, event);
    const detail = await f.flow.detail(f.tenant, f.workId);
    assert.equal(detail.work.state, 'needs_attention');
    assert.equal(detail.work.reason_code, kind === 'logistics_lookup' ? 'query_incomplete' : 'request_selection_required');
    assert.equal(detail.plans.length, 0);
    assert.equal(f.creates + f.messages, 0);
  }
});

test('policy inquiry never queries business data and fails closed without published sources', { skip: !integration }, async t => {
  const f = await fixture(t), event = await planEvent(f, {}, 'policy_answer');
  let reads = 0;
  f.business.verifyOrderAccess = async () => { reads++; throw new Error('unexpected access'); };
  await new WorkflowPlanner(f.operator).processEvent(f.tenant, event);
  const detail = await f.flow.detail(f.tenant, f.workId);
  assert.equal(detail.work.reason_code, 'policy_unavailable');
  assert.equal(reads + f.creates + f.messages, 0);
});

test('public notification success waits for the required private note before closing', { skip: !integration }, async t => {
  const f = await fixture(t), { commandId } = await f.approve();
  await f.executor.run(f.tenant, commandId);
  await f.executor.reconcile(f.tenant, commandId);
  await f.executor.notify(f.tenant, commandId);
  const children = (await f.pool.query('SELECT id,operation FROM business_commands WHERE tenant_id=$1 AND parent_command_id=$2', [f.tenant, commandId])).rows;
  await f.executor.run(f.tenant, children.find(c => c.operation === 'conversation.message.create').id);
  assert.notEqual((await f.db.work(f.tenant, f.workId)).state, 'closed');
  await f.executor.run(f.tenant, children.find(c => c.operation === 'conversation.note.create').id);
  assert.equal((await f.db.work(f.tenant, f.workId)).resolution_code, 'aftersales_request_submitted');
  assert.equal(f.creates, 1);
});

test('reviewed notification retry only replaces an unsent message and retains one business request', { skip: !integration }, async t => {
  const f = await fixture(t), { commandId } = await f.approve();
  await f.executor.run(f.tenant, commandId);
  await f.executor.reconcile(f.tenant, commandId);
  await f.operator.control(f.actor(), f.workId, { expected_revision: (await f.db.work(f.tenant, f.workId)).revision, action: 'take_over', reason: 'Handle customer myself' });
  await f.executor.notify(f.tenant, commandId);
  const detail = await f.flow.detail(f.tenant, f.workId), original = detail.commands.find(c => c.operation === 'conversation.message.create')!;
  assert.equal(original.state, 'suppressed');
  const i = await f.instructions.submit(f.actor(), f.workId, { expected_revision: detail.work.revision,
    action: 'retry_notification', reason: 'Approve this fixed notification', parameters: { command_id: original.id, expected_text_hash: original.preview_hash } });
  await f.instructions.run(f.tenant, i.id);
  const replacement = (await f.pool.query('SELECT id FROM business_commands WHERE tenant_id=$1 AND instruction_id=$2', [f.tenant, i.id])).rows[0];
  assert.ok(replacement);
  await f.instructions.run(f.tenant, i.id);
  await f.executor.run(f.tenant, replacement.id);
  assert.equal(f.messages, 1);
  assert.equal(f.creates, 1);
  assert.equal((await f.flow.conversation(await f.db.work(f.tenant, f.workId))).control, 'human_owned');
  assert.equal((await f.executor.get(f.tenant, original.id)).state, 'cancelled_before_send');
});

test('notification retry rejects a changed preview and never retransmits unknown messages', { skip: !integration }, async t => {
  const f = await fixture(t);
  const i = await f.instructions.submit(f.actor(), f.workId, { expected_revision: (await f.db.work(f.tenant, f.workId)).revision,
    action: 'send_reply_once', reason: 'Test message', parameters: { text: 'Reviewed reply' } });
  await f.instructions.run(f.tenant, i.id);
  const command = (await f.pool.query('SELECT id FROM business_commands WHERE instruction_id=$1', [i.id])).rows[0];
  await f.pool.query("UPDATE business_commands SET state='suppressed' WHERE id=$1", [command.id]);
  const retry = await f.instructions.submit(f.actor(), f.workId, { expected_revision: (await f.db.work(f.tenant, f.workId)).revision,
    action: 'retry_notification', reason: 'Retry changed preview', parameters: { command_id: command.id, expected_text_hash: stableHash('other text') } });
  await f.instructions.run(f.tenant, retry.id);
  assert.equal((await f.pool.query('SELECT reason_code FROM business_instructions WHERE id=$1', [retry.id])).rows[0].reason_code, 'notification_preview_changed');
  assert.equal((await f.pool.query('SELECT id FROM business_commands WHERE tenant_id=$1', [f.tenant])).rowCount, 1);
  assert.equal(f.messages + f.creates, 0);
});
test('overdue tracking requires an audited operator decision without reopening a submitted task', { skip: !integration }, async t => {
  const f = await fixture(t), { commandId } = await f.approve();
  await f.executor.run(f.tenant, commandId);
  await f.executor.reconcile(f.tenant, commandId);
  await f.pool.query("UPDATE business_tracking SET due_at=now()-interval '1 second',next_poll_at=now()-interval '1 second' WHERE tenant_id=$1", [f.tenant]);
  await new BusinessWorkflowWorker(f.executor).maintain();
  const detail = await f.flow.detail(f.tenant, f.workId), tracking = detail.tracking[0]!;
  assert.equal(tracking.state, 'needs_attention');
  const input = { tracking_id: tracking.id, expected_version_hash: tracking.version_hash, action: 'continue' as const, reason: 'Merchant review still pending' };
  await assert.rejects(f.operator.manageTracking({ ...f.actor(), roles: ['work_items.read'] }, f.workId, input), { code: 'forbidden' });
  await assert.rejects(f.operator.manageTracking(f.actor(), randomUUID(), input), { code: 'tracking_not_found' });
  const ctx = f.actor(), continued = await f.operator.manageTracking(ctx, f.workId, input);
  assert.deepEqual(await f.operator.manageTracking(ctx, f.workId, input), JSON.parse(JSON.stringify(continued)));
  assert.equal(continued.state, 'tracking');
  assert.equal(continued.source_status, tracking.source_status);
  assert.ok(new Date(continued.due_at).getTime() > Date.now() + 6 * 86400000);
  await assert.rejects(f.operator.manageTracking(f.actor(), f.workId, input), { code: 'version_conflict' });
  const stopped = await f.operator.manageTracking(f.actor(), f.workId, { ...input, action: 'stop', expected_version_hash: continued.version_hash });
  assert.equal(stopped.state, 'stopped');
  assert.equal((await f.db.work(f.tenant, f.workId)).revision, detail.work.revision);
  assert.equal((await f.executor.get(f.tenant, commandId)).state, 'succeeded');
  assert.equal(f.creates, 1);
  assert.equal(f.messages, 0);
});

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: 5,
  });
  t.after(() => pool.end());
  const tenant = randomUUID(),
    chat = randomUUID(),
    erp = randomUUID(),
    workId = randomUUID();
  const ref = (
    type: ExternalRef['resource_type'],
    id: string,
    connection = erp,
  ): ExternalRef => ({
    tenant_id: tenant,
    connection_id: connection,
    resource_type: type,
    external_id: id,
  });
  const db = new WorkflowStorage(pool, Buffer.alloc(32, 9), 'test');
  await pool.query(
    'INSERT INTO tenants(id,slug,display_name) VALUES($1,$2,$3)',
    [tenant, `test-${tenant}`, 'Workflow test'],
  );
  const operation: BusinessProfile['operation'] = {
    operation: 'aftersales.request.create',
    enabled: true,
    contract_version: '1.0',
    effect: 'submit_for_review',
    idempotency: 'native_key',
    idempotency_retention_seconds: 604800,
    lookup: 'by_command_key',
    callback: 'signed',
    required_scopes: ['requests:create'],
    completion: 'either',
    consistency_window_seconds: 30,
    poll_supported: true,
    conditional_write: true,
    limits: { timeout_ms: 5000, max_attempts: 1, max_concurrency: 1 },
    constraints_ref: 'fixture:review-only',
  };
  const profile: BusinessProfile = {
    version: '1',
    api_version: '1',
    operation,
    request_kind: 'damage_review',
    evidence_mode: 'internal_review_record',
    requires_evidence: false,
    allows_unknown_eligibility: false,
    policy_version: 'test-policy',
    semantics_evidence_ref: 'fixture:semantics',
  };
  for (const [id, key] of [
    [chat, 'chatwoot'],
    [erp, 'rest_bridge'],
  ])
    await pool.query(
      `INSERT INTO integration_connections(id,tenant_id,connector_key,environment,external_instance_id,external_account_id,scope_namespace,display_name,base_url,credential_ref,config,status,write_enabled,capabilities,owner_queue) VALUES($1::uuid,$2,$3,'sandbox',$1::text,'account','test','Fixture','https://fixture.example','env:TEST_SECRET',$4,'active',true,$5,'support')`,
      [
        id,
        tenant,
        key,
        JSON.stringify({ inbox_ids: ['inbox'] }),
        JSON.stringify(
          key === 'chatwoot'
            ? [
                { operation: 'conversation.message.create', enabled: true },
                { operation: 'conversation.note.create', enabled: true },
              ]
            : [operation],
        ),
      ],
    );
  await pool.query(
    'INSERT INTO business_connection_profiles(tenant_id,connection_id,config_version,profile,profile_hash,actor_id) VALUES($1,$2,1,$3,$4,$5)',
    [tenant, erp, JSON.stringify(profile), 'a'.repeat(64), 'fixture'],
  );
  for (const op of ['order.read', 'aftersales.request.create'])
    await pool.query(
      'INSERT INTO integration_route_bindings(id,tenant_id,conversation_connection_id,inbox_id,store_scope_id,operation,business_connection_id,owner_queue) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [randomUUID(), tenant, chat, 'inbox', 'store', op, erp, 'support'],
    );
  await pool.query(
    `INSERT INTO integration_identity_bindings(tenant_id,conversation_connection_id,contact_id,business_connection_id,customer_id,store_scope_id,verification_method,evidence_ref,verified_by,expires_at) VALUES($1,$2,'contact',$3,'customer','store','operator_verified','fixture:proof','fixture',now()+interval '1 day')`,
    [tenant, chat, erp],
  );
  await pool.query(
    "INSERT INTO business_conversations(tenant_id,connection_id,conversation_id,inbox_id,contact_id,owner_queue,mode,generation) VALUES($1,$2,'conversation','inbox','contact','support','assist',1)",
    [tenant, chat],
  );
  await pool.query(
    "INSERT INTO business_work_items(id,tenant_id,connection_id,conversation_id,contact_id,store_scope_id,kind,issue_key,generation,facts_ciphertext,owner_queue,next_action,due_at) VALUES($1,$2,$3,'conversation','contact','store','damage_request','damage',1,$4,'support','prepare_plan',now()+interval '1 day')",
    [
      workId,
      tenant,
      chat,
      db.seal(tenant, `work:${workId}`, {
        order_id: '900719925474099312345',
        line_id: 'line',
        quantity: 1,
        description: 'Damaged product',
        request_kind: 'damage_review',
      }),
    ],
  );
  const context: PlatformConversationContext = {
    conversation_ref: ref('conversation', 'conversation', chat),
    inbox_ref: ref('inbox', 'inbox', chat),
    contact_ref: ref('contact', 'contact', chat),
    channel: 'web',
    status: 'open',
    source_status: 'open',
    assignee_ref: null,
    team_ref: null,
    can_reply: true,
    messages: [],
    pagination: { next_cursor: null, direction: 'before', has_more: false },
    snapshot_ref: 'snapshot-1',
    observed_at: new Date().toISOString(),
    source_revision: '1',
    completeness: 'complete',
  };
  const source = (type: ExternalRef['resource_type'], id: string) => ({
    observation_id: randomUUID(),
    source_ref: ref(type, id),
    source_kind: 'live' as const,
    fetched_at: new Date().toISOString(),
    source_updated_at: null,
    source_version: '1',
  });
  let submission: BusinessSubmission | null = null,
    creates = 0,
    messages = 0,
    receiptStatus: SubmissionReceipt['status'] = 'applied',
    proposals: TaskProposal[] = [];
  const request = (): AftersalesSnapshot => ({
    ...source('aftersales_request', 'request'),
    request_ref: ref('aftersales_request', 'request'),
    order_ref: ref('order', '900719925474099312345'),
    customer_ref: ref('customer', 'customer'),
    line_id: 'line',
    quantity: 1,
    request_kind: 'damage_review',
    status: 'in_review',
    source_status: 'PENDING_REVIEW',
    external_request_key: submission?.external_request_key ?? null,
    customer_visible_number: 'R-1',
  });
  const business = {
    verifyOrderAccess: async () =>
      ok({
        status: 'authorized',
        proof_id: 'proof',
        order_ref: ref('order', '900719925474099312345'),
        customer_ref: ref('customer', 'customer'),
        expires_at: new Date(Date.now() + 60000).toISOString(),
      }),
    getOrder: async () =>
      ok({
        ...source('order', '900719925474099312345'),
        order_ref: ref('order', '900719925474099312345'),
        customer_ref: ref('customer', 'customer'),
        display_number: 'O-1',
        currency: 'USD',
        order_status: 'open',
        payment_status: 'paid',
        fulfillment_status: 'fulfilled',
        lines: [
          {
            order_line_ref: ref('order_line', 'line'),
            name: 'Product',
            sku: null,
            purchased_quantity: 2,
            fulfilled_quantity: 2,
            reserved_quantity: 0,
            available_quantity: 2,
            source_line_mapping_ref: null,
          },
        ],
      }),
    checkEligibility: async () =>
      ok({
        ...source('order', '900719925474099312345'),
        status: 'eligible',
        available_quantity: 2,
        reason_codes: [],
        missing_fields: [],
        rule_version: '1',
      }),
    getShipments: async () =>
      ok({ items: [], next_cursor: null, has_more: false }),
    findRequests: async () =>
      ok({ items: [], next_cursor: null, has_more: false }),
    validateRequest: async () =>
      ok({ valid: true, missing_fields: [], unsupported_semantics: [] }),
    createRequest: async (_ctx: unknown, input: BusinessSubmission) => {
      creates++;
      submission = input;
      return {
        command_id: input.command_id,
        attempt_id: randomUUID(),
        connection_id: erp,
        status: receiptStatus,
        resource_ref:
          receiptStatus === 'applied'
            ? ref('aftersales_request', 'request')
            : null,
        operation_ref: null,
        external_request_key: input.external_request_key,
        observed_at: new Date().toISOString(),
        provider_request_id: null,
        error: null,
      };
    },
    lookupSubmission: async () =>
      ok({
        status: 'found_unique',
        resource_ref: ref('aftersales_request', 'request'),
        operation_ref: null,
        external_request_key: submission?.external_request_key,
        evidence_ref: null,
        observed_at: new Date().toISOString(),
      }),
    getRequest: async () => ok(request()),
  } as unknown as BusinessPort;
  let executor: WorkflowExecutor;
  const conversation: Pick<
    ConversationPlatformPort,
    'loadContext' | 'sendMessage'
  > = {
    loadContext: async () => ok(context),
    sendMessage: async (ctx, cmd) =>
      executor.execute(
        ctx,
        cmd,
        cmd.visibility === 'public'
          ? 'conversation.message.create'
          : 'conversation.note.create',
        async (attempt) => {
          messages++;
          return {
            command_id: cmd.command_id,
            attempt_id: attempt,
            connection_id: chat,
            status: 'applied',
            resource_ref: ref('message', `m${messages}`, chat),
            operation_ref: null,
            external_request_key: cmd.idempotency_key,
            observed_at: new Date().toISOString(),
            provider_request_id: null,
            error: null,
          };
        },
      ),
  };
  const flow = new WorkflowService(db, {
    business: () => business,
    conversation: () => conversation as ConversationPlatformPort,
    classify: async () => proposals,
  });
  executor = new WorkflowExecutor(flow);
  const operator = new WorkflowOperatorService(flow),
    reply = new ReplyService(flow),
    instructions = new WorkflowInstructionService(operator, executor),
    worker = new BusinessWorkflowWorker(executor, (tenant, id) =>
      instructions.run(tenant, id),
    );
  const actor = (): OperatorContext => ({
    tenant_id: tenant,
    actor_id: 'operator',
    // 业务运行时只接收**权限**,不接收角色名。Admin 身份不构成业务授权,
    // 因此这里用客服 + 主管的派生权限,而不是 ['admin'](指令 §3.3、§5.3)。
    roles: resolveOperatorGrants(['operator', 'supervisor']).permissions,
    idempotency_key: randomUUID(),
    authority_expires_at: new Date(Date.now() + 3600000).toISOString(),
  });
  async function approve() {
    const plan = (await operator.propose(actor(), workId, {
      expected_revision: (await db.work(tenant, workId)).revision,
    })) as { id: string; version: number; snapshot_hash: string };
    const input = {
      expected_plan_version: plan.version,
      expected_snapshot_hash: plan.snapshot_hash,
      decision: 'approve' as const,
      reason: 'Verified damage evidence',
    };
    const result = await operator.decide(actor(), plan.id, input);
    return { plan, input, commandId: result.command_id! };
  }
  return {
    pool,
    tenant,
    chat,
    erp,
    workId,
    db,
    flow,
    operator,
    reply,
    executor,
    worker,
    instructions,
    actor,
    approve,
    context,
    business,
    ref,
    request,
    get creates() {
      return creates;
    },
    get messages() {
      return messages;
    },
    setReceipt: (v: SubmissionReceipt['status']) => {
      receiptStatus = v;
    },
    setProposals: (v: TaskProposal[]) => {
      proposals = v;
    },
    event: (value: Partial<SupportEvent> = {}): SupportEvent => ({
      conversation_ref: ref('conversation', 'conversation', chat),
      message_ref: ref('message', randomUUID(), chat),
      inbox_ref: ref('inbox', 'inbox', chat),
      contact_ref: ref('contact', 'contact', chat),
      kind: 'message.created',
      actor: 'customer',
      visibility: 'public',
      text: 'Product damaged',
      attachments: [],
      source_revision: '1',
      source_timestamp: new Date().toISOString(),
      source_status: 'open',
      delivery_ref: randomUUID(),
      origin_ref: null,
      question_ref: null,
      ...value,
    }),
  };
}

test('non-material thanks requires an entire plain acknowledgement', () => {
  assert.equal(isNonMaterialThanks({ text: '谢谢！', attachments: [] }), true);
  for (const text of [
    '谢谢，改成两件',
    'Thanks, cancel the order',
    'thank you\nrefund me',
  ])
    assert.equal(isNonMaterialThanks({ text, attachments: [] }), false);
});
test(
  'approval -> single business effect -> confirmed lookup -> durable internal/public notifications',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    const { commandId } = await f.approve();
    await f.executor.run(f.tenant, commandId);
    assert.equal(
      (await f.executor.get(f.tenant, commandId)).state,
      'confirming',
    );
    assert.equal(f.creates, 1);
    await f.executor.reconcile(f.tenant, commandId);
    assert.equal(
      (await f.executor.get(f.tenant, commandId)).state,
      'succeeded',
    );
    assert.equal(
      (
        await f.pool.query(
          "SELECT id FROM business_jobs WHERE tenant_id=$1 AND kind='notification'",
          [f.tenant],
        )
      ).rowCount,
      1,
    );
    await f.executor.notify(f.tenant, commandId);
    await f.executor.notify(f.tenant, commandId);
    const commands = (
      await f.pool.query(
        'SELECT id FROM business_commands WHERE tenant_id=$1 AND parent_command_id=$2 ORDER BY operation DESC',
        [f.tenant, commandId],
      )
    ).rows;
    assert.equal(commands.length, 2);
    for (const c of commands) await f.executor.run(f.tenant, c.id);
    assert.equal(f.messages, 2);
    assert.equal(
      (await f.db.work(f.tenant, f.workId)).resolution_code,
      'aftersales_request_submitted',
    );
    await f.executor.run(f.tenant, commandId);
    assert.equal(f.creates, 1);
  },
);
test(
  'two approval requests and workers share one authorized effect',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    const a = await f.approve();
    const again = await f.operator.decide(f.actor(), a.plan.id, a.input);
    assert.equal(again.command_id, a.commandId);
    await Promise.all([
      f.executor.run(f.tenant, a.commandId),
      f.executor.run(f.tenant, a.commandId),
    ]);
    assert.equal(f.creates, 1);
  },
);
test(
  'unknown submission is looked up after restart without a second create',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    f.setReceipt('outcome_unknown');
    const { commandId } = await f.approve();
    await f.executor.run(f.tenant, commandId);
    assert.equal(
      (await f.executor.get(f.tenant, commandId)).state,
      'outcome_unknown',
    );
    const restarted = new WorkflowExecutor(f.flow);
    await restarted.run(f.tenant, commandId);
    await restarted.reconcile(f.tenant, commandId);
    assert.equal(f.creates, 1);
    assert.equal((await restarted.get(f.tenant, commandId)).state, 'succeeded');
  },
);
test(
  'revoked operator authority blocks an approved but unsent command',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    const { commandId } = await f.approve();
    const ctx = f.actor();
    ctx.actor_id = 'admin-other';
    await f.operator.revokeAuthority(ctx, 'operator');
    await f.operator.revokeAuthority(ctx, 'operator');
    await f.executor.run(f.tenant, commandId);
    assert.equal(f.creates, 0);
    assert.equal((await f.executor.get(f.tenant, commandId)).state, 'blocked');
  },
);
test(
  'a new material event prevents sending even when classifier labels it thanks',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    const { commandId } = await f.approve();
    f.setProposals([
      {
        kind: 'damage_request',
        issue_key: 'damage',
        work_item_id: f.workId,
        intent: 'thanks',
        facts: {},
      },
    ]);
    const e = await f.flow.ingest(f.event({ text: '谢谢，请改成退款两件' }));
    await f.flow.processEvent(f.tenant, e.event_id);
    await f.executor.run(f.tenant, commandId);
    assert.equal(f.creates, 0);
  },
);
test(
  'cross-conversation concurrent claim cannot approve the same order line',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    await f.approve();
    const id = randomUUID();
    await f.pool.query(
      "INSERT INTO business_work_items(id,tenant_id,connection_id,conversation_id,contact_id,store_scope_id,kind,issue_key,generation,facts_ciphertext,owner_queue,next_action,due_at) SELECT $2,tenant_id,connection_id,conversation_id,contact_id,store_scope_id,kind,'second',generation,$3,owner_queue,next_action,due_at FROM business_work_items WHERE id=$1",
      [
        f.workId,
        id,
        f.db.seal(
          f.tenant,
          `work:${id}`,
          f.flow.facts(await f.db.work(f.tenant, f.workId)),
        ),
      ],
    );
    const plan = (await f.operator.propose(f.actor(), id, {
      expected_revision: 1,
    })) as { id: string; version: number; snapshot_hash: string };
    await assert.rejects(
      () =>
        f.operator.decide(f.actor(), plan.id, {
          expected_plan_version: plan.version,
          expected_snapshot_hash: plan.snapshot_hash,
          decision: 'approve',
          reason: 'test',
        }),
      { code: 'conflict' },
    );
    assert.equal(
      (
        await f.pool.query(
          'SELECT id FROM business_commands WHERE tenant_id=$1',
          [f.tenant],
        )
      ).rowCount,
      1,
    );
  },
);
test(
  'outgoing human event invalidates unsent authorization; open status never resumes',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    const { commandId } = await f.approve();
    await f.flow.ingest(f.event({ actor: 'operator' }));
    await f.flow.ingest(
      f.event({ actor: 'system', kind: 'conversation.status_changed' }),
    );
    await f.executor.run(f.tenant, commandId);
    assert.equal(f.creates, 0);
    assert.equal(
      (await f.flow.conversation(await f.db.work(f.tenant, f.workId))).control,
      'human_owned',
    );
  },
);
test(
  'a public informational reply does not close a damage task',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    const plan = (await f.operator.propose(f.actor(), f.workId, {
      expected_revision: 1,
      reply_text: 'We are checking your damage request.',
    })) as { id: string; version: number; snapshot_hash: string };
    const result = await f.operator.decide(f.actor(), plan.id, {
      expected_plan_version: plan.version,
      expected_snapshot_hash: plan.snapshot_hash,
      decision: 'approve',
      reason: 'test',
    });
    await f.executor.run(f.tenant, result.command_id!);
    assert.equal(f.messages, 1);
    assert.notEqual((await f.db.work(f.tenant, f.workId)).state, 'closed');
  },
);
test(
  'event ingress deduplicates deliveries and quarantines conflicting content',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    const event = f.event();
    const a = await f.flow.ingest(event);
    const b = await f.flow.ingest({ ...event, delivery_ref: 'other-channel' });
    assert.equal(a.event_id, b.event_id);
    assert.equal(b.decision, 'duplicate');
    const c = await f.flow.ingest({ ...event, text: 'different' });
    assert.equal(c.decision, 'quarantined');
    assert.equal(
      (
        await f.pool.query('SELECT id FROM business_jobs WHERE tenant_id=$1', [
          f.tenant,
        ])
      ).rowCount,
      1,
    );
  },
);
test(
  'external assignment changes are caught even before its webhook arrives',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    const a = await f.approve();
    f.context.assignee_ref = f.ref('agent', 'human', f.chat);
    await f.executor.run(f.tenant, a.commandId);
    assert.equal(f.creates, 0);
    assert.equal(
      (await f.executor.get(f.tenant, a.commandId)).state,
      'blocked',
    );
  },
);
test(
  'ask-customer waits only after message creation, then supplements only missing facts',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    const i = await f.instructions.submit(f.actor(), f.workId, {
      expected_revision: 1,
      action: 'ask_customer',
      reason: 'Need description',
      parameters: {
        text: 'Please describe the damage.',
        missing_fields: ['description'],
      },
    });
    await f.instructions.run(f.tenant, i.id);
    let q = (
      await f.pool.query(
        'SELECT * FROM business_questions WHERE tenant_id=$1',
        [f.tenant],
      )
    ).rows[0];
    assert.equal(q.state, 'pending');
    assert.equal(q.requested_at, null);
    await f.executor.run(f.tenant, q.command_id);
    q = (
      await f.pool.query(
        'SELECT * FROM business_questions WHERE tenant_id=$1',
        [f.tenant],
      )
    ).rows[0];
    assert.equal(q.state, 'waiting');
    assert.ok(q.message_ref);
    f.setProposals([
      {
        kind: 'damage_request',
        issue_key: 'damage',
        work_item_id: f.workId,
        intent: 'supplement',
        facts: { description: 'Broken glass', quantity: 2 },
      },
    ]);
    const e = await f.flow.ingest(f.event({ text: 'Broken glass' }));
    await f.flow.processEvent(f.tenant, e.event_id);
    assert.equal(f.flow.facts(await f.db.work(f.tenant, f.workId)).quantity, 1);
    await f.instructions.run(f.tenant, i.id);
    const status = (
      await f.pool.query(
        'SELECT * FROM business_instructions WHERE tenant_id=$1 AND id=$2',
        [f.tenant, i.id],
      )
    ).rows[0];
    assert.equal(status.state, 'completed');
    assert.equal(status.checkpoint, 'facts_ready');
    assert.equal(f.creates, 0);
  },
);
test(
  'read-only human instruction preserves ownership and has no automatic reply',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    await f.pool.query(
      "UPDATE business_conversations SET control='human_owned' WHERE tenant_id=$1",
      [f.tenant],
    );
    const i = await f.instructions.submit(f.actor(), f.workId, {
      expected_revision: 1,
      action: 'query_facts',
      reason: 'Check current facts',
      parameters: {},
    });
    await f.instructions.run(f.tenant, i.id);
    assert.equal(
      (await f.flow.conversation(await f.db.work(f.tenant, f.workId))).control,
      'human_owned',
    );
    assert.equal(f.messages, 0);
    assert.equal(f.creates, 0);
  },
);
test(
  'instruction rejects arbitrary tools and client approval fields',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    await assert.rejects(
      () =>
        f.instructions.submit(f.actor(), f.workId, {
          expected_revision: 1,
          action: 'query_facts',
          reason: 'Check',
          parameters: { url: 'https://erp.example/refund', approved: true },
        }),
      { code: 'invalid_schema' },
    );
  },
);
test(
  'expired sending lease recovers through reconciliation without another write',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    const a = await f.approve();
    await f.executor.run(f.tenant, a.commandId);
    await f.pool.query(
      "UPDATE business_commands SET state='sending',lease_until=now()-interval '1 minute' WHERE id=$1",
      [a.commandId],
    );
    await f.worker.maintain();
    await f.executor.run(f.tenant, a.commandId);
    assert.equal(
      (await f.executor.get(f.tenant, a.commandId)).state,
      'outcome_unknown',
    );
    await f.executor.reconcile(f.tenant, a.commandId);
    assert.equal(f.creates, 1);
    assert.equal(
      (await f.executor.get(f.tenant, a.commandId)).state,
      'succeeded',
    );
  },
);
test(
  'revoked identity and shadow mode independently prevent writes',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    const a = await f.approve();
    await f.pool.query(
      'UPDATE integration_identity_bindings SET revoked_at=now() WHERE tenant_id=$1',
      [f.tenant],
    );
    await f.executor.run(f.tenant, a.commandId);
    assert.equal(f.creates, 0);
    await f.pool.query(
      "UPDATE business_conversations SET mode='shadow' WHERE tenant_id=$1",
      [f.tenant],
    );
    await assert.rejects(
      () =>
        f.operator.propose(f.actor(), f.workId, {
          expected_revision: 0,
          reply_text: 'test',
        }),
      { code: 'invalid_schema' },
    );
    const work = await f.db.work(f.tenant, f.workId);
    await assert.rejects(
      () =>
        f.operator.propose(f.actor(), f.workId, {
          expected_revision: work.revision,
          reply_text: 'test',
        }),
      { code: 'shadow_write_disabled' },
    );
    assert.equal(f.messages, 0);
  },
);

test(
  'concrete composition loads scoped Bridge connection and rejects another tenant credential',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    let calls = 0,
      resolutions = 0;
    const runtime = createBusinessWorkflow({
      pool: f.pool,
      masterKey: Buffer.alloc(32, 9),
      keyId: 'test',
      urlPolicy: { allowlist: ['fixture.example'], requireHttps: true },
      resolveSecret: () => {
        resolutions++;
        return 'secret';
      },
      classify: async () => [],
      fetcher: async () => {
        calls++;
        return Response.json({
          status: 'authorized',
          proof_id: 'proof',
          customer_id: 'customer',
          order_id: 'order',
          expires_at: new Date(Date.now() + 60000).toISOString(),
        });
      },
    });
    const ctx = f.flow.callContext(
      await f.db.work(f.tenant, f.workId),
      await f.flow.connection(f.tenant, f.erp),
    );
    const input = {
      identity_binding_id: 'binding',
      customer_id: 'customer',
      order_locator: 'order',
    };
    const denied = await runtime.bridge.verifyOrderAccess(ctx, input);
    assert.equal(denied.ok, false);
    assert.equal(resolutions, 0);
    assert.equal(calls, 0);
    const reference = `env:AGENTOPS_CONNECTOR_${f.tenant.replaceAll('-', '').toUpperCase()}_ERP`;
    await f.pool.query(
      'UPDATE integration_connections SET credential_ref=$3 WHERE tenant_id=$1 AND id=$2',
      [f.tenant, f.erp, reference],
    );
    const success = await runtime.bridge.verifyOrderAccess(ctx, input);
    assert.equal(success.ok, true);
    assert.equal(calls, 1);
    const other = await runtime.bridge.verifyOrderAccess(
      { ...ctx, tenant_id: randomUUID() },
      input,
    );
    assert.equal(other.ok, false);
    assert.equal(calls, 1);
  },
);

test(
  'Shopify durable provider dispatch claim fences concurrent workers and rejects edited input',
  { skip: !integration },
  async (t) => {
    const f = await fixture(t);
    const approved = await f.approve();
    const runtime = createBusinessWorkflow({
      pool: f.pool,
      masterKey: Buffer.alloc(32, 9),
      keyId: 'test',
      urlPolicy: { allowlist: ['fixture.example'], requireHttps: true },
      resolveSecret: () => 'fixture',
      classify: async () => [],
    });
    await f.pool.query(
      "UPDATE business_commands SET state='prechecking',lease_token=$2,lease_until=now()+interval '1 minute',fence=fence+1 WHERE id=$1",
      [approved.commandId, randomUUID()],
    );
    const command = await f.executor.get(f.tenant, approved.commandId),
      payload = f.executor.payload(command);
    const attempt = await f.executor.beginSend(command, payload);
    assert.ok(attempt);
    const ctx = {
      ...f.flow.callContext(
        await f.db.work(f.tenant, f.workId),
        await f.flow.connection(f.tenant, f.erp),
      ),
      request_id: attempt,
    };
    const input: BusinessSubmission = {
      ...payload.snapshot.draft!,
      schema_version: '1.0',
      command_id: command.id,
      external_request_key: command.logical_key,
    };
    await assert.rejects(
      () =>
        runtime.shopify.options.claimDispatch(ctx, {
          ...input,
          description: 'Changed after approval',
        }),
      { code: 'dispatch_not_authorized' },
    );
    const claims = await Promise.all([
      runtime.shopify.options.claimDispatch(ctx, input),
      runtime.shopify.options.claimDispatch(ctx, input),
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal(
      (
        await f.pool.query(
          'SELECT command_id FROM business_provider_dispatches WHERE tenant_id=$1',
          [f.tenant],
        )
      ).rowCount,
      1,
    );
    const restarted = createBusinessWorkflow({
      pool: f.pool,
      masterKey: Buffer.alloc(32, 9),
      keyId: 'test',
      urlPolicy: { allowlist: ['fixture.example'], requireHttps: true },
      resolveSecret: () => 'fixture',
      classify: async () => [],
    });
    assert.equal(
      await restarted.shopify.options.claimDispatch(ctx, input),
      false,
    );
    await assert.rejects(
      () =>
        f.pool.query(
          'DELETE FROM business_provider_dispatches WHERE tenant_id=$1',
          [f.tenant],
        ),
      { code: '23514' },
    );
    assert.equal(f.creates, 0);
  },
);

test('mode changes require configuration authority and invalidate old grants without restoring bot ownership', {skip:!integration}, async t=>{
  const f=await fixture(t),approved=await f.approve();
  const work=await f.db.work(f.tenant,f.workId),conv=await f.flow.conversation(work);
  const input={expected_revision:work.revision,expected_conversation_revision:conv.revision,mode:'shadow' as const,reason:'Observe only'};
  await assert.rejects(f.operator.setMode({...f.actor(),roles:['conversation.control']},f.workId,input),/forbidden/);
  await assert.rejects(f.operator.setMode(f.actor(),f.workId,{...input,expected_conversation_revision:'0'}),/version_conflict/);
  const ctx=f.actor();await f.operator.setMode(ctx,f.workId,input);await f.operator.setMode(ctx,f.workId,input);
  await f.executor.run(f.tenant,approved.commandId);assert.equal(f.creates,0);
  const current=await f.db.work(f.tenant,f.workId);
  await f.operator.control(f.actor(),f.workId,{expected_revision:current.revision,action:'take_over',reason:'Operator takes responsibility'});
  const owned=await f.flow.conversation(current),latest=await f.db.work(f.tenant,f.workId);
  await f.operator.setMode(f.actor(),f.workId,{...input,expected_revision:latest.revision,expected_conversation_revision:owned.revision,mode:'assist'});
  assert.equal((await f.flow.conversation(current)).control,'human_owned');
});
