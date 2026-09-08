import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { OperatorAccess } from './contracts.js';
import {
  ConnectionError, CONNECTOR_DEFINITIONS, type PostgresConnectionService,
  type ManagementContext, type NewConnection, type RouteInput, type IdentityInput,
} from './connection-service.js';

export type ConnectionManagement = Pick<PostgresConnectionService,
  'list' | 'get' | 'create' | 'patch' | 'validate' | 'transition' | 'rotate' | 'putRoute' | 'bindIdentity' | 'revokeIdentity'>;

type Schema = { type?: string; properties?: Record<string, Schema>; items?: Schema; [key: string]: unknown };
const text = (maxLength = 512): Schema => ({ type: 'string', minLength: 1, maxLength, pattern: '^[^\\u0000-\\u001f]+$' });
const uuid: Schema = { type: 'string', format: 'uuid' };
const version: Schema = { type: 'integer', minimum: 1, maximum: 2147483646 };
const object = (properties: Record<string, Schema>): Schema => ({
  type: 'object', additionalProperties: false, required: Object.keys(properties), properties,
});
const ids: Schema = { type: 'array', items: text(), uniqueItems: true, maxItems: 100 };
const config = object({ inbox_ids: ids, agent_ids: ids, team_ids: ids, bot_actor_ids: ids, api_version: text(64) });
const credential: Schema = { type: 'string', pattern: '^env:[A-Z][A-Z0-9_]{1,127}$' };
const webhook: Schema = { anyOf: [credential, { type: 'null' }] };
const query = object({ tenant_id: uuid });
const idParams = object({ id: uuid });
const actionBody = object({ expected_config_version: version, reason: text(1000) });
const createBody = object({
  connector_key: { enum: ['chatwoot', 'rest_bridge', 'shopify'] }, environment: { enum: ['sandbox', 'production'] },
  external_instance_id: text(256), external_account_id: text(), scope_namespace: text(256),
  display_name: text(200), base_url: text(2048), credential_ref: credential, webhook_secret_ref: webhook,
  config, owner_queue: text(256),
});
const patchBody = object({ expected_config_version: version, display_name: text(200), owner_queue: text(256), config });
const rotateBody = object({ expected_config_version: version, credential_ref: credential, webhook_secret_ref: webhook });
const routeBody = object({ expected_version: { ...version, minimum: 0 }, conversation_connection_id: uuid,
  inbox_id: text(), store_scope_id: text(256), operation: { enum: ['order.read', 'shipment.read', 'aftersales.read', 'aftersales.request.create'] },
  business_connection_id: uuid, owner_queue: text(256), active: { type: 'boolean' },
});
const identityBody = object({ conversation_connection_id: uuid, contact_id: text(), business_connection_id: uuid,
  customer_id: text(), store_scope_id: text(256), verification_method: { enum: ['operator_verified', 'trusted_external_mapping'] },
  evidence_ref: text(512), expires_at: { type: 'string', format: 'date-time' },
});
type Scoped = { Querystring: { tenant_id: string }; Params: { id: string } };

/** All routes are operator-only. tenant_id selects an authorized session scope;
 * it is never accepted as proof of tenant membership. No client actor fields. */
