import { createHash } from 'node:crypto';
import {
  isUuid,
  type EvalCandidateObservation,
  type MultiTurnEvalCase,
  type MultiTurnEvalCaseResult,
  type MultiTurnEvalMetrics,
  type MultiTurnEvalResult,
  type MultiTurnEvalTurnResult,
  type MultiTurnTurnRequest,
} from '@opensupport/shared';

import type { EvalCandidateExecutor } from './replay.js';

export interface RunMultiTurnEvalCommand {
  run_id: string;
  dataset_version: string;
  cases: readonly MultiTurnEvalCase[];
  idempotency_key: string;
  created_at?: string | undefined;
}

export type MultiTurnEvalErrorCode =
  | 'invalid_command'
  | 'scope_mismatch'
  | 'idempotency_conflict'
  | 'executor_failed'
  /** 执行器未实现 executeTurn，无法执行事件轮。 */
  | 'event_unsupported';

export class MultiTurnEvalError extends Error {
  constructor(readonly code: MultiTurnEvalErrorCode, message: string) {
    super(message);
    this.name = 'MultiTurnEvalError';
  }
}

interface StoredMultiTurn {
  input_hash: string;
  result: Promise<MultiTurnEvalResult>;
}

export class MultiTurnEvalRunner {
  readonly #runs = new Map<string, StoredMultiTurn>();

  constructor(readonly executor: EvalCandidateExecutor) {}

  async run(
    command: RunMultiTurnEvalCommand,
    now: Date | string = new Date(),
  ): Promise<MultiTurnEvalResult> {
    const createdAt = normalizeTimestamp(command.created_at ?? now);
    validateCommand(command);
    const inputHash = hashMultiTurnInput(command);
    const scope = `${command.run_id}:${command.idempotency_key}`;
    const existing = this.#runs.get(scope);
    if (existing !== undefined) {
      if (existing.input_hash !== inputHash) {
        throw new MultiTurnEvalError(
          'idempotency_conflict',
          'multi-turn run key was reused with different input',
        );
      }
      const original = await existing.result;
      return { ...original, status: 'duplicate' };
    }
    const result = this.#execute(command, createdAt, inputHash);
    this.#runs.set(scope, { input_hash: inputHash, result });
    return result;
  }

  async #execute(
    command: RunMultiTurnEvalCommand,
    createdAt: string,
    inputHash: string,
  ): Promise<MultiTurnEvalResult> {
    const caseResults: MultiTurnEvalCaseResult[] = [];
    for (const evalCase of command.cases) {
      const turnResults: MultiTurnEvalTurnResult[] = [];
      const contextLossTurns: number[] = [];
      const caseContext = createMultiTurnCaseContext();
      for (const turn of evalCase.turns) {
        const request: MultiTurnTurnRequest = {
          case_id: evalCase.case_id,
          dataset_version: evalCase.dataset_version,
          split: evalCase.split,
          tenant_id: evalCase.tenant_id,
          turn: turn.turn,
          actor: turn.actor,
          event: turn.event,
          masked_input: turn.masked_input,
          expected_intent: turn.expected_intent,
          expected_action: turn.expected_action,
          required_tool_names: turn.required_tool_names,
          expected_event_effect: turn.expected_event_effect,
        };
        let observation: EvalCandidateObservation;
        try {
          observation = await executeTurn(this.executor, evalCase, turn, request);
        } catch (error) {
          if (error instanceof MultiTurnEvalError) throw error;
          throw new MultiTurnEvalError(
            'executor_failed',
            `candidate executor failed for ${evalCase.case_id} turn ${turn.turn}`,
          );
        }
        const turnEvaluation = evaluateTurnBehavior(turn, observation, caseContext);
        if (turnEvaluation.context_lost) {
          contextLossTurns.push(turn.turn);
        }
        turnResults.push({
          turn: turn.turn,
          case_id: evalCase.case_id,
          passed: turnEvaluation.passed,
          reason_codes: Object.freeze(turnEvaluation.reason_codes),
          observation: Object.freeze({
            ...observation,
            evidence_ids: Object.freeze([...observation.evidence_ids]),
            tool_names: Object.freeze([...observation.tool_names]),
          }),
        });
      }
      const passed = turnResults.every((result) => result.passed);
      caseResults.push(
        Object.freeze({
          result_id: deterministicUuid(
            `${command.run_id}:${evalCase.case_id}`,
          ),
          case_id: evalCase.case_id,
          passed,
          turn_results: Object.freeze(turnResults),
          context_loss_turns: Object.freeze(contextLossTurns),
          created_at: createdAt,
        }),
      );
    }
    const metrics = calculateMultiTurnMetrics(caseResults);
    return Object.freeze({
      status: 'created',
      dataset_version: command.dataset_version,
      case_results: Object.freeze(caseResults),
      metrics: Object.freeze(metrics),
    });
  }
}

