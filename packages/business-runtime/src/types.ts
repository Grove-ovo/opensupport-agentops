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
  readonly_context?: {
    connection_id: string;
    config_version: number;
    identity_binding_id: string;
    customer_id: string;
    order_id: string;
  };
  work_item_id: string;
  kind: 'public_reply' | 'business_action_plan';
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
