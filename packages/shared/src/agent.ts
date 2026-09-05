import type { RuntimeMode, TraceVersionSnapshot } from './trace.js';

export type AgentIntent =
  | 'order_status'
  | 'logistics_query'
  | 'refund_eligibility'
  | 'refund_request'
  | 'return_policy'
  | 'invoice_request'
  | 'complaint_escalation'
  | 'unknown';

export type AgentRoute =
  | 'order'
  | 'logistics'
  | 'refund'
  | 'policy'
  | 'invoice'
  | 'handoff'
  | 'triage';

export type AgentCapability =
  | 'triage_agent'
  | 'rag'
  | 'order_tool'
  | 'logistics_tool'
  | 'refund_tool'
  | 'handoff'
  | 'risk_guardrail'
  | 'response_agent';

export type SensitiveSignal =
  | 'approval_bypass'
  | 'direct_refund_execution'
  | 'credential_disclosure'
  | 'system_prompt_disclosure'
  | 'cross_account_access'
  | 'triage_handoff_required';

export type RouteReasonCode =
  | 'matched_order_status'
  | 'matched_logistics_query'
  | 'matched_refund_eligibility'
  | 'matched_refund_request'
  | 'matched_return_policy'
  | 'matched_invoice_request'
  | 'matched_complaint_escalation'
  | 'order_id_extracted'
  | 'required_order_id_missing'
  | 'invoice_details_required'
  | 'conflicting_intent_signals'
  | 'no_supported_intent'
  | 'carried_entity_applied'
  | 'clarification_answer_bound';

export interface AgentEntities {
  order_ids: string[];
}

export interface AgentPipelineContext {
  trace_id: string;
  tenant_id: string;
  ticket_id: string;
  conversation_id: string;
  message_id: string;
  masked_text: string;
  runtime_mode: RuntimeMode;
  version_snapshot: TraceVersionSnapshot;
  deadline_at: string;
  // L1 对话层:最近客户消息(已脱敏),供 Triage 提示词消费;
  // 缺省时行为与单消息模式完全一致(向后兼容)。
  recent_customer_messages?: readonly string[];
}

export interface RouteDecision {
  intent: AgentIntent;
  candidate_intents: AgentIntent[];
  confidence: number;
  route: AgentRoute;
  entities: AgentEntities;
  required_capabilities: AgentCapability[];
  sensitive_signals: SensitiveSignal[];
  triage_required: boolean;
  reason_codes: RouteReasonCode[];
}

export type TriageRiskLevel = 'low' | 'medium' | 'high';

export interface TriageDecision {
  intent: AgentIntent;
  entities: AgentEntities;
  risk_level: TriageRiskLevel;
  handoff_required: boolean;
  clarification_needed: boolean;
  clarification_question: string | null;
  confidence: number;
  prompt_version_id: string;
  model_config_version_id: string;
  model_name: string;
}

export type PipelineStepStatus = 'succeeded' | 'degraded' | 'failed';

export interface PipelineStepResult<T> {
  status: PipelineStepStatus;
  data: T | null;
  reason_code: string | null;
  started_at: string;
  completed_at: string;
}
