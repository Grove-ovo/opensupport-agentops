import { randomUUID } from 'node:crypto';
import {
  connectorError,
  evaluateChatwootBaseUrl,
  isScopedExternalRef,
  type ConnectorCallContext,
  type ConnectorQueryResult,
  type ExternalRef,
  type ChatwootUrlPolicy,
  type SubmissionReceipt,
} from '@opensupport/shared';
import {
  BusinessError,
  object,
  text,
  integer,
  stableHash,
} from './validation.js';
import { validateDraft } from './bridge.js';
import type {
  AccessProof,
  AuthorizedOrder,
  AftersalesDraft,
  AftersalesSnapshot,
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
export const SHOPIFY_API_VERSION = '2026-07';
export interface ShopifyConnection {
  id: string;
  tenant_id: string;
  config_version: number;
  status: string;
  base_url: string;
  credential_ref: string;
  write_enabled: boolean;
  external_account_id: string;
  external_instance_id: string;
  scope_namespace: string;
  profile: BusinessProfile | null;
}
export interface ShopifySubmissionBinding {
  command_id: string;
  external_request_key: string;
  resource_id: string | null;
}
export interface ShopifyOptions {
  loadConnection(tenant: string, id: string): Promise<ShopifyConnection | null>;
  resolveSecret(ref: string, tenant: string): Promise<string> | string;
  authorizeCustomer(
    ctx: ConnectorCallContext,
    customerId: string,
    bindingId?: string,
  ): Promise<boolean>;
  sealProof(ctx: ConnectorCallContext, value: unknown): string;
  openProof(ctx: ConnectorCallContext, value: string): unknown;
  claimDispatch(
    ctx: ConnectorCallContext,
    input: BusinessSubmission,
  ): Promise<boolean>;
  findSubmission(
    ctx: ConnectorCallContext,
    key: { request_key?: string; resource_id?: string },
  ): Promise<ShopifySubmissionBinding | null>;
  urlPolicy: ChatwootUrlPolicy;
  fetcher?: typeof fetch;
}
const returnFields = `id name status createdAt order { id customer { id } } returnLineItems(first:100) { nodes { ... on ReturnLineItem { quantity customerNote fulfillmentLineItem { id lineItem { id } } } } pageInfo { hasNextPage endCursor } }`;
const orderFields = `id name updatedAt cancelledAt closed currencyCode displayFinancialStatus displayFulfillmentStatus customer { id } lineItems(first:100) { nodes { id name sku quantity unfulfilledQuantity } pageInfo { hasNextPage endCursor } }`;
class ShopifyFailure extends BusinessError {
  constructor(
    code: string,
    readonly effectUnknown = false,
  ) {
    super(code, 502);
  }
}
/** Native Shopify returnRequest only. There is no native idempotency claim:
 * a durable dispatch fence permits a single POST; lost results need readback. */
export class ShopifyBusinessAdapter implements BusinessPort {
  constructor(readonly options: ShopifyOptions) {}
  async verifyOrderAccess(
    ctx: ConnectorCallContext,
    input: {
      identity_binding_id: string;
      customer_id: string;
      order_locator: string;
    },
  ): Promise<ConnectorQueryResult<AccessProof>> {
    return this.query(async () => {
      gid(input.customer_id, 'Customer');
      if (
        !(await this.options.authorizeCustomer(
          ctx,
          input.customer_id,
          input.identity_binding_id,
        ))
      )
        throw new BusinessError('identity_unverified', 403);
      let order: Record<string, unknown>;
      if (input.order_locator.startsWith('gid://')) {
        gid(input.order_locator, 'Order');
        order = object(
          (
            await this.graph(
              ctx,
              'query Access($id:ID!){order(id:$id){id customer{id}}}',
              { id: input.order_locator },
            )
          ).order,
        );
      } else {
        const locator = text(input.order_locator, 128);
        if (!/^#?[A-Za-z0-9_-]+$/u.test(locator))
          throw new BusinessError('order_selection_required');
        const customer = input.customer_id.split('/').at(-1)!;
        const data = await this.graph(
          ctx,
          'query Locate($query:String!){orders(first:2,query:$query){nodes{id customer{id}} pageInfo{hasNextPage endCursor}}}',
          { query: `customer_id:${customer} name:${JSON.stringify(locator)}` },
        );
        const page = nodes(data.orders);
        if (page.length !== 1)
          throw new BusinessError('order_selection_required');
        order = page[0]!;
      }
      if (object(order.customer).id !== input.customer_id)
        throw new BusinessError('identity_unverified', 403);
      const orderId = gid(order.id, 'Order'),
        expires = new Date(Date.now() + 60000).toISOString();
      const proof = {
        tenant: ctx.tenant_id,
        connection: ctx.connection_id,
        store: ctx.store_scope_id,
        work: ctx.work_item_id,
        customer: input.customer_id,
        order: orderId,
        binding: input.identity_binding_id,
        expires,
      };
      return {
        status: 'authorized',
        proof_id: this.options.sealProof(ctx, proof),
        order_ref: this.ref(ctx, 'order', orderId),
        customer_ref: this.ref(ctx, 'customer', input.customer_id),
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
      if (
        !(await this.options.authorizeCustomer(
          ctx,
          input.customer_ref.external_id,
          input.identity_binding_id,
        ))
      )
        throw new BusinessError('identity_unverified', 403);
      const data = await this.graph(
        ctx,
        `query CustomerOrders($query:String!,$after:String,$first:Int!){orders(first:$first,after:$after,query:$query){nodes{${orderFields}} pageInfo{hasNextPage endCursor}}}`,
        {
          query: `customer_id:${gid(input.customer_ref.external_id, 'Customer').split('/').at(-1)}`,
          after: input.cursor,
          first: input.limit,
        },
      );
      const connection = object(data.orders),
        items = [];
      for (const order of nodes(connection, false))
        items.push(
          await this.order(ctx, order, input.customer_ref.external_id),
        );
      return page(items, connection);
    });
  }
  async getOrder(
    ctx: ConnectorCallContext,
    input: AuthorizedOrder,
  ): Promise<ConnectorQueryResult<OrderSnapshot>> {
    return this.query(async () => {
      await this.authorized(ctx, input);
      const raw = object(
        (
          await this.graph(
            ctx,
            `query OrderDetails($id:ID!){order(id:$id){${orderFields}}}`,
            { id: input.order_ref.external_id },
          )
        ).order,
      );
      if (raw.id !== input.order_ref.external_id)
        throw new BusinessError('scope_mismatch', 403);
      return this.order(ctx, raw, input.customer_ref.external_id);
    });
  }
  async getShipments(
    ctx: ConnectorCallContext,
    input: AuthorizedOrder,
  ): Promise<ConnectorQueryResult<Page<ShipmentSnapshot>>> {
    return this.query(async () => {
      await this.authorized(ctx, input);
      const raw = object(
        (
          await this.graph(
            ctx,
            `query Shipments($id:ID!){order(id:$id){id customer{id} fulfillments(first:21){id updatedAt displayStatus trackingInfo{company number} fulfillmentLineItems(first:100){nodes{lineItem{id}} pageInfo{hasNextPage endCursor}}}}}`,
            { id: input.order_ref.external_id },
          )
        ).order,
      );
      this.owner(raw, input.customer_ref.external_id);
      if (raw.id !== input.order_ref.external_id)
        throw new BusinessError('scope_mismatch');
      if (!Array.isArray(raw.fulfillments) || raw.fulfillments.length > 20)
        throw new BusinessError('query_incomplete');
      const items = raw.fulfillments.map((value) => {
        const f = object(value),
          tracking =
            Array.isArray(f.trackingInfo) && f.trackingInfo.length === 1
              ? object(f.trackingInfo[0])
              : null;
        return {
          ...this.source(
            ctx,
            'shipment',
            gid(f.id, 'Fulfillment'),
            f.updatedAt,
          ),
          shipment_ref: this.ref(ctx, 'shipment', gid(f.id, 'Fulfillment')),
          order_ref: input.order_ref,
          line_ids: nodes(f.fulfillmentLineItems).map((l) =>
            gid(object(l.lineItem).id, 'LineItem'),
          ),
          status:
            typeof f.displayStatus === 'string' ? f.displayStatus : 'unknown',
          carrier:
            tracking && typeof tracking.company === 'string'
              ? tracking.company
              : null,
          tracking_masked:
            tracking && typeof tracking.number === 'string'
              ? `***${tracking.number.slice(-4)}`
              : null,
          fact_at: typeof f.updatedAt === 'string' ? f.updatedAt : null,
        };
      });
      return { items, next_cursor: null, has_more: false };
    });
  }
  async checkEligibility(
    ctx: ConnectorCallContext,
    input: AuthorizedOrder & { line_id: string; quantity: number },
  ): Promise<ConnectorQueryResult<EligibilitySnapshot>> {
    return this.query(async () => {
      await this.authorized(ctx, input);
      integer(input.quantity, 1);
      const connection = await this.connection(ctx),
        profile = connection.profile;
      const candidates = (
        await this.returnable(ctx, input.order_ref.external_id)
      ).filter((l) => l.line === input.line_id);
      const single = candidates.length === 1 ? candidates[0] : undefined;
      // Shopify technical returnability is combined with an explicitly reviewed
      // merchant policy profile. It alone is not a refund/eligibility decision.
      return {
        ...this.source(ctx, 'order', input.order_ref.external_id, null),
        status: !profile
          ? 'unknown'
          : single && single.quantity >= input.quantity
            ? 'eligible'
            : 'ineligible',
        available_quantity: single?.quantity ?? 0,
        reason_codes: !profile
          ? ['merchant_policy_unconfigured']
          : candidates.length > 1
            ? ['fulfillment_mapping_ambiguous']
            : single
              ? []
              : ['line_not_returnable'],
        missing_fields: profile ? [] : ['merchant_policy_profile'],
        rule_version: profile?.policy_version ?? 'unconfigured',
      };
    });
  }
  async findRequests(
    ctx: ConnectorCallContext,
    input: AuthorizedOrder,
  ): Promise<ConnectorQueryResult<Page<AftersalesSnapshot>>> {
    return this.query(async () => {
      await this.authorized(ctx, input);
      const raw = object(
        (
          await this.graph(
            ctx,
            `query ExistingReturns($id:ID!){order(id:$id){id customer{id} returns(first:21){nodes{${returnFields}} pageInfo{hasNextPage endCursor}}}}`,
            { id: input.order_ref.external_id },
          )
        ).order,
      );
      this.owner(raw, input.customer_ref.external_id);
      const items: AftersalesSnapshot[] = [];
      for (const r of nodes(raw.returns)) {
        const lines = nodes(r.returnLineItems);
        for (const line of lines)
          items.push(
            await this.request(ctx, r, input.customer_ref.external_id, line),
          );
      }
      if (items.length > 20) throw new BusinessError('query_incomplete');
      return { items, next_cursor: null, has_more: false };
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
      const c = await this.connection(ctx);
      if (!c.profile) throw new BusinessError('profile_required');
      validateShopifyProfile(c.profile);
      const missing: string[] = [],
        unsupported: string[] = [];
      if (input.request_kind !== 'return_request')
        unsupported.push('return_request_required');
      if ([...input.description].length > 300)
        missing.push('description_max_300');
      if (
        input.evidence.length &&
        c.profile.evidence_mode !== 'internal_review_record'
      )
        unsupported.push('external_evidence_not_supported');
      if (!(await this.options.authorizeCustomer(ctx, input.customer_id)))
        throw new BusinessError('identity_unverified', 403);
      const owner = object(
        (
          await this.graph(
            ctx,
            'query DraftAccess($id:ID!){order(id:$id){id customer{id}}}',
            { id: gid(input.order_id, 'Order') },
          )
        ).order,
      );
      this.owner(owner, input.customer_id);
      const reasons = nodes(
        (
          await this.graph(
            ctx,
            'query DamageReason($ids:[ID!]){returnReasonDefinitions(first:2,ids:$ids){nodes{id handle deleted} pageInfo{hasNextPage endCursor}}}',
            { ids: [c.profile.shopify!.return_reason_definition_id] },
          )
        ).returnReasonDefinitions,
      );
      if (
        reasons.length !== 1 ||
        reasons[0]!.id !== c.profile.shopify!.return_reason_definition_id ||
        // Documentation examples and the live 2026-07 taxonomy use different
        // damage handles. Accept only these exact meanings, never a prefix.
        (reasons[0]!.handle !== 'damaged' &&
          reasons[0]!.handle !== 'damaged-or-defective') ||
        reasons[0]!.deleted !== false
      )
        throw new BusinessError('reason_mapping_unverified');
      const candidates = (
        await this.returnable(ctx, gid(input.order_id, 'Order'))
      ).filter((l) => l.line === input.items[0].order_line_id);
      if (candidates.length !== 1) missing.push('unique_fulfillment_line');
      else if (candidates[0]!.quantity < input.items[0].quantity)
        missing.push('available_quantity');
      return {
        valid: !missing.length && !unsupported.length,
        missing_fields: missing,
        unsupported_semantics: unsupported,
      };
    });
  }
  async createRequest(
    ctx: ConnectorCallContext,
    input: BusinessSubmission,
  ): Promise<SubmissionReceipt> {
    let dispatched = false;
    const receipt = (
      status: SubmissionReceipt['status'],
      resource: ExternalRef | null,
      code: string | null,
    ): SubmissionReceipt => ({
      command_id: input.command_id,
      attempt_id: ctx.request_id,
      connection_id: ctx.connection_id,
      status,
      resource_ref: resource,
      operation_ref: null,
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
      text(command_id);
      text(external_request_key);
      if (
        schema_version !== '1.0' ||
        ctx.store_scope_id !== input.store_scope_id
      )
        throw new BusinessError('scope_mismatch');
      const c = await this.connection(ctx);
      if (!c.write_enabled || !c.profile)
        throw new BusinessError('write_disabled');
      validateShopifyProfile(c.profile);
      const validation = await this.validateRequest(ctx, draft);
      if (!validation.ok || !validation.data.valid)
        throw new BusinessError('draft_invalid');
      const identity = object(
        (
          await this.graph(
            ctx,
            'query ReturnOwner($id:ID!){order(id:$id){id updatedAt customer{id}}}',
            { id: input.order_id },
          )
        ).order,
      );
      this.owner(identity, input.customer_id);
      if (identity.updatedAt !== input.preconditions.order_version)
        throw new BusinessError('precondition_failed');
      const line = (await this.returnable(ctx, input.order_id)).filter(
        (l) => l.line === input.items[0].order_line_id,
      );
      if (line.length !== 1 || line[0]!.quantity < input.items[0].quantity)
        throw new BusinessError('mapping_required');
      // No caller-supplied vendor fields, fees, approvals or refund mutations.
      const variables = {
        input: {
          orderId: input.order_id,
          returnLineItems: [
            {
              fulfillmentLineItemId: line[0]!.fulfillment,
              quantity: input.items[0].quantity,
              returnReasonDefinitionId:
                c.profile.shopify!.return_reason_definition_id,
              customerNote: input.description,
            },
          ],
        },
      };
      if (!(await this.options.claimDispatch(ctx, input)))
        return receipt('outcome_unknown', null, 'dispatch_already_claimed');
      dispatched = true;
      const result = object(
        (
          await this.graph(
            ctx,
            `mutation RequestReturn($input:ReturnRequestInput!){returnRequest(input:$input){return{id status} userErrors{field message}}}`,
            variables,
            true,
          )
        ).returnRequest,
      );
      if (!Array.isArray(result.userErrors))
        throw new ShopifyFailure('invalid_response', true);
      if (result.userErrors.length)
        return receipt(
          result.return ? 'outcome_unknown' : 'rejected',
          null,
          'shopify_user_error',
        );
      const resource = object(result.return);
      if (resource.status !== 'REQUESTED')
        throw new ShopifyFailure('unexpected_return_status', true);
      return receipt(
        'applied',
        this.ref(ctx, 'aftersales_request', gid(resource.id, 'Return')),
        null,
      );
    } catch (e) {
      const unknown =
        dispatched || (e instanceof ShopifyFailure && e.effectUnknown);
      return receipt(
        unknown ? 'outcome_unknown' : 'rejected',
        null,
        e instanceof BusinessError ? e.code : 'shopify_unavailable',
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
      if (
        !(await this.options.authorizeCustomer(
          ctx,
          input.customer_ref.external_id,
        ))
      )
        throw new BusinessError('identity_unverified', 403);
      const id = gid(input.request_ref.external_id, 'Return');
      const owner = object(
        (
          await this.graph(
            ctx,
            'query ReturnAccess($id:ID!){return(id:$id){id order{customer{id}}}}',
            { id },
          )
        ).return,
      );
      this.owner(object(owner.order), input.customer_ref.external_id);
      const raw = object(
        (
          await this.graph(
            ctx,
            `query ReturnDetails($id:ID!){return(id:$id){${returnFields}}}`,
            { id },
          )
        ).return,
      );
      if (raw.id !== id) throw new BusinessError('scope_mismatch');
      const lines = nodes(raw.returnLineItems);
      if (lines.length !== 1) throw new BusinessError('return_lines_ambiguous');
      return this.request(ctx, raw, input.customer_ref.external_id, lines[0]!);
    });
  }
  async lookupSubmission(
    ctx: ConnectorCallContext,
    input: { external_request_key: string; operation_ref: ExternalRef | null },
  ): Promise<ConnectorQueryResult<SubmissionObservation>> {
    return this.query(async () => {
      if (input.operation_ref) throw new BusinessError('unsupported_lookup');
      const stored = await this.options.findSubmission(ctx, {
        request_key: text(input.external_request_key),
      });
      return {
        status: stored?.resource_id ? 'found_unique' : 'unknown',
        resource_ref: stored?.resource_id
          ? this.ref(
              ctx,
              'aftersales_request',
              gid(stored.resource_id, 'Return'),
            )
          : null,
        operation_ref: null,
        external_request_key: input.external_request_key,
        evidence_ref: null,
        observed_at: new Date().toISOString(),
      };
    });
  }
  async probe(ctx: ConnectorCallContext) {
    const c = await this.connection(ctx, true),
      data = await this.graph(
        ctx,
        'query ConnectionProbe{shop{id myshopifyDomain} currentAppInstallation{accessScopes{handle}}}',
        {},
        false,
        true,
      );
    const shop = object(data.shop);
    if (
      gid(shop.id, 'Shop') !== c.external_account_id ||
      shop.myshopifyDomain !== new URL(c.base_url).hostname
    )
      throw new BusinessError('scope_mismatch');
    const installation = object(data.currentAppInstallation);
    if (!Array.isArray(installation.accessScopes))
      throw new BusinessError('invalid_response');
    return installation.accessScopes.map((s) => text(object(s).handle));
  }
  private async authorized(ctx: ConnectorCallContext, input: AuthorizedOrder) {
    this.scoped(ctx, input.order_ref, 'order');
    this.scoped(ctx, input.customer_ref, 'customer');
    const p = object(this.options.openProof(ctx, input.proof_id));
    if (
      p.tenant !== ctx.tenant_id ||
      p.connection !== ctx.connection_id ||
      p.store !== ctx.store_scope_id ||
      p.work !== ctx.work_item_id ||
      p.order !== input.order_ref.external_id ||
      p.customer !== input.customer_ref.external_id ||
      typeof p.expires !== 'string' ||
      Date.parse(p.expires) <= Date.now() ||
      p.expires !== input.proof_expires_at ||
      !(await this.options.authorizeCustomer(
        ctx,
        input.customer_ref.external_id,
        typeof p.binding === 'string' ? p.binding : undefined,
      ))
    )
      throw new BusinessError('identity_unverified', 403);
  }
  private async order(
    ctx: ConnectorCallContext,
    r: Record<string, unknown>,
    customer: string,
  ): Promise<OrderSnapshot> {
    this.owner(r, customer);
    const id = gid(r.id, 'Order'),
      available = await this.returnable(ctx, id);
    const lines = nodes(r.lineItems).map((l) => {
      const lineId = gid(l.id, 'LineItem'),
        matches = available.filter((a) => a.line === lineId),
        purchased = integer(l.quantity),
        unfulfilled = integer(l.unfulfilledQuantity);
      if (unfulfilled > purchased) throw new BusinessError('invalid_response');
      return {
        order_line_ref: this.ref(ctx, 'order_line', lineId),
        name: text(l.name),
        sku: typeof l.sku === 'string' && l.sku ? l.sku : null,
        purchased_quantity: purchased,
        fulfilled_quantity: purchased - unfulfilled,
        reserved_quantity: null,
        available_quantity:
          matches.length === 1
            ? matches[0]!.quantity
            : matches.length === 0
              ? 0
              : null,
        source_line_mapping_ref:
          matches.length === 1 ? matches[0]!.fulfillment : null,
      };
    });
    return {
      ...this.source(ctx, 'order', id, r.updatedAt),
      order_ref: this.ref(ctx, 'order', id),
      customer_ref: this.ref(ctx, 'customer', customer),
      display_number: text(r.name),
      currency: text(r.currencyCode, 3),
      order_status: r.cancelledAt ? 'cancelled' : r.closed ? 'closed' : 'open',
      payment_status:
        typeof r.displayFinancialStatus === 'string'
          ? r.displayFinancialStatus
          : 'unknown',
      fulfillment_status: text(r.displayFulfillmentStatus),
      lines,
    };
  }
  private async returnable(ctx: ConnectorCallContext, order: string) {
    const data = await this.graph(
      ctx,
      `query Returnable($id:ID!){returnableFulfillments(orderId:$id,first:100){nodes{returnableFulfillmentLineItems(first:100){nodes{quantity fulfillmentLineItem{id lineItem{id}}} pageInfo{hasNextPage endCursor}}} pageInfo{hasNextPage endCursor}}}`,
      { id: gid(order, 'Order') },
    );
    return nodes(data.returnableFulfillments).flatMap((f) =>
      nodes(f.returnableFulfillmentLineItems).map((l) => {
        const item = object(l.fulfillmentLineItem);
        return {
          line: gid(object(item.lineItem).id, 'LineItem'),
          fulfillment: gid(item.id, 'FulfillmentLineItem'),
          quantity: integer(l.quantity),
        };
      }),
    );
  }
  private async request(
    ctx: ConnectorCallContext,
    r: Record<string, unknown>,
    customer: string,
    line: Record<string, unknown>,
  ): Promise<AftersalesSnapshot> {
    const order = object(r.order);
    this.owner(order, customer);
    const id = gid(r.id, 'Return'),
      binding = await this.options.findSubmission(ctx, { resource_id: id }),
      sourceStatus = text(r.status);
    const states: Record<string, AftersalesSnapshot['status']> = {
      REQUESTED: 'requested',
      OPEN: 'approved',
      DECLINED: 'rejected',
      CANCELED: 'cancelled',
      CLOSED: 'completed',
    };
    return {
      ...this.source(ctx, 'aftersales_request', id, r.createdAt),
      source_version: stableHash({
        status: sourceStatus,
        lines: r.returnLineItems,
      }),
      request_ref: this.ref(ctx, 'aftersales_request', id),
      order_ref: this.ref(ctx, 'order', gid(order.id, 'Order')),
      customer_ref: this.ref(ctx, 'customer', customer),
      line_id: gid(
        object(object(line.fulfillmentLineItem).lineItem).id,
        'LineItem',
      ),
      quantity: integer(line.quantity, 1),
      request_kind: 'return_request',
      status: states[sourceStatus] ?? 'unknown',
      source_status: sourceStatus,
      external_request_key: binding?.external_request_key ?? null,
      customer_visible_number: text(r.name),
    };
  }
  private owner(r: Record<string, unknown>, customer: string) {
    if (object(r.customer).id !== customer)
      throw new BusinessError('identity_unverified', 403);
  }
  private ref(
    ctx: ConnectorCallContext,
    resource_type: ExternalRef['resource_type'],
    external_id: string,
  ): ExternalRef {
    return {
      tenant_id: ctx.tenant_id,
      connection_id: ctx.connection_id,
      resource_type,
      external_id,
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
  private source(
    ctx: ConnectorCallContext,
    type: ExternalRef['resource_type'],
    id: string,
    time: unknown,
  ): SourceSnapshot {
    return {
      source_ref: this.ref(ctx, type, id),
      source_kind: 'live',
      observation_id: randomUUID(),
      fetched_at: new Date().toISOString(),
      source_updated_at: typeof time === 'string' ? time : null,
      source_version: typeof time === 'string' ? time : null,
    };
  }
  private async connection(ctx: ConnectorCallContext, probe = false) {
    const c = await this.options.loadConnection(
      ctx.tenant_id,
      ctx.connection_id,
    );
    if (
      !c ||
      c.tenant_id !== ctx.tenant_id ||
      c.id !== ctx.connection_id ||
      String(c.config_version) !== ctx.config_version ||
      (!probe && c.status !== 'active') ||
      ['revoked', 'suspended'].includes(c.status)
    )
      throw new BusinessError('connection_inactive', 403);
    if(c.external_instance_id!==new URL(c.base_url).hostname||c.scope_namespace!==c.external_account_id)throw new BusinessError('scope_mismatch');
    if (c.profile && c.profile.api_version !== SHOPIFY_API_VERSION)
      throw new BusinessError('api_version_unsupported');
    return c;
  }
  private async graph(
    ctx: ConnectorCallContext,
    query: string,
    variables: Record<string, unknown>,
    write = false,
    probe = false,
  ) {
    const c = await this.connection(ctx, probe),
      url = new URL(c.base_url),
      allowed = evaluateChatwootBaseUrl(c.base_url, this.options.urlPolicy);
    if (
      !allowed.ok ||
      !this.options.urlPolicy.allowlist.length ||
      url.protocol !== 'https:' ||
      !/^[-a-z0-9]+\.myshopify\.com$/u.test(url.hostname) ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    )
      throw new BusinessError('unsafe_connection_url');
    const remaining = Date.parse(ctx.deadline_at) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0)
      throw new BusinessError('deadline_exceeded');
    const credential = await this.options.resolveSecret(
      c.credential_ref,
      ctx.tenant_id,
    );
    try {
      const response = await (this.options.fetcher ?? fetch)(
        `${url.origin}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`,
        {
          method: 'POST',
          headers: {
            'X-Shopify-Access-Token': credential,
            'Content-Type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({ query, variables }),
          redirect: 'error',
          signal: AbortSignal.timeout(Math.max(1, Math.min(5000, remaining))),
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw new ShopifyFailure(
          [401, 403].includes(response.status)
            ? 'permission_denied'
            : response.status === 429
              ? 'rate_limited'
              : 'shopify_unavailable',
          write,
        );
      }
      if (!response.body) throw new ShopifyFailure('invalid_response', write);
      const reader = response.body.getReader(),
        chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.length;
          if (size > 2097152)
            throw new ShopifyFailure('response_too_large', write);
          chunks.push(next.value);
        }
      } finally {
        await reader.cancel();
        reader.releaseLock();
      }
      const payload = object(
        JSON.parse(Buffer.concat(chunks).toString('utf8')),
      );
      if (payload.errors)
        throw new ShopifyFailure('shopify_graphql_error', write);
      return object(payload.data);
    } catch (e) {
      if (e instanceof ShopifyFailure) throw e;
      throw new ShopifyFailure('shopify_unavailable', write);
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
          e instanceof BusinessError ? e.code : 'shopify_unavailable',
          'provider',
        ),
      };
    }
  }
}
function gid(value: unknown, type: string): string {
  const id = text(value);
  if (!new RegExp(`^gid://shopify/${type}/[0-9]+$`, 'u').test(id))
    throw new BusinessError('invalid_shopify_id', 400);
  return id;
}
function nodes(value: unknown, complete = true): Record<string, unknown>[] {
  const r = object(value),
    info = object(r.pageInfo);
  if (
    typeof info.hasNextPage !== 'boolean' ||
    !Array.isArray(r.nodes) ||
    r.nodes.length > 100
  )
    throw new BusinessError('invalid_response');
  if (complete && info.hasNextPage) throw new BusinessError('query_incomplete');
  return r.nodes.map((v) => object(v));
}
function page<T>(items: T[], connection: Record<string, unknown>): Page<T> {
  const info = object(connection.pageInfo);
  return {
    items,
    has_more: info.hasNextPage === true,
    next_cursor: typeof info.endCursor === 'string' ? info.endCursor : null,
  };
}
export function validateShopifyProfile(profile: BusinessProfile) {
  object(profile, [
    'version',
    'api_version',
    'operation',
    'request_kind',
    'evidence_mode',
    'requires_evidence',
    'allows_unknown_eligibility',
    'policy_version',
    'semantics_evidence_ref',
    'shopify',
  ]);
  object(profile.shopify, [
    'return_reason_definition_id',
    'submission_strategy',
  ]);
  object(profile.operation);
  object(profile.operation.limits);
  if (
    typeof profile.requires_evidence !== 'boolean' ||
    profile.allows_unknown_eligibility !== false ||
    !profile.operation.poll_supported
  )
    throw new BusinessError('unsafe_shopify_profile');
  if (
    profile.api_version !== SHOPIFY_API_VERSION ||
    profile.request_kind !== 'return_request' ||
    profile.evidence_mode !== 'internal_review_record' ||
    profile.operation.operation !== 'aftersales.request.create' ||
    profile.operation.effect !== 'submit_for_review' ||
    profile.operation.idempotency !== 'none' ||
    profile.operation.lookup !== 'resource_only' ||
    !profile.operation.enabled ||
    profile.operation.limits.max_attempts !== 1 ||
    profile.operation.contract_version !== '1.0' ||
    !profile.shopify ||
    profile.shopify.submission_strategy !== 'single_attempt_reconcile'
  )
    throw new BusinessError('unsafe_shopify_profile');
  gid(profile.shopify.return_reason_definition_id, 'ReturnReasonDefinition');
  text(profile.policy_version);
  text(profile.semantics_evidence_ref);
}
