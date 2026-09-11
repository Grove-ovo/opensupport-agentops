import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { BusinessError, choice, object, stableHash, text, type WorkflowService } from '@opensupport/business-runtime';

export interface BusinessCallbackDependencies {
  flow: WorkflowService;
  resolveSecret(ref: string, tenant: string): string | Promise<string>;
}
export function verifyBusinessCallback(headers: Record<string, unknown>, raw: string, keyId: string, secret: string, now = Date.now()) {
  const stamp = headers['x-agentops-timestamp'], delivery = headers['x-agentops-delivery-id'];
  const signature = headers['x-agentops-signature'];
  if (headers['x-agentops-key-id'] !== keyId || typeof stamp !== 'string' || !/^\d{10}$/u.test(stamp) ||
      Math.abs(now - Number(stamp) * 1000) > 300000 || typeof delivery !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,128}$/u.test(delivery) || typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/u.test(signature))
    throw new BusinessError('invalid_signature', 401);
  const expected = createHmac('sha256', secret).update(`${stamp}.${delivery}.${raw}`).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))) throw new BusinessError('invalid_signature', 401);
  return delivery;
}

/** Merchant Bridge callbacks are only authenticated readback signals. Native
 * Shopify does not use this HMAC envelope and continues to use polling. */
export async function registerBusinessCallbacks(app: FastifyInstance, deps: BusinessCallbackDependencies) {
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_r, body, done) => done(null, body));
  app.setErrorHandler((error, _r, reply) => {
    const transportStatus = typeof error === 'object' && error !== null && 'statusCode' in error ? error.statusCode : undefined;
    const status = error instanceof BusinessError ? error.statusCode
      : transportStatus === 413 ? 413 : transportStatus === 415 ? 415 : 503;
    const code = error instanceof BusinessError ? error.code
      : status === 413 ? 'payload_too_large' : status === 415 ? 'unsupported_media_type' : 'dependency_unavailable';
    void reply.status(status).send({ error: { code } });
  });
  app.post<{ Params: { connectionId: string }; Body: string }>(
    '/api/v1/integrations/:connectionId/events', { bodyLimit: 1_000_000 }, async (r, reply) => {
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(r.params.connectionId))
        throw new BusinessError('invalid_schema', 400);
      const c = (await deps.flow.db.pool.query(
        'SELECT id,tenant_id,connector_key,status,config_version,webhook_secret_ref FROM integration_connections WHERE id=$1', [r.params.connectionId],
      )).rows[0];
      if (!c || c.connector_key !== 'rest_bridge') throw new BusinessError('connection_not_found', 404);
      if (!['active', 'suspended'].includes(c.status)) throw new BusinessError('connection_inactive', 403);
      const prefix = `env:AGENTOPS_CONNECTOR_${String(c.tenant_id).replaceAll('-', '').toUpperCase()}_`;
      if (typeof c.webhook_secret_ref !== 'string' || !c.webhook_secret_ref.startsWith(prefix))
        throw new BusinessError('webhook_signature_not_configured', 503);
      const secret = await deps.resolveSecret(c.webhook_secret_ref, c.tenant_id);
      const delivery = verifyBusinessCallback(r.headers, r.body, `${c.id}:${c.config_version}`, secret);
      let parsed: unknown;
      try { parsed = JSON.parse(r.body); } catch { throw new BusinessError('invalid_payload', 400); }
      const b = object(parsed, ['schema_version', 'source_event_id', 'event_type', 'occurred_at', 'source_revision', 'subject', 'data']);
      choice(b.schema_version, ['1.0']);
      const sourceEvent = text(b.source_event_id, 256), type = text(b.event_type, 128);
      const occurred = text(b.occurred_at, 64);
      if (!Number.isFinite(Date.parse(occurred))) throw new BusinessError('invalid_timestamp', 400);
      const revision = b.source_revision === undefined ? occurred : text(b.source_revision, 256);
      const subject = object(b.subject, ['resource_type', 'external_id']);
      const resourceId = text(subject.external_id, 512);
      let requestKey: string | null = null;
      if (type === 'business.operation.updated') {
        choice(subject.resource_type, ['operation']);
        const data = object(b.data, ['external_request_key', 'submission_status', 'resource_id', 'error', 'not_applied_evidence_ref']);
        requestKey = text(data.external_request_key, 512);
        const status = choice(data.submission_status, ['accepted', 'applied', 'rejected', 'outcome_unknown']);
        if (status === 'applied') text(data.resource_id, 512);
        if (status === 'rejected') { object(data.error); text(data.not_applied_evidence_ref, 512); }
      } else if (type === 'aftersales.request.updated') {
        choice(subject.resource_type, ['aftersales_request']);
        const data = object(b.data, ['source_status']);
        text(data.source_status, 256);
      } else { text(subject.resource_type, 128); object(b.data); }
      const hash = stableHash(b), rawHash = createHash('sha256').update(r.body).digest('hex');
      const result = await deps.flow.db.transaction(c.tenant_id, async tx => {
        const live = (await tx.query('SELECT status,config_version FROM integration_connections WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [c.tenant_id, c.id])).rows[0];
        if (!live || !['active', 'suspended'].includes(live.status) || live.config_version !== c.config_version)
          throw new BusinessError('connection_changed', 409);
        const deliveryKey = `callback-delivery:${c.id}:${delivery}`;
        const seenDelivery = (await tx.query('SELECT input_hash,response FROM business_audits WHERE tenant_id=$1 AND idempotency_key=$2', [c.tenant_id, deliveryKey])).rows[0];
        if (seenDelivery) {
          if (seenDelivery.input_hash !== rawHash) throw new BusinessError('delivery_conflict', 409);
          return seenDelivery.response;
        }
        const prior = (await tx.query('SELECT id,content_hash,state FROM business_callbacks WHERE tenant_id=$1 AND connection_id=$2 AND external_event_id=$3 FOR UPDATE', [c.tenant_id, c.id, sourceEvent])).rows[0];
        let response: { callback_id: string; decision: string };
        if (prior) {
          if (prior.content_hash !== hash) {
            await tx.query("UPDATE business_callbacks SET state='quarantined' WHERE id=$1", [prior.id]);
            response = { callback_id: prior.id, decision: 'event_conflict' };
          } else response = { callback_id: prior.id, decision: 'duplicate' };
        } else {
          const supported = ['business.operation.updated', 'aftersales.request.updated'].includes(type);
          if (!requestKey && supported) {
            const command = (await tx.query(
              "SELECT logical_key FROM business_commands WHERE tenant_id=$1 AND connection_id=$2 AND operation='aftersales.request.create' AND receipt->'resource_ref'->>'external_id'=$3", [c.tenant_id, c.id, resourceId],
            )).rows;
            if (command.length === 1) requestKey = command[0].logical_key;
          }
          const id = randomUUID();
          await tx.query('INSERT INTO business_callbacks(id,tenant_id,connection_id,external_event_id,request_key,source_revision,payload_ciphertext,content_hash,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
            [id, c.tenant_id, c.id, sourceEvent, requestKey ?? `resource:${resourceId}`, revision,
              deps.flow.db.seal(c.tenant_id, `callback:${id}`, b), hash, supported ? 'pending' : 'processed']);
          if (supported) await deps.flow.db.enqueue(tx, c.tenant_id, 'callback', id, `callback:${id}`);
          response = { callback_id: id, decision: supported ? 'accepted' : 'ignored_unsupported' };
        }
        await tx.query('INSERT INTO business_audits(tenant_id,actor_id,action,resource_id,idempotency_key,input_hash,response) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [c.tenant_id, 'service:callback-ingress', 'callback.received', response.callback_id, deliveryKey, rawHash, JSON.stringify(response)]);
        return response;
      });
      return reply.status(202).send(result);
    });
}
