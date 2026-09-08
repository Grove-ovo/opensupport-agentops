import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConnectionProbe } from './connection-probe.js';
import type { StoredConnection } from './connection-service.js';
const connection:StoredConnection = {id:'test',tenant_id:'tenant',connector_key:'chatwoot',environment:'sandbox',external_instance_id:'test',
  external_account_id:'90071992547409931234',scope_namespace:'account',display_name:'Test',base_url:'https://chat.example.test',
  credential_ref:'env:TEST_TOKEN',webhook_secret_ref:null,config:{inbox_ids:['2'],agent_ids:[],team_ids:[],bot_actor_ids:[],api_version:'test'},
  owner_queue:'support',config_version:1,status:'draft',health:'unknown',write_enabled:false,capabilities:[],validated_version:null,validated_at:null,validation_code:null};
const policy = {allowlist:['chat.example.test'],requireHttps:true};
test('read-only probe checks inbox scope and advertises only the operation it observed',async()=>{
  const calls:unknown[]=[];
  const probe=createConnectionProbe({resolve:()=> 'private-token'},policy,async(url,init)=>{
    calls.push({url,method:init?.method,redirect:init?.redirect}); return Response.json({payload:[{id:2}]});
  });
  const result=await probe(connection);
  assert.deepEqual(result,{healthy:true,code:'inbox_scope_verified',operations:['conversation.inbox.read']});
  assert.deepEqual(calls,[{url:'https://chat.example.test/api/v1/accounts/90071992547409931234/inboxes',method:'GET',redirect:'error'}]);
});
test('probe fails closed on unsupported bridge, changed scope, transport, schema and oversized responses',async()=>{
  const secret={resolve:()=> 'private-token'};
  for(const [fetcher,code] of [
    [async()=>Response.json({payload:[{id:3}]}),'scope_mismatch'],
    [async()=>Response.json({data:[]}), 'invalid_response'],
    [async()=>new Response('private-token',{status:403}),'permission_denied'],
    [async()=>new Response('x'.repeat(1_048_577)), 'unavailable'],
    [async()=>{throw new Error('private-token');},'unavailable'],
  ] as const){
    const result=await createConnectionProbe(secret,policy,fetcher)(connection);
    assert.equal(result.code,code); assert.equal(result.healthy,false); assert.ok(!JSON.stringify(result).includes('private-token'));
  }
  const probe=createConnectionProbe(secret,policy,async()=>{throw new Error('must not fetch');});
  assert.equal((await probe({...connection,connector_key:'rest_bridge'})).code,'capability_unsupported');
  assert.equal((await probe({...connection,base_url:'https://untrusted.example.test'})).code,'unsafe_connection_url');
});
