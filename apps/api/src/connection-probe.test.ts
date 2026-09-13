import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConnectionProbe } from './connection-probe.js';
import type { StoredConnection } from './connection-service.js';
const connection: StoredConnection = {
  id: 'test',
  tenant_id: 'tenant',
  connector_key: 'chatwoot',
  environment: 'sandbox',
  external_instance_id: 'test',
  external_account_id: '90071992547409931234',
  scope_namespace: 'account',
  display_name: 'Test',
  base_url: 'https://chat.example.test',
  credential_ref: 'env:TEST_TOKEN',
  webhook_secret_ref: null,
  config: {
    inbox_ids: ['2'],
    agent_ids: [],
    team_ids: [],
    bot_actor_ids: [],
    api_version: 'test',
  },
  owner_queue: 'support',
  config_version: 1,
  status: 'draft',
  health: 'unknown',
  write_enabled: false,
  capabilities: [],
  validated_version: null,
  validated_at: null,
  validation_code: null,
};
const policy = { allowlist: ['chat.example.test'], requireHttps: true };
test('read-only probe checks inbox scope and advertises only the operation it observed', async () => {
  const calls: unknown[] = [];
  const probe = createConnectionProbe(
    { resolve: () => 'private-token' },
    policy,
    async (url, init) => {
      calls.push({ url, method: init?.method, redirect: init?.redirect });
      return Response.json({ payload: [{ id: 2 }] });
    },
  );
  const result = await probe(connection);
  assert.deepEqual(result, {
    healthy: true,
    code: 'inbox_scope_verified',
    operations: ['conversation.inbox.read', 'conversation.context.read'],
  });
  assert.deepEqual(calls, [
    {
      url: 'https://chat.example.test/api/v1/accounts/90071992547409931234/inboxes',
      method: 'GET',
      redirect: 'error',
    },
  ]);
});
test('probe fails closed on changed scope, transport, schema and oversized responses', async () => {
  const secret = { resolve: () => 'private-token' };
  for (const [fetcher, code] of [
    [async () => Response.json({ payload: [{ id: 3 }] }), 'scope_mismatch'],
    [async () => Response.json({ data: [] }), 'invalid_response'],
    [
      async () => new Response('private-token', { status: 403 }),
      'permission_denied',
    ],
    [async () => new Response('x'.repeat(1_048_577)), 'unavailable'],
    [
      async () => {
        throw new Error('private-token');
      },
      'unavailable',
    ],
  ] as const) {
    const result = await createConnectionProbe(
      secret,
      policy,
      fetcher,
    )(connection);
    assert.equal(result.code, code);
    assert.equal(result.healthy, false);
    assert.ok(!JSON.stringify(result).includes('private-token'));
  }
  const probe = createConnectionProbe(secret, policy, async () => {
    throw new Error('must not fetch');
  });
  assert.equal(
    (await probe({ ...connection, base_url: 'https://untrusted.example.test' }))
      .code,
    'unsafe_connection_url',
  );
});

test('Bridge handshake binds instance/account/namespace and never enables advertised writes', async () => {
  const bridge = { ...connection, connector_key: 'rest_bridge' as const };
  const payload = {
    schema_version: '1.0',
    api_version: 'test',
    instance_id: 'test',
    account_id: connection.external_account_id,
    scope_namespace: 'account',
    order_access_verification: true,
    operations: [
      'order.read',
      'shipment.read',
      'aftersales.read',
      'aftersales.request.create',
      'refund.execute',
    ],
  };
  const calls: unknown[] = [];
  const probe = createConnectionProbe(
    { resolve: () => 'private-token' },
    policy,
    async (url, init) => {
      calls.push({ url, method: init?.method, redirect: init?.redirect });
      return Response.json(payload);
    },
  );
  assert.deepEqual(await probe(bridge), {
    healthy: true,
    code: 'bridge_scope_verified',
    operations: ['order.read', 'shipment.read', 'aftersales.read'],
  });
  assert.deepEqual(calls, [
    {
      url: 'https://chat.example.test/v1/capabilities',
      method: 'GET',
      redirect: 'error',
    },
  ]);
  for (const patch of [
    { account_id: 'other' },
    { scope_namespace: 'other' },
    { api_version: 'other' },
  ]) {
    const r = await createConnectionProbe(
      { resolve: () => 'private-token' },
      policy,
      async () => Response.json({ ...payload, ...patch }),
    )(bridge);
    assert.equal(r.code, 'scope_mismatch');
  }
  const r = await createConnectionProbe(
    { resolve: () => 'private-token' },
    policy,
    async () => Response.json({ ...payload, order_access_verification: false }),
  )(bridge);
  assert.equal(r.code, 'identity_verification_unsupported');
});

test('Shopify read probe verifies GID shop identity, domain and required scopes without enabling writes', async () => {
  const native = {
    ...connection,
    connector_key: 'shopify' as const,
    base_url: 'https://native-test.myshopify.com',
    external_account_id: 'gid://shopify/Shop/90071992547409931234',external_instance_id:'native-test.myshopify.com',scope_namespace:'gid://shopify/Shop/90071992547409931234',
    config: { ...connection.config, api_version: '2026-07' },
  };
  const payload = {
    data: {
      shop: {
        id: native.external_account_id,
        myshopifyDomain: 'native-test.myshopify.com',
      },
      currentAppInstallation: {
        accessScopes: [
          { handle: 'read_orders' },
          { handle: 'read_customers' },
          { handle: 'read_returns' },
          { handle: 'write_returns' },
        ],
      },
    },
  };
  const probe = createConnectionProbe(
    { resolve: () => 'fixture-token' },
    { allowlist: ['native-test.myshopify.com'], requireHttps: true },
    async (url, init) => {
      assert.equal(
        url,
        'https://native-test.myshopify.com/admin/api/2026-07/graphql.json',
      );
      assert.equal(String(init?.body).includes('mutation'), false);
      return Response.json(payload);
    },
  );
  assert.deepEqual(await probe(native), {
    healthy: true,
    code: 'shopify_scope_verified',
    operations: ['order.read', 'shipment.read', 'aftersales.read'],
  });
  for (const missing of ['read_orders', 'read_customers', 'read_returns']) {
    payload.data.currentAppInstallation.accessScopes = [
      'read_orders', 'read_customers', 'read_returns', 'write_returns',
    ].filter((scope) => scope !== missing).map((handle) => ({ handle }));
    assert.deepEqual(await probe(native), {
      healthy: false,
      code: 'permission_denied',
      operations: [],
    });
  }
  assert.equal(
    (
      await probe({
        ...native,
        config: { ...native.config, api_version: 'latest' },
      })
    ).code,
    'api_version_unsupported',
  );
});
