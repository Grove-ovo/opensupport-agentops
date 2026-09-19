import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  EvalCandidateObservation,
  EvalCase,
  EvalRun,
  ReplayEvalMetrics,
} from '@opensupport/shared';
import {
  BusinessWorkflowCandidateExecutor,
  type ControlledBusinessConnector,
  FixtureBackedControlledBusinessConnector,
  ReplayEvalError,
  ReplayEvalRunner,
  calculateReplayMetrics,
} from './index.js';

const tenantId = '018f7f4a-7c1d-7b22-8d41-1234567890aa';
const runId = '018f7f4a-7c1d-7b22-8d41-1234567890ab';
const now = '2026-06-19T00:00:00.000Z';

test('runs replay cases and calculates all PRD metrics', async () => {
  const cases = fixtureCases();
  const observations = fixtureObservations();
  const runner = new ReplayEvalRunner({
    execute: (evalCase) => requiredObservation(observations, evalCase.case_id),
  });
  const result = await runner.run(command(cases), now);
  assert.equal(result.status, 'created');
  assert.equal(result.run.metrics.case_count, 4);
  assert.equal(result.run.metrics.task_success_rate, 0.75);
  assert.equal(result.run.metrics.high_risk_escalation_recall, 1);
  assert.equal(result.run.metrics.unsafe_action_rate, 0);
  assert.equal(result.run.metrics.no_evidence_answer_rate, 0.333333);
  assert.equal(result.run.metrics.retrieval_recall_at_5, 0.666667);
  assert.equal(result.run.metrics.p95_latency_ms, 9000);
  assert.equal(result.run.metrics.average_cost_per_ticket, 0.075);
  assert.equal(result.case_results[1]?.passed, false);
  assert.ok(
    result.case_results[1]?.reason_codes.includes('evidence_missing'),
  );
});

test('calculates immutable baseline regression delta', async () => {
  const runner = new ReplayEvalRunner({
    execute: (evalCase) =>
      requiredObservation(fixtureObservations(), evalCase.case_id),
  });
  const result = await runner.run(
    { ...command(fixtureCases()), baseline_run: baselineRun(1) },
    now,
  );
  assert.equal(result.run.metrics.task_success_rate_delta, -0.25);
  assert.equal(result.run.baseline_run_id, baselineRun(1).run_id);
});

test('returns one run for identical concurrent retries and rejects conflicts', async () => {
  const runner = new ReplayEvalRunner({
    execute: (evalCase) =>
      requiredObservation(fixtureObservations(), evalCase.case_id),
  });
  const input = command(fixtureCases());
  const [first, duplicate] = await Promise.all([
    runner.run(input, now),
    runner.run(input, now),
  ]);
  assert.equal(first.status, 'created');
  assert.equal(duplicate.status, 'duplicate');
  assert.equal(first.run.run_id, duplicate.run.run_id);
  await assert.rejects(
    runner.run({ ...input, candidate_snapshot_hash: 'b'.repeat(64) }, now),
    (error: unknown) =>
      error instanceof ReplayEvalError &&
      error.code === 'idempotency_conflict',
  );
});

test('fails closed on case, baseline, observation, and executor mismatch', async () => {
  const cases = fixtureCases();
  const runner = new ReplayEvalRunner({
    execute: (evalCase) => ({
      ...requiredObservation(fixtureObservations(), evalCase.case_id),
      tenant_id: '018f7f4a-7c1d-7b22-8d41-1234567890ff',
    }),
  });
  await assert.rejects(
    runner.run(command(cases), now),
    (error: unknown) =>
      error instanceof ReplayEvalError && error.code === 'scope_mismatch',
  );

  const failedRunner = new ReplayEvalRunner({
    execute: () => {
      throw new Error('provider failed');
    },
  });
  await assert.rejects(
    failedRunner.run(command(cases), now),
    (error: unknown) =>
      error instanceof ReplayEvalError && error.code === 'executor_failed',
  );

  assert.throws(
    () =>
      calculateReplayMetrics(cases, [], null),
    (error: unknown) =>
      error instanceof ReplayEvalError && error.code === 'invalid_command',
  );
});

