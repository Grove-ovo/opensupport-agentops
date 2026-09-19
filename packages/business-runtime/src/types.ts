import type {
  CanonicalMessage,
  ConnectorCallContext,
  ConnectorQueryResult,
  ExternalRef,
  OperationProfile,
  SubmissionReceipt,
} from '@opensupport/shared';

export type WorkKind =
  | 'policy_answer'
  | 'order_lookup'
  | 'logistics_lookup'
  | 'damage_request'
  | 'aftersales_followup'
  | 'unknown'
  | 'unsupported';
export type WorkState =
  | 'collecting'
  | 'waiting_customer'
  | 'waiting_reply'
  | 'waiting_approval'
  | 'executing'
  | 'waiting_external'
  | 'needs_attention'
  | 'closed';
export type CommandState =
  | 'queued'
  | 'prechecking'
  | 'blocked'
  | 'cancelled_before_send'
  | 'sending'
  | 'awaiting_external'
  | 'confirming'
  | 'succeeded'
  | 'failed'
  | 'outcome_unknown'
  | 'suppressed';
export interface OperatorContext {
  tenant_id: string;
  actor_id: string;
  roles: readonly string[];
  idempotency_key: string;
  authority_expires_at: string;
}
export interface ConversationRow {
  tenant_id: string;
  connection_id: string;
  conversation_id: string;
  inbox_id: string;
  contact_id: string | null;
  store_scope_id: string | null;
  mode: 'shadow' | 'assist' | 'auto';
  control: 'bot_active' | 'human_owned' | 'paused';
  generation: string;
  ownership_epoch: string;
  revision: string;
  owner_queue: string;
  snapshot_hash: string | null;
  source_revision: string | null;
}
export interface SupportEvent {
  conversation_ref: ExternalRef;
  message_ref: ExternalRef;
  inbox_ref: ExternalRef;
  contact_ref: ExternalRef | null;
  kind:
    | 'message.created'
    | 'message.updated'
    | 'conversation.status_changed'
    | 'conversation.assignment_changed';
  actor: CanonicalMessage['actor']['kind'];
  visibility: 'public' | 'internal';
  text: string;
  attachments: ExternalRef[];
  source_revision: string;
  source_timestamp: string | null;
  source_status: string | null;
  delivery_ref: string;
  origin_ref: string | null;
  question_ref: string | null;
}
export interface WorkFacts {
  order_locator?: string;
  order_id?: string;
  line_id?: string;
  quantity?: number;
  description?: string;
  request_id?: string;
  resolution_preference?: 'review_only' | 'refund' | 'replacement';
  request_kind?: 'damage_review' | 'return_request';
  evidence_ids?: string[];
  missing_fields?: string[];
  query_result?: unknown;
  reply_draft?: string;
  source_refs?: string[];
}
export interface TaskProposal {
  kind: WorkKind;
  issue_key: string;
  facts: WorkFacts;
  work_item_id?: string;
  intent: 'new' | 'supplement' | 'thanks' | 'withdraw';
}
export interface WorkItem {
  id: string;
  tenant_id: string;
  connection_id: string;
  conversation_id: string;
  contact_id: string | null;
  store_scope_id: string | null;
  kind: WorkKind;
  issue_key: string;
  revision: number;
  generation: string;
  state: WorkState;
  pending_action_kind: 'reply' | 'aftersales_create' | null;
  facts_ciphertext: string;
  reason_code: string | null;
  resolution_code: string | null;
  owner_queue: string;
  owner_user: string | null;
  next_action: string;
  due_at: string;
  parent_id: string | null;
  result_refs: unknown[];
  closed_at: string | null;
}
export interface SourceSnapshot {
  observation_id: string;
  source_ref: ExternalRef;
  source_kind: 'live' | 'cache';
  fetched_at: string;
  source_updated_at: string | null;
  source_version: string | null;
}
export interface OrderLine {
  order_line_ref: ExternalRef;
  name: string;
  sku: string | null;
  purchased_quantity: number;
  fulfilled_quantity: number;
  reserved_quantity: number | null;
  available_quantity: number | null;
  source_line_mapping_ref: string | null;
}
export interface OrderSnapshot extends SourceSnapshot {
  order_ref: ExternalRef;
  customer_ref: ExternalRef;
  display_number: string;
  currency: string;
  order_status: string;
  payment_status: string;
  fulfillment_status: string;
  lines: OrderLine[];
}
export interface AccessProof {
  status: 'authorized' | 'denied' | 'unverified';
  proof_id: string | null;
  order_ref: ExternalRef | null;
  customer_ref: ExternalRef | null;
  expires_at: string | null;
}
export interface AuthorizedOrder {
  order_ref: ExternalRef;
  customer_ref: ExternalRef;
  proof_id: string;
  proof_expires_at: string;
}
export interface ShipmentSnapshot extends SourceSnapshot {
  shipment_ref: ExternalRef;
  order_ref: ExternalRef;
  line_ids: string[];
  status: string;
  carrier: string | null;
  tracking_masked: string | null;
  fact_at: string | null;
}
export interface Page<T> {
  items: T[];
  next_cursor: string | null;
  has_more: boolean;
}
export interface EligibilitySnapshot extends SourceSnapshot {
  status: 'eligible' | 'ineligible' | 'unknown';
  available_quantity: number | null;
  reason_codes: string[];
  missing_fields: string[];
  rule_version: string;
}
export interface AftersalesSnapshot extends SourceSnapshot {
  request_ref: ExternalRef;
  order_ref: ExternalRef;
  customer_ref: ExternalRef;
  line_id: string;
  quantity: number;
  request_kind: 'damage_review' | 'return_request';
  status:
    | 'requested'
    | 'in_review'
    | 'approved'
    | 'rejected'
    | 'processing'
    | 'completed'
    | 'cancelled'
    | 'unknown';
  source_status: string;
  external_request_key: string | null;
  customer_visible_number: string | null;
}
export interface BusinessProfile {
  shopify?: {return_reason_definition_id:string; submission_strategy:'single_attempt_reconcile'};
  version: string;
  api_version: string;
  operation: OperationProfile;
  request_kind: 'damage_review' | 'return_request';
  evidence_mode:
    | 'authenticated_reference'
    | 'internal_review_record'
    | 'external_attachment';
  requires_evidence: boolean;
  allows_unknown_eligibility: boolean;
  policy_version: string;
  semantics_evidence_ref: string;
}
export interface AftersalesDraft {
  store_scope_id: string;
  customer_id: string;
  order_id: string;
  request_kind: 'damage_review' | 'return_request';
  items: [{ order_line_id: string; quantity: number }];
  reason_code: 'product_damaged';
  description: string;
  resolution_preference: 'review_only' | 'refund' | 'replacement';
  evidence: { attachment_id: string; sha256: string }[];
  preconditions: {
    order_version: string | null;
    eligibility_observation_id: string;
  };
  source: { work_item_id: string; conversation_reference: string };
}
export interface BusinessSubmission extends AftersalesDraft {
  schema_version: '1.0';
  command_id: string;
  external_request_key: string;
}
export interface SubmissionObservation {
  status:
    | 'found_unique'
    | 'not_found_yet'
    | 'ambiguous'
    | 'confirmed_not_applied'
    | 'unknown';
  resource_ref: ExternalRef | null;
  operation_ref: ExternalRef | null;
  external_request_key: string;
  evidence_ref: string | null;
  observed_at: string;
}
export interface BusinessPort {
  verifyOrderAccess(
    ctx: ConnectorCallContext,
    input: {
      identity_binding_id: string;
      customer_id: string;
      order_locator: string;
    },
  ): Promise<ConnectorQueryResult<AccessProof>>;
  findOrders(
    ctx: ConnectorCallContext,
    input: {
      customer_ref: ExternalRef;
      identity_binding_id: string;
      cursor: string | null;
      limit: number;
    },
  ): Promise<ConnectorQueryResult<Page<OrderSnapshot>>>;
  getOrder(
    ctx: ConnectorCallContext,
    input: AuthorizedOrder,
  ): Promise<ConnectorQueryResult<OrderSnapshot>>;
  getShipments(
    ctx: ConnectorCallContext,
    input: AuthorizedOrder,
  ): Promise<ConnectorQueryResult<Page<ShipmentSnapshot>>>;
  checkEligibility(
    ctx: ConnectorCallContext,
    input: AuthorizedOrder & { line_id: string; quantity: number },
  ): Promise<ConnectorQueryResult<EligibilitySnapshot>>;
  findRequests(
    ctx: ConnectorCallContext,
    input: AuthorizedOrder,
  ): Promise<ConnectorQueryResult<Page<AftersalesSnapshot>>>;
  validateRequest(
    ctx: ConnectorCallContext,
    input: AftersalesDraft,
  ): Promise<
    ConnectorQueryResult<{
      valid: boolean;
      missing_fields: string[];
      unsupported_semantics: string[];
    }>
  >;
  createRequest(
    ctx: ConnectorCallContext,
    input: BusinessSubmission,
  ): Promise<SubmissionReceipt>;
  getRequest(
    ctx: ConnectorCallContext,
    input: { request_ref: ExternalRef; customer_ref: ExternalRef },
  ): Promise<ConnectorQueryResult<AftersalesSnapshot>>;
  lookupSubmission(
    ctx: ConnectorCallContext,
    input: { external_request_key: string; operation_ref: ExternalRef | null },
  ): Promise<ConnectorQueryResult<SubmissionObservation>>;
}
export interface PlanSnapshot {
  policy_context?: { policy_version: string };
  readonly_context?: {
    connection_id: string;
    config_version: number;
    identity_binding_id: string;
    customer_id: string;
    order_id: string;
  };
  work_item_id: string;
  /**
   * 快照类型。
   *
   * - `business_action_plan`:待审核的业务方案,落 business_plans,可批准执行。
   * - `reply_dispatch`:客服草稿的发送快照,**不是**业务方案、不落 business_plans、
   *   不参与审批,只承载"发送这段草稿文字"所需的上下文(指令 §4.1)。
   *
   * 历史行仍可能为 `public_reply`(回复审批时代的遗留),已全部作废,不再可执行。
   */
  kind: 'reply_dispatch' | 'business_action_plan';
  conversation_ref: ExternalRef;
  store_scope_id: string;
  target_connection_id: string;
  connection_version: number;
  conversation_connection_version: number;
  identity_binding_id: string | null;
  identity_expires_at: string | null;
  customer_id: string | null;
  generation: string;
  ownership_epoch: string;
  external_snapshot: string;
  ownership_fingerprint: string;
  policy_version: string;
  profile: BusinessProfile | null;
  draft: AftersalesDraft | null;
  facts_hash: string;
  facts_observations: string[];
  evidence_hashes: Record<string, string>;
  reply_text: string | null;
  notification_template: string | null;
  execution_origin: 'autonomous' | 'operator_directed';
  created_at: string;
}
// ---------------------------------------------------------------------------
// P0.2 回复路径:辅助卡片与草稿是两个独立实体(指令 §4.1、§4.2)。
// 辅助卡片仅供客服判断,不对客发送;草稿是唯一被发送的内容。
// ---------------------------------------------------------------------------

