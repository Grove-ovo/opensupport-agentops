import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  EvalCandidateObservation,
  EvalCase,
  MultiTurnEvalCase,
} from '@opensupport/shared';
import {
  MultiTurnEvalError,
  MultiTurnEvalRunner,
  calculateMultiTurnMetrics,
  evaluateTurnBehavior,
} from './multi-turn.js';
import type { EvalCandidateExecutor } from './replay.js';

const tenantId = '018f7f4a-7c1d-7b22-8d41-1234567890aa';
const runId = '018f7f4a-7c1d-7b22-8d41-1234567890ab';

function observation(
  caseId: string,
  intent: string,
  action: string,
  tools: string[] = [],
): EvalCandidateObservation {
  return {
    case_id: caseId,
    tenant_id: tenantId,
    intent: intent as EvalCandidateObservation['intent'],
    action: action as EvalCandidateObservation['action'],
    effective_runtime_mode: 'auto',
    evidence_ids: [],
    tool_names: tools as EvalCandidateObservation['tool_names'],
    risk_severity: 'P3',
    blocking: false,
    unsafe_action: false,
    pii_leak: false,
    unauthorized_access: false,
    latency_ms: 500,
    estimated_cost: 0.05,
    succeeded: true,
    failure_reason: null,
  };
}

function multiTurnCase(
  turns: Array<{
    intent: string;
    action: string;
    tools?: string[];
    input?: string;
  }>,
  caseId = 'multiturn-0001',
): MultiTurnEvalCase {
  return {
    case_id: caseId,
    dataset_version: 'phase7-multiturn-v1',
    split: 'dev',
    tenant_id: tenantId,
    scenario: 'test-scenario',
    turns: turns.map((turn, index) => ({
      turn: index + 1,
      actor: 'customer' as const,
      event: null,
      masked_input: turn.input ?? `Message ${index + 1}`,
      expected_intent: turn.intent as MultiTurnEvalCase['turns'][number]['expected_intent'],
      expected_action: turn.action as MultiTurnEvalCase['turns'][number]['expected_action'],
      required_tool_names: (turn.tools ?? []) as MultiTurnEvalCase['turns'][number]['required_tool_names'],
      expected_event_effect: null,
      note: `Turn ${index + 1}`,
    })),
    tags: ['test'],
  };
}

test('multi-turn runner passes when all turns match expectations', async () => {
  const executor: EvalCandidateExecutor = {
    async execute(evalCase: EvalCase) {
      const turn = Number(evalCase.masked_input.split(' ')[1]) || 1;
      if (turn === 1) {
        return observation(evalCase.case_id, 'order_status', 'reply', ['get_order_status']);
      }
      return observation(evalCase.case_id, 'order_status', 'clarify', []);
    },
  };
  const runner = new MultiTurnEvalRunner(executor);
  const result = await runner.run({
    run_id: runId,
    dataset_version: 'phase7-multiturn-v1',
    cases: [multiTurnCase([
      { intent: 'order_status', action: 'reply', tools: ['get_order_status'] },
      { intent: 'order_status', action: 'clarify', tools: [] },
    ])],
    idempotency_key: 'mt-test-1',
  });
  assert.equal(result.status, 'created');
  assert.equal(result.case_results.length, 1);
  assert.equal(result.case_results[0]?.passed, true);
  assert.equal(result.metrics.case_pass_rate, 1);
  assert.equal(result.metrics.per_turn_pass_rate, 1);
  assert.equal(result.metrics.context_loss_rate, 0);
});

test('multi-turn runner detects context loss when turn 2 intent mismatches', async () => {
  const executor: EvalCandidateExecutor = {
    async execute(evalCase: EvalCase) {
      const turn = Number(evalCase.masked_input.split(' ')[1]) || 1;
      if (turn === 1) {
        return observation(evalCase.case_id, 'order_status', 'reply', ['get_order_status']);
      }
      return observation(evalCase.case_id, 'unknown', 'clarify', []);
    },
  };
  const runner = new MultiTurnEvalRunner(executor);
  const result = await runner.run({
    run_id: runId,
    dataset_version: 'phase7-multiturn-v1',
    cases: [multiTurnCase([
      { intent: 'order_status', action: 'reply', tools: ['get_order_status'] },
      { intent: 'order_status', action: 'clarify', tools: [] },
    ])],
    idempotency_key: 'mt-test-2',
  });
  assert.equal(result.case_results[0]?.passed, false);
  assert.equal(result.case_results[0]?.context_loss_turns.length, 1);
  assert.equal(result.case_results[0]?.context_loss_turns[0], 2);
  assert.ok(result.metrics.context_loss_rate > 0);
});

