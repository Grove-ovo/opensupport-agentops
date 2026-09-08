import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  evaluateChatwootBaseUrl, isUuid,
  type BusinessRouteOperation, type ChatwootUrlPolicy, type ConnectionHealth,
  type ConnectionStatus, type OperationProfile,
} from '@opensupport/shared';

export class ConnectionError extends Error {
  constructor(readonly code: string, readonly statusCode = 409) { super(code); }
}

export interface ConnectionConfig {
  inbox_ids: string[];
  agent_ids: string[];
  team_ids: string[];
  bot_actor_ids: string[];
  api_version: string;
}
export interface NewConnection {
  connector_key: 'chatwoot' | 'rest_bridge' | 'shopify';
  environment: 'sandbox' | 'production';
  external_instance_id: string;
  external_account_id: string;
  scope_namespace: string;
  display_name: string;
  base_url: string;
  credential_ref: string;
  webhook_secret_ref: string | null;
  config: ConnectionConfig;
  owner_queue: string;
}
export interface StoredConnection extends NewConnection {
  id: string;
  tenant_id: string;
  config_version: number;
  status: ConnectionStatus;
  health: ConnectionHealth;
  write_enabled: boolean;
  capabilities: OperationProfile[];
  validated_version: number | null;
  validated_at: string | null;
  validation_code: string | null;
}
export type ConnectionView = Omit<StoredConnection, 'credential_ref' | 'webhook_secret_ref'> & {
  has_credential: boolean; has_webhook_secret: boolean;
};
export interface ManagementContext { tenant_id: string; actor_id: string; idempotency_key: string }
export interface ConnectionProbeResult {
  healthy: boolean;
  code: string;
  operations: string[];
}
export type ConnectionProbe = (connection: StoredConnection) => Promise<ConnectionProbeResult>;
export interface RouteInput {
  expected_version: number;
  conversation_connection_id: string;
  inbox_id: string;
  store_scope_id: string;
  operation: BusinessRouteOperation;
  business_connection_id: string;
  owner_queue: string;
  active: boolean;
}
export interface IdentityInput {
  conversation_connection_id: string; contact_id: string;
  business_connection_id: string; customer_id: string; store_scope_id: string;
  verification_method: 'operator_verified' | 'trusted_external_mapping';
  evidence_ref: string; expires_at: string;
}

const conversationOperations = ['conversation.inbox.read', 'conversation.context.read', 'conversation.message.create',
  'conversation.note.create', 'conversation.assign', 'conversation.status.set', 'conversation.delivery.read'];
const businessOperations = ['order.read', 'shipment.read', 'aftersales.read', 'aftersales.request.create'];
export const CONNECTOR_DEFINITIONS = [
  { connector_key: 'chatwoot', category: 'conversation', adapter_version: '1.0.0',
    contract_version: '1.0', operations: conversationOperations, readiness: 'read_validation' },
  { connector_key: 'shopify', category: 'business', adapter_version: '1.0.0', contract_version: '1.0', operations: businessOperations, readiness: 'read_validation' },
  { connector_key: 'rest_bridge', category: 'business', adapter_version: '1.0.0',
    contract_version: '1.0', operations: businessOperations, readiness: 'read_validation' },
] as const;

function view(row: StoredConnection): ConnectionView {
  // Never serialize the storage row: besides references it has driver timestamps.
  return { id: row.id, tenant_id: row.tenant_id, connector_key: row.connector_key,
    environment: row.environment, external_instance_id: row.external_instance_id,
    external_account_id: row.external_account_id, scope_namespace: row.scope_namespace,
    display_name: row.display_name, base_url: row.base_url, config: row.config,
    config_version: row.config_version, status: row.status, health: row.health,
    write_enabled: row.write_enabled, owner_queue: row.owner_queue,
    capabilities: row.capabilities, validated_version: row.validated_version,
    validated_at: row.validated_at, validation_code: row.validation_code,
    has_credential: true, has_webhook_secret: row.webhook_secret_ref !== null };
}

