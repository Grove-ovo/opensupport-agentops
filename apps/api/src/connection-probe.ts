import { evaluateChatwootBaseUrl, type ChatwootUrlPolicy } from '@opensupport/shared';
import type { ConnectionProbe, ConnectionProbeResult } from './connection-service.js';

/** M1 probes only account/inbox visibility. It does not certify message writes,
 * business execution, webhook authenticity, or conversation ownership. */
export function createConnectionProbe(
  secrets: { resolve(reference: string, tenantId: string): string | Promise<string> },
  policy: ChatwootUrlPolicy,
  fetcher: typeof fetch = fetch,
): ConnectionProbe {
  return async (connection) => {
    const fail = (code: string): ConnectionProbeResult => ({ healthy: false, code, operations: [] });
    if (connection.connector_key !== 'chatwoot') return fail('capability_unsupported');
    const evaluated = evaluateChatwootBaseUrl(connection.base_url, policy);
    if (!policy.allowlist.length || !evaluated.ok) return fail('unsafe_connection_url');
    const base = new URL(evaluated.normalized);
    if (base.username || base.password || base.search || base.hash || base.pathname !== '/') return fail('unsafe_connection_url');
    if (!/^[1-9][0-9]*$/u.test(connection.external_account_id)) return fail('scope_mismatch');
    try {
      const credential = await secrets.resolve(connection.credential_ref, connection.tenant_id);
      const response = await fetcher(`${base.origin}/api/v1/accounts/${connection.external_account_id}/inboxes`, {
        method: 'GET', headers: { api_access_token: credential, accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return fail(response.status === 401 || response.status === 403 ? 'permission_denied' : 'unavailable');
      }
      const payload: unknown = JSON.parse(await readBoundedBody(response, 1_048_576));
      if (!payload || typeof payload !== 'object' || !('payload' in payload) || !Array.isArray(payload.payload)) return fail('invalid_response');
      const inboxes = payload.payload.map((item: unknown) => {
        if (!item || typeof item !== 'object' || !('id' in item)) return null;
        return typeof item.id === 'number' && Number.isSafeInteger(item.id) && item.id > 0 ? String(item.id)
          : typeof item.id === 'string' && /^[1-9][0-9]*$/u.test(item.id) ? item.id : null;
      });
      if (connection.config.inbox_ids.length === 0 || !connection.config.inbox_ids.every((id) => inboxes.includes(id))) return fail('scope_mismatch');
      return { healthy: true, code: 'inbox_scope_verified', operations: ['conversation.inbox.read'] };
    } catch { return fail('unavailable'); }
  };
}

async function readBoundedBody(response: Response, limit: number): Promise<string> {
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
  } finally { await reader.cancel(); reader.releaseLock(); }
}