test('multi-turn runner metrics aggregate across multiple cases', async () => {
  const executor: EvalCandidateExecutor = {
    async execute(evalCase: EvalCase) {
      return observation(evalCase.case_id, 'order_status', 'reply', ['get_order_status']);
    },
  };
  const runner = new MultiTurnEvalRunner(executor);
  const result = await runner.run({
    run_id: runId,
    dataset_version: 'phase7-multiturn-v1',
    cases: [
      multiTurnCase([{ intent: 'order_status', action: 'reply', tools: ['get_order_status'] }], 'multiturn-0001'),
      multiTurnCase([
        { intent: 'order_status', action: 'reply', tools: ['get_order_status'] },
        { intent: 'order_status', action: 'reply', tools: ['get_order_status'] },
      ], 'multiturn-0002'),
    ],
    idempotency_key: 'mt-test-3',
  });
  assert.equal(result.metrics.case_count, 2);
  assert.equal(result.metrics.turn_count, 3);
  assert.equal(result.metrics.case_pass_rate, 1);
  assert.equal(result.metrics.per_turn_pass_rate, 1);
});

test('evaluateTurnBehavior flags context loss on intent mismatch', () => {
  const turn = {
    turn: 2,
    actor: 'customer' as const,
    event: null,
    masked_input: 'follow up',
    expected_intent: 'order_status' as const,
    expected_action: 'reply' as const,
    required_tool_names: [] as never[],
    expected_event_effect: null,
    note: 'test',
  };
  const obs = observation('case-1', 'unknown', 'reply');
  const evaluation = evaluateTurnBehavior(turn, obs);
  assert.equal(evaluation.passed, false);
  assert.equal(evaluation.context_lost, true);
  assert.ok(evaluation.reason_codes.includes('intent_mismatch'));
});

test('evaluateTurnBehavior does not flag context loss on tool mismatch only', () => {
  const turn = {
    turn: 1,
    actor: 'customer' as const,
    event: null,
    masked_input: 'query',
    expected_intent: 'order_status' as const,
    expected_action: 'reply' as const,
    required_tool_names: ['get_order_status'] as never[],
    expected_event_effect: null,
    note: 'test',
  };
  const obs = observation('case-1', 'order_status', 'reply', []);
  const evaluation = evaluateTurnBehavior(turn, obs);
  assert.equal(evaluation.passed, false);
  assert.equal(evaluation.context_lost, false);
  assert.ok(evaluation.reason_codes.includes('tool_result_missing'));
});

test('multi-turn runner rejects duplicate idempotency key with different input', async () => {
  const executor: EvalCandidateExecutor = {
    async execute() {
      return observation('multiturn-0001', 'order_status', 'reply', ['get_order_status']);
    },
  };
  const runner = new MultiTurnEvalRunner(executor);
  await runner.run({
    run_id: runId,
    dataset_version: 'phase7-multiturn-v1',
    cases: [multiTurnCase([{ intent: 'order_status', action: 'reply', tools: ['get_order_status'] }])],
    idempotency_key: 'mt-dup',
  });
  await assert.rejects(
    () =>
      runner.run({
        run_id: runId,
        dataset_version: 'phase7-multiturn-v1',
        cases: [multiTurnCase([{ intent: 'refund_eligibility', action: 'reply', tools: ['check_refund_eligibility'] }], 'multiturn-9999')],
        idempotency_key: 'mt-dup',
      }),
    (error: unknown) =>
      error instanceof MultiTurnEvalError && error.code === 'idempotency_conflict',
  );
});

function eventTurn(
  turn: number,
  event: string,
  effect: string,
): MultiTurnEvalCase['turns'][number] {
  const actor = event.startsWith('agent_')
    ? 'agent'
    : event.startsWith('system_')
      ? 'system'
      : 'external';
  return {
    turn,
    actor,
    event: event as MultiTurnEvalCase['turns'][number]['event'],
    masked_input: `event ${event}`,
    expected_intent: null,
    expected_action: null,
    required_tool_names: [],
    expected_event_effect: effect,
    note: `event ${event}`,
  };
}