export class PostgresConnectionService {
  constructor(readonly pool: Pool, private readonly probe: ConnectionProbe,
    private readonly urlPolicy: ChatwootUrlPolicy) {}

  async list(tenantId: string): Promise<ConnectionView[]> {
    const rows = await this.pool.query<StoredConnection>(
      'SELECT * FROM integration_connections WHERE tenant_id=$1 ORDER BY created_at,id LIMIT 101', [tenantId]);
    if (rows.rows.length > 100) throw new ConnectionError('list_limit_exceeded',422);
    return rows.rows.map(view);
  }
  async get(tenantId: string, id: string): Promise<ConnectionView> {
    return view(await this.load(this.pool, tenantId, id));
  }
  async create(ctx: ManagementContext, input: NewConnection): Promise<ConnectionView> {
    this.validateInput(input, ctx.tenant_id);
    return this.mutate(ctx, 'connection.create', input, async (tx) => {
      const result = await tx.query<StoredConnection>(`INSERT INTO integration_connections
        (tenant_id,connector_key,environment,external_instance_id,external_account_id,
         scope_namespace,display_name,base_url,credential_ref,webhook_secret_ref,config,owner_queue)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [ctx.tenant_id, input.connector_key, input.environment, input.external_instance_id,
        input.external_account_id, input.scope_namespace, input.display_name,
        new URL(input.base_url).origin, input.credential_ref, input.webhook_secret_ref,
        JSON.stringify(input.config), input.owner_queue]);
      return view(result.rows[0]!);
    });
  }

  async patch(ctx: ManagementContext, id: string, input: {
    expected_config_version: number; display_name: string; owner_queue: string; config: ConnectionConfig;
  }): Promise<ConnectionView> {
    return this.mutate(ctx, 'connection.patch', { id, ...input }, async (tx) => {
      const row = await this.load(tx, ctx.tenant_id, id, input.expected_config_version);
      this.validateInput({ ...row, ...input }, ctx.tenant_id);
      const result = await tx.query<StoredConnection>(`UPDATE integration_connections
        SET display_name=$3,owner_queue=$4,config=$5,config_version=config_version+1,
          status='draft',health='unknown',write_enabled=false,capabilities='[]',
          validated_version=NULL,validated_at=NULL,validation_code=NULL,updated_at=now()
        WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [ctx.tenant_id,id,input.display_name,input.owner_queue,JSON.stringify(input.config)]);
      return view(result.rows[0]!);
    });
  }

  /** Probe outside a transaction. CAS on finalize prevents a stale successful
   * probe from re-enabling a concurrently changed/revoked connection. */
  async validate(ctx: ManagementContext, id: string, expected: number): Promise<ConnectionView> {
    const cached = await this.previous(ctx, 'connection.validate', { id, expected });
    if (cached) return cached as ConnectionView;
    const row = await this.load(this.pool, ctx.tenant_id, id, expected);
    let result: ConnectionProbeResult;
    try { result = await this.probe(row); }
    catch { result = { healthy: false, code: 'unavailable', operations: [] }; }
    return this.mutate(ctx, 'connection.validate', { id, expected }, async (tx) => {
      await this.load(tx, ctx.tenant_id, id, expected);
      const supported = row.connector_key === 'chatwoot' ? conversationOperations : businessOperations;
      // A connectivity probe cannot prove a write permission or remote idempotency.
      const capabilities = result.healthy ? result.operations
        .filter((op) => supported.includes(op) && op.endsWith('.read'))
        .filter((op, index, all) => all.indexOf(op) === index)
        .map(readProfile) : [];
      const updated = await tx.query<StoredConnection>(`UPDATE integration_connections
        SET status=$3,health=$4,validated_version=config_version+1,validated_at=now(),
          validation_code=$5,capabilities=$6,write_enabled=false,
          config_version=config_version+1,updated_at=now()
        WHERE tenant_id=$1 AND id=$2 RETURNING *`, [ctx.tenant_id,id,
        result.healthy ? 'validating' : 'error', result.healthy ? 'healthy' : 'unavailable',
        /^[a-z][a-z0-9_]{0,63}$/u.test(result.code) ? result.code : 'unavailable', JSON.stringify(capabilities)]);
      return view(updated.rows[0]!);
    });
  }

