/** Versioned integration vocabulary. Provider payloads never cross this boundary. */
export type ResourceType = 'conversation' | 'message' | 'inbox' | 'contact'
  | 'customer' | 'order' | 'order_line' | 'shipment' | 'aftersales_request'
  | 'operation' | 'agent' | 'team' | 'attachment';

export interface ExternalRef {
  tenant_id: string;
  connection_id: string;
  resource_type: ResourceType;
  external_id: string;
}

export interface OperationProfile {
  operation: string;
  contract_version: string;
  effect: 'read' | 'conversation_write' | 'evidence_upload' | 'submit_for_review';
  enabled: boolean;
  required_scopes: readonly string[];
  completion: 'sync' | 'async' | 'either';
  idempotency: 'native_key' | 'unique_external_reference' | 'none';
  idempotency_retention_seconds: number | null;
  lookup: 'by_command_key' | 'by_external_reference' | 'resource_only' | 'none';
  consistency_window_seconds: number | null;
  callback: 'signed' | 'authenticated_bridge' | 'none';
  poll_supported: boolean;
  conditional_write: boolean;
  limits: { timeout_ms: number; max_attempts: number; max_concurrency: number };
  constraints_ref: string;
}

export interface ConnectionContext {
  tenant_id: string;
  connection_id: string;
  config_version: string;
}

export interface ConnectorCallContext extends ConnectionContext {
  store_scope_id: string;
  work_item_id: string;
  trace_id: string;
  request_id: string;
  deadline_at: string;
  auth_context_ref: string;
}

export interface ConnectorError {
  code: string;
  category: 'validation' | 'auth' | 'business' | 'conflict'
    | 'rate_limit' | 'transport' | 'provider' | 'unsupported';
  retryable: boolean;
  effect_outcome: 'not_applied' | 'unknown';
  retry_after_ms: number | null;
  provider_code: string | null;
  message_safe: string;
}

export type ConnectorQueryResult<T> =
  | { ok: true; data: T; observation_id: string }
  | { ok: false; error: ConnectorError };

export interface SubmissionReceipt {
  command_id: string;
  attempt_id: string;
  connection_id: string;
  status: 'applied' | 'accepted' | 'rejected' | 'outcome_unknown';
  operation_ref: ExternalRef | null;
  resource_ref: ExternalRef | null;
  external_request_key: string;
  observed_at: string;
  provider_request_id: string | null;
  error: ConnectorError | null;
}

export type ConnectionStatus = 'draft' | 'validating' | 'active' | 'error' | 'suspended' | 'revoked';
export type ConnectionHealth = 'healthy' | 'degraded' | 'unavailable' | 'unknown';
export type BusinessRouteOperation = 'order.read' | 'shipment.read' | 'aftersales.read' | 'aftersales.request.create';

/** References are tuples, never colon concatenations or numbers. */
export function externalRefKey(ref: ExternalRef): string {
  return JSON.stringify([ref.tenant_id, ref.connection_id, ref.resource_type, ref.external_id]);
}

export function isScopedExternalRef(
  value: unknown,
  scope: ConnectionContext,
  type: ResourceType,
): value is ExternalRef {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const ref = value as Partial<ExternalRef>;
  return ref.tenant_id === scope.tenant_id && ref.connection_id === scope.connection_id
    && ref.resource_type === type && typeof ref.external_id === 'string'
    && ref.external_id.length > 0 && ref.external_id.length <= 512
    && !/[\u0000-\u001f\u007f]/u.test(ref.external_id);
}

export function connectorError(
  code: string,
  category: ConnectorError['category'],
  effect: ConnectorError['effect_outcome'] = 'not_applied',
): ConnectorError {
  return { code, category, effect_outcome: effect, retryable: false,
    retry_after_ms: null, provider_code: null, message_safe: code };
}