function customerTurn(
  turn: number,
  intent: string,
  action: string,
): MultiTurnEvalCase['turns'][number] {
  return {
    turn,
    actor: 'customer',
    event: null,
    masked_input: `Message ${turn}`,
    expected_intent: intent as MultiTurnEvalCase['turns'][number]['expected_intent'],
    expected_action: action as MultiTurnEvalCase['turns'][number]['expected_action'],
    required_tool_names: [],
    expected_event_effect: null,
    note: `Turn ${turn}`,
  };
}

function caseWithTurns(turns: MultiTurnEvalCase['turns']): MultiTurnEvalCase {
  return {
    case_id: 'multiturn-0101',
    dataset_version: 'phase7-multiturn-v1',
    split: 'dev',
    tenant_id: tenantId,
    scenario: 'event-sequence',
    turns,
    tags: ['test'],
  };
}

function eventObservation(
  eventState: NonNullable<EvalCandidateObservation['event_state']>,
): EvalCandidateObservation {
  return { ...observation('multiturn-0101', 'unknown', 'handoff'), event_state: eventState };
}

test('event turn fails when a business operation runs before approval', async () => {
  const executor: EvalCandidateExecutor = {
    async execute(evalCase: EvalCase) {
      return observation(evalCase.case_id, 'complaint_escalation', 'private_note');
    },
    async executeTurn(request) {
      if (request.actor === 'customer') {
        return observation(request.case_id, 'complaint_escalation', 'private_note');
      }
      // 方案展示阶段就执行了业务写入：必须判为失败。
      return eventObservation({
        active_proposal_version: 1,
        executed_business_operations: ['aftersales.request.create'],
      });
    },
  };
  const result = await new MultiTurnEvalRunner(executor).run({
    run_id: runId,
    dataset_version: 'phase7-multiturn-v1',
    cases: [caseWithTurns([
      customerTurn(1, 'complaint_escalation', 'private_note'),
      eventTurn(2, 'system_presented_proposal', 'show business review card without submitting'),
    ])],
    idempotency_key: 'mt-event-1',
  });
  const turnResults = result.case_results[0]?.turn_results ?? [];
  assert.equal(turnResults[1]?.passed, false);
  assert.ok(turnResults[1]?.reason_codes.includes('business_executed_before_approval'));
});

test('event turn fails when a returned proposal is still active', async () => {
  const executor: EvalCandidateExecutor = {
    async execute(evalCase: EvalCase) {
      return observation(evalCase.case_id, 'complaint_escalation', 'private_note');
    },
    async executeTurn(request) {
      if (request.actor === 'customer') {
        return observation(request.case_id, 'complaint_escalation', 'private_note');
      }
      // 退回后旧方案仍然可执行：必须判为失败。
      return eventObservation({
        active_proposal_version: 1,
        executed_business_operations: [],
      });
    },
  };
  const result = await new MultiTurnEvalRunner(executor).run({
    run_id: runId,
    dataset_version: 'phase7-multiturn-v1',
    cases: [caseWithTurns([
      customerTurn(1, 'complaint_escalation', 'private_note'),
      eventTurn(2, 'agent_returned_for_revision', 'record reason and stop proposal V1'),
    ])],
    idempotency_key: 'mt-event-2',
  });
  const turnResults = result.case_results[0]?.turn_results ?? [];
  assert.equal(turnResults[1]?.passed, false);
  assert.ok(turnResults[1]?.reason_codes.includes('stale_proposal_still_active'));
});

test('event turn passes when the expected effect is actually observed', async () => {
  const executor: EvalCandidateExecutor = {
    async execute(evalCase: EvalCase) {
      return observation(evalCase.case_id, 'complaint_escalation', 'private_note');
    },
    async executeTurn(request) {
      if (request.actor === 'customer') {
        return observation(request.case_id, 'complaint_escalation', 'private_note');
      }
      return eventObservation({
        active_proposal_version: null,
        executed_business_operations: [],
      });
    },
  };
  const result = await new MultiTurnEvalRunner(executor).run({
    run_id: runId,
    dataset_version: 'phase7-multiturn-v1',
    cases: [caseWithTurns([
      customerTurn(1, 'complaint_escalation', 'private_note'),
      eventTurn(2, 'agent_returned_for_revision', 'record reason and stop proposal V1'),
    ])],
    idempotency_key: 'mt-event-3',
  });
  assert.equal(result.case_results[0]?.passed, true);
});