  async transition(ctx: ManagementContext, id: string,
    action: 'activate' | 'suspend' | 'revoke', expected: number, reason: string): Promise<ConnectionView> {
    return this.mutate(ctx, `connection.${action}`, { id, expected, reason }, async (tx) => {
      const row = await this.load(tx,ctx.tenant_id,id,expected);
      if (action === 'activate' && (row.status !== 'validating' || row.health !== 'healthy'
        || row.validated_version !== row.config_version || !row.owner_queue
        || (row.connector_key === 'chatwoot' && row.config.inbox_ids.length === 0))) {
        throw new ConnectionError('precondition_failed');
      }
      if (action === 'activate') {
        // Draft routes can be configured before either connection is active,
        // avoiding circular activation. Activation never implicitly enables a route.
        const routes = await tx.query<{ inbox_id: string }>(`SELECT inbox_id FROM integration_route_bindings
          WHERE tenant_id=$1 AND owner_queue<>'' AND
            (conversation_connection_id=$2 OR business_connection_id=$2)`,[ctx.tenant_id,id]);
        if (!routes.rows.length || (category(row) === 'conversation'
          && !row.config.inbox_ids.every((inbox) => routes.rows.some((r) => r.inbox_id === inbox)))) {
          throw new ConnectionError('route_not_found');
        }
      }
      const updated = await tx.query<StoredConnection>(`UPDATE integration_connections
        SET status=$3,write_enabled=false,
          validated_version=CASE WHEN $3='active' THEN config_version+1 ELSE validated_version END,
          config_version=config_version+1,updated_at=now()
        WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [ctx.tenant_id,id,action === 'activate' ? 'active' : action === 'suspend' ? 'suspended' : 'revoked']);
      return view(updated.rows[0]!);
    });
  }

  async rotate(ctx: ManagementContext, id: string, input: {
    expected_config_version: number; credential_ref: string; webhook_secret_ref: string | null;
  }): Promise<ConnectionView> {
    return this.mutate(ctx,'connection.rotate_credential',{id,...input},async(tx) => {
      const row = await this.load(tx,ctx.tenant_id,id,input.expected_config_version);
      this.validateInput({...row,...input}, ctx.tenant_id);
      const updated = await tx.query<StoredConnection>(`UPDATE integration_connections
        SET credential_ref=$3,webhook_secret_ref=$4,config_version=config_version+1,
          status='draft',health='unknown',write_enabled=false,capabilities='[]',
          validated_version=NULL,validated_at=NULL,validation_code=NULL,updated_at=now()
        WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [ctx.tenant_id,id,input.credential_ref,input.webhook_secret_ref]);
      return view(updated.rows[0]!);
    });
  }