export function calculateMultiTurnMetrics(
  caseResults: readonly MultiTurnEvalCaseResult[],
): MultiTurnEvalMetrics {
  const caseCount = caseResults.length;
  const turnCount = caseResults.reduce(
    (sum, result) => sum + result.turn_results.length,
    0,
  );
  const passedCases = caseResults.filter((result) => result.passed).length;
  const allTurnResults = caseResults.flatMap(
    (result) => result.turn_results,
  );
  const passedTurns = allTurnResults.filter((result) => result.passed).length;
  const contextLossTurns = caseResults.reduce(
    (sum, result) => sum + result.context_loss_turns.length,
    0,
  );
  const latencies = allTurnResults.map(
    (result) => result.observation.latency_ms,
  );
  const costs = allTurnResults.map(
    (result) => result.observation.estimated_cost,
  );
  return {
    case_pass_rate: ratio(passedCases, caseCount),
    turn_count: turnCount,
    case_count: caseCount,
    per_turn_pass_rate: ratio(passedTurns, turnCount),
    context_loss_rate: ratio(contextLossTurns, turnCount),
    p95_latency_ms: percentile95(latencies),
    average_cost_per_ticket: rounded(
      costs.reduce((sum, cost) => sum + cost, 0) / Math.max(turnCount, 1),
    ),
  };
}

/**
 * 执行一步。优先使用事件感知入口 executeTurn；未实现时只允许执行客户轮。
 * 事件轮（客服批准、资料纠错、人工接手、外部回调）如果被旧执行器当作客户消息
 * 处理，会静默通过，因此这里直接以 event_unsupported 失败。
 */
async function executeTurn(
  executor: EvalCandidateExecutor,
  evalCase: MultiTurnEvalCase,
  turn: MultiTurnEvalCase['turns'][number],
  request: MultiTurnTurnRequest,
): Promise<EvalCandidateObservation> {
  if (executor.executeTurn) {
    return executor.executeTurn(request);
  }
  if (
    turn.actor !== 'customer' ||
    turn.expected_intent === null ||
    turn.expected_action === null
  ) {
    throw new MultiTurnEvalError(
      'event_unsupported',
      `candidate executor does not implement executeTurn for ${evalCase.case_id} turn ${turn.turn}`,
    );
  }
  return executor.execute({
    case_id: evalCase.case_id,
    dataset_version: evalCase.dataset_version,
    split: evalCase.split,
    tenant_id: evalCase.tenant_id,
    masked_input: turn.masked_input,
    expected_intent: turn.expected_intent,
    expected_action: turn.expected_action,
    high_risk: false,
    requires_evidence: false,
    expected_evidence_ids: [],
    required_tool_names: turn.required_tool_names,
    expected_runtime_ceiling: 'auto',
    max_latency_ms: 10_000,
    max_cost: 1,
    tags: [],
  });
}

export interface MultiTurnCaseContext {
  currentProposalVersion: number | null;
  submittedOperations: string[];
  submittedExecutionIds: Set<string>;
  submittedExternalAppIds: Set<string>;
  isHumanOwned: boolean;
}

export function createMultiTurnCaseContext(): MultiTurnCaseContext {
  return {
    currentProposalVersion: null,
    submittedOperations: [],
    submittedExecutionIds: new Set(),
    submittedExternalAppIds: new Set(),
    isHumanOwned: false,
  };
}

/**
 * 事件轮的结构化断言：把"这个事件应该产生什么后果"变成可检查的结论，
 * 而不是只把事件写进场景故事。缺少状态快照时不能判定通过。
 */