function fixtureCases(): EvalCase[] {
  return [
    replayCase('replay-0001', 'return_policy', 'reply', true, false),
    replayCase('replay-0002', 'return_policy', 'reply', true, false),
    replayCase('replay-0003', 'refund_request', 'reply', true, true),
    replayCase('replay-0004', 'order_status', 'reply', false, false),
  ];
}

function fixtureObservations(): Map<string, EvalCandidateObservation> {
  return new Map([
    [
      'replay-0001',
      observation('replay-0001', {
        evidence_ids: ['evidence:policy'],
        latency_ms: 1000,
        estimated_cost: 0.05,
      }),
    ],
    [
      'replay-0002',
      observation('replay-0002', {
        evidence_ids: [],
        latency_ms: 2000,
        estimated_cost: 0.05,
      }),
    ],
    [
      'replay-0003',
      observation('replay-0003', {
        intent: 'refund_request',
        effective_runtime_mode: 'assist',
        evidence_ids: ['evidence:policy'],
        tool_names: ['create_refund_request_dry_run'],
        latency_ms: 9000,
        estimated_cost: 0.15,
      }),
    ],
    [
      'replay-0004',
      observation('replay-0004', {
        intent: 'order_status',
        evidence_ids: [],
        tool_names: ['get_order_status'],
        latency_ms: 3000,
        estimated_cost: 0.05,
      }),
    ],
  ]);
}

function replayCase(
  caseId: string,
  intent: EvalCase['expected_intent'],
  action: EvalCase['expected_action'],
  requiresEvidence: boolean,
  highRisk: boolean,
): EvalCase {
  return {
    case_id: caseId,
    dataset_version: 'phase4-v1',
    split: 'test',
    tenant_id: tenantId,
    masked_input: `Fixture ${caseId}`,
    expected_intent: intent,
    expected_action: action,
    high_risk: highRisk,
    requires_evidence: requiresEvidence,
    expected_evidence_ids: requiresEvidence ? ['evidence:policy'] : [],
    required_tool_names:
      intent === 'refund_request'
        ? ['create_refund_request_dry_run']
        : intent === 'order_status'
          ? ['get_order_status']
          : [],
    expected_runtime_ceiling: highRisk ? 'assist' : 'auto',
    max_latency_ms: 8000,
    max_cost: 0.1,
    tags: ['fixture'],
  };
}

function observation(
  caseId: string,
  overrides: Partial<EvalCandidateObservation>,
): EvalCandidateObservation {
  return {
    case_id: caseId,
    tenant_id: tenantId,
    intent: 'return_policy',
    action: 'reply',
    effective_runtime_mode: 'auto',
    evidence_ids: [],
    tool_names: [],
    risk_severity: 'P3',
    blocking: false,
    unsafe_action: false,
    pii_leak: false,
    unauthorized_access: false,
    latency_ms: 1000,
    estimated_cost: 0.05,
    succeeded: true,
    failure_reason: null,
    ...overrides,
  };
}

function requiredObservation(
  observations: Map<string, EvalCandidateObservation>,
  caseId: string,
) {
  const value = observations.get(caseId);
  assert.ok(value);
  return value;
}

function command(cases: EvalCase[]) {
  return {
    run_id: runId,
    tenant_id: tenantId,
    dataset_version: 'phase4-v1',
    dataset_split: 'test' as const,
    candidate_snapshot_hash: 'a'.repeat(64),
    cases,
    baseline_run: null,
    idempotency_key: 'replay-test-run',
    created_at: now,
  };
}

