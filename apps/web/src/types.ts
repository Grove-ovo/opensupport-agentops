import type {
  OperatorPermission,
  OperatorRole,
  WorkbenchEntry,
} from '@opensupport/shared';

export type { OperatorPermission, OperatorRole, WorkbenchEntry };

export type ViewName =
  | 'overview'
  | 'traces'
  | 'approvals'
  | 'work-items'
  | 'releases'
  | 'knowledge'
  | 'tools'
  | 'settings';

export interface BusinessWork {
  id:string;tenant_id:string;kind:string;state:string;revision:number;conversation_id:string;
  connection_id:string;owner_queue:string;owner_user:string|null;next_action:string;reason_code:string|null;due_at:string;
  pending_action_kind:string|null;
  facts:{order_locator?:string;order_id?:string;line_id?:string;quantity?:number;description?:string;
    request_kind?:'damage_review'|'return_request';resolution_preference?:'review_only'|'refund'|'replacement';
    evidence_ids?:string[];missing_fields?:string[];reply_draft?:string;source_refs?:string[];
    query_result?:{order?:{display_number:string;order_status:string;payment_status:string;fulfillment_status:string;fetched_at:string;
      lines:{order_line_ref:{external_id:string};name:string;purchased_quantity:number;available_quantity:number|null}[]};
      shipments?:{status:string;tracking_masked?:string|null}[];
      policy_version?:string;sources?:string[];
      request?:{source_status:string;customer_visible_number:string|null;fetched_at:string}}};
}
export interface BusinessPlan {
  id:string;version:number;kind:string;state:string;snapshot_hash:string;expires_at:string;
  snapshot:{target_connection_id:string;store_scope_id:string;policy_version:string;reply_text:string|null;notification_template:string|null;
    execution_origin:string;evidence_hashes:Record<string,string>;
    draft:null|{order_id:string;customer_id:string;request_kind:string;description:string;resolution_preference:string;
      items:{order_line_id:string;quantity:number}[];evidence:{attachment_id:string;sha256:string}[]}};
}
// 回复辅助卡片(指令 §4.1):资料读模型,不对客发送,没有审批操作。
export interface AssistCard {
  work_item_id:string;version:number;
  customer:{contact_id:string|null;display:string|null};
  request:{summary:string;kind:string};
  materials:{label:string;value:string;certainty:'confirmed'|'customer_stated'|'unverified';
    source_ref:string|null;observed_at:string|null}[];
  to_verify:string[];
  sources:{ref:string;kind:'live'|'cache';fetched_at:string}[];
  updated_at:string;
}
// 回复草稿:唯一被发送的内容。发送的是草稿文字,不是辅助卡片内容。
export interface ReplyDraft {
  id:string;work_item_id:string;connection_id:string;version:number;body:string;body_hash:string;
  state:'editing'|'sending'|'sent'|'send_failed'|'send_outcome_unknown'|'discarded';
  author_id:string;command_id:string|null;sent_at:string|null;created_at:string;updated_at:string;
}
// 重新核实请求:辅助卡纠错入口的输入,是给 AI 的调查反馈。
export interface RequeryRequest {
  id:string;work_item_id:string;author_id:string;note:string;focus:string|null;
  state:'queued'|'running'|'completed'|'failed';outcome:string|null;
  created_at:string;completed_at:string|null;
}
export interface BusinessDetail {
  work:BusinessWork;
  conversation:{mode:string;control:string;revision:string};
  plans:Omit<BusinessPlan,'snapshot'>[];
  commands:{id:string;operation:string;state:string;reason_code:string|null;
    preview_text?:string|null;preview_hash?:string|null;sent_at?:string|null;
    receipt:null|{resource_ref?:{external_id:string}|null}}[];
  instructions:{id:string;action:string;state:string;checkpoint:string;reason_code:string|null}[];
  questions:{id:string;missing_fields:string[];state:string;requested_at:string|null;deadline_at:string|null}[];
  tracking:{id:string;state:string;next_poll_at?:string;source_status:string;owner_queue:string;due_at:string;version_hash:string}[];
}

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface Tenant {
  id: string;
  slug: string;
  display_name: string;
  status: 'active' | 'suspended' | 'archived';
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface Overview {
  active_conversations: number;
  auto_rate: number;
  approval_backlog: number;
  human_owned_conversations: number;
  p95_latency_ms: number;
  daily_cost: number;
  failure_count: number;
  workload: Array<{
    bucket: string;
    traces: number;
    p95_latency_ms: number;
    estimated_cost: number;
  }>;
}

export interface Trace {
  trace_id: string;
  tenant_id: string;
  ticket_id: string;
  conversation_id: string;
  message_id: string;
  runtime_mode: 'shadow' | 'assist' | 'auto';
  execution_state: string;
  intent: string | null;
  route: string | null;
  risk_level: string | null;
  risk_decision: string | null;
  final_action: string | null;
  latency_ms: number | null;
  estimated_cost: number;
  failure_bucket: string | null;
  created_at: string;
  updated_at: string;
}

export interface TraceDetail extends Trace {
  version_snapshot: Record<string, string>;
  retrieved_doc_ids: string[];
  tool_call_ids: string[];
  pii_categories: string[];
  transitions: Array<Record<string, unknown>>;
  llm_calls: Array<Record<string, unknown>>;
  runtime_decision: Record<string, unknown> | null;
  approval: Approval | null;
  deliveries: Array<Record<string, unknown>>;
}

export interface ApprovalEvidence {
  evidence_id: string;
  excerpt: string;
}

export interface Approval {
  approval_id: string;
  tenant_id: string;
  trace_id: string;
  state: 'pending' | 'approved' | 'edited' | 'rejected' | 'escalated' | 'expired';
  suggested_reply: string;
  evidence_refs: string[];
  evidence?: ApprovalEvidence[];
  tool_result_refs: string[];
  risk_reason: string;
  expires_at: string;
  approver_action: string | null;
  approver_id: string | null;
  edited_reply: string | null;
  edit_distance: number | null;
  action_at: string | null;
  created_at: string;
}

export interface ReleaseCandidate {
  candidate_id: string;
  tenant_id: string;
  state: 'draft' | 'evaluating' | 'failed' | 'shadow' | 'assist' | 'auto' | 'archived';
  agent_version_id: string;
  prompt_version_id: string;
  policy_version_id: string;
  model_config_version_id: string;
  replay_eval_run_id: string;
  security_eval_run_id: string;
  snapshot_hash: string;
  created_at: string;
  updated_at: string;
}

export interface ReleaseDetail extends ReleaseCandidate {
  transitions: Array<Record<string, unknown>>;
  gate_result: Record<string, unknown> | null;
  gate_decisions: Array<Record<string, unknown>>;
}

export interface Settings {
  tenant: Tenant;
  model_config: {
    id: string;
    version: number;
    provider: string;
    fast_model: string;
    strong_model: string;
    embedding_model: string;
    fallback_model: string;
    timeout_ms: number;
    max_cost_per_ticket: number;
    daily_budget: number;
    budget_currency: string;
    has_encrypted_api_key: boolean;
  } | null;
  chatwoot: {
    id: string;
    base_url: string;
    account_id: number;
    inbox_id: number | null;
    agent_bot_id: number | null;
    verification_status: string;
    runtime_mode: 'shadow' | 'assist' | 'auto';
    has_webhook_secret: boolean;
    has_api_token: boolean;
    webhook_secret_ref_hint: string | null;
    api_token_ref_hint: string | null;
  } | null;
}

export interface ApiFailure {
  error: { code: string; message: string };
}

export interface OperatorPrincipal {
  subject: string;
  display_name: string | null;
  email: string | null;
  /** 已授予的产品角色(operator / supervisor / admin)。 */
  roles: OperatorRole[];
  /**
   * 生效权限 = 角色派生 ∪ 显式授予。前端只用它来**呈现**入口;
   * 服务端仍会独立校验(指令 §3、§3.4)。
   */
  permissions: OperatorPermission[];
  /** 可进入的工作区,按默认优先级排序。 */
  workbenches: WorkbenchEntry[];
  default_workbench: WorkbenchEntry | null;
  /** 声明中既不是角色也不是权限的值,保留以便排障。 */
  unrecognized_roles: string[];
  /** 显式授权的租户范围。Admin 身份不再自动获得通配范围。 */
  tenant_ids: string[];
  admin: boolean;
}

export interface AuthSession {
  principal: OperatorPrincipal;
  csrf_token: string;
  expires_at: number;
}

export interface PolicyVersion {
  store_scope_ids?: readonly string[];
  id: string;
  tenant_id: string;
  version: number;
  name: string;
  status: 'draft' | 'published' | 'archived';
  content_hash: string;
  document_count: number;
  chunk_count: number;
  published_at: string | null;
  created_at: string;
}

export interface PolicyDocument {
  id: string;
  tenant_id: string;
  policy_version_id: string;
  source_key: string;
  title: string;
  media_type: string;
  content_hash: string;
  chunk_count: number;
  created_at: string;
}

export interface RetrievalSmokeTestResult {
  chunk_id: string;
  document_id: string;
  chunk_index: number;
  content: string;
  content_hash: string;
  score: number;
}

export interface ToolManifestEntry {
  name: string;
  version_id: string;
  description: string;
  risk_level: 'low' | 'medium' | 'high';
  timeout_ms: number;
  max_retries: number;
  required_permissions: string[];
  idempotent: boolean;
  dry_run: boolean;
}

export interface RiskRuleEntry {
  gate: string;
  reason_code: string;
  severity: string;
  recommendation: string;
  blocking: boolean;
  description: string;
}

export interface ToolDryRunResult {
  tool_name: string;
  status: 'succeeded' | 'failed' | 'duplicate';
  code: string;
  retryable: boolean;
  dry_run: boolean;
  data: Record<string, unknown> | null;
}
