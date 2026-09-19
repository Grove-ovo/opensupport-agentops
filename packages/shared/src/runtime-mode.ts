import type { AgentIntent } from './agent.js';
import type { AgentPipelineRun } from './response.js';
import type { GateSeverity } from './risk.js';
import type { RuntimeMode } from './trace.js';
import type { PlatformCapabilities } from './platform.js';
import type { CommunicationTier, ConversationOccupancy } from './interaction-boundary.js';

export type RuntimeModeAction =
  | 'private_note'
  | 'create_approval'
  | 'public_reply'
  | 'handoff';

export type RuntimeModeReasonCode =
  | 'shadow_required'
  | 'assist_required'
  | 'auto_allowed'
  | 'risk_blocking'
  | 'risk_handoff_required'
  | 'risk_above_auto_threshold'
  | 'intent_not_auto_allowed'
  | 'grounding_missing'
  | 'proposal_unavailable'
  | 'ticket_budget_exceeded'
  | 'daily_budget_exceeded'
  | 'latency_exceeded'
  | 'platform_capability_ceiling'
  | 'clarification_limit_exceeded'
  | 'event_superseded'
  /** 会话存在待人工回复或正在编辑的草稿:暂停自动对客发送(指令 §11.3 L1)。 */
  | 'conversation_reply_pending'
  /** 会话已被人工接管:暂停自动发送与新的自动业务提交(指令 §8.3、§11.3 L2)。 */
  | 'conversation_human_owned';

export interface RuntimeModeConfig {
  id: string;
  tenant_id: string;
  version: number;
  allowed_auto_intents: AgentIntent[];
  max_auto_risk_severity: GateSeverity;
  max_auto_latency_ms: number;
  max_auto_cost_per_ticket: number;
  auto_downgrade_mode: Exclude<RuntimeMode, 'auto'>;
  is_active: boolean;
  config_hash: string;
}

export interface RuntimeModeDecisionInput {
  requested_mode: RuntimeMode;
  pipeline: AgentPipelineRun;
  config: RuntimeModeConfig;
  daily_budget_exceeded: boolean;
  // 平台能力声明(可选,缺省视为无约束)。
  // 有效运行模式不得高于 deriveModeCeiling 推导出的上限。
  platform_capabilities?: PlatformCapabilities;
  /**
   * 会话沟通占用(可选,缺省视为无占用)。
   *
   * 层级由场景规则、当前事实和控制状态共同决定:占用状态只能让沟通**更保守**,
   * 不能被配置放宽。业务审批**不**占用沟通权(指令 §11.3)。
   */
  conversation_occupancy?: ConversationOccupancy;
}

export interface RuntimeModeDecision {
  decision_id: string;
  tenant_id: string;
  trace_id: string;
  runtime_config_version_id: string;
  requested_mode: RuntimeMode;
  effective_mode: RuntimeMode;
  action: RuntimeModeAction;
  reason_codes: readonly RuntimeModeReasonCode[];
  blocking: boolean;
  /**
   * 生效沟通层级(指令 §4)。`shadow` 不对客发送,故为 null。
   * 业务动作授权层级(A0–A3)与沟通层级独立判断,不在此字段。
   */
  communication_tier: CommunicationTier | null;
  created_at: string;
}
