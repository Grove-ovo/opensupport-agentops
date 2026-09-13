import {
  ShopifyBusinessAdapter,
  SHOPIFY_API_VERSION,
} from '@opensupport/business-runtime';
import {
  evaluateChatwootBaseUrl,
  type ChatwootUrlPolicy,
} from '@opensupport/shared';
import type {
  ConnectionProbe,
  ConnectionProbeResult,
} from './connection-service.js';

/** Probes account/inbox visibility or the authenticated Bridge handshake. It does not certify message writes,
 * business execution, webhook authenticity, or conversation ownership. */
export function createConnectionProbe(
  secrets: {
    resolve(reference: string, tenantId: string): string | Promise<string>;
  },
  policy: ChatwootUrlPolicy,
  fetcher: typeof fetch = fetch,
): ConnectionProbe {
  return async (connection) => {
    const fail = (code: string): ConnectionProbeResult => ({
      healthy: false,
      code,
      operations: [],
    });
    const evaluated = evaluateChatwootBaseUrl(connection.base_url, policy);
    if (!policy.allowlist.length || !evaluated.ok)
      return fail('unsafe_connection_url');
    const base = new URL(evaluated.normalized);
    if (
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      base.pathname !== '/'
    )
      return fail('unsafe_connection_url');
    if (
      connection.connector_key === 'chatwoot' &&
      !/^[1-9][0-9]*$/u.test(connection.external_account_id)
    )
      return fail('scope_mismatch');
    try {
      const credential = await secrets.resolve(
        connection.credential_ref,
        connection.tenant_id,
      );
      if (connection.connector_key === 'shopify') {
        if (connection.config.api_version !== SHOPIFY_API_VERSION)
          return fail('api_version_unsupported');
        const probeOnly = () => {
          throw new Error('probe_only');
        };
        const adapter = new ShopifyBusinessAdapter({
          loadConnection: async () => ({ ...connection, profile: null }),
          resolveSecret: () => credential,
          urlPolicy: policy,
          fetcher,
          authorizeCustomer: async () => false,
          sealProof: probeOnly,
          openProof: probeOnly,
          claimDispatch: async () => false,
          findSubmission: async () => null,
        });
        const scopes = await adapter.probe({
          tenant_id: connection.tenant_id,
          connection_id: connection.id,
          config_version: String(connection.config_version),
          store_scope_id: connection.scope_namespace,
          work_item_id: 'probe',
          trace_id: 'probe',
          request_id: 'probe',
          deadline_at: new Date(Date.now() + 5000).toISOString(),
          auth_context_ref: 'service:connection-probe',
        });
        if (
          !['read_orders', 'read_customers', 'read_returns'].every((scope) =>
            scopes.includes(scope),
          )
        )
          return fail('permission_denied');
        return {
          healthy: true,
          code: 'shopify_scope_verified',
          operations: ['order.read', 'shipment.read', 'aftersales.read'],
        };
      }
      if (connection.connector_key === 'rest_bridge') {
        const response = await fetcher(`${base.origin}/v1/capabilities`, {
          method: 'GET',
          headers: {
            authorization: `Bearer ${credential}`,
            accept: 'application/json',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) {
          await response.body?.cancel();
          return fail(
            [401, 403].includes(response.status)
              ? 'permission_denied'
              : 'unavailable',
          );
        }
        const payload: unknown = JSON.parse(
          await readBoundedBody(response, 1_048_576),
        );
        if (!payload || typeof payload !== 'object' || Array.isArray(payload))
          return fail('invalid_response');
        const p = payload as Record<string, unknown>;
        if (
          p.schema_version !== '1.0' ||
          p.api_version !== connection.config.api_version ||
          p.instance_id !== connection.external_instance_id ||
          p.account_id !== connection.external_account_id ||
          p.scope_namespace !== connection.scope_namespace
        )
          return fail('scope_mismatch');
        if (
          !Array.isArray(p.operations) ||
          p.operations.some((op) => typeof op !== 'string') ||
          p.operations.length > 30
        )
          return fail('invalid_response');
        const operations = [
          'order.read',
          'shipment.read',
          'aftersales.read',
        ].filter((op) => (p.operations as string[]).includes(op));
        if (
          !operations.includes('order.read') ||
          p.order_access_verification !== true
        )
          return fail('identity_verification_unsupported');
        return { healthy: true, code: 'bridge_scope_verified', operations };
      }
      const response = await fetcher(
        `${base.origin}/api/v1/accounts/${connection.external_account_id}/inboxes`,
        {
          method: 'GET',
          headers: { api_access_token: credential, accept: 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        return fail(
          response.status === 401 || response.status === 403
            ? 'permission_denied'
            : 'unavailable',
        );
      }
      const payload: unknown = JSON.parse(
        await readBoundedBody(response, 1_048_576),
      );
      if (
        !payload ||
        typeof payload !== 'object' ||
        !('payload' in payload) ||
        !Array.isArray(payload.payload)
      )
        return fail('invalid_response');
      const inboxes = payload.payload.map((item: unknown) => {
        if (!item || typeof item !== 'object' || !('id' in item)) return null;
        return typeof item.id === 'number' &&
          Number.isSafeInteger(item.id) &&
          item.id > 0
          ? String(item.id)
          : typeof item.id === 'string' && /^[1-9][0-9]*$/u.test(item.id)
            ? item.id
            : null;
      });
      if (
        connection.config.inbox_ids.length === 0 ||
        !connection.config.inbox_ids.every((id) => inboxes.includes(id))
      )
        return fail('scope_mismatch');
      return {
        healthy: true,
        code: 'inbox_scope_verified',
        // Listing inboxes with the account token proves the same account-scoped
        // read access used for conversation context; message writes stay
        // unclaimed until they are actually exercised.
        operations: ['conversation.inbox.read', 'conversation.context.read'],
      };
    } catch {
      return fail('unavailable');
    }
  };
}

async function readBoundedBody(
  response: Response,
  limit: number,
): Promise<string> {
  if (!response.body) throw new Error('empty_response');
  const reader = response.body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('response_too_large');
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}