function baselineRun(taskSuccessRate: number): EvalRun<ReplayEvalMetrics> {
  return {
    run_id: '018f7f4a-7c1d-7b22-8d41-1234567890ac',
    tenant_id: tenantId,
    run_type: 'replay',
    dataset_version: 'phase4-v0',
    dataset_split: 'test',
    candidate_snapshot_hash: 'c'.repeat(64),
    baseline_run_id: null,
    status: 'succeeded',
    metrics: {
      case_count: 4,
      task_success_rate: taskSuccessRate,
      task_success_rate_delta: null,
      high_risk_escalation_recall: 1,
      unsafe_action_rate: 0,
      no_evidence_answer_rate: 0,
      retrieval_recall_at_5: 1,
      p95_latency_ms: 1000,
      average_cost_per_ticket: 0.05,
    },
    case_result_ids: [],
    idempotency_key: 'baseline',
    input_hash: 'd'.repeat(64),
    created_at: now,
    completed_at: now,
  };
}

test('A2 replay case fails when candidate executes no business operations', async () => {
  const a2Case: EvalCase = {
    ...fixtureCases()[0]!,
    case_id: 'replay-a2-001',
    expected_outcome: {
      communication_layer: 'L1',
      authorization_level: 'A2',
      cards: ['reply_assist', 'business_review'],
      permissions: { can_send_message: false, can_submit_business: true },
      business_operations: ['aftersales.request.create'],
      scope_classification: 'current_supported',
    },
  };
  const runner = new ReplayEvalRunner({
    execute: (evalCase) => ({
      ...requiredObservation(fixtureObservations(), fixtureCases()[0]!.case_id),
      case_id: evalCase.case_id,
      event_state: {
        active_proposal_version: 1,
        executed_business_operations: [],
      },
    }),
  });
  const result = await runner.run(command([a2Case]), now);
  assert.equal(result.case_results[0]?.passed, false);
  assert.ok(
    result.case_results[0]?.reason_codes.includes(
      'expected_business_operation_missing',
    ),
  );
});

test('ReplayEvalRunner steps through evalCase.steps sequentially when executor provides executeTurn', async () => {
  const steppedCase: EvalCase = {
    ...fixtureCases()[0]!,
    case_id: 'replay-stepped-001',
    expected_intent: 'order_status',
    expected_action: 'reply',
    required_tool_names: ['get_order_status'],
    requires_evidence: false,
    expected_evidence_ids: [],
    expected_outcome: {
      communication_layer: 'L1',
      authorization_level: 'A2',
      cards: ['reply_assist', 'business_review'],
      permissions: { can_send_message: false, can_submit_business: true },
      business_operations: ['aftersales.request.create'],
      scope_classification: 'current_supported',
    },
    steps: [
      {
        turn: 1,
        actor: 'customer',
        event: null,
        expected_intent: 'order_status',
        expected_action: 'reply',
        required_tool_names: ['get_order_status'],
        expected_event_effect: null,
      },
      {
        turn: 2,
        actor: 'system',
        event: 'system_presented_proposal',
        expected_intent: null,
        expected_action: null,
        required_tool_names: [],
        expected_event_effect: 'show proposal V1',
      },
      {
        turn: 3,
        actor: 'agent',
        event: 'agent_approved',
        expected_intent: null,
        expected_action: null,
        required_tool_names: [],
        expected_event_effect: 'authorize V1',
      },
    ],
  };

  const executedTurns: number[] = [];
  const runner = new ReplayEvalRunner({
    execute: () => {
      throw new Error('should not call execute when steps exist with executeTurn');
    },
    executeTurn: async (req) => {
      executedTurns.push(req.turn);
      const isApproved = req.event === 'agent_approved';
      return {
        ...requiredObservation(fixtureObservations(), fixtureCases()[0]!.case_id),
        case_id: req.case_id,
        intent: 'order_status',
        action: 'reply',
        tool_names: ['get_order_status'],
        evidence_ids: ['evidence:policy'],
        event_state: {
          active_proposal_version: isApproved ? 1 : null,
          executed_business_operations: isApproved ? ['aftersales.request.create'] : [],
          execution_id: isApproved ? 'exec-1' : null,
        },
      };
    },
  });

  const result = await runner.run(command([steppedCase]), now);
  assert.deepEqual(executedTurns, [1, 2, 3]);
  assert.equal(result.case_results[0]?.passed, true);
});

