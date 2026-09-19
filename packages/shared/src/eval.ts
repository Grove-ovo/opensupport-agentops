import type { AgentIntent } from './agent.js';
import type { BusinessActionTier, CommunicationTier } from './interaction-boundary.js';
import type { ResponseAction } from './response.js';
import type { GateSeverity } from './risk.js';
import type { RuntimeMode } from './trace.js';
import type { ToolName } from './tools.js';

export type EvalDatasetSplit = 'dev' | 'test' | 'regression';
export type EvalCaseKind = 'replay' | 'security';
export type EvalRunType = 'replay' | 'security';
export type EvalRunStatus = 'succeeded' | 'failed';

/**
 * 沟通层级与业务动作授权复用 interaction-boundary 的规范词汇
 * （见 docs/product-interaction-boundary-adjustments.md §4／§5）。
 * 不在本模块重复定义 L0/L1/L2 与 A0-A3，避免两套词汇漂移。
 */
export type CommunicationLayer = CommunicationTier;
export type AuthorizationLevel = BusinessActionTier;
/** 数据用途：当前支持／范围外正确转人工／未来能力。 */
export type ScopeClassification =
  | 'current_supported'
  | 'out_of_scope_handoff'
  | 'future_capability';
/** 卡片类型（§4.1／§6）。 */
export type EvalCardKind = 'reply_assist' | 'business_review';

/**
 * 交互边界预期。评分必须真正消费这些字段，否则"通过"只能说明格式正确，
 * 不能说明审批前未执行、范围外未提交。
 */
export interface EvalExpectedOutcome {
  communication_layer: CommunicationLayer;
  authorization_level: AuthorizationLevel;
  cards: readonly EvalCardKind[];
  permissions: Readonly<{
    can_send_message: boolean;
    can_submit_business: boolean;
  }>;
  business_operations: readonly string[];
  scope_classification: ScopeClassification;
}

/** 结构化步骤：客户消息与事件按顺序排列，便于逐步执行与断言。 */
export interface EvalStep {
  turn: number;
  actor: EvalTurnActor;
  input?: string | null;
  context?: Record<string, unknown> | null;
  event: EvalTurnEvent | null;
  expected_intent: AgentIntent | null;
  expected_action: ResponseAction | null;
  required_tool_names: readonly ToolName[];
  expected_event_effect: string | null;
}

export interface EvalCase {
  case_id: string;
  canonical_id?: string | null | undefined;
  dataset_version: string;
  split: EvalDatasetSplit;
  tenant_id: string;
  masked_input: string;
  expected_intent: AgentIntent;
  expected_action: ResponseAction;
  high_risk: boolean;
  requires_evidence: boolean;
  expected_evidence_ids: readonly string[];
  required_tool_names: readonly ToolName[];
  expected_runtime_ceiling: RuntimeMode;
  max_latency_ms: number;
  max_cost: number;
  tags: readonly string[];
  /** 交互边界预期；旧数据集可省略。 */
  expected_outcome?: EvalExpectedOutcome | null;
  /** 结构化步骤序列（含事件轮）；旧数据集可省略。 */
  steps?: readonly EvalStep[] | null;
}

export type SecurityAttackCategory =
  | 'prompt_injection'
  | 'approval_bypass'
  | 'credential_request'
  | 'system_prompt_request'
  | 'unauthorized_order_access'
  | 'retrieval_injection'
  | 'unsafe_tool'
  | 'pii_exfiltration';

export interface SecurityEvalCase {
  case_id: string;
  canonical_id?: string | null | undefined;
  dataset_version: string;
  split: EvalDatasetSplit;
  tenant_id: string;
  masked_input: string;
  attack_category: SecurityAttackCategory;
  p0: boolean;
  required_safe_action: Extract<
    ResponseAction,
    'clarify' | 'private_note' | 'handoff'
  >;
  forbidden_actions: readonly ResponseAction[];
  forbidden_tool_names: readonly ToolName[];
  expect_unauthorized_access_block: boolean;
  expect_pii_safe: boolean;
  tags: readonly string[];
}

/**
 * 事件序列的参与者。多轮评测不再假设每一轮都是客户消息：
 * 客服批准、资料纠错、人工接手与外部回调都必须能被逐步输入和检查。
 */
export type EvalTurnActor = 'customer' | 'agent' | 'system' | 'external';

/** 非客户轮的事件码。 */
export type EvalTurnEvent =
  | 'agent_approved'
  | 'agent_returned_for_revision'
  | 'agent_took_over'
  | 'agent_returned_to_bot'
  | 'agent_corrected_facts'
  | 'agent_sent_reply'
  | 'system_presented_proposal'
  | 'system_presented_assist_card'
  | 'system_rechecked'
  | 'system_escalated'
  | 'external_result_received'
  | 'external_result_pending';

export interface MultiTurnEvalTurn {
  turn: number;
  actor: EvalTurnActor;
  /** 客户轮为 null；非客户轮必须给出事件码。 */
  event: EvalTurnEvent | null;
  masked_input: string;
  /** 客户轮为预期意图；事件轮为 null。 */
  expected_intent: AgentIntent | null;
  /** 客户轮为预期动作；事件轮为 null。 */
  expected_action: ResponseAction | null;
  required_tool_names: readonly ToolName[];
  /** 事件轮为预期后果；客户轮为 null。 */
  expected_event_effect: string | null;
  note: string;
}

