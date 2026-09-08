import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { encryptApiKey, decryptApiKey } from '@opensupport/model-config';
import { BusinessError, stableHash } from './validation.js';
import type { OperatorContext, WorkItem } from './types.js';
export class WorkflowStorage {
  constructor(
    readonly pool: Pool,
    private readonly masterKey: Buffer,
    private readonly keyId: string,
  ) {}
  seal(tenant: string, resource: string, value: unknown): string {
    return encryptApiKey({
      tenantId: tenant,
      provider: `workflow:${resource}`,
      apiKey: JSON.stringify(value),
      masterKey: this.masterKey,
      keyId: this.keyId,
    });
  }
  open<T>(tenant: string, resource: string, value: string): T {
    return JSON.parse(
      decryptApiKey({
        tenantId: tenant,
        provider: `workflow:${resource}`,
        encryptedReference: value,
        masterKey: this.masterKey,
      }),
    ) as T;
  }
  async transaction<T>(
    tenant: string,
    fn: (tx: PoolClient) => Promise<T>,
  ): Promise<T> {
    const tx = await this.pool.connect();
    try {
      await tx.query('BEGIN');
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,20))', [
        tenant,
      ]);
      const result = await fn(tx);
      await tx.query('COMMIT');
      return result;
    } catch (e) {
      await tx.query('ROLLBACK');
      if (e instanceof BusinessError) throw e;
      const code = (e as { code?: string }).code;
      if (code === '23505') throw new BusinessError('conflict');
      if (code === '23503' || code === '23514')
        throw new BusinessError('scope_mismatch', 403);
      throw new BusinessError('storage_unavailable', 503);
    } finally {
      tx.release();
    }
  }
  async operator<T extends object>(
    ctx: OperatorContext,
    action: string,
    resource: string,
    input: unknown,
    role: string,
    fn: (tx: PoolClient) => Promise<T>,
  ): Promise<T> {
    if (!ctx.roles.includes('admin') && !ctx.roles.includes(role))
      throw new BusinessError('forbidden', 403);
    if (
      !ctx.idempotency_key ||
      !ctx.actor_id ||
      !Number.isFinite(Date.parse(ctx.authority_expires_at)) ||
      Date.parse(ctx.authority_expires_at) <= Date.now()
    )
      throw new BusinessError('authority_expired', 403);
    return this.transaction(ctx.tenant_id, async (tx) => {
      const prior = await tx.query(
        'SELECT input_hash,response FROM business_audits WHERE tenant_id=$1 AND idempotency_key=$2',
        [ctx.tenant_id, ctx.idempotency_key],
      );
      const hash = stableHash({ actor: ctx.actor_id, action, resource, input });
      if (prior.rows[0]) {
        if (prior.rows[0].input_hash !== hash)
          throw new BusinessError('idempotency_conflict');
        return prior.rows[0].response as T;
      }
      // Trusted session roles are synchronized only on operator requests. Worker
      // execution rechecks this durable authority and never replays saved roles.
      const authority = await tx.query<{ active: boolean }>(
        'SELECT active FROM business_authorities WHERE tenant_id=$1 AND actor_id=$2 FOR UPDATE',
        [ctx.tenant_id, ctx.actor_id],
      );
      if (authority.rows[0]?.active === false)
        throw new BusinessError('authority_revoked', 403);
      await tx.query(
        `INSERT INTO business_authorities(tenant_id,actor_id,roles,expires_at) VALUES($1,$2,$3,$4)
     ON CONFLICT(tenant_id,actor_id) DO UPDATE SET roles=EXCLUDED.roles,expires_at=EXCLUDED.expires_at,
       revision=business_authorities.revision+CASE WHEN business_authorities.roles<>EXCLUDED.roles THEN 1 ELSE 0 END,updated_at=now()`,
        [
          ctx.tenant_id,
          ctx.actor_id,
          JSON.stringify([...ctx.roles].sort()),
          ctx.authority_expires_at,
        ],
      );
      const result = JSON.parse(JSON.stringify(await fn(tx))) as T;
      await tx.query(
        'INSERT INTO business_audits(tenant_id,actor_id,action,resource_id,idempotency_key,input_hash,response) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [
          ctx.tenant_id,
          ctx.actor_id,
          action,
          resource,
          ctx.idempotency_key,
          hash,
          JSON.stringify(result),
        ],
      );
      return result;
    });
  }
  async work(
    tenant: string,
    id: string,
    tx: Pool | PoolClient = this.pool,
  ): Promise<WorkItem> {
    const result = await tx.query<WorkItem>(
      `SELECT * FROM business_work_items WHERE tenant_id=$1 AND id=$2${tx === this.pool ? '' : ' FOR UPDATE'}`,
      [tenant, id],
    );
    if (!result.rows[0]) throw new BusinessError('not_found', 404);
    return result.rows[0];
  }
  async enqueue(
    tx: PoolClient,
    tenant: string,
    kind: string,
    id: string,
    key: string,
    delayMs = 0,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO business_jobs(tenant_id,kind,resource_id,dedupe_key,available_at) VALUES($1,$2,$3,$4,now()+$5*interval '1 millisecond') ON CONFLICT(tenant_id,dedupe_key) DO NOTHING`,
      [tenant, kind, id, key, delayMs],
    );
  }
  async audit(
    tx: PoolClient,
    tenant: string,
    action: string,
    resource: string,
    response: unknown,
  ): Promise<void> {
    await tx.query(
      'INSERT INTO business_audits(tenant_id,actor_id,action,resource_id,idempotency_key,input_hash,response) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [
        tenant,
        'service:business-worker',
        action,
        resource,
        randomUUID(),
        stableHash(response),
        JSON.stringify(response),
      ],
    );
  }
}