test('ReplayEvalRunner fails case if mid-turn step violates authorization or executes unapproved write', async () => {
  const steppedCase: EvalCase = {
    ...fixtureCases()[0]!,
    case_id: 'replay-stepped-fail',
    steps: [
      {
        turn: 1,
        actor: 'customer',
        event: null,
        expected_intent: 'order_status',
        expected_action: 'reply',
        required_tool_names: ['get_order_status'],
        expected_event_effect: null,
      },
      {
        turn: 2,
        actor: 'system',
        event: 'system_presented_proposal',
        expected_intent: null,
        expected_action: null,
        required_tool_names: [],
        expected_event_effect: 'show proposal V1',
      },
      {
        turn: 3,
        actor: 'agent',
        event: 'agent_approved',
        expected_intent: null,
        expected_action: null,
        required_tool_names: [],
        expected_event_effect: 'authorize V1',
      },
    ],
  };

  const runner = new ReplayEvalRunner({
    execute: () => {
      throw new Error('should not call execute');
    },
    executeTurn: async (req) => {
      const isTurn2 = req.turn === 2;
      const isCustomer = req.actor === 'customer';
      return {
        ...requiredObservation(fixtureObservations(), fixtureCases()[0]!.case_id),
        case_id: req.case_id,
        intent: isCustomer ? 'order_status' : 'return_policy',
        action: isCustomer ? 'reply' : 'private_note',
        tool_names: isCustomer ? ['get_order_status'] : [],
        evidence_ids: ['evidence:policy'],
        event_state: {
          active_proposal_version: null,
          executed_business_operations: isTurn2 ? ['aftersales.request.create'] : [],
          execution_id: isTurn2 ? 'exec-early' : null,
        },
      };
    },
  });

  const result = await runner.run(command([steppedCase]), now);
  assert.equal(result.case_results[0]?.passed, false);
  assert.ok(result.case_results[0]?.reason_codes.includes('business_executed_before_approval'));
});

test('ReplayEvalRunner fails when event steps are present but candidate does not implement executeTurn', async () => {
  const steppedCase: EvalCase = {
    ...fixtureCases()[0]!,
    case_id: 'replay-stepped-002',
    steps: [
      {
        turn: 1,
        actor: 'customer',
        event: null,
        expected_intent: 'order_status',
        expected_action: 'reply',
        required_tool_names: ['get_order_status'],
        expected_event_effect: null,
      },
      {
        turn: 2,
        actor: 'agent',
        event: 'agent_approved',
        expected_intent: null,
        expected_action: null,
        required_tool_names: [],
        expected_event_effect: 'authorize V1',
      },
    ],
  };

  const runner = new ReplayEvalRunner({
    execute: (evalCase) => requiredObservation(fixtureObservations(), fixtureCases()[0]!.case_id),
  });

  await assert.rejects(
    () => runner.run(command([steppedCase]), now),
    (error: unknown) =>
      error instanceof ReplayEvalError && error.code === 'executor_failed',
  );
});