export async function registerConnectionRoutes(app: FastifyInstance, service: ConnectionManagement, access: OperatorAccess) {
  app.addHook('preValidation', async (request, reply) => {
    await access.requireSession(request, reply);
    const principal = access.principal(request);
    if (!principal.admin && !principal.roles.includes('connections.manage')) throw new ConnectionError('forbidden', 403);
    if (request.method !== 'GET') await access.requireCsrf(request, reply);
    rejectUnknown(request.query, query);
    const tenant = (request.query as { tenant_id?: unknown }).tenant_id;
    if (typeof tenant === 'string') access.assertTenant(request, tenant);
    if (request.routeOptions.schema?.body) rejectUnknown(request.body, request.routeOptions.schema.body as Schema);
  });
  app.setErrorHandler((error, _request, reply) => {
    const status = error instanceof ConnectionError ? error.statusCode :
      typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number'
        && [400, 401, 403, 404, 409, 422].includes(error.statusCode) ? error.statusCode : 503;
    const code = error instanceof ConnectionError ? error.code : status === 401 ? 'authentication_required'
      : status === 403 ? 'forbidden' : status === 400 ? 'invalid_schema' : 'storage_unavailable';
    void reply.status(status).send({ error: { code } });
  });
  app.get<Scoped>('/api/v1/connector-definitions', { schema: { querystring: query } }, async () => CONNECTOR_DEFINITIONS);
  app.get<Scoped>('/api/v1/connections', { schema: { querystring: query } }, async (r) => service.list(r.query.tenant_id));
  app.get<Scoped>('/api/v1/connections/:id', { schema: { querystring: query, params: idParams } }, async (r) => service.get(r.query.tenant_id, r.params.id));
  for (const suffix of ['capabilities', 'health'] as const) {
    app.get<Scoped>(`/api/v1/connections/:id/${suffix}`, { schema: { querystring: query, params: idParams } }, async (r) => {
      const c = await service.get(r.query.tenant_id, r.params.id);
      return suffix === 'capabilities' ? { config_version: c.config_version, capabilities: c.capabilities, write_enabled: c.write_enabled }
        : { config_version: c.config_version, status: c.status, health: c.health, observed_at: c.validated_at, validation_code: c.validation_code };
    });
  }
  const context = (r: FastifyRequest): ManagementContext => {
    const key = r.headers['idempotency-key'];
    if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,256}$/u.test(key)) throw new ConnectionError('idempotency_key_required',400);
    return { tenant_id: (r.query as { tenant_id: string }).tenant_id, actor_id: access.principal(r).subject, idempotency_key: key };
  };
  app.post<Scoped & { Body: NewConnection }>('/api/v1/connections',
    { schema: { querystring: query, body: createBody } }, async (r, reply) => reply.status(201).send(await service.create(context(r), r.body)));
  app.patch<Scoped & { Body: Parameters<ConnectionManagement['patch']>[2] }>('/api/v1/connections/:id',
    { schema: { querystring: query, params: idParams, body: patchBody } }, async (r) => service.patch(context(r),r.params.id,r.body));
  app.post<Scoped & { Body: { expected_config_version: number } }>('/api/v1/connections/:id/validate',
    { schema: { querystring: query, params: idParams, body: object({ expected_config_version: version }) } },
    async (r) => service.validate(context(r),r.params.id,r.body.expected_config_version));
  for (const action of ['activate', 'suspend', 'revoke'] as const) {
    app.post<Scoped & { Body: { expected_config_version: number; reason: string } }>(`/api/v1/connections/:id/${action}`,
      { schema: { querystring: query, params: idParams, body: actionBody } },
      async (r) => service.transition(context(r),r.params.id,action,r.body.expected_config_version,r.body.reason));
  }
  app.post<Scoped & { Body: Parameters<ConnectionManagement['rotate']>[2] }>('/api/v1/connections/:id/rotate-credential',
    { schema: { querystring: query, params: idParams, body: rotateBody } }, async (r) => service.rotate(context(r),r.params.id,r.body));
  app.put<Scoped & { Body: RouteInput }>('/api/v1/route-bindings/:id',
    { schema: { querystring: query, params: idParams, body: routeBody } }, async (r) => service.putRoute(context(r),r.params.id,r.body));
  app.post<Scoped & { Body: IdentityInput }>('/api/v1/identity-bindings',
    { schema: { querystring: query, body: identityBody } }, async (r, reply) => reply.status(201).send(await service.bindIdentity(context(r),r.body)));
  app.post<Scoped>('/api/v1/identity-bindings/:id/revoke',
    { schema: { querystring: query, params: idParams, body: object({}) } }, async (r) => service.revokeIdentity(context(r),r.params.id));
}

function rejectUnknown(value: unknown, schema: Schema): void {
  // Fastify's default AJV strips extra properties. Reject them before validation
  // so actor/approval/scope injection is visible and never silently accepted.
  if (schema.type === 'string' && typeof value !== 'string') throw new ConnectionError('invalid_schema',400);
  if (schema.type === 'boolean' && typeof value !== 'boolean') throw new ConnectionError('invalid_schema',400);
  if (schema.type === 'integer' && (typeof value !== 'number' || !Number.isInteger(value))) throw new ConnectionError('invalid_schema',400);
  if (schema.type === 'array' && Array.isArray(value) && schema.items) {
    for (const item of value) rejectUnknown(item, schema.items);
  }
  if (schema.type === 'object' && value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      const childSchema = schema.properties?.[key];
      if (!childSchema) throw new ConnectionError('invalid_schema',400);
      rejectUnknown(child, childSchema);
    }
  }
}
