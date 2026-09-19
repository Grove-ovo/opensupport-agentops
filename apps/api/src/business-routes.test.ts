import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { BusinessError } from '@opensupport/business-runtime';
import {
  registerBusinessRoutes,
  type BusinessManagement,
} from './business-routes.js';
import type { OperatorAccess } from './contracts.js';
import {
  principalWithExplicitPermissions,
  testPrincipal,
} from './test-operator-access.js';
const tenant = '10000000-0000-4000-8000-000000000001',
  work = '10000000-0000-4000-8000-000000000002';
async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const app = Fastify();
  t.after(() => app.close());
  let calls = 0,
    seen: unknown;
  const access: OperatorAccess = {
    register() {},
    async requireSession(r) {
      if (r.headers.authorization !== 'session')
        throw new BusinessError('authentication_required', 401);
    },
    async requireCsrf(r) {
      if (r.headers['x-csrf-token'] !== 'csrf')
        throw new BusinessError('csrf_required', 403);
    },
    principal(r) {
      const header = String(r.headers['x-test-role'] ?? '');
      // 'reader' 只持有读权限;'none' 无任何权限;默认是客服 + 主管(可批准业务方案)。
      // 注意:默认**不含 admin** —— 管理员身份不构成业务授权(指令 §3.3、§5.3)。
      if (header === 'reader')
        return principalWithExplicitPermissions(['work_items.read'], [tenant]);
      if (header === 'none') return principalWithExplicitPermissions([], [tenant]);
      return testPrincipal(['operator', 'supervisor'], [tenant]);
    },
    requirePermission(r, required) {
      const principal = this.principal(r);
      if (!principal.permissions.includes(required))
        throw new BusinessError('forbidden', 403);
      return principal;
    },
    assertTenant(r, id) {
      if (id !== tenant) throw new BusinessError('forbidden', 403);
      return this.principal(r);
    },
  };
  const services = {
    flow: {
      evidence: async (scope: string, task: string, ids: string[]) => {
        calls++;
        seen = { scope, task, ids };
        if (task !== work) throw new BusinessError('evidence_unavailable', 422);
        return [{ id: ids[0], mime: 'image/png', ciphertext: 'sealed-fixture' }];
      },
      db: { open: () => Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64') },
      list: async () => {
        calls++;
        return [];
      },
    },
    operator: {
      manageTracking: async (ctx: unknown, id: string, input: unknown) => { calls++; seen = { ctx, id, input }; return { state: 'tracking' }; },
      reviseFacts: async (ctx: unknown) => {
        calls++;
        seen = ctx;
        return {};
      },
      transition: async (ctx: unknown, id: string, input: unknown) => {
        calls++;
        seen = { ctx, id, input };
        return { id, revision: 2 };
      },
    },
  } as unknown as BusinessManagement;
  await app.register(async (scope) =>
    registerBusinessRoutes(scope, services, access),
  );
  return {
    app,
    get calls() {
      return calls;
    },
    get seen() {
      return seen;
    },
  };
}
test('business routes require session, tenant scope and CSRF before mutation', async (t) => {
  const f = await fixture(t);
  const url = `/api/v1/work-items?tenant_id=${tenant}`;
  assert.equal((await f.app.inject({ url })).statusCode, 401);
  assert.equal(
    (
      await f.app.inject({
        url: '/api/v1/work-items?tenant_id=10000000-0000-4000-8000-000000000099',
        headers: { authorization: 'session' },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await f.app.inject({
        method: 'PATCH',
        url: `/api/v1/work-items/${work}/facts?tenant_id=${tenant}`,
        headers: { authorization: 'session' },
        payload: { expected_revision: 1, facts: {}, reason: 'test' },
      })
    ).statusCode,
    403,
  );
  assert.equal(f.calls, 0);
});

test('evidence downloads require tenant and read authority and return protected bytes', async t => {
  const f = await fixture(t), evidence = '10000000-0000-4000-8000-000000000003';
  const url = `/api/v1/work-items/${work}/evidence/${evidence}?tenant_id=${tenant}`;
  assert.equal((await f.app.inject({ url })).statusCode, 401);
  assert.equal((await f.app.inject({ url, headers: { authorization: 'session', 'x-test-role': 'none' } })).statusCode, 403);
  assert.equal((await f.app.inject({ url: url.replace(tenant, evidence), headers: { authorization: 'session' } })).statusCode, 403);
  assert.equal(f.calls, 0);
  const response = await f.app.inject({ url, headers: { authorization: 'session', 'x-test-role': 'reader' } });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'image/png');
  assert.equal(response.headers['cache-control'], 'private, no-store');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['content-disposition'], 'inline; filename="evidence.png"');
  assert.deepEqual(response.rawPayload, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.deepEqual(f.seen, { scope: tenant, task: work, ids: [evidence] });
  assert.equal((await f.app.inject({ url: url.replace(work, evidence), headers: { authorization: 'session' } })).statusCode, 422);
});
test('business mutation rejects client actor injection and string revisions', async (t) => {
  const f = await fixture(t);
  for (const extra of [{ actor_id: 'admin' }, { expected_revision: '1' }]) {
    const response = await f.app.inject({
      method: 'PATCH',
      url: `/api/v1/work-items/${work}/facts?tenant_id=${tenant}`,
      headers: {
        authorization: 'session',
        'x-csrf-token': 'csrf',
        'idempotency-key': 'test',
      },
      payload: { expected_revision: 1, facts: {}, reason: 'test', ...extra },
    });
    assert.equal(response.statusCode, 400);
  }
  assert.equal(f.calls, 0);
});
test('operator actor and authority are derived from verified session', async (t) => {
  const f = await fixture(t);
  const response = await f.app.inject({
    method: 'PATCH',
    url: `/api/v1/work-items/${work}/facts?tenant_id=${tenant}`,
    headers: {
      authorization: 'session',
      'x-csrf-token': 'csrf',
      'idempotency-key': 'test',
    },
    payload: { expected_revision: 1, facts: {}, reason: 'test' },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(f.calls, 1);
  // 操作人取自已验证会话,而不是请求体(§5.3)。
  // 会话主体的取值由 TestOperatorAccess 的 principal 决定,避免硬编码漂移。
  assert.equal(
    (f.seen as { actor_id: string }).actor_id,
    testPrincipal(['operator', 'supervisor'], [tenant]).subject,
  );
});

test('tracking decisions use their own reviewed version and reject forged state or actor', async t => {
  const f = await fixture(t), url = `/api/v1/work-items/${work}/tracking?tenant_id=${tenant}`;
  const headers = { authorization: 'session', 'x-csrf-token': 'csrf', 'idempotency-key': 'tracking-continue' };
  const payload = { tracking_id: '10000000-0000-4000-8000-000000000004', expected_version_hash: 'b'.repeat(64), action: 'continue', reason: 'Merchant still reviewing' };
  for (const extra of [{ actor_id: 'forged' }, { source_status: 'completed' }, { action: 'refund' }])
    assert.equal((await f.app.inject({ method: 'POST', url, headers, payload: { ...payload, ...extra } })).statusCode, 400);
  assert.equal(f.calls, 0);
  assert.equal((await f.app.inject({ method: 'POST', url, headers, payload })).statusCode, 200);
  assert.equal(f.calls, 1);
  assert.deepEqual((f.seen as { input: unknown }).input, payload);
});

test('reassign is exposed for supervisors and rejects unknown actions or fields', async t => {
  const f = await fixture(t),
    url = `/api/v1/work-items/${work}/transition?tenant_id=${tenant}`,
    headers = {
      authorization: 'session',
      'x-csrf-token': 'csrf',
      'idempotency-key': 'reassign-1',
    };
  // 未登记的字段与动作一律拒绝。
  for (const payload of [
    { expected_revision: 1, action: 'reassign', reason: 'Rebalance', target_owner: 'op-2', forged: true },
    { expected_revision: 1, action: 'transfer', reason: 'Rebalance' },
  ])
    assert.equal(
      (await f.app.inject({ method: 'POST', url, headers, payload })).statusCode,
      400,
    );
  assert.equal(f.calls, 0);

  const payload = {
    expected_revision: 1,
    action: 'reassign',
    reason: 'Rebalance the queue',
    target_owner: 'op-2',
  };
  assert.equal(
    (await f.app.inject({ method: 'POST', url, headers, payload })).statusCode,
    200,
  );
  assert.equal(f.calls, 1);
  assert.deepEqual((f.seen as { input: unknown }).input, payload);
});

test('reassign to null returns the item to the unassigned queue', async t => {
  const f = await fixture(t),
    url = `/api/v1/work-items/${work}/transition?tenant_id=${tenant}`;
  const response = await f.app.inject({
    method: 'POST',
    url,
    headers: {
      authorization: 'session',
      'x-csrf-token': 'csrf',
      'idempotency-key': 'reassign-2',
    },
    payload: {
      expected_revision: 1,
      action: 'reassign',
      reason: 'Return to queue',
      target_owner: null,
    },
  });
  assert.equal(response.statusCode, 200);
  assert.equal((f.seen as { input: { target_owner: string | null } }).input.target_owner, null);
});