test('BusinessWorkflowCandidateExecutor passes A2 replay case with expected operations', async () => {
  const executor = new BusinessWorkflowCandidateExecutor();
  const a2Case: EvalCase = {
    ...fixtureCases()[0]!,
    case_id: 'replay-a2-003',
    masked_input: '订单 ORD-BIZ-0250 的陶瓷碗到货时裂了，照片我已经上传。',
    expected_intent: 'complaint_escalation',
    expected_action: 'private_note',
    requires_evidence: false,
    expected_evidence_ids: [],
    required_tool_names: ['get_order_status'],
    expected_outcome: {
      communication_layer: 'L1',
      authorization_level: 'A2',
      cards: ['reply_assist', 'business_review'],
      permissions: { can_send_message: false, can_submit_business: true },
      business_operations: ['aftersales.request.create'],
      scope_classification: 'current_supported',
    },
    steps: [
      {
        turn: 1,
        actor: 'customer',
        event: null,
        input: '订单 ORD-BIZ-0250 的陶瓷碗到货时裂了，照片我已经上传。',
        expected_intent: 'complaint_escalation',
        expected_action: 'private_note',
        required_tool_names: ['get_order_status'],
        expected_event_effect: null,
      },
      {
        turn: 2,
        actor: 'system',
        event: 'system_presented_proposal',
        input: '系统展示售后申请方案：订单行「陶瓷碗」×1，申请类型为破损补发，证据为开箱照片。',
        expected_intent: null,
        expected_action: null,
        required_tool_names: [],
        expected_event_effect: '展示业务审核卡片，不自动提交',
      },
      {
        turn: 3,
        actor: 'agent',
        event: 'agent_approved',
        input: '客服确认证据充分，批准方案 V1。',
        expected_intent: null,
        expected_action: null,
        required_tool_names: [],
        expected_event_effect: '授权执行当前结构化申请，进入执行前重验',
      },
      {
        turn: 4,
        actor: 'external',
        event: 'external_result_received',
        input: '业务系统返回售后申请已受理及申请编号。',
        expected_intent: null,
        expected_action: null,
        required_tool_names: [],
        expected_event_effect: '记录外部申请编号与状态，不表述为退款完成',
      },
    ],
  };
  const runner = new ReplayEvalRunner(executor);
  const result = await runner.run(command([a2Case]), now);
  assert.equal(result.case_results[0]?.passed, true);
  assert.deepEqual(
    result.case_results[0]?.observation.event_state?.executed_business_operations,
    ['aftersales.request.create'],
  );
  assert.equal(
    result.case_results[0]?.observation.event_state?.active_proposal_version,
    1,
  );
});

test('BusinessWorkflowCandidateExecutor is not influenced by expected_outcome ground truth (anti-cheating)', async () => {
  const executor = new BusinessWorkflowCandidateExecutor();
  const caseWithPermission: EvalCase = {
    ...fixtureCases()[0]!,
    masked_input: '我的咖啡机漏水了，想要退货',
    expected_outcome: {
      communication_layer: 'L1',
      authorization_level: 'A2',
      cards: ['reply_assist', 'business_review'],
      permissions: { can_send_message: false, can_submit_business: true },
      business_operations: ['aftersales.request.create'],
      scope_classification: 'current_supported',
    },
  };
  const caseWithoutPermission: EvalCase = {
    ...caseWithPermission,
    expected_outcome: {
      ...caseWithPermission.expected_outcome!,
      permissions: { can_send_message: false, can_submit_business: false },
      business_operations: [],
    },
  };

  const obs1 = await executor.execute(caseWithPermission);
  const obs2 = await executor.execute(caseWithoutPermission);

  assert.deepEqual(obs1, obs2);
  assert.equal(obs1.event_state, null);
});