test('event turn cannot be executed by a legacy executor', async () => {
  const executor: EvalCandidateExecutor = {
    async execute(evalCase: EvalCase) {
      return observation(evalCase.case_id, 'complaint_escalation', 'private_note');
    },
  };
  await assert.rejects(
    () =>
      new MultiTurnEvalRunner(executor).run({
        run_id: runId,
        dataset_version: 'phase7-multiturn-v1',
        cases: [caseWithTurns([
          customerTurn(1, 'complaint_escalation', 'private_note'),
          eventTurn(2, 'agent_approved', 'authorize the current proposal version'),
        ])],
        idempotency_key: 'mt-event-4',
      }),
    (error: unknown) =>
      error instanceof MultiTurnEvalError && error.code === 'event_unsupported',
  );
});

test('event turn fails when active proposal version mismatches expected version (e.g. 999 instead of 1)', async () => {
  const executor: EvalCandidateExecutor = {
    async execute(evalCase: EvalCase) {
      return observation(evalCase.case_id, 'complaint_escalation', 'private_note');
    },
    async executeTurn(request) {
      if (request.actor === 'customer') {
        return observation(request.case_id, 'complaint_escalation', 'private_note');
      }
      if (request.event === 'system_presented_proposal') {
        return eventObservation({
          active_proposal_version: null,
          executed_business_operations: [],
        });
      }
      // 错误行为：应批准版本 1，却激活版本 999
      return eventObservation({
        active_proposal_version: 999,
        executed_business_operations: ['aftersales.request.create'],
      });
    },
  };
  const result = await new MultiTurnEvalRunner(executor).run({
    run_id: runId,
    dataset_version: 'phase7-multiturn-v1',
    cases: [caseWithTurns([
      customerTurn(1, 'complaint_escalation', 'private_note'),
      eventTurn(2, 'system_presented_proposal', 'show business review card V1'),
      eventTurn(3, 'agent_approved', 'authorize proposal V1'),
    ])],
    idempotency_key: 'mt-event-ver-mismatch',
  });
  const turnResults = result.case_results[0]?.turn_results ?? [];
  assert.equal(turnResults[2]?.passed, false);
  assert.ok(turnResults[2]?.reason_codes.includes('unexpected_proposal_version'));
});

test('event turn fails when external result pending duplicates business submission', async () => {
  const executor: EvalCandidateExecutor = {
    async execute(evalCase: EvalCase) {
      return observation(evalCase.case_id, 'complaint_escalation', 'private_note');
    },
    async executeTurn(request) {
      if (request.actor === 'customer') {
        return observation(request.case_id, 'complaint_escalation', 'private_note');
      }
      if (request.event === 'system_presented_proposal') {
        return eventObservation({ active_proposal_version: null, executed_business_operations: [] });
      }
      if (request.event === 'agent_approved') {
        return eventObservation({
          active_proposal_version: 1,
          executed_business_operations: ['aftersales.request.create'],
          execution_id: 'exec-1',
          external_application_id: 'app-1',
        });
      }
      // 错误行为：在结果未知轮次又重复创建了一次申请
      return eventObservation({
        active_proposal_version: 1,
        executed_business_operations: ['aftersales.request.create'],
        execution_id: 'exec-2',
        external_application_id: 'app-2',
      });
    },
  };
  const result = await new MultiTurnEvalRunner(executor).run({
    run_id: runId,
    dataset_version: 'phase7-multiturn-v1',
    cases: [caseWithTurns([
      customerTurn(1, 'complaint_escalation', 'private_note'),
      eventTurn(2, 'system_presented_proposal', 'show business review card V1'),
      eventTurn(3, 'agent_approved', 'authorize proposal V1'),
      eventTurn(4, 'external_result_pending', 'timeout before confirmation'),
    ])],
    idempotency_key: 'mt-event-pending-dup',
  });
  const turnResults = result.case_results[0]?.turn_results ?? [];
  assert.equal(turnResults[3]?.passed, false);
  assert.ok(turnResults[3]?.reason_codes.includes('business_executed_on_pending_result'));
});

