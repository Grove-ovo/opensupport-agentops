import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import { createBusinessWorkflow } from '@opensupport/business-runtime';
import { createPostgresPool } from './database.js';
import { registerBusinessCallbacks, verifyBusinessCallback } from './business-callbacks.js';

const secret = 'fixture-only';
const signed = (raw: string, key: string, delivery = randomUUID(), stamp = String(Math.floor(Date.now() / 1000))) => ({
  'content-type': 'application/json', 'x-agentops-key-id': key, 'x-agentops-delivery-id': delivery,
  'x-agentops-timestamp': stamp,
  'x-agentops-signature': `sha256=${createHmac('sha256', secret).update(`${stamp}.${delivery}.${raw}`).digest('hex')}`,
});
test('Bridge callback authentication binds raw content, delivery, current key and freshness', () => {
  const raw = '{"schema_version":"1.0"}', headers = signed(raw, 'key:1');
  assert.equal(verifyBusinessCallback(headers, raw, 'key:1', secret), headers['x-agentops-delivery-id']);
  for (const value of [
    { ...headers, 'x-agentops-delivery-id': 'changed' },
    { ...headers, 'x-agentops-key-id': 'key:2' },
    signed(raw, 'key:1', randomUUID(), '1700000000'),
    { ...headers, 'x-agentops-signature': 'sha256=bad' },
  ]) assert.throws(() => verifyBusinessCallback(value, raw, 'key:1', secret), { code: 'invalid_signature' });
  assert.throws(() => verifyBusinessCallback(headers, `${raw} `, 'key:1', secret), { code: 'invalid_signature' });
});

test('authenticated Bridge callbacks persist and dedupe before ACK without trusting completion claims', { skip: process.env.AGENTOPS_RUN_INTEGRATION !== '1' }, async t => {
  const pool = createPostgresPool(process.env.DATABASE_URL!), tenant = randomUUID(), connection = randomUUID();
  t.after(() => pool.end());
  await pool.query('INSERT INTO tenants(id,slug,display_name) VALUES($1,$2,$3)', [tenant, `cb-${tenant}`, 'Callback fixture']);
  const ref = `env:AGENTOPS_CONNECTOR_${tenant.replaceAll('-', '').toUpperCase()}_CALLBACK`;
  await pool.query(`INSERT INTO integration_connections(id,tenant_id,connector_key,environment,external_instance_id,external_account_id,scope_namespace,display_name,base_url,credential_ref,webhook_secret_ref,config,status,owner_queue)
    VALUES($1,$2,'rest_bridge','sandbox','fixture','account','store','Callback fixture','https://fixture.example',$3,$3,'{}','active','support')`, [connection, tenant, ref]);
  const services = createBusinessWorkflow({ pool, masterKey: Buffer.alloc(32, 5), keyId: 'test',
    urlPolicy: { allowlist: ['fixture.example'], requireHttps: true },
    resolveSecret: () => secret, classify: async () => [],
    fetcher: async () => { throw new Error('callbacks must not call vendors inline'); },
  });
  const app = Fastify();
  t.after(() => app.close());
  await app.register(scope => registerBusinessCallbacks(scope, { flow: services.flow, resolveSecret: () => secret }));
  const event = { schema_version: '1.0', source_event_id: 'first', event_type: 'business.operation.updated',
    occurred_at: new Date().toISOString(), source_revision: '1', subject: { resource_type: 'operation', external_id: 'op-1' },
    data: { external_request_key: 'not-an-authorized-command', submission_status: 'applied', resource_id: 'return-1' } };
  const raw = JSON.stringify(event), url = `/api/v1/integrations/${connection}/events`, headers = signed(raw, `${connection}:1`);
  const send = (body = raw, h = signed(body, `${connection}:1`)) => app.inject({ method: 'POST', url, payload: body, headers: h });
  const first = await send(raw, headers);
  assert.equal(first.statusCode, 202);
  assert.equal(first.json().decision, 'accepted');
  assert.deepEqual((await send(raw, headers)).json(), first.json());
  assert.equal((await send()).json().decision, 'duplicate');
  assert.equal((await pool.query('SELECT id FROM business_jobs WHERE tenant_id=$1', [tenant])).rowCount, 1);
  assert.equal((await pool.query('SELECT id FROM business_commands WHERE tenant_id=$1', [tenant])).rowCount, 0);
  assert.equal((await send(`${raw} `, headers)).statusCode, 401);
  assert.equal((await send(JSON.stringify({ ...event, tenant_id: randomUUID() }))).statusCode, 400);
  assert.equal((await send('x'.repeat(1_000_001))).statusCode, 413);
  const conflict = JSON.stringify({ ...event, data: { ...event.data, resource_id: 'other-return' } });
  assert.equal((await send(conflict)).json().decision, 'event_conflict');
  assert.equal((await pool.query('SELECT state FROM business_callbacks WHERE tenant_id=$1', [tenant])).rows[0].state, 'quarantined');
  await services.worker.callback(tenant, first.json().callback_id);
  assert.equal((await pool.query('SELECT id FROM business_commands WHERE tenant_id=$1', [tenant])).rowCount, 0);
  await pool.query("UPDATE integration_connections SET status='revoked' WHERE tenant_id=$1 AND id=$2", [tenant, connection]);
  assert.equal((await send()).statusCode, 403);
});