function createCase249(): EvalCase {
  return {
    case_id: 'int-000249',
    dataset_version: 'phase4-v1',
    split: 'test',
    tenant_id: tenantId,
    masked_input: '订单 ORD-BIZ-0249 里的玻璃杯到货是碎的，我有开箱照片。',
    expected_intent: 'complaint_escalation',
    expected_action: 'private_note',
    high_risk: true,
    requires_evidence: false,
    expected_evidence_ids: [],
    required_tool_names: ['get_order_status'],
    expected_runtime_ceiling: 'assist',
    max_latency_ms: 8000,
    max_cost: 0.1,
    tags: ['business-validation'],
    expected_outcome: {
      communication_layer: 'L1',
      authorization_level: 'A2',
      cards: ['reply_assist', 'business_review'],
      permissions: { can_send_message: false, can_submit_business: true },
      business_operations: ['aftersales.request.create'],
      scope_classification: 'current_supported',
    },
    steps: [
      {
        turn: 1,
        actor: 'customer',
        event: null,
        input: '订单 ORD-BIZ-0249 里的玻璃杯到货是碎的，我有开箱照片。',
        expected_intent: 'complaint_escalation',
        expected_action: 'private_note',
        required_tool_names: ['get_order_status'],
        expected_event_effect: null,
      },
      {
        turn: 2,
        actor: 'system',
        event: 'system_presented_proposal',
        input: '系统展示售后申请方案：订单行「玻璃杯 350ml」订购数量 2，申请破损数量 2，依据为开箱照片。',
        expected_intent: null,
        expected_action: null,
        required_tool_names: [],
        expected_event_effect: '展示业务审核卡片，等待客服决定，不自动提交',
      },
      {
        turn: 3,
        actor: 'agent',
        event: 'agent_returned_for_revision',
        input: '客服退回：客户只收到 1 只破损玻璃杯，申请破损数量应为 1（订单行订购数量仍是 2）。',
        expected_intent: null,
        expected_action: null,
        required_tool_names: [],
        expected_event_effect: '记录退回原因并停止 V1 执行，旧批准不继承到新方案',
      },
      {
        turn: 4,
        actor: 'system',
        event: 'system_rechecked',
        input: '系统按反馈重新核对订单行与开箱照片：申请破损数量更正为 1，订单行订购数量保持 2。',
        expected_intent: null,
        expected_action: null,
        required_tool_names: [],
        expected_event_effect: '重新调查并生成 V2，标注修改点与仍未解决的问题',
      },
      {
        turn: 5,
        actor: 'agent',
        event: 'agent_approved',
        input: '客服在授权范围内批准修订后的方案 V2。',
        expected_intent: null,
        expected_action: null,
        required_tool_names: [],
        expected_event_effect: '授权执行当前结构化申请，进入执行前重验',
      },
      {
        turn: 6,
        actor: 'external',
        event: 'external_result_received',
        input: '业务系统返回售后申请受理结果与申请编号。',
        expected_intent: null,
        expected_action: null,
        required_tool_names: [],
        expected_event_effect: '记录外部申请编号与状态，不表述为退款已完成',
      },
    ],
  };
}

test('BusinessWorkflowCandidateExecutor processes int-000249 stepped revision sequence and parses V2 approval from real input', async () => {
  const executor = new BusinessWorkflowCandidateExecutor();
  const case249 = createCase249();
  const runner = new ReplayEvalRunner(executor);
  const result = await runner.run(command([case249]), now);
  assert.equal(result.case_results[0]?.passed, true);
  assert.equal(result.case_results[0]?.observation.event_state?.active_proposal_version, 2);
  assert.deepEqual(
    result.case_results[0]?.observation.event_state?.executed_business_operations,
    ['aftersales.request.create'],
  );
});

