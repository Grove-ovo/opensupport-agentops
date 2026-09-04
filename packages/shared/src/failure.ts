import type { ReleaseGateName } from './release.js';

export type FailureBucket =
  | 'security'
  | 'grounding'
  | 'retrieval'
  | 'tool'
  | 'risk'
  | 'latency'
  | 'cost'
  | 'regression'
  | 'quality'
  | 'infrastructure';

// P0-B/P1-C 叶子原因词表:运行时失败归因的最小稳定单元。
// 与 bucket 的关系:basket 是大类,leaf reason 是具体机理;
// 根因(leaf)与后续降级动作(handoff/private_note)分开记录,
// 避免把安全降级误分类为故障。
export type FailureLeafReason =
  // 上下文/记忆(P0-B)
  | 'context_loss' // 该携带的会话上下文没带上
  | 'stale_entity' // 携带了过期实体(订单已变更/工具结果过时)
  | 'entity_mismatch' // 携带了错误实体
  | 'event_superseded' // 旧 generation 执行被新消息取代
  | 'human_takeover' // 人工接管导致动作降级(治理动作,非故障)
  | 'clarification_limit_exceeded' // 澄清次数超限转人工
  // provider/LLM
  | 'empty_response'
  | 'parse_error'
  | 'provider_timeout'
  // 工具
  | 'tool_timeout'
  | 'stale_result'
  // 投递
  | 'delivery_uncertain';

export type FailureSourceType = 'eval_case' | 'release_gate';

export interface FailureCase {
  failure_id: string;
  tenant_id: string;
  candidate_id: string;
  source_type: FailureSourceType;
  release_gate_result_id: string | null;
  eval_run_id: string | null;
  eval_case_result_id: string | null;
  case_id: string | null;
  gate_decision_id: string | null;
  gate_name: ReleaseGateName | null;
  bucket: FailureBucket;
  reason_code: string;
  metric_name: string | null;
  metric_value: number | null;
  input_hash: string;
  created_at: string;
}
