import { randomUUID } from 'node:crypto';
import {
  connectorError,
  evaluateChatwootBaseUrl,
  isScopedExternalRef,
  type ChatwootUrlPolicy,
  type ConnectorCallContext,
  type ConnectorQueryResult,
  type ExternalRef,
  type SubmissionReceipt,
} from '@opensupport/shared';
import type {
  AccessProof,
  AftersalesDraft,
  AftersalesSnapshot,
  AuthorizedOrder,
  BusinessPort,
  BusinessProfile,
  BusinessSubmission,
  EligibilitySnapshot,
  OrderSnapshot,
  Page,
  ShipmentSnapshot,
  SourceSnapshot,
  SubmissionObservation,
} from './types.js';
import {
  BusinessError,
  choice,
  integer,
  object,
  stringArray,
  text,
  timestamp,
} from './validation.js';
export interface BridgeConnection {
  tenant_id: string;
  id: string;
  base_url: string;
  config_version: number;
  status: string;
  credential_ref: string;
  write_enabled: boolean;
  profile: BusinessProfile | null;
}
export interface BridgeOptions {
  loadConnection(tenant: string, id: string): Promise<BridgeConnection | null>;
  resolveSecret(ref: string, tenant: string): string | Promise<string>;
  urlPolicy: ChatwootUrlPolicy;
  fetcher?: typeof fetch;
}
class BridgeFailure extends BusinessError {
  constructor(
    code: string,
    readonly unknownEffect = false,
  ) {
    super(code, 502);
  }
}
/** The reference REST protocol uses provider-owned opaque IDs; every canonical
 * reference is rebuilt locally from the authenticated connection. */
