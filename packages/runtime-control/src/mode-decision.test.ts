import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  AgentPipelineRun,
  ConversationOccupancy,
  PlatformCapabilities,
  RuntimeMode,
  RuntimeModeConfig,
} from '@opensupport/shared';
import {
  RuntimeModeDecisionError,
  decideRuntimeMode,
  deriveModeCeiling,
} from './index.js';

const tenantId = '018f7f4a-7c1d-7b22-8d41-1234567890aa';
const traceId = '018f7f4a-7c1d-7b22-8d41-1234567890ab';

test('maps Shadow, Assist, and allowed Auto to distinct actions', () => {
  assert.equal(decide('shadow').action, 'private_note');
  assert.equal(decide('assist').action, 'create_approval');
  const auto = decide('auto');
  assert.equal(auto.action, 'public_reply');
  assert.equal(auto.effective_mode, 'auto');
});

test('blocks risk P0 and missing proposals from Auto', () => {
  const risky = pipeline();
  risky.risk = { ...risky.risk, blocking: true, highest_severity: 'P0' };
  assert.equal(decide('auto', risky).action, 'handoff');

  const missing = pipeline();
  missing.response = { ...missing.response, text: null, grounded: false };
  const result = decide('auto', missing);
  assert.equal(result.action, 'handoff');
  assert.ok(result.reason_codes.includes('proposal_unavailable'));
});

test('honors a non-blocking risk handoff recommendation before delivery', () => {
  const value = pipeline();
  value.risk = {
    ...value.risk,
    highest_severity: 'P1',
    recommendation: 'handoff',
  };

  const result = decide('auto', value);

  assert.equal(result.effective_mode, 'shadow');
  assert.equal(result.action, 'handoff');
  assert.deepEqual(result.reason_codes, ['risk_handoff_required']);
});

test('downgrades unsupported grounded Auto work to Assist', () => {
  const unsupported = pipeline();
  unsupported.route = { ...unsupported.route, intent: 'refund_request' };
  const result = decide('auto', unsupported);
  assert.equal(result.effective_mode, 'assist');
  assert.equal(result.action, 'create_approval');
  assert.ok(result.reason_codes.includes('intent_not_auto_allowed'));
});

test('records cost and latency downgrade reasons', () => {
  const expensive = pipeline();
  expensive.trace_append = {
    ...expensive.trace_append,
    estimated_cost: 0.5,
    latency_ms: 9000,
  };
  const result = decide('auto', expensive);
  assert.deepEqual(result.reason_codes, [
    'ticket_budget_exceeded',
    'latency_exceeded',
  ]);
  assert.equal(result.effective_mode, 'assist');
});

test('daily budget forces Shadow', () => {
  const result = decide('auto', pipeline(), true);
  assert.equal(result.effective_mode, 'shadow');
  assert.equal(result.action, 'private_note');
  assert.deepEqual(result.reason_codes, ['daily_budget_exceeded']);
});

test('clamps modes above the platform capability ceiling', () => {
  const webhookOnly: PlatformCapabilities = {
    can_message: false,
    can_private_note: false,
    can_assign: false,
    can_set_status: false,
    can_fetch_conversation: false,
  };
  for (const requested of ['auto', 'assist'] as const) {
    const result = decide(requested, pipeline(), false, webhookOnly);
    assert.equal(result.effective_mode, 'shadow');
    assert.equal(result.action, 'private_note');
    assert.equal(result.requested_mode, requested);
    assert.ok(result.reason_codes.includes('platform_capability_ceiling'));
  }
  const shadow = decide('shadow', pipeline(), false, webhookOnly);
  assert.equal(shadow.effective_mode, 'shadow');
  assert.ok(!shadow.reason_codes.includes('platform_capability_ceiling'));
});

test('full platform capabilities do not constrain modes', () => {
  const full: PlatformCapabilities = {
    can_message: true,
    can_private_note: true,
    can_assign: true,
    can_set_status: true,
    can_fetch_conversation: true,
  };
  const auto = decide('auto', pipeline(), false, full);
  assert.equal(auto.effective_mode, 'auto');
  assert.equal(auto.action, 'public_reply');
  assert.ok(!auto.reason_codes.includes('platform_capability_ceiling'));
});

test('deriveModeCeiling maps capability declarations', () => {
  assert.equal(deriveModeCeiling(undefined), 'auto');
  const webhookOnly: PlatformCapabilities = {
    can_message: false,
    can_private_note: true,
    can_assign: false,
    can_set_status: false,
    can_fetch_conversation: false,
  };
  assert.equal(deriveModeCeiling(webhookOnly), 'shadow');
});

test('keeps ungrounded Assist and Auto proposals out of approval and public reply', () => {
  const ungrounded = pipeline();
  ungrounded.response = {
    ...ungrounded.response,
    evidence_refs: [],
    grounded: false,
  };
  for (const requested of ['assist', 'auto'] as const) {
    const result = decide(requested, ungrounded);
    assert.equal(result.effective_mode, 'shadow');
    assert.equal(result.action, 'private_note');
    assert.ok(result.reason_codes.includes('grounding_missing'));
  }
});

test('rejects cross-tenant config', () => {
  assert.throws(
    () =>
      decideRuntimeMode({
        requested_mode: 'auto',
        pipeline: pipeline(),
        config: { ...config(), tenant_id: traceId },
        daily_budget_exceeded: false,
      }),
    (error: unknown) =>
      error instanceof RuntimeModeDecisionError &&
      error.code === 'scope_mismatch',
  );
});