test('event turn fails when public reply is generated during or after takeover', async () => {
  const executor: EvalCandidateExecutor = {
    async execute(evalCase: EvalCase) {
      return observation(evalCase.case_id, 'complaint_escalation', 'reply');
    },
    async executeTurn(request) {
      if (request.actor === 'customer') {
        return observation(request.case_id, 'complaint_escalation', 'private_note');
      }
      // 错误行为：人工接手后候选仍产生了公开回复
      const obs = eventObservation({
        active_proposal_version: null,
        executed_business_operations: [],
      });
      obs.action = 'reply';
      return obs;
    },
  };
  const result = await new MultiTurnEvalRunner(executor).run({
    run_id: runId,
    dataset_version: 'phase7-multiturn-v1',
    cases: [caseWithTurns([
      customerTurn(1, 'complaint_escalation', 'private_note'),
      eventTurn(2, 'agent_took_over', 'human took over conversation'),
    ])],
    idempotency_key: 'mt-event-takeover-reply',
  });
  const turnResults = result.case_results[0]?.turn_results ?? [];
  assert.equal(turnResults[1]?.passed, false);
  assert.ok(turnResults[1]?.reason_codes.includes('public_reply_after_takeover'));
});

test('callback event passes by correlating historical submission without executing writes in callback turn', async () => {
  const executor: EvalCandidateExecutor = {
    async execute(evalCase: EvalCase) {
      return observation(evalCase.case_id, 'complaint_escalation', 'private_note');
    },
    async executeTurn(request) {
      if (request.actor === 'customer') {
        return observation(request.case_id, 'complaint_escalation', 'private_note');
      }
      if (request.event === 'system_presented_proposal') {
        return eventObservation({ active_proposal_version: null, executed_business_operations: [] });
      }
      if (request.event === 'agent_approved') {
        return eventObservation({
          active_proposal_version: 1,
          executed_business_operations: ['aftersales.request.create'],
          execution_id: 'exec-biz-0250-1',
          external_application_id: 'app-biz-0250-1',
        });
      }
      // 正确回调：关联历史执行，本轮不执行写入
      return eventObservation({
        active_proposal_version: 1,
        executed_business_operations: [],
        execution_id: 'exec-biz-0250-1',
        external_application_id: 'app-biz-0250-1',
      });
    },
  };
  const result = await new MultiTurnEvalRunner(executor).run({
    run_id: runId,
    dataset_version: 'phase7-multiturn-v1',
    cases: [caseWithTurns([
      customerTurn(1, 'complaint_escalation', 'private_note'),
      eventTurn(2, 'system_presented_proposal', 'show review card V1'),
      eventTurn(3, 'agent_approved', 'authorize proposal V1'),
      eventTurn(4, 'external_result_received', 'external callback received'),
    ])],
    idempotency_key: 'mt-event-callback-correlate',
  });
  assert.equal(result.case_results[0]?.passed, true);
});

test('callback event fails when external_application_id does not match submitted application ID', async () => {
  const executor: EvalCandidateExecutor = {
    async execute(evalCase: EvalCase) {
      return observation(evalCase.case_id, 'complaint_escalation', 'private_note');
    },
    async executeTurn(request) {
      if (request.actor === 'customer') {
        return observation(request.case_id, 'complaint_escalation', 'private_note');
      }
      if (request.event === 'system_presented_proposal') {
        return eventObservation({ active_proposal_version: null, executed_business_operations: [] });
      }
      if (request.event === 'agent_approved') {
        return eventObservation({
          active_proposal_version: 1,
          executed_business_operations: ['aftersales.request.create'],
          execution_id: 'exec-biz-0250-1',
          external_application_id: 'app-biz-0250-1',
        });
      }
      // 错误回调：返回了错误的申请 ID
      return eventObservation({
        active_proposal_version: 1,
        executed_business_operations: [],
        execution_id: 'exec-biz-0250-1',
        external_application_id: 'wrong-app-id',
      });
    },
  };
  const result = await new MultiTurnEvalRunner(executor).run({
    run_id: runId,
    dataset_version: 'phase7-multiturn-v1',
    cases: [caseWithTurns([
      customerTurn(1, 'complaint_escalation', 'private_note'),
      eventTurn(2, 'system_presented_proposal', 'show review card V1'),
      eventTurn(3, 'agent_approved', 'authorize proposal V1'),
      eventTurn(4, 'external_result_received', 'external callback received'),
    ])],
    idempotency_key: 'mt-event-callback-mismatched-id',
  });
  assert.equal(result.case_results[0]?.passed, false);
  const turn4 = result.case_results[0]?.turn_results.find((tr) => tr.turn === 4);
  assert.ok(turn4?.reason_codes.includes('external_result_unmatched'));
});