export class RestBusinessBridge implements BusinessPort {
  constructor(private readonly options: BridgeOptions) {}
  async verifyOrderAccess(
    ctx: ConnectorCallContext,
    input: {
      identity_binding_id: string;
      customer_id: string;
      order_locator: string;
    },
  ): Promise<ConnectorQueryResult<AccessProof>> {
    return this.query(async () => {
      const raw = object(
        await this.call(ctx, '/v1/order-access/verify', 'POST', input),
      );
      if (raw.status !== 'authorized')
        return {
          status: 'unverified',
          proof_id: null,
          order_ref: null,
          customer_ref: null,
          expires_at: null,
        };
      if (text(raw.customer_id) !== input.customer_id)
        throw new BusinessError('identity_unverified', 403);
      const expires = timestamp(raw.expires_at);
      if (Date.parse(expires) <= Date.now())
        throw new BusinessError('identity_unverified', 403);
      return {
        status: 'authorized',
        proof_id: text(raw.proof_id),
        order_ref: this.ref(ctx, 'order', raw.order_id),
        customer_ref: this.ref(ctx, 'customer', raw.customer_id),
        expires_at: expires,
      };
    });
  }
  async findOrders(
    ctx: ConnectorCallContext,
    input: {
      customer_ref: ExternalRef;
      identity_binding_id: string;
      cursor: string | null;
      limit: number;
    },
  ): Promise<ConnectorQueryResult<Page<OrderSnapshot>>> {
    return this.query(async () => {
      this.scoped(ctx, input.customer_ref, 'customer');
      integer(input.limit, 1, 20);
      const params = new URLSearchParams({
        customer_id: input.customer_ref.external_id,
        identity_binding_id: text(input.identity_binding_id),
        limit: String(input.limit),
      });
      if (input.cursor) params.set('cursor', text(input.cursor));
      return this.page(
        await this.call(ctx, '/v1/orders?' + params.toString(), 'GET'),
        (v) => this.order(ctx, v, input.customer_ref.external_id),
      );
    });
  }
  async getOrder(
    ctx: ConnectorCallContext,
    input: AuthorizedOrder,
  ): Promise<ConnectorQueryResult<OrderSnapshot>> {
    return this.query(async () => {
      this.authorized(ctx, input);
      const result = this.order(
        ctx,
        await this.call(
          ctx,
          `/v1/orders/${encodeURIComponent(input.order_ref.external_id)}`,
          'GET',
          undefined,
          input,
        ),
        input.customer_ref.external_id,
      );
      if (result.order_ref.external_id !== input.order_ref.external_id)
        throw new BusinessError('identity_unverified', 403);
      return result;
    });
  }
  async getShipments(
    ctx: ConnectorCallContext,
    input: AuthorizedOrder,
  ): Promise<ConnectorQueryResult<Page<ShipmentSnapshot>>> {
    return this.query(async () => {
      this.authorized(ctx, input);
      return this.page(
        await this.call(
          ctx,
          `/v1/orders/${encodeURIComponent(input.order_ref.external_id)}/shipments`,
          'GET',
          undefined,
          input,
        ),
        (v) => {
          const r = object(v);
          this.matches(r.order_id, input.order_ref.external_id);
          return {
            ...this.source(ctx, 'shipment', r),
            shipment_ref: this.ref(ctx, 'shipment', r.id),
            order_ref: input.order_ref,
            line_ids: stringArray(r.line_ids, 100),
            status: text(r.status),
            carrier: this.nullText(r.carrier),
            tracking_masked: this.nullText(r.tracking_masked),
            fact_at: r.fact_at === null ? null : timestamp(r.fact_at),
          };
        },
      );
    });
  }
  async checkEligibility(
    ctx: ConnectorCallContext,
    input: AuthorizedOrder & { line_id: string; quantity: number },
  ): Promise<ConnectorQueryResult<EligibilitySnapshot>> {
    return this.query(async () => {
      this.authorized(ctx, input);
      integer(input.quantity, 1);
      const r = object(
        await this.call(
          ctx,
          `/v1/orders/${encodeURIComponent(input.order_ref.external_id)}/aftersales-eligibility?line_id=${encodeURIComponent(text(input.line_id))}&quantity=${input.quantity}`,
          'GET',
          undefined,
          input,
        ),
      );
      this.matches(r.order_id, input.order_ref.external_id);
      this.matches(r.line_id, input.line_id);
      return {
        ...this.source(ctx, 'order', r, input.order_ref.external_id),
        status: choice(r.status, ['eligible', 'ineligible', 'unknown']),
        available_quantity:
          r.available_quantity === null ? null : integer(r.available_quantity),
        reason_codes: stringArray(r.reason_codes),
        missing_fields: stringArray(r.missing_fields),
        rule_version: text(r.rule_version),
      };
    });
  }
  async findRequests(
    ctx: ConnectorCallContext,
    input: AuthorizedOrder,
  ): Promise<ConnectorQueryResult<Page<AftersalesSnapshot>>> {
    return this.query(async () => {
      this.authorized(ctx, input);
      return this.page(
        await this.call(
          ctx,
          `/v1/orders/${encodeURIComponent(input.order_ref.external_id)}/aftersales-requests`,
          'GET',
          undefined,
          input,
        ),
        (v) => {
          const result = this.aftersales(ctx, v);
          this.matches(
            result.order_ref.external_id,
            input.order_ref.external_id,
          );
          this.matches(
            result.customer_ref.external_id,
            input.customer_ref.external_id,
          );
          return result;
        },
      );
    });
  }
  async validateRequest(
    ctx: ConnectorCallContext,
    input: AftersalesDraft,
  ): Promise<
    ConnectorQueryResult<{
      valid: boolean;
      missing_fields: string[];
      unsupported_semantics: string[];
    }>
  > {
    return this.query(async () => {
      validateDraft(input);
      const r = object(
        await this.call(ctx, '/v1/aftersales-requests/validate', 'POST', input),
      );
      if (typeof r.valid !== 'boolean')
        throw new BusinessError('invalid_response');
      return {
        valid: r.valid,
        missing_fields: stringArray(r.missing_fields),
        unsupported_semantics: stringArray(r.unsupported_semantics),
      };
    });
  }
  async createRequest(
    ctx: ConnectorCallContext,
    input: BusinessSubmission,
  ): Promise<SubmissionReceipt> {
    const receipt = (
      status: SubmissionReceipt['status'],
      resource: ExternalRef | null,
      operation: ExternalRef | null,
      code: string | null,
    ): SubmissionReceipt => ({
      command_id: input.command_id,
      attempt_id: ctx.request_id,
      connection_id: ctx.connection_id,
      status,
      resource_ref: resource,
      operation_ref: operation,
      external_request_key: input.external_request_key,
      observed_at: new Date().toISOString(),
      provider_request_id: null,
      error: code
        ? connectorError(
            code,
            'provider',
            status === 'outcome_unknown' ? 'unknown' : 'not_applied',
          )
        : null,
    });
    let started = false;
    try {
      object(input, [
        'schema_version',
        'command_id',
        'external_request_key',
        'store_scope_id',
        'customer_id',
        'order_id',
        'request_kind',
        'items',
        'reason_code',
        'description',
        'resolution_preference',
        'evidence',
        'preconditions',
        'source',
      ]);
      const { schema_version, command_id, external_request_key, ...draft } =
        input;
      validateDraft(draft);
      if (
        schema_version !== '1.0' ||
        draft.store_scope_id !== ctx.store_scope_id
      )
        throw new BusinessError('invalid_schema', 400);
      text(command_id);
      text(external_request_key);
      const c = await this.connection(ctx);
      if (!c.write_enabled || !c.profile)
        throw new BusinessError('write_disabled', 403);
      validateBusinessProfile(c.profile);
      if (c.profile.request_kind !== draft.request_kind)
        throw new BusinessError('unsupported_semantics', 422);
      started = true;
      const r = object(
        await this.call(
          ctx,
          '/v1/aftersales-requests',
          'POST',
          input,
          undefined,
          true,
        ),
      );
      if (
        r.schema_version !== '1.0' ||
        r.command_id !== command_id ||
        r.external_request_key !== external_request_key
      )
        throw new BridgeFailure('invalid_response', true);
      if (r.submission_status === 'applied') {
        const resource = object(r.resource);
        return receipt(
          'applied',
          this.ref(ctx, 'aftersales_request', resource.id),
          r.operation_id ? this.ref(ctx, 'operation', r.operation_id) : null,
          null,
        );
      }
      if (
        r.submission_status === 'accepted' &&
        typeof r.operation_id === 'string'
      )
        return receipt(
          'accepted',
          null,
          this.ref(ctx, 'operation', r.operation_id),
          null,
        );
      throw new BridgeFailure('invalid_response', true);
    } catch (e) {
      const unknown = e instanceof BridgeFailure ? e.unknownEffect : started;
      return receipt(
        unknown ? 'outcome_unknown' : 'rejected',
        null,
        null,
        e instanceof BusinessError ? e.code : 'unavailable',
      );
    }
  }
  async getRequest(
    ctx: ConnectorCallContext,
    input: { request_ref: ExternalRef; customer_ref: ExternalRef },
  ): Promise<ConnectorQueryResult<AftersalesSnapshot>> {
    return this.query(async () => {
      this.scoped(ctx, input.request_ref, 'aftersales_request');
      this.scoped(ctx, input.customer_ref, 'customer');
      const r = this.aftersales(
        ctx,
        await this.call(
          ctx,
          `/v1/aftersales-requests/${encodeURIComponent(input.request_ref.external_id)}?customer_id=${encodeURIComponent(input.customer_ref.external_id)}`,
          'GET',
        ),
      );
      this.matches(r.request_ref.external_id, input.request_ref.external_id);
      this.matches(r.customer_ref.external_id, input.customer_ref.external_id);
      return r;
    });
  }
  async lookupSubmission(
    ctx: ConnectorCallContext,
    input: { external_request_key: string; operation_ref: ExternalRef | null },
  ): Promise<ConnectorQueryResult<SubmissionObservation>> {
    return this.query(async () => {
      if (input.operation_ref)
        this.scoped(ctx, input.operation_ref, 'operation');
      const path = input.operation_ref
        ? `/v1/operations/${encodeURIComponent(input.operation_ref.external_id)}`
        : `/v1/operations?request_key=${encodeURIComponent(text(input.external_request_key))}`;
      const r = object(await this.call(ctx, path, 'GET'));
      this.matches(r.external_request_key, input.external_request_key);
      const status = choice(r.status, [
        'found_unique',
        'not_found_yet',
        'ambiguous',
        'confirmed_not_applied',
        'unknown',
      ]);
      const resource = r.resource_id
        ? this.ref(ctx, 'aftersales_request', r.resource_id)
        : null;
      const evidence = this.nullText(r.evidence_ref);
      if (
        (status === 'found_unique' && !resource) ||
        (status === 'confirmed_not_applied' && !evidence)
      )
        throw new BusinessError('invalid_response');
      return {
        status,
        resource_ref: resource,
        operation_ref: r.operation_id
          ? this.ref(ctx, 'operation', r.operation_id)
          : null,
        external_request_key: input.external_request_key,
        evidence_ref: evidence,
        observed_at: new Date().toISOString(),
      };
    });
  }
  private source(
    ctx: ConnectorCallContext,
    type: ExternalRef['resource_type'],
    r: Record<string, unknown>,
    id?: string,
  ): SourceSnapshot {
    return {
      observation_id: randomUUID(),
      source_ref: this.ref(ctx, type, id ?? r.id),
      source_kind: 'live',
      fetched_at: new Date().toISOString(),
      source_updated_at:
        r.source_updated_at === null ? null : timestamp(r.source_updated_at),
      source_version: this.nullText(r.source_version),
    };
  }
  private order(
    ctx: ConnectorCallContext,
    value: unknown,
    customer: string,
  ): OrderSnapshot {
    const r = object(value);
    this.matches(r.customer_id, customer);
    if (!Array.isArray(r.lines) || r.lines.length > 1000)
      throw new BusinessError('invalid_response');
    const lines = r.lines.map((v: unknown) => {
      const l = object(v);
      return {
        order_line_ref: this.ref(ctx, 'order_line', l.id),
        name: text(l.name, 1000),
        sku: this.nullText(l.sku),
        purchased_quantity: integer(l.purchased_quantity),
        fulfilled_quantity: integer(l.fulfilled_quantity),
        reserved_quantity:
          l.reserved_quantity === null ? null : integer(l.reserved_quantity),
        available_quantity:
          l.available_quantity === null ? null : integer(l.available_quantity),
        source_line_mapping_ref: this.nullText(l.source_line_mapping_ref),
      };
    });
    if (
      new Set(lines.map((l) => l.order_line_ref.external_id)).size !==
      lines.length
    )
      throw new BusinessError('invalid_response');
    return {
      ...this.source(ctx, 'order', r),
      order_ref: this.ref(ctx, 'order', r.id),
      customer_ref: this.ref(ctx, 'customer', r.customer_id),
      display_number: text(r.display_number),
      currency: text(r.currency, 3),
      order_status: text(r.order_status),
      payment_status: text(r.payment_status),
      fulfillment_status: text(r.fulfillment_status),
      lines,
    };
  }
  private aftersales(
    ctx: ConnectorCallContext,
    value: unknown,
  ): AftersalesSnapshot {
    const r = object(value);
    const states = [
      'requested',
      'in_review',
      'approved',
      'rejected',
      'processing',
      'completed',
      'cancelled',
      'unknown',
    ] as const;
    return {
      ...this.source(ctx, 'aftersales_request', r),
      request_ref: this.ref(ctx, 'aftersales_request', r.id),
      order_ref: this.ref(ctx, 'order', r.order_id),
      customer_ref: this.ref(ctx, 'customer', r.customer_id),
      line_id: text(r.line_id),
      quantity: integer(r.quantity, 1),
      request_kind: choice(r.request_kind, ['damage_review', 'return_request']),
      status: states.includes(r.status as (typeof states)[number])
        ? (r.status as (typeof states)[number])
        : 'unknown',
      source_status: text(r.source_status),
      external_request_key: this.nullText(r.external_request_key),
      customer_visible_number: this.nullText(r.customer_visible_number),
    };
  }
  private page<T>(value: unknown, parse: (v: unknown) => T): Page<T> {
    const r = object(value);
    if (
      !Array.isArray(r.items) ||
      r.items.length > 20 ||
      typeof r.has_more !== 'boolean'
    )
      throw new BusinessError('invalid_response');
    const cursor = this.nullText(r.next_cursor);
    if (r.has_more && !cursor) throw new BusinessError('invalid_response');
    return {
      items: r.items.map(parse),
      next_cursor: cursor,
      has_more: r.has_more,
    };
  }
  private matches(value: unknown, expected: string) {
    if (text(value) !== expected)
      throw new BusinessError('identity_unverified', 403);
  }
  private nullText(v: unknown): string | null {
    return v === null ? null : text(v);
  }
  private ref(
    ctx: ConnectorCallContext,
    type: ExternalRef['resource_type'],
    id: unknown,
  ): ExternalRef {
    return {
      tenant_id: ctx.tenant_id,
      connection_id: ctx.connection_id,
      resource_type: type,
      external_id: text(id),
    };
  }
  private scoped(
    ctx: ConnectorCallContext,
    ref: ExternalRef,
    type: ExternalRef['resource_type'],
  ) {
    if (!isScopedExternalRef(ref, ctx, type))
      throw new BusinessError('scope_mismatch', 403);
  }
  private authorized(ctx: ConnectorCallContext, input: AuthorizedOrder) {
    this.scoped(ctx, input.order_ref, 'order');
    this.scoped(ctx, input.customer_ref, 'customer');
    text(input.proof_id);
    if (
      Date.parse(input.proof_expires_at) <= Date.now() ||
      !Number.isFinite(Date.parse(input.proof_expires_at))
    )
      throw new BusinessError('identity_unverified', 403);
  }
  private async connection(ctx: ConnectorCallContext) {
    const c = await this.options.loadConnection(
      ctx.tenant_id,
      ctx.connection_id,
    );
    if (
      !c ||
      c.tenant_id !== ctx.tenant_id ||
      c.id !== ctx.connection_id ||
      c.status !== 'active'
    )
      throw new BusinessError('connection_inactive', 403);
    if (String(c.config_version) !== ctx.config_version)
      throw new BusinessError('config_version_conflict');
    return c;
  }
  private async call(
    ctx: ConnectorCallContext,
    path: string,
    method: 'GET' | 'POST',
    body?: unknown,
    access?: AuthorizedOrder,
    write = false,
  ): Promise<unknown> {
    const c = await this.connection(ctx);
    const url = evaluateChatwootBaseUrl(c.base_url, this.options.urlPolicy);
    if (!this.options.urlPolicy.allowlist.length || !url.ok)
      throw new BusinessError('unsafe_connection_url', 400);
    const base = new URL(url.normalized);
    if (
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      base.pathname !== '/'
    )
      throw new BusinessError('unsafe_connection_url', 400);
    const remaining = Date.parse(ctx.deadline_at) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0)
      throw new BusinessError('deadline_exceeded');
    const token = await this.options.resolveSecret(
      c.credential_ref,
      ctx.tenant_id,
    );
    try {
      const response = await (this.options.fetcher ?? fetch)(
        base.origin + path,
        {
          method,
          redirect: 'error',
          signal: AbortSignal.timeout(Math.max(1, Math.min(5000, remaining))),
          headers: {
            authorization: `Bearer ${token}`,
            'x-store-scope-id': ctx.store_scope_id,
            'x-request-id': ctx.request_id,
            accept: 'application/json',
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
            ...(access
              ? {
                  'x-order-access-proof': access.proof_id,
                  'x-customer-id': access.customer_ref.external_id,
                }
              : {}),
            ...(write
              ? {
                  'idempotency-key': (body as BusinessSubmission)
                    .external_request_key,
                }
              : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw new BridgeFailure(
          [401, 403].includes(response.status)
            ? 'permission_denied'
            : response.status === 409
              ? 'idempotency_conflict'
              : 'provider_rejected',
          write && ![400, 401, 403, 404, 409, 422].includes(response.status),
        );
      }
      if (!response.body) throw new BridgeFailure('invalid_response', write);
      const reader = response.body.getReader();
      let size = 0;
      const chunks: Uint8Array[] = [];
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 2097152)
            throw new BridgeFailure('response_too_large', write);
          chunks.push(value);
        }
      } finally {
        await reader.cancel();
        reader.releaseLock();
      }
      const value = object(
        JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown,
      );
      if (value.error || value.errors)
        throw new BridgeFailure('provider_business_error', write);
      return value;
    } catch (e) {
      if (e instanceof BridgeFailure) throw e;
      throw new BridgeFailure('unavailable', write);
    }
  }
  private async query<T>(
    fn: () => Promise<T>,
  ): Promise<ConnectorQueryResult<T>> {
    try {
      return { ok: true, data: await fn(), observation_id: randomUUID() };
    } catch (e) {
      return {
        ok: false,
        error: connectorError(
          e instanceof BusinessError ? e.code : 'unavailable',
          'provider',
        ),
      };
    }
  }
}
export function validateBusinessProfile(profile: BusinessProfile): void {
  const p = object(profile, [
    'version',
    'api_version',
    'operation',
    'request_kind',
    'evidence_mode',
    'requires_evidence',
    'allows_unknown_eligibility',
    'policy_version',
    'semantics_evidence_ref',
  ]);
  for (const k of [
    'version',
    'api_version',
    'policy_version',
    'semantics_evidence_ref',
  ])
    text(p[k]);
  choice(p.request_kind, ['damage_review', 'return_request']);
  choice(p.evidence_mode, [
    'authenticated_reference',
    'internal_review_record',
  ]);
  if (
    typeof p.requires_evidence !== 'boolean' ||
    typeof p.allows_unknown_eligibility !== 'boolean'
  )
    throw new BusinessError('invalid_profile', 400);
  const op = profile.operation;
  if (
    op.operation !== 'aftersales.request.create' ||
    op.effect !== 'submit_for_review' ||
    !op.enabled ||
    op.contract_version !== '1.0' ||
    !['native_key', 'unique_external_reference'].includes(op.idempotency) ||
    (op.idempotency_retention_seconds ?? 0) < 604800 ||
    !['by_command_key', 'by_external_reference'].includes(op.lookup) ||
    !op.poll_supported
  )
    throw new BusinessError('unsafe_operation_profile', 422);
}
export function validateDraft(value: AftersalesDraft): void {
  const r = object(value, [
    'store_scope_id',
    'customer_id',
    'order_id',
    'request_kind',
    'items',
    'reason_code',
    'description',
    'resolution_preference',
    'evidence',
    'preconditions',
    'source',
  ]);
  for (const key of ['store_scope_id', 'customer_id', 'order_id']) text(r[key]);
  choice(r.request_kind, ['damage_review', 'return_request']);
  choice(r.reason_code, ['product_damaged']);
  choice(r.resolution_preference, ['review_only', 'refund', 'replacement']);
  text(r.description, 2000);
  if (!Array.isArray(r.items) || r.items.length !== 1)
    throw new BusinessError('invalid_schema', 400);
  const line = object(r.items[0], ['order_line_id', 'quantity']);
  text(line.order_line_id);
  integer(line.quantity, 1);
  if (!Array.isArray(r.evidence) || r.evidence.length > 5)
    throw new BusinessError('invalid_schema', 400);
  for (const v of r.evidence) {
    const e = object(v, ['attachment_id', 'sha256']);
    text(e.attachment_id);
    if (!/^[a-f0-9]{64}$/u.test(text(e.sha256)))
      throw new BusinessError('invalid_schema', 400);
  }
  const pre = object(r.preconditions, [
    'order_version',
    'eligibility_observation_id',
  ]);
  if (pre.order_version !== null) text(pre.order_version);
  text(pre.eligibility_observation_id);
  const source = object(r.source, ['work_item_id', 'conversation_reference']);
  text(source.work_item_id);
  text(source.conversation_reference);
}