test('rejects invalid runtime policy values received outside TypeScript', () => {
  assert.throws(
    () =>
      decideRuntimeMode({
        requested_mode: 'auto',
        pipeline: pipeline(),
        config: {
          ...config(),
          allowed_auto_intents: ['not-an-intent' as never],
        },
        daily_budget_exceeded: false,
      }),
    (error: unknown) =>
      error instanceof RuntimeModeDecisionError &&
      error.code === 'invalid_input',
  );
});

test('conversation occupancy can only make communication more conservative', () => {
  // L2 人工接管:即使配置允许 auto,也必须降级为 handoff。
  const owned = decideWithOccupancy('auto', 'human_owned');
  assert.equal(owned.effective_mode, 'shadow');
  assert.equal(owned.action, 'handoff');
  assert.equal(owned.blocking, true);
  assert.ok(owned.reason_codes.includes('conversation_human_owned'));
  assert.equal(owned.communication_tier, null);

  // L1 待人工回复:暂停自动对客发送,转为内部备注等待客服编辑草稿。
  const pending = decideWithOccupancy('auto', 'reply_pending');
  assert.equal(pending.effective_mode, 'assist');
  assert.equal(pending.action, 'private_note');
  assert.ok(pending.reason_codes.includes('conversation_reply_pending'));
  assert.equal(pending.communication_tier, 'L1');

  // 无占用时行为不变。
  const none = decideWithOccupancy('auto', 'none');
  assert.equal(none.action, 'public_reply');
  assert.equal(none.communication_tier, 'L0');
});

test('reports the communication tier for every effective mode', () => {
  assert.equal(decide('auto').communication_tier, 'L0');
  assert.equal(decide('assist').communication_tier, 'L1');
  // shadow 只发内部备注,不对客发送,不属于任何对客沟通层级。
  assert.equal(decide('shadow').communication_tier, null);
});

function decideWithOccupancy(
  requestedMode: RuntimeMode,
  occupancy: ConversationOccupancy,
) {
  return decideRuntimeMode(
    {
      requested_mode: requestedMode,
      pipeline: pipeline(),
      config: config(),
      daily_budget_exceeded: false,
      conversation_occupancy: occupancy,
    },
    '2026-06-19T00:00:00.000Z',
  );
}

function decide(
  requestedMode: RuntimeMode,
  value = pipeline(),
  dailyBudgetExceeded = false,
  capabilities?: PlatformCapabilities,
) {
  return decideRuntimeMode(
    {
      requested_mode: requestedMode,
      pipeline: value,
      config: config(),
      daily_budget_exceeded: dailyBudgetExceeded,
      ...(capabilities === undefined
        ? {}
        : { platform_capabilities: capabilities }),
    },
    '2026-06-19T00:00:00.000Z',
  );
}

function config(): RuntimeModeConfig {
  return {
    id: '018f7f4a-7c1d-7b22-8d41-1234567890ac',
    tenant_id: tenantId,
    version: 1,
    allowed_auto_intents: [
      'order_status',
      'logistics_query',
      'return_policy',
      'unknown',
    ],
    max_auto_risk_severity: 'P3',
    max_auto_latency_ms: 5000,
    max_auto_cost_per_ticket: 0.1,
    auto_downgrade_mode: 'assist',
    is_active: true,
    config_hash: 'a'.repeat(64),
  };
}

function pipeline(): AgentPipelineRun {
  return {
    route: {
      intent: 'return_policy',
      candidate_intents: ['return_policy'],
      confidence: 0.95,
      route: 'policy',
      entities: { order_ids: [] },
      required_capabilities: ['rag', 'risk_guardrail', 'response_agent'],
      sensitive_signals: [],
      triage_required: false,
      reason_codes: ['matched_return_policy'],
    },
    triage: null,
    evidence: null,
    tool_requests: [],
    tool_results: [],
    risk: {
      tenant_id: tenantId,
      trace_id: traceId,
      risk_rule_version_id: 'risk-v1',
      decisions: [],
      blocking: false,
      highest_severity: 'P3',
      recommendation: 'allow',
    },
    response: {
      action: 'reply',
      text: 'Returns are accepted within 30 days.',
      evidence_refs: ['evidence:return'],
      tool_result_refs: [],
      model_name: 'fast-model',
      fallback_used: false,
      grounded: true,
      blocking_reason: null,
      delivery_performed: false,
      approval_created: false,
    },
    trace_append: {
      trace_id: traceId,
      tenant_id: tenantId,
      intent: 'return_policy',
      route: 'policy',
      route_confidence: 0.95,
      evidence_ids: ['evidence:return'],
      evidence_score_max: 0.9,
      tool_call_ids: [],
      tool_result_ids: [],
      gate_decision_ids: [],
      model_name: 'fast-model',
      fallback_used: false,
      latency_ms: 1000,
      input_tokens: 100,
      output_tokens: 40,
      estimated_cost: 0.01,
      final_recommendation: 'allow',
      final_action: 'reply',
      failure_reason: null,
    },
    steps: {
      route: step(null),
      triage: step(null),
      rag: step(null),
      tools: step([]),
      risk: step(null),
      response: step(null),
    },
  };
}

function step<T>(data: T) {
  return {
    status: 'succeeded' as const,
    data,
    reason_code: null,
    started_at: '2026-06-19T00:00:00.000Z',
    completed_at: '2026-06-19T00:00:00.001Z',
  };
}