export type ReplyDraftState =
  | 'editing'
  | 'sending'
  | 'sent'
  | 'send_failed'
  | 'send_outcome_unknown'
  | 'discarded';

export interface ReplyDraft {
  id: string;
  work_item_id: string;
  connection_id: string;
  version: number;
  /** 客服组织的对客文字。发送的就是这段文字,而不是辅助卡片内容。 */
  body: string;
  /** 草稿正文哈希。发送时必须原样回传,用于拒绝陈旧操作。 */
  body_hash: string;
  state: ReplyDraftState;
  author_id: string;
  command_id: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * 资料确定性(指令 §4.2):必须区分已确认事实、客户陈述和待核实信息,
 * 并保留资料来源与查询时间。未核实的结论不能作为业务执行依据。
 */
export type AssistMaterialCertainty = 'confirmed' | 'customer_stated' | 'unverified';

export interface AssistMaterial {
  label: string;
  value: string;
  certainty: AssistMaterialCertainty;
  /** 资料来源引用;待核实项可为 null。 */
  source_ref: string | null;
  /** 查询时间;待核实项可为 null。 */
  observed_at: string | null;
}

export interface AssistCardSource {
  ref: string;
  kind: 'live' | 'cache';
  fetched_at: string;
}

/**
 * 回复辅助卡片。展示客户信息、客户要求、查到的订单/物流/售后资料、
 * 来源与待核实事项。**不是** AI 生成的待批准回复,内容不会直接发送给客户。
 * 该模板不提供审批或"退回拟案"操作。
 */
export interface AssistCard {
  work_item_id: string;
  version: number;
  customer: { contact_id: string | null; display: string | null };
  request: { summary: string; kind: WorkKind };
  materials: AssistMaterial[];
  /** 待核实事项:客服需要补充或重新查询的内容。 */
  to_verify: string[];
  sources: AssistCardSource[];
  updated_at: string;
}

/**
 * 重新核实请求(辅助卡纠错入口)。这是给 AI 的调查反馈,不是对客回复,
 * 也不直接修改已确认的订单数据。
 */
export interface RequeryRequest {
  id: string;
  work_item_id: string;
  author_id: string;
  note: string;
  focus: string | null;
  state: 'queued' | 'running' | 'completed' | 'failed';
  outcome: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface CommandRow {
  id: string;
  tenant_id: string;
  work_item_id: string;
  connection_id: string;
  operation: string;
  logical_key: string;
  input_hash: string;
  payload_ciphertext: string;
  state: CommandState;
  lease_token: string | null;
  fence: string;
  plan_id: string | null;
  grant_id: string | null;
  instruction_id: string | null;
  parent_command_id?: string | null;
  receipt: SubmissionReceipt | null;
  sent_at: string | null;
  reconcile_deadline: string | null;
  reason_code: string | null;
}
