import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { registerConnectionRoutes, type ConnectionManagement } from './connection-routes.js';
import { ConnectionError, type ConnectionView, type NewConnection } from './connection-service.js';
import { TestOperatorAccess, testPrincipal } from './test-operator-access.js';

const tenant = '11111111-1111-4111-8111-111111111111';
const connection = '22222222-2222-4222-8222-222222222222';
const input: NewConnection = { connector_key:'chatwoot',environment:'sandbox',external_instance_id:'test',
  external_account_id:'1',scope_namespace:'account',display_name:'Test',base_url:'https://chat.example.test',
  credential_ref:'env:AGENTOPS_CONNECTOR_11111111111141118111111111111111_TOKEN',webhook_secret_ref:null,
  config:{inbox_ids:['1'],agent_ids:[],team_ids:[],bot_actor_ids:[],api_version:'test'},owner_queue:'support' };
const { credential_ref: _credential, webhook_secret_ref: _webhook, ...safe } = input;
const view: ConnectionView = { ...safe,id:connection,tenant_id:tenant,config_version:1,status:'draft',health:'unknown',
  write_enabled:false,capabilities:[],validated_version:null,validated_at:null,validation_code:null,has_credential:true,has_webhook_secret:false };
const headers = { 'x-csrf-token':'test-csrf','idempotency-key':'test.create' };
const url = `/api/v1/connections?tenant_id=${tenant}`;
function stub(overrides: Partial<ConnectionManagement> = {}): ConnectionManagement {
  const unexpected = async (): Promise<never> => { throw new Error('unexpected service call'); };
  return { list:unexpected,get:unexpected,create:unexpected,patch:unexpected,validate:unexpected,transition:unexpected,
    rotate:unexpected,putRoute:unexpected,bindIdentity:unexpected,revokeIdentity:unexpected,...overrides };
}
async function setup(service: ConnectionManagement, access = new TestOperatorAccess()) {
  const app = Fastify();
  await app.register(async (scope) => registerConnectionRoutes(scope,service,access));
  return app;
}

test('connection API rejects anonymous, foreign tenant, missing role and CSRF before storage', async (t) => {
  // 平台接入属于 Admin:只有持有 connections.manage 权限的账号可访问(指令 §3.3、§3.4)。
  const admin = testPrincipal(['admin'], [tenant]);
  const withoutTenant = testPrincipal(['admin'], []);
  // 客服与主管没有配置入口 —— 即使显式声明权限串也不构成角色。
  const operatorOnly = testPrincipal(['operator'], [tenant]);
  for (const [access, target, hdrs, expected] of [
    [new TestOperatorAccess(undefined,false),url,headers,401],
    [new TestOperatorAccess(withoutTenant),url,headers,403],
    [new TestOperatorAccess(operatorOnly),url,headers,403],
    [new TestOperatorAccess(admin),url,{'idempotency-key':'key'},403],
  ] as const) {
    const app = await setup(stub(),access); t.after(()=>app.close());
    const response = await app.inject({method:'POST',url:target,headers:hdrs,payload:input});
    assert.equal(response.statusCode,expected,response.body);
  }
});

test('connection mutation derives actor from session and requires strict fields and idempotency', async (t) => {
  const calls: unknown[] = [];
  const app = await setup(stub({create:async(ctx,body)=>{calls.push({ctx,body});return view;}})); t.after(()=>app.close());
  for (const body of [{...input,actor_id:'forged'},{...input,tenant_id:tenant},{...input,write_enabled:true},
    {...input,config:{...input.config,approved:true}},{...input,external_account_id:42}]) {
    const response = await app.inject({method:'POST',url,headers,payload:body});
    assert.equal(response.statusCode,400,response.body);
  }
  // Fastify normally coerces numbers to strings. Opaque external identifiers
  // must retain the caller's original JSON type (including very large IDs).
  assert.equal(calls.length,0);
  assert.equal((await app.inject({method:'POST',url,headers:{'x-csrf-token':'test-csrf'},payload:input})).statusCode,400);
  const response = await app.inject({method:'POST',url,headers,payload:input});
  assert.equal(response.statusCode,201,response.body);
  assert.deepEqual(calls,[{ctx:{tenant_id:tenant,actor_id:'oidc:test-operator',idempotency_key:'test.create'},body:input}]);
  assert.ok(!response.body.includes('credential_ref'));
});

test('connection API preserves version conflicts and does not leak database/provider errors',async(t)=>{
  const app = await setup(stub({get:async()=>{throw new Error('password=secret-token');},patch:async()=>{throw new ConnectionError('version_conflict');}})); t.after(()=>app.close());
  const read = await app.inject({url:`/api/v1/connections/${connection}?tenant_id=${tenant}`});
  assert.equal(read.statusCode,503); assert.ok(!read.body.includes('secret-token'));
  const patch = await app.inject({method:'PATCH',url:`/api/v1/connections/${connection}?tenant_id=${tenant}`,headers,
    payload:{expected_config_version:1,display_name:'Test',owner_queue:'support',config:input.config}});
  assert.equal(patch.statusCode,409); assert.equal(patch.json().error.code,'version_conflict');
});