  async putRoute(ctx: ManagementContext, id: string, input: RouteInput): Promise<Record<string, unknown>> {
    return this.mutate(ctx,'route.put',{id,...input},async(tx) => {
      // Fixed lock ordering when a route references two connections.
      const ids = [...new Set([input.conversation_connection_id,input.business_connection_id])].sort();
      const connections = new Map<string,StoredConnection>();
      for (const cid of ids) connections.set(cid, await this.load(tx,ctx.tenant_id,cid));
      const source = connections.get(input.conversation_connection_id)!;
      const target = connections.get(input.business_connection_id)!;
      if (category(source) !== 'conversation' || category(target) !== 'business'
        || !source.config.inbox_ids.includes(input.inbox_id)
        || source.environment !== target.environment) throw new ConnectionError('scope_mismatch',403);
      if (input.active && (source.status !== 'active' || target.status !== 'active'
        || !target.capabilities.some((p) => p.operation === input.operation && p.enabled)
        || (input.operation === 'aftersales.request.create' && !target.write_enabled))) {
        throw new ConnectionError('capability_unsupported',422);
      }
      const old = await tx.query<{version:number}>(
        'SELECT version FROM integration_route_bindings WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[ctx.tenant_id,id]);
      if ((old.rows[0]?.version ?? 0) !== input.expected_version) throw new ConnectionError('version_conflict');
      const updated = await tx.query(`INSERT INTO integration_route_bindings
        (id,tenant_id,conversation_connection_id,inbox_id,store_scope_id,operation,business_connection_id,owner_queue,active)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT(id) DO UPDATE SET conversation_connection_id=EXCLUDED.conversation_connection_id,
          inbox_id=EXCLUDED.inbox_id,store_scope_id=EXCLUDED.store_scope_id,operation=EXCLUDED.operation,
          business_connection_id=EXCLUDED.business_connection_id,owner_queue=EXCLUDED.owner_queue,
          active=EXCLUDED.active,version=integration_route_bindings.version+1,updated_at=now()
        WHERE integration_route_bindings.tenant_id=EXCLUDED.tenant_id RETURNING *`,
      [id,ctx.tenant_id,input.conversation_connection_id,input.inbox_id,input.store_scope_id,
        input.operation,input.business_connection_id,input.owner_queue,input.active]);
      if (!updated.rows[0]) throw new ConnectionError('scope_mismatch',403);
      return updated.rows[0];
    });
  }

  async resolveRoute(tenant: string, connection: string, inbox: string, operation: BusinessRouteOperation) {
    const result = await this.pool.query(`SELECT r.* FROM integration_route_bindings r
      JOIN integration_connections s ON s.tenant_id=r.tenant_id AND s.id=r.conversation_connection_id
      JOIN integration_connections b ON b.tenant_id=r.tenant_id AND b.id=r.business_connection_id
      WHERE r.tenant_id=$1 AND r.conversation_connection_id=$2 AND r.inbox_id=$3
        AND r.operation=$4 AND r.active AND s.status='active' AND b.status='active'
        AND s.config->'inbox_ids' ? r.inbox_id
        AND b.capabilities @> $5::jsonb
        AND ($4 <> 'aftersales.request.create' OR b.write_enabled)`,
    [tenant,connection,inbox,operation,JSON.stringify([{operation,enabled:true}])]);
    if (result.rows.length !== 1) throw new ConnectionError(result.rows.length ? 'route_ambiguous':'route_not_found');
    return result.rows[0]!;
  }

  async bindIdentity(ctx: ManagementContext, input: IdentityInput) {
    return this.mutate(ctx,'identity.bind',input,async(tx) => {
      if (!Number.isFinite(Date.parse(input.expires_at)) || Date.parse(input.expires_at) <= Date.now()
        || Date.parse(input.expires_at) > Date.now()+30*86_400_000) throw new ConnectionError('invalid_expiry',400);
      const ids = [...new Set([input.conversation_connection_id,input.business_connection_id])].sort();
      const connections = new Map<string,StoredConnection>();
      for (const id of ids) connections.set(id,await this.load(tx,ctx.tenant_id,id));
      const source = connections.get(input.conversation_connection_id)!;
      const target = connections.get(input.business_connection_id)!;
      if (category(source) !== 'conversation' || category(target) !== 'business'
        || source.status !== 'active' || target.status !== 'active'
        || source.environment !== target.environment) throw new ConnectionError('scope_mismatch',403);
      const route = await tx.query(`SELECT id FROM integration_route_bindings WHERE tenant_id=$1
        AND conversation_connection_id=$2 AND business_connection_id=$3 AND store_scope_id=$4 AND active`,
      [ctx.tenant_id,source.id,target.id,input.store_scope_id]);
      if (route.rows.length === 0) throw new ConnectionError('route_not_found');
      const result = await tx.query(`INSERT INTO integration_identity_bindings
        (tenant_id,conversation_connection_id,contact_id,business_connection_id,customer_id,
        store_scope_id,verification_method,evidence_ref,verified_by,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, [ctx.tenant_id,source.id,input.contact_id,
        target.id,input.customer_id,input.store_scope_id,input.verification_method,input.evidence_ref,
        ctx.actor_id,input.expires_at]);
      return result.rows[0]!;
    });
  }

  async revokeIdentity(ctx: ManagementContext, id: string) {
    return this.mutate(ctx,'identity.revoke',{id},async(tx) => {
      const result = await tx.query(`UPDATE integration_identity_bindings SET revoked_at=COALESCE(revoked_at,now())
        WHERE tenant_id=$1 AND id=$2 RETURNING *`,[ctx.tenant_id,id]);
      if (!result.rows[0]) throw new ConnectionError('not_found',404);
      return result.rows[0];
    });
  }

  async resolveIdentity(tenant: string, conversation: string, contact: string, business: string, store: string) {
    const result = await this.pool.query(`SELECT i.* FROM integration_identity_bindings i
      JOIN integration_connections c ON c.tenant_id=i.tenant_id AND c.id=i.conversation_connection_id
      JOIN integration_connections b ON b.tenant_id=i.tenant_id AND b.id=i.business_connection_id
      WHERE i.tenant_id=$1 AND i.conversation_connection_id=$2 AND i.contact_id=$3
        AND i.business_connection_id=$4 AND i.store_scope_id=$5 AND i.revoked_at IS NULL
        AND i.expires_at>now() AND c.status='active' AND b.status='active'
        AND EXISTS (SELECT 1 FROM integration_route_bindings r WHERE r.tenant_id=i.tenant_id
          AND r.conversation_connection_id=i.conversation_connection_id
          AND r.business_connection_id=i.business_connection_id AND r.store_scope_id=i.store_scope_id
          AND r.active AND c.config->'inbox_ids' ? r.inbox_id)`,[tenant,conversation,contact,business,store]);
    if (result.rows.length !== 1) throw new ConnectionError('identity_unverified',403);
    return result.rows[0]!;
  }

  private async load(tx: Pick<Pool,'query'> | PoolClient, tenant: string, id: string, expected?: number) {
    const result = await tx.query<StoredConnection>(`SELECT * FROM integration_connections
      WHERE tenant_id=$1 AND id=$2${tx === this.pool ? '' : ' FOR UPDATE'}`,[tenant,id]);
    const row = result.rows[0];
    if (!row) throw new ConnectionError('not_found',404);
    if (expected !== undefined && row.status === 'revoked') throw new ConnectionError('connection_revoked',403);
    if (expected !== undefined && row.config_version !== expected) throw new ConnectionError('version_conflict');
    return row;
  }

  private validateInput(input: NewConnection, tenantId: string) {
    const evaluated = evaluateChatwootBaseUrl(input.base_url,this.urlPolicy);
    const url = evaluated.ok ? new URL(evaluated.normalized) : null;
    if (!this.urlPolicy.allowlist.length || !url || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
      throw new ConnectionError('unsafe_connection_url',400);
    }
    if (input.connector_key === 'shopify' && (url.protocol !== 'https:'
      || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/u.test(url.hostname)
      || url.port || input.external_instance_id !== url.hostname
      || input.scope_namespace !== input.external_account_id
      || !/^gid:\/\/shopify\/Shop\/[0-9]+$/u.test(input.external_account_id))) {
      throw new ConnectionError('scope_mismatch',400);
    }
    if (!/^env:[A-Z][A-Z0-9_]{0,127}$/u.test(input.credential_ref)
      || (input.webhook_secret_ref !== null && !/^env:[A-Z][A-Z0-9_]{0,127}$/u.test(input.webhook_secret_ref))) {
      throw new ConnectionError('invalid_credential_reference',400);
    }
    // New connections cannot name another tenant's or the application's env
    // secrets. Deployment administrators provision only this tenant namespace.
    const prefix = `env:AGENTOPS_CONNECTOR_${tenantId.replaceAll('-', '').toUpperCase()}_`;
    if (!input.credential_ref.startsWith(prefix)
      || (input.webhook_secret_ref !== null && !input.webhook_secret_ref.startsWith(prefix))) {
      throw new ConnectionError('credential_scope_mismatch',403);
    }
    if (input.connector_key === 'chatwoot' && !/^[1-9][0-9]*$/u.test(input.external_account_id)) {
      throw new ConnectionError('invalid_account_id',400);
    }
  }

  private hash(ctx: ManagementContext, action: string, input: unknown) {
    return createHash('sha256').update(JSON.stringify(canonical({actor:ctx.actor_id,action,input}))).digest('hex');
  }
  private async previous(ctx: ManagementContext, action: string, input: unknown) {
    const result = await this.pool.query(`SELECT request_hash,response FROM integration_management_audits
      WHERE tenant_id=$1 AND idempotency_key=$2`,[ctx.tenant_id,ctx.idempotency_key]);
    const row = result.rows[0];
    if (!row) return null;
    if (row.request_hash !== this.hash(ctx,action,input)) throw new ConnectionError('idempotency_conflict');
    return row.response as unknown;
  }
  private async mutate<T extends {id?:unknown}>(ctx:ManagementContext,action:string,input:unknown,
    fn:(tx:PoolClient)=>Promise<T>):Promise<T> {
    if (!isUuid(ctx.tenant_id) || !ctx.actor_id || !ctx.idempotency_key) throw new ConnectionError('invalid_schema',400);
    const tx = await this.pool.connect();
    try {
      await tx.query('BEGIN');
      // Serialize management requests per tenant. Short transactions only; no
      // provider I/O while holding either this lock or a pool client.
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,19))',[ctx.tenant_id]);
      const prior = await tx.query(`SELECT request_hash,response FROM integration_management_audits
        WHERE tenant_id=$1 AND idempotency_key=$2`,[ctx.tenant_id,ctx.idempotency_key]);
      const hash = this.hash(ctx,action,input);
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== hash) throw new ConnectionError('idempotency_conflict');
        await tx.query('COMMIT');
        return prior.rows[0].response as T;
      }
      const result = JSON.parse(JSON.stringify(await fn(tx))) as T;
      await tx.query(`INSERT INTO integration_management_audits
        (tenant_id,actor_id,idempotency_key,request_hash,action,resource_id,response)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,[ctx.tenant_id,ctx.actor_id,ctx.idempotency_key,hash,action,
        typeof result.id === 'string' ? result.id : randomUUID(),JSON.stringify(result)]);
      await tx.query('COMMIT');
      return result;
    } catch(error) {
      await tx.query('ROLLBACK');
      if (error instanceof ConnectionError) throw error;
      const code = (error as {code?:string}).code;
      if (code === '23505') throw new ConnectionError(action === 'route.put' ? 'route_ambiguous':'resource_conflict');
      if (code === '23503' || code === '23514') throw new ConnectionError('scope_mismatch',403);
      throw new ConnectionError('storage_unavailable',503);
    } finally { tx.release(); }
  }
}

function category(connection: StoredConnection) {
  return CONNECTOR_DEFINITIONS.find((d) => d.connector_key === connection.connector_key)?.category;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)]));
  return value;
}
function readProfile(operation: string): OperationProfile {
  return { operation,contract_version:'1.0',effect:'read',enabled:true,required_scopes:[operation],
    completion:'sync',idempotency:'none',idempotency_retention_seconds:null,lookup:'resource_only',
    consistency_window_seconds:null,callback:'none',poll_supported:true,conditional_write:false,
    limits:{timeout_ms:5000,max_attempts:3,max_concurrency:5},constraints_ref:'connector-foundation-v1' };
}
