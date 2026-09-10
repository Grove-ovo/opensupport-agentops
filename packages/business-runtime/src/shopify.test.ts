import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { ConnectorCallContext } from '@opensupport/shared';
import {
  ShopifyBusinessAdapter,
  SHOPIFY_API_VERSION,
  validateShopifyProfile,
} from './shopify.js';
import type {
  BusinessProfile,
  BusinessSubmission,
  AuthorizedOrder,
} from './types.js';
const id = (type: string, n = '900719925474099312345') =>
  `gid://shopify/${type}/${n}`;
const page = (nodes: unknown[], hasNextPage = false) => ({
  nodes,
  pageInfo: { hasNextPage, endCursor: null },
});
const updated = '2026-09-08T10:00:00.000Z';
function fixture() {
  const ctx: ConnectorCallContext = {
    tenant_id: randomUUID(),
    connection_id: randomUUID(),
    config_version: '1',
    store_scope_id: 'store',
    work_item_id: randomUUID(),
    trace_id: randomUUID(),
    request_id: randomUUID(),
    deadline_at: new Date(Date.now() + 30000).toISOString(),
    auth_context_ref: 'grant:test',
  };
  const profile: BusinessProfile = {
    version: '1',
    api_version: SHOPIFY_API_VERSION,
    request_kind: 'return_request',
    evidence_mode: 'internal_review_record',
    requires_evidence: false,
    allows_unknown_eligibility: false,
    policy_version: 'merchant-policy',
    semantics_evidence_ref: 'policy:damaged-returns',
    shopify: {
      return_reason_definition_id: id('ReturnReasonDefinition', '123'),
      submission_strategy: 'single_attempt_reconcile',
    },
    operation: {
      operation: 'aftersales.request.create',
      contract_version: '1.0',
      effect: 'submit_for_review',
      enabled: true,
      required_scopes: ['write_returns'],
      completion: 'sync',
      idempotency: 'none',
      idempotency_retention_seconds: null,
      lookup: 'resource_only',
      consistency_window_seconds: null,
      callback: 'none',
      poll_supported: true,
      conditional_write: false,
      limits: { timeout_ms: 5000, max_attempts: 1, max_concurrency: 1 },
      constraints_ref: 'single_attempt_reconcile',
    },
  };
  const input: BusinessSubmission = {
    schema_version: '1.0',
    command_id: randomUUID(),
    external_request_key: 'local-key',
    store_scope_id: 'store',
    customer_id: id('Customer'),
    order_id: id('Order'),
    request_kind: 'return_request',
    items: [{ order_line_id: id('LineItem'), quantity: 1 }],
    reason_code: 'product_damaged',
    description: 'Glass arrived broken.',
    resolution_preference: 'review_only',
    evidence: [],
    preconditions: {
      order_version: updated,
      eligibility_observation_id: 'observation',
    },
    source: {
      work_item_id: ctx.work_item_id,
      conversation_reference: 'scoped-reference',
    },
  };
  const state = {
    authorized: true,
    claimed: false,
    mutationCount: 0,
    owner: id('Customer'),
    hasMore: false,
    split: false,
    networkFailure: false,
    userError: false,
    reasonDeleted: false,
    reasonHandle: 'damaged-or-defective',
    status: 'REQUESTED',
    savedResource: null as string | null,
    calls: [] as { query: string; variables: Record<string, unknown> }[],
  };
  const order = {
    id: id('Order'),
    name: '#1001',
    updatedAt: updated,
    cancelledAt: null,
    closed: false,
    currencyCode: 'USD',
    displayFinancialStatus: 'PAID',
    displayFulfillmentStatus: 'FULFILLED',
    get customer() {
      return { id: state.owner };
    },
    lineItems: page([
      {
        id: id('LineItem'),
        name: 'Glass',
        sku: 'G',
        quantity: 2,
        unfulfilledQuantity: 0,
      },
    ]),
  };
  const returned = () => ({
    id: id('Return'),
    name: 'R-1',
    status: state.status,
    createdAt: updated,
    order,
    returnLineItems: page([
      {
        quantity: 1,
        customerNote: input.description,
        fulfillmentLineItem: {
          id: id('FulfillmentLineItem'),
          lineItem: { id: id('LineItem') },
        },
      },
    ]),
  });
  const adapter = new ShopifyBusinessAdapter({
    loadConnection: async (tenant, connection) =>
      tenant === ctx.tenant_id && connection === ctx.connection_id
        ? {
            id: ctx.connection_id,
            tenant_id: ctx.tenant_id,
            config_version: 1,
            status: 'active',
            base_url: 'https://fixture-shop.myshopify.com',
            credential_ref: 'env:TEST',
            write_enabled: true,
            external_account_id: id('Shop'),external_instance_id:'fixture-shop.myshopify.com',scope_namespace:id('Shop'),
            profile,
          }
        : null,
    resolveSecret: () => 'fixture-secret',
    authorizeCustomer: async (_ctx, customer) =>
      state.authorized && customer === id('Customer'),
    sealProof: (_ctx, value) => JSON.stringify(value),
    openProof: (_ctx, value) => JSON.parse(value),
    claimDispatch: async () => {
      if (state.claimed) return false;
      state.claimed = true;
      return true;
    },
    findSubmission: async () =>
      state.savedResource
        ? {
            command_id: input.command_id,
            external_request_key: input.external_request_key,
            resource_id: state.savedResource,
          }
        : null,
    urlPolicy: {
      allowlist: ['fixture-shop.myshopify.com'],
      requireHttps: true,
    },
    fetcher: async (url, init) => {
      assert.equal(
        url,
        `https://fixture-shop.myshopify.com/admin/api/${SHOPIFY_API_VERSION}/graphql.json`,
      );
      assert.equal(init?.redirect, 'error');
      assert.equal(
        new Headers(init?.headers).get('X-Shopify-Access-Token'),
        'fixture-secret',
      );
      const body = JSON.parse(String(init?.body));
      state.calls.push(body);
      const query = body.query as string;
      let data: unknown;
      if (query.includes('mutation RequestReturn')) {
        state.mutationCount++;
        if (state.networkFailure) throw new Error('lost response');
        data = {
          returnRequest: state.userError
            ? {
                return: null,
                userErrors: [
                  { field: ['input'], message: 'private provider detail' },
                ],
              }
            : {
                return: { id: id('Return'), status: state.status },
                userErrors: [],
              },
        };
      } else if (query.includes('Returnable(')) {
        const entry = {
          quantity: 2,
          fulfillmentLineItem: {
            id: id('FulfillmentLineItem'),
            lineItem: { id: id('LineItem') },
          },
        };
        data = {
          returnableFulfillments: page(
            [
              {
                returnableFulfillmentLineItems: page(
                  state.split ? [entry, entry] : [entry],
                ),
              },
            ],
            state.hasMore,
          ),
        };
      } else if (query.includes('DamageReason'))
        data = {
          returnReasonDefinitions: page([
            {
              id: profile.shopify!.return_reason_definition_id,
              handle: state.reasonHandle,
              deleted: state.reasonDeleted,
            },
          ]),
        };
      else if (query.includes('ConnectionProbe'))
        data = {
          shop: {
            id: id('Shop'),
            myshopifyDomain: 'fixture-shop.myshopify.com',
          },
          currentAppInstallation: {
            accessScopes: [
              { handle: 'read_orders' },
              { handle: 'read_customers' },
              { handle: 'read_returns' },
            ],
          },
        };
      else if (
        query.includes('ReturnAccess') ||
        query.includes('ReturnDetails')
      )
        data = { return: returned() };
      else if (query.includes('ExistingReturns'))
        data = { order: { ...order, returns: page([returned()]) } };
      else if (query.includes('Shipments'))
        data = {
          order: {
            ...order,
            fulfillments: [
              {
                id: id('Fulfillment'),
                updatedAt: updated,
                displayStatus: 'DELIVERED',
                trackingInfo: [
                  { company: 'Carrier', number: 'private-track-1234' },
                ],
                fulfillmentLineItems: page([
                  { lineItem: { id: id('LineItem') } },
                ]),
              },
            ],
          },
        };
      else data = { order };
      return Response.json({ data });
    },
  });
  const access = async (): Promise<AuthorizedOrder> => {
    const p = await adapter.verifyOrderAccess(ctx, {
      identity_binding_id: 'binding',
      customer_id: input.customer_id,
      order_locator: input.order_id,
    });
    assert.equal(p.ok, true);
    if (!p.ok) throw new Error('proof');
    return {
      order_ref: p.data.order_ref!,
      customer_ref: p.data.customer_ref!,
      proof_id: p.data.proof_id!,
      proof_expires_at: p.data.expires_at!,
    };
  };
  return { adapter, ctx, input, profile, state, access };
}
test('Shopify verifies owner before fetching order details and preserves GIDs', async () => {
  const f = fixture();
  const access = await f.access();
  const result = await f.adapter.getOrder(f.ctx, access);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.data.order_ref.external_id, id('Order'));
    assert.equal(
      result.data.lines[0]!.source_line_mapping_ref,
      id('FulfillmentLineItem'),
    );
    assert.equal(result.data.lines[0]!.available_quantity, 2);
  }
});
test('Shopify ownership mismatch exposes no detail', async () => {
  const f = fixture();
  f.state.owner = id('Customer', '2');
  const r = await f.adapter.verifyOrderAccess(f.ctx, {
    identity_binding_id: 'binding',
    customer_id: f.input.customer_id,
    order_locator: f.input.order_id,
  });
  assert.equal(r.ok, false);
  assert.equal(f.state.calls.length, 1);
  assert.equal(f.state.calls[0]!.query.includes('lineItems'), false);
});
test('unverified identity and cross-scope proof are rejected before details', async () => {
  const f = fixture();
  const access = await f.access();
  f.state.authorized = false;
  assert.equal((await f.adapter.getOrder(f.ctx, access)).ok, false);
  assert.equal(f.state.calls.length, 1);
  assert.equal(
    (await f.adapter.getOrder({ ...f.ctx, tenant_id: randomUUID() }, access))
      .ok,
    false,
  );
});
test('Shopify sends only pending return request fields and never financial mutations', async () => {
  const f = fixture();
  const result = await f.adapter.createRequest(f.ctx, f.input);
  assert.equal(result.status, 'applied');
  assert.equal(result.resource_ref?.external_id, id('Return'));
  const call = f.state.calls.find((c) => c.query.startsWith('mutation'))!;
  assert.deepEqual(call.variables, {
    input: {
      orderId: f.input.order_id,
      returnLineItems: [
        {
          fulfillmentLineItemId: id('FulfillmentLineItem'),
          quantity: 1,
          returnReasonDefinitionId:
            f.profile.shopify!.return_reason_definition_id,
          customerNote: f.input.description,
        },
      ],
    },
  });
  assert.equal(
    /refundCreate|returnCreate|returnApprove|restockingFee|returnShippingFee/u.test(
      JSON.stringify(call),
    ),
    false,
  );
});
test('native single-dispatch fence prevents duplicate mutation', async () => {
  const f = fixture();
  await f.adapter.createRequest(f.ctx, f.input);
  assert.equal(
    (await f.adapter.createRequest(f.ctx, f.input)).status,
    'outcome_unknown',
  );
  assert.equal(f.state.mutationCount, 1);
});
test('documented damage reason remains supported alongside the live taxonomy', async () => {
  const f = fixture();
  f.state.reasonHandle = 'damaged';
  assert.equal((await f.adapter.createRequest(f.ctx, f.input)).status, 'applied');
  assert.equal(f.state.mutationCount, 1);
});
test('unrelated or lookalike return reasons never claim or submit a damage request', async () => {
  for (const handle of ['other-reason', 'changed-my-mind', 'damaged-custom', '']) {
    const f = fixture();
    f.state.reasonHandle = handle;
    assert.equal((await f.adapter.createRequest(f.ctx, f.input)).status, 'rejected');
    assert.equal(f.state.claimed, false);
    assert.equal(f.state.mutationCount, 0);
  }
});
test('lost response stays unknown; similar returns cannot authorize success or retry', async () => {
  const f = fixture();
  f.state.networkFailure = true;
  assert.equal(
    (await f.adapter.createRequest(f.ctx, f.input)).status,
    'outcome_unknown',
  );
  const lookup = await f.adapter.lookupSubmission(f.ctx, {
    external_request_key: f.input.external_request_key,
    operation_ref: null,
  });
  assert.equal(lookup.ok, true);
  if (lookup.ok) assert.equal(lookup.data.status, 'unknown');
  await f.adapter.createRequest(f.ctx, f.input);
  assert.equal(f.state.mutationCount, 1);
});
test('a captured Return ID is independently retrieved and tied to original local command', async () => {
  const f = fixture();
  const receipt = await f.adapter.createRequest(f.ctx, f.input);
  f.state.savedResource = receipt.resource_ref!.external_id;
  const r = await f.adapter.getRequest(f.ctx, {
    request_ref: receipt.resource_ref!,
    customer_ref: {
      tenant_id: f.ctx.tenant_id,
      connection_id: f.ctx.connection_id,
      resource_type: 'customer',
      external_id: f.input.customer_id,
    },
  });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.data.external_request_key, 'local-key');
    assert.equal(r.data.status, 'requested');
  }
});
test('native userErrors reject without logging provider detail', async () => {
  const f = fixture();
  f.state.userError = true;
  const r = await f.adapter.createRequest(f.ctx, f.input);
  assert.equal(r.status, 'rejected');
  assert.equal(JSON.stringify(r).includes('private provider detail'), false);
});
test('split fulfillment, truncated pages and deleted damage reason block creation', async () => {
  for (const flag of ['split', 'hasMore', 'reasonDeleted'] as const) {
    const f = fixture();
    f.state[flag] = true;
    assert.equal(
      (await f.adapter.createRequest(f.ctx, f.input)).status,
      'rejected',
    );
    assert.equal(f.state.mutationCount, 0);
  }
});
test('long notes, refund fields and wrong request semantics never send mutation', async () => {
  for (const patch of [
    { description: 'x'.repeat(301) },
    { refund_amount: 99 },
    { request_kind: 'damage_review' },
  ]) {
    const f = fixture();
    assert.equal(
      (
        await f.adapter.createRequest(f.ctx, {
          ...f.input,
          ...patch,
        } as BusinessSubmission)
      ).status,
      'rejected',
    );
    assert.equal(f.state.mutationCount, 0);
  }
});
test('shipment output masks carrier tracking number', async () => {
  const f = fixture();
  const result = await f.adapter.getShipments(f.ctx, await f.access());
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.data.items[0]!.tracking_masked, '***1234');
  assert.equal(JSON.stringify(result).includes('private-track'), false);
});
test('Shopify profile cannot claim native idempotency or automatic retry', () => {
  const f = fixture();
  validateShopifyProfile(f.profile);
  assert.throws(() =>
    validateShopifyProfile({
      ...f.profile,
      operation: { ...f.profile.operation, idempotency: 'native_key' },
    }),
  );
  assert.throws(() =>
    validateShopifyProfile({
      ...f.profile,
      operation: {
        ...f.profile.operation,
        limits: { ...f.profile.operation.limits, max_attempts: 2 },
      },
    }),
  );
});
