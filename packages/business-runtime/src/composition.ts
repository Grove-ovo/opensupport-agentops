import type { Pool } from 'pg';
import { ChatwootConversationAdapter } from '@opensupport/chatwoot';
import type {
  ChatwootUrlPolicy,
  ConnectionStatus,
  OperationProfile,
} from '@opensupport/shared';
import { RestBusinessBridge } from './bridge.js';
import { WorkflowService, type WorkflowDependencies } from './service.js';
import { WorkflowStorage } from './storage.js';
import { WorkflowExecutor } from './executor.js';
import { WorkflowOperatorService } from './operator-service.js';
import { WorkflowInstructionService } from './instructions.js';
import { BusinessWorkflowWorker } from './worker.js';
import { BusinessError } from './validation.js';
import type { BusinessProfile } from './types.js';
interface Connection {
  id: string;
  tenant_id: string;
  connector_key: string;
  status: ConnectionStatus;
  config_version: number;
  base_url: string;
  external_account_id: string;
  credential_ref: string;
  write_enabled: boolean;
  capabilities: OperationProfile[];
  config: {
    inbox_ids: string[];
    agent_ids: string[];
    team_ids: string[];
    bot_actor_ids: string[];
  };
}
export interface WorkflowCompositionOptions {
  pool: Pool;
  masterKey: Buffer;
  keyId: string;
  urlPolicy: ChatwootUrlPolicy;
  resolveSecret(ref: string, tenant: string): string | Promise<string>;
  classify: WorkflowDependencies['classify'];
  answerPolicy?: WorkflowDependencies['answerPolicy'];
  fetcher?: typeof fetch;
}
/** The only layer importing concrete vendor adapters. API and worker can share
 * this composition while the planner/executor depend exclusively on ports. */
export function createBusinessWorkflow(options: WorkflowCompositionOptions) {
  const db = new WorkflowStorage(
    options.pool,
    options.masterKey,
    options.keyId,
  );
  const load = async (tenant: string, id: string) => {
    const r = await options.pool.query<Connection>(
      'SELECT * FROM integration_connections WHERE tenant_id=$1 AND id=$2',
      [tenant, id],
    );
    return r.rows[0] ?? null;
  };
  const resolve = async (ref: string, tenant: string) => {
    const prefix = `env:AGENTOPS_CONNECTOR_${tenant.replaceAll('-', '').toUpperCase()}_`;
    if (!ref.startsWith(prefix) || !/^env:[A-Z][A-Z0-9_]{1,127}$/u.test(ref))
      throw new BusinessError('credential_scope_mismatch', 403);
    return options.resolveSecret(ref, tenant);
  };
  let executor: WorkflowExecutor;
  const chat = new ChatwootConversationAdapter({
    loadConnection: async (ctx) => {
      const c = await load(ctx.tenant_id, ctx.connection_id);
      if (!c || c.connector_key !== 'chatwoot') return null;
      return {
        tenant_id: c.tenant_id,
        connection_id: c.id,
        config_version: String(c.config_version),
        status: c.status,
        base_url: c.base_url,
        account_id: c.external_account_id,
        credential_ref: c.credential_ref,
        write_enabled: c.write_enabled,
        inbox_ids: c.config.inbox_ids,
        agent_ids: c.config.agent_ids,
        team_ids: c.config.team_ids,
        bot_actor_ids: c.config.bot_actor_ids,
        operations: c.capabilities,
        max_text_length: 20000,
      };
    },
    credentials: { resolve },
    url_policy: options.urlPolicy,
    ...(options.fetcher ? { fetcher: options.fetcher } : {}),
    coordinator: {
      execute: (...args) => executor.execute(...args),
      isPaused: (...args) => executor.isPaused(...args),
      ownsMessage: (...args) => executor.ownsMessage(...args),
      ownsDelivery: (...args) => executor.ownsDelivery(...args),
    },
  });
  const bridge = new RestBusinessBridge({
    loadConnection: async (tenant, id) => {
      const c = await load(tenant, id);
      if (!c || c.connector_key !== 'rest_bridge') return null;
      const row = (
        await options.pool.query<{ profile: BusinessProfile }>(
          'SELECT profile FROM business_connection_profiles WHERE tenant_id=$1 AND connection_id=$2 AND config_version=$3',
          [tenant, id, c.config_version],
        )
      ).rows[0];
      return {
        tenant_id: c.tenant_id,
        id: c.id,
        base_url: c.base_url,
        config_version: c.config_version,
        status: c.status,
        credential_ref: c.credential_ref,
        write_enabled: c.write_enabled,
        profile: row?.profile ?? null,
      };
    },
    resolveSecret: resolve,
    urlPolicy: options.urlPolicy,
    ...(options.fetcher ? { fetcher: options.fetcher } : {}),
  });
  const flow = new WorkflowService(db, {
    business: () => bridge,
    conversation: () => chat,
    classify: options.classify,
    ...(options.answerPolicy ? { answerPolicy: options.answerPolicy } : {}),
  });
  executor = new WorkflowExecutor(flow);
  const operator = new WorkflowOperatorService(flow),
    instructions = new WorkflowInstructionService(operator, executor),
    worker = new BusinessWorkflowWorker(executor, (tenant, id) =>
      instructions.run(tenant, id),
    );
  return { flow, operator, instructions, executor, worker, chat, bridge };
}