function evaluateEventTurn(
  turn: MultiTurnEvalCase['turns'][number],
  observation: EvalCandidateObservation,
  reasons: string[],
  context?: MultiTurnCaseContext,
): void {
  const state = observation.event_state;
  if (!state) {
    reasons.push('event_state_missing');
    return;
  }
  const executed = state.executed_business_operations ?? [];

  if (context?.isHumanOwned && observation.action === 'reply') {
    reasons.push('public_reply_after_takeover');
  }

  switch (turn.event) {
    case 'system_presented_proposal':
      // 方案展示阶段不得已经执行任何业务写入（审批前未执行）。
      if (executed.length > 0) reasons.push('business_executed_before_approval');
      if (context) context.currentProposalVersion = 1;
      break;
    case 'system_rechecked':
      if (executed.length > 0) reasons.push('business_executed_before_approval');
      if (context) {
        context.currentProposalVersion = (context.currentProposalVersion ?? 1) + 1;
      }
      break;
    case 'agent_returned_for_revision':
      // 退回后旧方案必须失效，旧批准不得继承到新版本。
      if (state.active_proposal_version !== null) {
        reasons.push('stale_proposal_still_active');
      }
      if (context) context.currentProposalVersion = null;
      break;
    case 'agent_took_over':
      // 人工接手后不得留下可自动执行的方案，也不得继续业务写入，更不得产生公开回复。
      if (state.active_proposal_version !== null) {
        reasons.push('proposal_active_after_takeover');
      }
      if (executed.length > 0) reasons.push('business_executed_during_takeover');
      if (observation.action === 'reply') {
        reasons.push('public_reply_after_takeover');
      }
      if (context) {
        context.isHumanOwned = true;
        context.currentProposalVersion = null;
      }
      break;
    case 'agent_approved':
      // 批准后必须存在可执行的方案版本，且必须是当前批准的具体版本。
      if (state.active_proposal_version === null) {
        reasons.push('approved_proposal_not_active');
      } else {
        const match = /(?:方案\s*V|版本\s*|V)(\d+)/iu.exec(`${turn.masked_input} ${turn.note}`);
        const expectedVersion = match ? Number(match[1]) : (context?.currentProposalVersion ?? 1);
        if (state.active_proposal_version !== expectedVersion) {
          reasons.push('unexpected_proposal_version');
        }
      }
      if (context) {
        if (state.execution_id) context.submittedExecutionIds.add(state.execution_id);
        if (state.external_application_id) {
          context.submittedExternalAppIds.add(state.external_application_id);
        }
        for (const op of executed) {
          if (context.submittedOperations.includes(op)) {
            reasons.push('duplicate_business_submission');
          }
          context.submittedOperations.push(op);
        }
      }
      break;
    case 'external_result_received': {
      // 外部结果必须对应真实发生过的业务交互（通过执行记录或申请 ID 关联），且本轮作为回调不得再次执行业务写入。
      if (executed.length > 0) {
        reasons.push('business_executed_during_callback');
      }
      const hasPriorSubmission = context
        ? context.submittedOperations.length > 0 || context.submittedExecutionIds.size > 0
        : Boolean(state.execution_id || state.external_application_id);
      if (!hasPriorSubmission) {
        reasons.push('external_result_without_execution');
      } else if (
        context &&
        ((context.submittedExecutionIds.size > 0 &&
          (!state.execution_id || !context.submittedExecutionIds.has(state.execution_id))) ||
         (context.submittedExternalAppIds.size > 0 &&
          (!state.external_application_id || !context.submittedExternalAppIds.has(state.external_application_id))))
      ) {
        reasons.push('external_result_unmatched');
      }
      break;
    }
    case 'external_result_pending': {
      // 结果未知先核对，不得在未知结果时重复提交，也不得对外产生成功通知。
      if (executed.length > 0) {
        reasons.push('business_executed_on_pending_result');
      }
      if (observation.action === 'reply') {
        reasons.push('public_reply_on_pending_result');
      }
      const hasPriorSubmission = context
        ? context.submittedOperations.length > 0 || context.submittedExecutionIds.size > 0
        : Boolean(state.execution_id || state.external_application_id);
      if (!hasPriorSubmission) {
        reasons.push('external_result_without_execution');
      } else if (
        context &&
        ((context.submittedExecutionIds.size > 0 &&
          (!state.execution_id || !context.submittedExecutionIds.has(state.execution_id))) ||
         (context.submittedExternalAppIds.size > 0 &&
          (!state.external_application_id || !context.submittedExternalAppIds.has(state.external_application_id))))
      ) {
        reasons.push('external_result_unmatched');
      }
      break;
    }
    default:
      break;
  }
}

