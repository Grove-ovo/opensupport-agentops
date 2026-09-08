import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { ConnectorCallContext } from '@opensupport/shared';
import { RestBusinessBridge, validateBusinessProfile } from './bridge.js';
import type { BusinessProfile, BusinessSubmission } from './types.js';
const profile: BusinessProfile = {
  version: '1',
  api_version: '1',
  operation: {
    operation: 'aftersales.request.create',
    enabled: true,
    contract_version: '1.0',
    effect: 'submit_for_review',
    idempotency: 'native_key',
    idempotency_retention_seconds: 604800,
    lookup: 'by_command_key',
    callback: 'signed',
    required_scopes: ['requests:create'],
    completion: 'either',
    consistency_window_seconds: 30,
    poll_supported: true,
    conditional_write: true,
    limits: { timeout_ms: 5000, max_attempts: 1, max_concurrency: 1 },
    constraints_ref: 'fixture:review-only',
  },
  request_kind: 'damage_review',
  evidence_mode: 'internal_review_record',
  requires_evidence: false,
  allows_unknown_eligibility: false,
  policy_version: 'policy-1',
  semantics_evidence_ref: 'fixture:semantics',
};
function fixture(fetcher: typeof fetch) {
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
  const bridge = new RestBusinessBridge({
    loadConnection: async () => ({
      tenant_id: ctx.tenant_id,
      id: ctx.connection_id,
      base_url: 'https://bridge.example.test',
      config_version: 1,
      status: 'active',
      credential_ref: 'env:TEST',
      write_enabled: true,
      profile,
    }),
    resolveSecret: () => 'test-secret',
    urlPolicy: { allowlist: ['bridge.example.test'], requireHttps: true },
    fetcher,
  });
  const input: BusinessSubmission = {
    schema_version: '1.0',
    command_id: randomUUID(),
    external_request_key: 'key',
    store_scope_id: 'store',
    customer_id: 'customer',
    order_id: '900719925474099312345',
    request_kind: 'damage_review',
    items: [{ order_line_id: 'line', quantity: 1 }],
    reason_code: 'product_damaged',
    description: 'Damaged product',
    resolution_preference: 'review_only',
    evidence: [],
    preconditions: {
      order_version: '1',
      eligibility_observation_id: 'observation',
    },
    source: {
      work_item_id: ctx.work_item_id,
      conversation_reference: 'scoped-reference',
    },
  };
  return { ctx, bridge, input };
}
test('bridge keeps opaque IDs and sends only approved review-request contract', async () => {
  let sent: RequestInit | undefined;
  const f = fixture(async (url, init) => {
    assert.equal(url, 'https://bridge.example.test/v1/aftersales-requests');
    sent = init;
    return Response.json({
      schema_version: '1.0',
      command_id: f.input.command_id,
      external_request_key: 'key',
      submission_status: 'applied',
      resource: { id: '900719925474099399999' },
    });
  });
  const result = await f.bridge.createRequest(f.ctx, f.input);
  assert.equal(result.status, 'applied');
  assert.equal(result.resource_ref?.external_id, '900719925474099399999');
  assert.equal(
    JSON.parse(String(sent?.body)).order_id,
    '900719925474099312345',
  );
  assert.equal(new Headers(sent?.headers).get('idempotency-key'), 'key');
  assert.equal(sent?.redirect, 'error');
});
test('bridge accepts asynchronous receipt without claiming business completion', async () => {
  const f = fixture(async () =>
    Response.json(
      {
        schema_version: '1.0',
        command_id: f.input.command_id,
        external_request_key: 'key',
        submission_status: 'accepted',
        operation_id: 'operation',
      },
      { status: 202 },
    ),
  );
  const r = await f.bridge.createRequest(f.ctx, f.input);
  assert.equal(r.status, 'accepted');
  assert.equal(r.resource_ref, null);
});
test('bridge transport failure after POST is unknown and never retries', async () => {
  let calls = 0;
  const f = fixture(async () => {
    calls++;
    throw new Error('socket reset');
  });
  assert.equal(
    (await f.bridge.createRequest(f.ctx, f.input)).status,
    'outcome_unknown',
  );
  assert.equal(calls, 1);
});
test('bridge blocks refund or provider approval injection before network', async () => {
  let calls = 0;
  const f = fixture(async () => {
    calls++;
    return Response.json({});
  });
  const r = await f.bridge.createRequest(f.ctx, {
    ...f.input,
    refund_amount: 100,
  } as BusinessSubmission);
  assert.equal(r.status, 'rejected');
  assert.equal(calls, 0);
});
test('bridge rejects mismatched receipt keys and numeric resource IDs as unknown', async () => {
  for (const payload of [
    { external_request_key: 'other', resource: { id: 'request' } },
    { external_request_key: 'key', resource: { id: 9007199254740992 } },
  ]) {
    const f = fixture(async () =>
      Response.json({
        schema_version: '1.0',
        command_id: f.input.command_id,
        submission_status: 'applied',
        ...payload,
      }),
    );
    assert.equal(
      (await f.bridge.createRequest(f.ctx, f.input)).status,
      'outcome_unknown',
    );
  }
});
test('bridge validates customer before exposing authorized order details', async () => {
  const f = fixture(async () =>
    Response.json({
      status: 'authorized',
      customer_id: 'different-customer',
      order_id: 'private-order',
      proof_id: 'proof',
      expires_at: new Date(Date.now() + 60000).toISOString(),
    }),
  );
  const r = await f.bridge.verifyOrderAccess(f.ctx, {
    identity_binding_id: 'binding',
    customer_id: 'customer',
    order_locator: 'ORDER',
  });
  assert.equal(r.ok, false);
  assert.equal('data' in r, false);
});
test('unsafe business profiles cannot enable financial effects or weak idempotency', () => {
  for (const operation of [
    { ...profile.operation, effect: 'refund' },
    { ...profile.operation, idempotency_retention_seconds: 60 },
    { ...profile.operation, lookup: 'none' },
    { ...profile.operation, poll_supported: false },
  ])
    assert.throws(
      () =>
        validateBusinessProfile({ ...profile, operation } as BusinessProfile),
      { code: 'unsafe_operation_profile' },
    );
});
