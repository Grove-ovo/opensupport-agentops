import type {
  ConnectionContext,
  ConnectorCallContext,
  ConnectorQueryResult,
  ExternalRef,
  OperationProfile,
  SubmissionReceipt,
} from './connectors.js';
import type { PlatformCapabilities } from './platform.js';

export type ConversationStatus = 'open' | 'pending' | 'resolved' | 'unknown';
export interface CanonicalMessage {
  message_ref: ExternalRef;
  conversation_ref: ExternalRef;
  actor: {
    kind:
      | 'customer'
      | 'operator'
      | 'self_agent'
      | 'external_bot'
      | 'system'
      | 'unknown';
    ref: ExternalRef | null;
  };
  visibility: 'public' | 'internal';
  content: { kind: 'text' | 'attachment' | 'unsupported'; text: string | null };
  attachment_refs: ExternalRef[];
  created_at: string;
  updated_at: string | null;
  source_revision: string | null;
  origin_ref: string | null;
  transport_status: 'sent' | 'delivered' | 'read' | 'failed' | 'unknown';
}
export interface PlatformConversationContext {
  conversation_ref: ExternalRef;
  inbox_ref: ExternalRef;
  contact_ref: ExternalRef | null;
  channel: string;
  status: ConversationStatus;
  source_status: string;
  assignee_ref: ExternalRef | null;
  team_ref: ExternalRef | null;
  can_reply: boolean;
  messages: CanonicalMessage[];
  pagination: {
    next_cursor: string | null;
    direction: 'before' | 'after';
    has_more: boolean;
  };
  snapshot_ref: string;
  observed_at: string;
  source_revision: string | null;
  completeness: 'complete' | 'bounded' | 'unavailable';
}
export interface ConversationCapabilities {
  operations: readonly OperationProfile[];
  roles: readonly CanonicalMessage['actor']['kind'][];
  statuses: readonly ConversationStatus[];
  content_types: readonly string[];
  max_text_length: number;
  history_pagination: boolean;
  internal_visibility: boolean;
  delivery_lookup: 'bounded_history' | 'message_id' | 'none';
  atomic_handoff: boolean;
}
export interface LoadContextInput {
  conversation_ref: ExternalRef;
  cursor?: { direction: 'before' | 'after'; value: string };
  limit?: number;
  include_internal: boolean;
}
/** Constructed by the core after authorization, never copied from model output. */
export interface ConversationCommand {
  command_id: string;
  idempotency_key: string;
  conversation_ref: ExternalRef;
  work_item_ids: readonly string[];
  expected_generation: number;
  expected_ownership_epoch: number;
  expected_snapshot: string;
  authorization_ref: string;
  execution_origin: 'autonomous' | 'operator_directed';
  instruction_id: string | null;
  deadline_at: string;
}
export interface SendMessageCommand extends ConversationCommand {
  visibility: 'public' | 'internal';
  content: string;
  content_hash: string;
  origin_ref: string;
}
export interface AssignConversationCommand extends ConversationCommand {
  target_agent_ref: ExternalRef | null;
  target_team_ref: ExternalRef | null;
}
export interface SetConversationStatusCommand extends ConversationCommand {
  target_status: 'open' | 'pending' | 'resolved';
}
export interface HandoffCommand {
  command_id: string;
  conversation_ref: ExternalRef;
  pause_authorization_ref: string;
  owner_queue: string;
  assignment: AssignConversationCommand;
  status: SetConversationStatusCommand;
  internal_note: SendMessageCommand;
}
export interface HandoffReceipt {
  command_id: string;
  paused_locally: boolean;
  status: 'completed' | 'partial' | 'failed';
  owner_queue: string;
  steps: {
    assignment: SubmissionReceipt;
    status: SubmissionReceipt;
    internal_note: SubmissionReceipt;
  };
}
export interface DeliveryLookup {
  command_id: string;
  conversation_ref: ExternalRef;
  provider_message_ref: ExternalRef | null;
  origin_ref: string | null;
  from: string;
  to: string;
}
export interface DeliveryObservation {
  observation_id: string;
  message_ref: ExternalRef | null;
  submission: 'created' | 'not_found' | 'unknown';
  transport_status: CanonicalMessage['transport_status'];
  observed_at: string;
  verification:
    | 'persisted_message_id'
    | 'trusted_origin'
    | 'bounded_history_inconclusive';
}
export interface ConversationPlatformPort {
  readonly platform: string;
  /** Legacy static surface is retained, but cannot grant connection-level writes. */
  capabilities(): PlatformCapabilities;
  getCapabilities(
    ctx: ConnectionContext,
  ): Promise<ConnectorQueryResult<ConversationCapabilities>>;
  loadContext(
    ctx: ConnectorCallContext,
    input: LoadContextInput,
  ): Promise<ConnectorQueryResult<PlatformConversationContext>>;
  sendMessage(
    ctx: ConnectorCallContext,
    command: SendMessageCommand,
  ): Promise<SubmissionReceipt>;
  assignConversation(
    ctx: ConnectorCallContext,
    command: AssignConversationCommand,
  ): Promise<SubmissionReceipt>;
  setConversationStatus(
    ctx: ConnectorCallContext,
    command: SetConversationStatusCommand,
  ): Promise<SubmissionReceipt>;
  requestHandoff(
    ctx: ConnectorCallContext,
    command: HandoffCommand,
  ): Promise<HandoffReceipt>;
  lookupDelivery(
    ctx: ConnectorCallContext,
    input: DeliveryLookup,
  ): Promise<ConnectorQueryResult<DeliveryObservation>>;
}

/** Trusted core boundary. The production implementation must durably claim the
 * exact command, check authorization/mode/generation/epoch, and persist the
 * returned receipt before acknowledging it. It must not call attempt again for
 * applied/unknown commands. Adapters do not replace this coordinator with a
 * boolean `approved` supplied by callers. */
export interface ConversationExecutionCoordinator {
  /** Verify a saved provider message ID or command-bound origin and the trusted
   * outbound creator. A custom marker alone is not sufficient evidence. */
  ownsMessage(
    ctx: ConnectorCallContext,
    message: CanonicalMessage,
  ): Promise<boolean>;
  execute(
    ctx: ConnectorCallContext,
    command: ConversationCommand,
    operation: string,
    attempt: (attemptId: string) => Promise<SubmissionReceipt>,
  ): Promise<SubmissionReceipt>;
  isPaused(
    ctx: ConnectorCallContext,
    conversation: ExternalRef,
    pauseAuthorizationRef: string,
  ): Promise<boolean>;
  ownsDelivery(
    ctx: ConnectorCallContext,
    input: DeliveryLookup,
    message: CanonicalMessage,
  ): Promise<boolean>;
}