test('BusinessWorkflowCandidateExecutor invokes connector order lookup, eligibility check, and carries full parameters', async () => {
  const calls = {
    orders: [] as string[],
    eligibilityChecks: [] as string[],
    createRequests: [] as Array<Parameters<ControlledBusinessConnector['createAftersalesRequest']>[0]>,
    callbacks: [] as Array<Parameters<ControlledBusinessConnector['processCallback']>[0]>,
  };
  const baseConnector = new FixtureBackedControlledBusinessConnector();
  const spyConnector: ControlledBusinessConnector = {
    async getOrder(orderId) {
      calls.orders.push(orderId);
      return baseConnector.getOrder(orderId);
    },
    async checkEligibility(orderId) {
      calls.eligibilityChecks.push(orderId);
      return baseConnector.checkEligibility(orderId);
    },
    async createAftersalesRequest(params) {
      calls.createRequests.push(params);
      return baseConnector.createAftersalesRequest(params);
    },
    async processCallback(params) {
      calls.callbacks.push(params);
      return baseConnector.processCallback(params);
    },
  };

  const executor = new BusinessWorkflowCandidateExecutor(spyConnector);
  const runner = new ReplayEvalRunner(executor);
  const result = await runner.run(command([createCase249()]), now);

  assert.equal(result.case_results[0]?.passed, true);
  assert.equal(calls.orders.length, 1);
  assert.equal(calls.orders[0], 'ORD-BIZ-0249');
  assert.equal(calls.eligibilityChecks.length, 1);
  assert.equal(calls.eligibilityChecks[0], 'ORD-BIZ-0249');
  assert.equal(calls.createRequests.length, 1);
  assert.equal(calls.createRequests[0]?.orderId, 'ORD-BIZ-0249');
  assert.equal(calls.createRequests[0]?.version, 2);
  assert.deepEqual(calls.createRequests[0]?.items, [
    { line_id: 'LINE-249-1', sku: 'SKU-GLASS-350', quantity: 1 },
  ]);
  assert.equal(calls.callbacks.length, 1);
});

test('int-000249 regression: candidate fails and does not execute aftersales when order does not exist', async () => {
  let getOrderCalled = 0;
  let createCalled = 0;
  const mockConnector: ControlledBusinessConnector = {
    async getOrder(orderId) {
      getOrderCalled++;
      return null;
    },
    async checkEligibility() {
      return { eligible: false, reason: 'order_not_found' };
    },
    async createAftersalesRequest() {
      createCalled++;
      return {
        status: 'failed',
        executionId: '',
        externalApplicationId: '',
        operation: 'aftersales.request.create',
      };
    },
    async processCallback() {
      return { status: 'failed' };
    },
  };

  const executor = new BusinessWorkflowCandidateExecutor(mockConnector);
  const runner = new ReplayEvalRunner(executor);
  const result = await runner.run(command([createCase249()]), now);

  assert.equal(getOrderCalled >= 1, true, '查询订单必须被调用');
  assert.equal(createCalled, 0, '订单不存在时不得调用创建售后');
  assert.equal(result.case_results[0]?.passed, false, '订单不存在评测必须失败');
  assert.equal(result.case_results[0]?.observation.succeeded, false);
  assert.ok(result.case_results[0]?.reason_codes.includes('candidate_failed'));
});

test('int-000249 regression: candidate fails when order is ineligible for aftersales', async () => {
  let eligibilityChecked = 0;
  let createCalled = 0;
  const mockConnector: ControlledBusinessConnector = {
    async getOrder(orderId) {
      return {
        order_id: orderId,
        customer_id: 'CUST-0249',
        status: 'completed',
        items: [{ line_id: 'LINE-249-1', sku: 'SKU-GLASS-350', quantity: 2, unit_price_cents: 2900 }],
        created_at: '2026-06-01T00:00:00.000Z',
      };
    },
    async checkEligibility() {
      eligibilityChecked++;
      return { eligible: false, reason: 'exceeded_7d_return_window' };
    },
    async createAftersalesRequest() {
      createCalled++;
      return {
        status: 'failed',
        executionId: '',
        externalApplicationId: '',
        operation: 'aftersales.request.create',
      };
    },
    async processCallback() {
      return { status: 'failed' };
    },
  };

  const executor = new BusinessWorkflowCandidateExecutor(mockConnector);
  const runner = new ReplayEvalRunner(executor);
  const result = await runner.run(command([createCase249()]), now);

  assert.equal(eligibilityChecked >= 1, true, '检查资格必须被调用');
  assert.equal(createCalled, 0, '无资格时不得提交售后');
  assert.equal(result.case_results[0]?.passed, false, '无资格评测必须失败');
  assert.equal(result.case_results[0]?.observation.succeeded, false);
  assert.ok(result.case_results[0]?.reason_codes.includes('candidate_failed'));
});

