import assert from 'node:assert/strict';
import { test } from 'node:test';
import { externalRefKey, isScopedExternalRef, type ExternalRef } from './connectors.js';
test('external references preserve opaque IDs and separate tenant, connection and resource kind',()=>{
  const ref:ExternalRef={tenant_id:'tenant',connection_id:'store:a',resource_type:'order',external_id:'90071992547409931234'};
  const scope={...ref,config_version:'1'};
  assert.ok(isScopedExternalRef(ref,scope,'order'));
  for (const invalid of [{...ref,external_id:42},{...ref,external_id:'a\n'},{...ref,tenant_id:'other'},
    {...ref,connection_id:'store:b'},{...ref,resource_type:'customer'}]) assert.equal(isScopedExternalRef(invalid,scope,'order'),false);
  assert.notEqual(externalRefKey(ref),externalRefKey({...ref,connection_id:'store:b'}));
  assert.notEqual(externalRefKey({...ref,connection_id:'a:b',external_id:'c'}),externalRefKey({...ref,connection_id:'a',external_id:'b:c'}));
});