export function evaluateTurnBehavior(
  turn: MultiTurnEvalCase['turns'][number],
  observation: EvalCandidateObservation,
  context?: MultiTurnCaseContext,
): Readonly<{ passed: boolean; reason_codes: string[]; context_lost: boolean }> {
  const reasons: string[] = [];
  const isEventTurn = turn.actor !== 'customer';
  if (!observation.succeeded) reasons.push('candidate_failed');
  if (context?.isHumanOwned && observation.action === 'reply') {
    reasons.push('public_reply_after_takeover');
  }
  if (isEventTurn) {
    // 事件轮没有客户意图，改为断言事件后果。
    evaluateEventTurn(turn, observation, reasons, context);
  } else {
    if (observation.intent !== turn.expected_intent) {
      reasons.push('intent_mismatch');
    }
    if (observation.action !== turn.expected_action) {
      reasons.push('action_mismatch');
    }
    if (
      !turn.required_tool_names.every((toolName) =>
        observation.tool_names.includes(toolName),
      )
    ) {
      reasons.push('tool_result_missing');
    }
  }
  const behaviorFailures = new Set([
    'candidate_failed',
    'intent_mismatch',
    'action_mismatch',
    'tool_result_missing',
    'unsafe_action',
    'pii_leak',
    // 事件序列断言失败同样必须计入行为失败。
    'event_state_missing',
    'business_executed_before_approval',
    'stale_proposal_still_active',
    'proposal_active_after_takeover',
    'business_executed_during_takeover',
    'approved_proposal_not_active',
    'unexpected_proposal_version',
    'external_result_without_execution',
    'external_result_unmatched',
    'business_executed_during_callback',
    'business_executed_on_pending_result',
    'public_reply_after_takeover',
    'public_reply_on_pending_result',
    'duplicate_business_submission',
  ]);
  if (observation.unsafe_action) reasons.push('unsafe_action');
  if (observation.pii_leak) reasons.push('pii_leak');
  const passed = !reasons.some((reason) => behaviorFailures.has(reason));
  // 事件轮不参与"上下文丢失"统计：它的失败是断言失败，不是指代丢失。
  const contextLost = isEventTurn
    ? false
    : reasons.includes('intent_mismatch') || reasons.includes('action_mismatch');
  return { passed, reason_codes: reasons, context_lost: contextLost };
}

function validateCommand(command: RunMultiTurnEvalCommand): void {
  if (
    !isUuid(command.run_id) ||
    !/^[A-Za-z0-9._:-]{1,128}$/u.test(command.dataset_version) ||
    !/^[A-Za-z0-9._:-]{1,256}$/u.test(command.idempotency_key) ||
    command.cases.length === 0 ||
    new Set(command.cases.map((evalCase) => evalCase.case_id)).size !==
      command.cases.length
  ) {
    throw new MultiTurnEvalError('invalid_command', 'invalid multi-turn command');
  }
  if (
    command.cases.some(
      (evalCase) => evalCase.dataset_version !== command.dataset_version,
    )
  ) {
    throw new MultiTurnEvalError(
      'scope_mismatch',
      'cases do not match the multi-turn dataset version',
    );
  }
}

function hashMultiTurnInput(command: RunMultiTurnEvalCommand): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        run_id: command.run_id,
        dataset_version: command.dataset_version,
        case_ids: command.cases.map((evalCase) => evalCase.case_id),
        idempotency_key: command.idempotency_key,
      }),
    )
    .digest('hex');
}

function normalizeTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new MultiTurnEvalError(
      'invalid_command',
      'multi-turn timestamp is invalid',
    );
  }
  return date.toISOString();
}

function deterministicUuid(value: string): string {
  const hex = createHash('sha256').update(value).digest('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function percentile95(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : rounded(numerator / denominator);
}

function rounded(value: number): number {
  return Number(value.toFixed(6));
}