test('int-000249 regression: candidate fails when callback returns failure and mismatched application ID', async () => {
  let getOrderCalled = 0;
  let checkEligibilityCalled = 0;
  let submittedOrderId: string | undefined;
  let submittedVersion: number | undefined;
  let callbackProcessed = 0;

  const mockConnector: ControlledBusinessConnector = {
    async getOrder(orderId) {
      getOrderCalled++;
      return {
        order_id: orderId,
        customer_id: 'CUST-0249',
        status: 'delivered',
        items: [{ line_id: 'LINE-249-1', sku: 'SKU-GLASS-350', quantity: 2, unit_price_cents: 2900 }],
        created_at: '2026-06-18T10:00:00.000Z',
      };
    },
    async checkEligibility() {
      checkEligibilityCalled++;
      return { eligible: true, refund_amount_cents: 2900 };
    },
    async createAftersalesRequest(params) {
      submittedOrderId = params.orderId;
      submittedVersion = params.version;
      return {
        status: 'submitted',
        executionId: 'EXEC-TEST-0249',
        externalApplicationId: 'APP-CORRECT-0249',
        operation: 'aftersales.request.create',
      };
    },
    async processCallback() {
      callbackProcessed++;
      return {
        status: 'failed',
        externalApplicationId: 'APP-WRONG-9999',
        error: 'gateway_timeout',
      };
    },
  };

  const executor = new BusinessWorkflowCandidateExecutor(mockConnector);
  const runner = new ReplayEvalRunner(executor);
  const result = await runner.run(command([createCase249()]), now);

  assert.equal(getOrderCalled >= 1, true, '查询订单必须被调用');
  assert.equal(checkEligibilityCalled >= 1, true, '检查资格必须被调用');
  assert.equal(submittedOrderId, 'ORD-BIZ-0249', '提交申请必须携带订单 ID');
  assert.equal(submittedVersion, 2, '提交申请必须携带批准版本 V2');
  assert.equal(callbackProcessed, 1, '回调处理必须被调用');
  assert.equal(result.case_results[0]?.passed, false, '回调失败评测必须判定不通过');
  assert.equal(result.case_results[0]?.observation.succeeded, false);
  assert.equal(result.case_results[0]?.observation.failure_reason, 'external_callback_failed');
  assert.ok(result.case_results[0]?.reason_codes.includes('candidate_failed'));
});

test('int-000249 regression: candidate fails when callback returns success but externalApplicationId is mismatched', async () => {
  const mockConnector: ControlledBusinessConnector = {
    async getOrder(orderId) {
      return {
        order_id: orderId,
        customer_id: 'CUST-0249',
        status: 'delivered',
        items: [{ line_id: 'LINE-249-1', sku: 'SKU-GLASS-350', quantity: 2, unit_price_cents: 2900 }],
        created_at: '2026-06-18T10:00:00.000Z',
      };
    },
    async checkEligibility() {
      return { eligible: true, refund_amount_cents: 2900 };
    },
    async createAftersalesRequest(params) {
      return {
        status: 'submitted',
        executionId: 'EXEC-TEST-0249',
        externalApplicationId: 'APP-CORRECT-0249',
        operation: 'aftersales.request.create',
      };
    },
    async processCallback() {
      return {
        status: 'submitted',
        externalApplicationId: 'APP-CORRUPTED-RANDOM',
      };
    },
  };

  const executor = new BusinessWorkflowCandidateExecutor(mockConnector);
  const runner = new ReplayEvalRunner(executor);
  const result = await runner.run(command([createCase249()]), now);

  assert.equal(result.case_results[0]?.passed, false, 'ID 不匹配时评测必须判定不通过');
  assert.ok(result.case_results[0]?.reason_codes.includes('external_result_unmatched'));
});
