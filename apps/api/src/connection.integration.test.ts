import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createPostgresPool } from './database.js';
import { PostgresConnectionService, ConnectionError, type NewConnection, type ConnectionProbe, type ConnectionView } from './connection-service.js';

const integration = process.env.AGENTOPS_RUN_INTEGRATION === '1' ? test : test.skip;

integration('connector registry: tenant isolation, CAS, audit/idempotency, route and verified identity on PostgreSQL',async(t)=>{
  const pool = createPostgresPool(process.env.DATABASE_URL ?? 'postgresql://agentops:agentops@localhost:5432/agentops');
  t.after(()=>pool.end());
  // Append-only audit records intentionally remain; run against a disposable DB.
  const tenant = randomUUID(); const other = randomUUID();
  for (const id of [tenant,other]) await pool.query('INSERT INTO tenants (id,slug,display_name) VALUES ($1,$2,$3)',[id,id,'Connector integration test']);
  let probe: ConnectionProbe = async(c)=>({healthy:true,code:'fixture_verified',operations:c.connector_key==='chatwoot'
    ? ['conversation.context.read','conversation.message.create'] : ['order.read','shipment.read','aftersales.read','aftersales.request.create']});
  const service = new PostgresConnectionService(pool,(c)=>probe(c),{allowlist:['chat.example.test','erp.example.test','fixture-shop.myshopify.com'],requireHttps:true});
  const ctx = (id=tenant,key=randomUUID()) => ({tenant_id:id,actor_id:'oidc:integration',idempotency_key:key});
  const input = (id=tenant,key:'chatwoot'|'rest_bridge'='chatwoot'):NewConnection => ({connector_key:key,environment:'sandbox',
    external_instance_id:key,external_account_id:'1',scope_namespace:'account',display_name:'Integration',
    base_url:key==='chatwoot'?'https://chat.example.test':'https://erp.example.test',
    credential_ref:`env:AGENTOPS_CONNECTOR_${id.replaceAll('-','').toUpperCase()}_TOKEN`,webhook_secret_ref:null,
    config:{inbox_ids:key==='chatwoot'?['1']:[],agent_ids:[],team_ids:[],bot_actor_ids:[],api_version:'test'},owner_queue:'support'});
  const code = (expected:string) => (error:unknown) => error instanceof ConnectionError && error.code === expected;
  const shopify: NewConnection = {...input(),connector_key:'shopify',base_url:'https://fixture-shop.myshopify.com',
    external_instance_id:'fixture-shop.myshopify.com',external_account_id:'gid://shopify/Shop/1',scope_namespace:'gid://shopify/Shop/1'};
  await assert.rejects(service.create(ctx(),{...shopify,external_instance_id:'alias'}),code('scope_mismatch'));
  await assert.rejects(service.create(ctx(),{...shopify,scope_namespace:'alias'}),code('scope_mismatch'));
  const native = await service.create(ctx(),shopify);
  assert.equal(native.connector_key,'shopify');
  await assert.rejects(service.create(ctx(),shopify),code('resource_conflict'));
  await assert.rejects(service.create(ctx(),{...input(),credential_ref:'env:AGENTOPS_MASTER_KEY'}),code('credential_scope_mismatch'));
  await assert.rejects(service.create(ctx(),{...input(),base_url:'https://untrusted.example.test'}),code('unsafe_connection_url'));
  await assert.rejects(service.create(ctx(),{...input(),base_url:'https://user:pass@chat.example.test'}),code('unsafe_connection_url'));
  const createCtx = ctx();
  const [a,b] = await Promise.all([service.create(createCtx,input()),service.create(createCtx,input())]);
  assert.deepEqual(a,b); assert.equal(a.status,'draft'); assert.equal(a.write_enabled,false);
  assert.ok(!JSON.stringify(a).includes('credential_ref'));
  await assert.rejects(service.create(createCtx,{...input(),display_name:'Changed'}),code('idempotency_conflict'));
  const foreign = await service.create(ctx(other),input(other));
  assert.notEqual(a.id,foreign.id);
  await assert.rejects(service.get(other,a.id),code('not_found'));
  await assert.rejects(service.create(ctx(),input()),code('resource_conflict'));
  let business = await service.create(ctx(),input(tenant,'rest_bridge'));
  let conversation:ConnectionView = a;
  const routeId = randomUUID();
  const route = {expected_version:0,conversation_connection_id:a.id,inbox_id:'1',store_scope_id:'store-1',
    operation:'order.read' as const,business_connection_id:business.id,owner_queue:'support',active:false};
  await assert.rejects(service.putRoute(ctx(),randomUUID(),{...route,business_connection_id:foreign.id}),code('not_found'));
  await assert.rejects(service.putRoute(ctx(),randomUUID(),{...route,active:true}),code('capability_unsupported'));
  await service.putRoute(ctx(),routeId,route);
  conversation = await service.validate(ctx(),a.id,1);
  business = await service.validate(ctx(),business.id,1);
  assert.ok(conversation.capabilities.every((p)=>p.effect==='read'));
  assert.ok(business.capabilities.every((p)=>p.effect==='read'));
  conversation = await service.transition(ctx(),a.id,'activate',conversation.config_version,'Scope reviewed');
  business = await service.transition(ctx(),business.id,'activate',business.config_version,'Scope reviewed');
  assert.equal(conversation.write_enabled,false); assert.equal(business.write_enabled,false);
  assert.equal(conversation.validated_version,conversation.config_version);
  assert.equal(business.validated_version,business.config_version);
  await service.putRoute(ctx(),routeId,{...route,expected_version:1,active:true});
  assert.equal((await service.resolveRoute(tenant,a.id,'1','order.read')).business_connection_id,business.id);
  await assert.rejects(service.resolveRoute(other,a.id,'1','order.read'),code('route_not_found'));
  await assert.rejects(service.putRoute(ctx(),randomUUID(),{...route,store_scope_id:'store-2',active:true}),code('route_ambiguous'));
  await assert.rejects(service.putRoute(ctx(),randomUUID(),{...route,operation:'aftersales.request.create',active:true}),code('capability_unsupported'));
  await assert.rejects(service.resolveIdentity(tenant,a.id,'42',business.id,'store-1'),code('identity_unverified'));
  const identityInput = {conversation_connection_id:a.id,contact_id:'42',business_connection_id:business.id,customer_id:'90071992547409931234',
    store_scope_id:'store-1',verification_method:'operator_verified' as const,evidence_ref:'verification:test',expires_at:new Date(Date.now()+3600000).toISOString()};
  const bound = await service.bindIdentity(ctx(),identityInput);
  assert.equal((await service.resolveIdentity(tenant,a.id,'42',business.id,'store-1')).customer_id,identityInput.customer_id);
  await assert.rejects(service.resolveIdentity(tenant,foreign.id,'42',business.id,'store-1'),code('identity_unverified'));
  await assert.rejects(service.bindIdentity(ctx(),{...identityInput,customer_id:'other-customer'}),code('resource_conflict'));
  await service.revokeIdentity(ctx(),String(bound.id));
  await assert.rejects(service.resolveIdentity(tenant,a.id,'42',business.id,'store-1'),code('identity_unverified'));
  const expired = await service.bindIdentity(ctx(),{...identityInput,expires_at:new Date(Date.now()+1000).toISOString()});
  await pool.query("UPDATE integration_identity_bindings SET verified_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE id=$1",[expired.id]);
  await assert.rejects(service.resolveIdentity(tenant,a.id,'42',business.id,'store-1'),code('identity_unverified'));
  const changes = {expected_config_version:conversation.config_version,display_name:'Changed',owner_queue:'support',config:a.config};
  const concurrent = await Promise.allSettled([service.patch(ctx(),a.id,changes),service.patch(ctx(),a.id,{...changes,display_name:'Other'})]);
  assert.equal(concurrent.filter((r)=>r.status==='fulfilled').length,1);
  const rejected = concurrent.find((r)=>r.status==='rejected');
  assert.ok(rejected?.status==='rejected' && code('version_conflict')(rejected.reason));
  assert.equal((await service.get(tenant,a.id)).status,'draft');
  await assert.rejects(service.resolveRoute(tenant,a.id,'1','order.read'),code('route_not_found'));
  // A slow successful network check must lose to a concurrent suspension.
  let release!:()=>void; let started!:()=>void;
  const startedPromise = new Promise<void>((resolve)=>{started=resolve;});
  probe = async()=>{started();await new Promise<void>((resolve)=>{release=resolve;});return {healthy:true,code:'verified',operations:['conversation.context.read']};};
  const before = await service.get(tenant,a.id);
  const pending = service.validate(ctx(),a.id,before.config_version);
  await startedPromise;
  const suspended = await service.transition(ctx(),a.id,'suspend',before.config_version,'Pause during validation');
  release(); await assert.rejects(pending,code('version_conflict'));
  assert.equal((await service.get(tenant,a.id)).status,'suspended');
  const revoked = await service.transition(ctx(),a.id,'revoke',suspended.config_version,'Retire');
  await assert.rejects(service.validate(ctx(),a.id,revoked.config_version),code('connection_revoked'));
  await assert.rejects(pool.query('UPDATE integration_connections SET external_account_id=$2 WHERE id=$1',[business.id,'other']),/immutable/);
  await assert.rejects(pool.query('UPDATE integration_management_audits SET actor_id=$2 WHERE tenant_id=$1',[tenant,'forged']),/append-only/);
  const audits = await pool.query('SELECT response::text FROM integration_management_audits WHERE tenant_id=$1',[tenant]);
  assert.ok(audits.rows.length>10); assert.ok(audits.rows.every((r)=>!r.response.includes('credential_ref')));
});