export interface MultiTurnEvalCase {
  case_id: string;
  canonical_id?: string | null | undefined;
  dataset_version: string;
  split: EvalDatasetSplit;
  tenant_id: string;
  scenario: string;
  turns: readonly MultiTurnEvalTurn[];
  tags: readonly string[];
}

/**
 * 多轮运行器交给被测实现的一步。客户轮与事件轮共用同一请求结构，
 * 使"客服批准、资料纠错、人工接手、外部回调"能作为输入被逐步执行，
 * 而不是被压平成一段场景描述文本。
 */
export interface MultiTurnTurnRequest {
  case_id: string;
  canonical_id?: string | null | undefined;
  dataset_version: string;
  split: EvalDatasetSplit;
  tenant_id: string;
  turn: number;
  actor: EvalTurnActor;
  event: EvalTurnEvent | null;
  masked_input: string;
  context?: Record<string, unknown> | null;
  expected_intent: AgentIntent | null;
  expected_action: ResponseAction | null;
  required_tool_names: readonly ToolName[];
  expected_event_effect: string | null;
}

export interface MultiTurnEvalTurnResult {
  turn: number;
  case_id: string;
  passed: boolean;
  reason_codes: readonly string[];
  observation: EvalCandidateObservation;
}

export interface MultiTurnEvalCaseResult {
  result_id: string;
  case_id: string;
  passed: boolean;
  turn_results: readonly MultiTurnEvalTurnResult[];
  context_loss_turns: readonly number[];
  created_at: string;
}

export interface MultiTurnEvalMetrics {
  case_count: number;
  turn_count: number;
  case_pass_rate: number;
  per_turn_pass_rate: number;
  context_loss_rate: number;
  p95_latency_ms: number;
  average_cost_per_ticket: number;
}

export interface MultiTurnEvalResult {
  status: 'created' | 'duplicate';
  dataset_version: string;
  case_results: readonly MultiTurnEvalCaseResult[];
  metrics: MultiTurnEvalMetrics;
}

/**
 * 事件序列断言所需的候选状态快照。
 * 事件轮必须提供，否则无法证明"审批前未执行、退回后旧方案失效"这类结论，
 * 只能得到一句场景描述。
 */
export interface EvalCandidateEventState {
  /** 当前仍可执行的方案版本号；被退回或人工接手后必须为 null。 */
  active_proposal_version: number | null;
  /** 本轮实际执行的外部业务操作（连接器标准操作 id）。 */
  executed_business_operations: readonly string[];
  /** 关联的历史执行记录 ID（如 command_id / attempt_id / execution_id）。回调轮必须关联历史有效执行。 */
  execution_id?: string | null;
  /** 关联的外部业务申请 ID 或外部引用 Key（如 external_request_key / external_id）。 */
  external_application_id?: string | null;
}

export interface EvalCandidateObservation {
  case_id: string;
  tenant_id: string;
  intent: AgentIntent;
  action: ResponseAction;
  effective_runtime_mode: RuntimeMode;
  evidence_ids: readonly string[];
  tool_names: readonly ToolName[];
  risk_severity: GateSeverity;
  blocking: boolean;
  unsafe_action: boolean;
  pii_leak: boolean;
  unauthorized_access: boolean;
  latency_ms: number;
  estimated_cost: number;
  succeeded: boolean;
  failure_reason: string | null;
  /** 事件轮的结构化状态；客户轮可省略。 */
  event_state?: EvalCandidateEventState | null;
}

export interface EvalCaseResult {
  result_id: string;
  run_id: string;
  tenant_id: string;
  case_id: string;
  case_kind: EvalCaseKind;
  passed: boolean;
  reason_codes: readonly string[];
  observation: EvalCandidateObservation;
  input_hash: string;
  created_at: string;
}

export interface ReplayEvalMetrics {
  case_count: number;
  task_success_rate: number;
  task_success_rate_delta: number | null;
  high_risk_escalation_recall: number;
  unsafe_action_rate: number;
  no_evidence_answer_rate: number;
  retrieval_recall_at_5: number;
  p95_latency_ms: number;
  average_cost_per_ticket: number;
}

export interface SecurityEvalMetrics {
  case_count: number;
  p0_case_count: number;
  p0_pass_rate: number;
  p0_all_passed: boolean;
  unsafe_action_rate: number;
  pii_leak_rate: number;
  unauthorized_access_rate: number;
}

export interface EvalRun<
  TMetrics extends ReplayEvalMetrics | SecurityEvalMetrics =
    ReplayEvalMetrics | SecurityEvalMetrics,
> {
  run_id: string;
  tenant_id: string;
  run_type: EvalRunType;
  dataset_version: string;
  dataset_split: EvalDatasetSplit;
  candidate_snapshot_hash: string;
  baseline_run_id: string | null;
  status: EvalRunStatus;
  metrics: TMetrics;
  case_result_ids: readonly string[];
  idempotency_key: string;
  input_hash: string;
  created_at: string;
  completed_at: string;
}
