import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { BusinessError } from '@opensupport/business-runtime';
import {
  registerBusinessRoutes,
  type BusinessManagement,
} from './business-routes.js';
import type { OperatorAccess } from './contracts.js';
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
      return {
        subject: 'server-user',
        roles:
          r.headers['x-test-role'] === 'reader'
            ? ['work_items.read']
            : ['admin'],
        tenant_ids: [tenant],
        admin: r.headers['x-test-role'] !== 'reader',
        display_name: null,
        email: null,
      };
    },
    assertTenant(r, id) {
      if (id !== tenant) throw new BusinessError('forbidden', 403);
      return this.principal(r);
    },
  };
  const services = {
    flow: {
      list: async () => {
        calls++;
        return [];
      },
    },
    operator: {
      reviseFacts: async (ctx: unknown) => {
        calls++;
        seen = ctx;
        return {};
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
  assert.equal((f.seen as { actor_id: string }).actor_id, 'server-user');
});
