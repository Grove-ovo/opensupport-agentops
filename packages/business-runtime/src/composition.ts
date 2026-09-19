import type { Pool } from 'pg';
import { ChatwootConversationAdapter } from '@opensupport/chatwoot';
import type {
  ChatwootUrlPolicy,
  ConnectionStatus,
  OperationProfile,
} from '@opensupport/shared';
import { ShopifyBusinessAdapter } from './shopify.js';
import { RestBusinessBridge } from './bridge.js';
import { WorkflowService, type WorkflowDependencies } from './service.js';
import { WorkflowStorage } from './storage.js';
import { WorkflowExecutor } from './executor.js';
import { WorkflowOperatorService } from './operator-service.js';
import { ReplyService } from './reply-service.js';
import { WorkflowInstructionService } from './instructions.js';
import { BusinessWorkflowWorker } from './worker.js';
import { BusinessError, stableHash } from './validation.js';
import type { BusinessProfile, BusinessPort } from './types.js';
interface Connection {
  id: string;
  tenant_id: string;
  connector_key: string;
  status: ConnectionStatus;
  config_version: number;
  base_url: string;
  external_account_id: string;
  external_instance_id: string;
  scope_namespace: string;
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
  const shopify = new ShopifyBusinessAdapter({
    loadConnection: async (tenant, id) => {
      const c = await load(tenant, id);
      if (!c || c.connector_key !== 'shopify') return null;
      const profile =
        (
          await options.pool.query<{ profile: BusinessProfile }>(
            'SELECT profile FROM business_connection_profiles WHERE tenant_id=$1 AND connection_id=$2 AND config_version=$3',
            [tenant, id, c.config_version],
          )
        ).rows[0]?.profile ?? null;
      return { ...c, profile };
    },
    resolveSecret: resolve,
    urlPolicy: options.urlPolicy,
    ...(options.fetcher ? { fetcher: options.fetcher } : {}),
    authorizeCustomer: async (ctx, customer, binding) => {
      const result = await options.pool.query(
        `SELECT b.id FROM integration_identity_bindings b JOIN business_work_items w ON w.tenant_id=b.tenant_id AND w.connection_id=b.conversation_connection_id AND w.contact_id=b.contact_id AND w.store_scope_id=b.store_scope_id JOIN integration_route_bindings r ON r.tenant_id=b.tenant_id AND r.conversation_connection_id=b.conversation_connection_id AND r.business_connection_id=b.business_connection_id AND r.store_scope_id=b.store_scope_id AND r.operation='order.read' AND r.active JOIN business_conversations c ON c.tenant_id=w.tenant_id AND c.connection_id=w.connection_id AND c.conversation_id=w.conversation_id AND c.inbox_id=r.inbox_id WHERE w.tenant_id=$1 AND w.id=$2 AND b.business_connection_id=$3 AND b.customer_id=$4 AND b.store_scope_id=$5 AND b.revoked_at IS NULL AND b.expires_at>now() AND ($6::text IS NULL OR b.id::text=$6)`,
        [
          ctx.tenant_id,
          ctx.work_item_id,
          ctx.connection_id,
          customer,
          ctx.store_scope_id,
          binding ?? null,
        ],
      );
      return result.rows.length === 1;
    },
    sealProof: (ctx, value) =>
      db.seal(ctx.tenant_id, `shopify-access:${ctx.connection_id}`, value),
    openProof: (ctx, value) =>
      db.open(ctx.tenant_id, `shopify-access:${ctx.connection_id}`, value),
    claimDispatch: async (ctx, input) =>
      db.transaction(ctx.tenant_id, async (tx) => {
        const command = await executor.get(ctx.tenant_id, input.command_id, tx);
        const attempt = (
          await tx.query(
            "SELECT id FROM business_attempts WHERE id=$1 AND tenant_id=$2 AND command_id=$3 AND kind='submit' AND completed_at IS NULL",
            [ctx.request_id, ctx.tenant_id, command.id],
          )
        ).rows[0];
        const payload = executor.payload(command);
        const {
          schema_version: _schema,
          command_id: _id,
          external_request_key: _key,
          ...draft
        } = input;
        if (
          !attempt ||
          command.state !== 'sending' ||
          command.operation !== 'aftersales.request.create' ||
          command.work_item_id !== ctx.work_item_id ||
          command.connection_id !== ctx.connection_id ||
          command.logical_key !== input.external_request_key ||
          stableHash(payload.snapshot.draft) !== stableHash(draft)
        )
          throw new BusinessError('dispatch_not_authorized', 403);
        await executor.authorize(tx, command, payload);
        return (
          (
            await tx.query(
              'INSERT INTO business_provider_dispatches(tenant_id,command_id,attempt_id,input_hash) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING command_id',
              [ctx.tenant_id, command.id, ctx.request_id, stableHash(input)],
            )
          ).rows.length === 1
        );
      }),
    findSubmission: async (ctx, key) => {
      const rows = (
        await options.pool.query<{
          id: string;
          logical_key: string;
          receipt: { resource_ref?: { external_id: string } } | null;
        }>(
          `SELECT id,logical_key,receipt FROM business_commands WHERE tenant_id=$1 AND connection_id=$2 AND work_item_id=$3 AND operation='aftersales.request.create' AND sent_at IS NOT NULL AND (($4::text IS NOT NULL AND logical_key=$4) OR ($5::text IS NOT NULL AND receipt->'resource_ref'->>'external_id'=$5))`,
          [
            ctx.tenant_id,
            ctx.connection_id,
            ctx.work_item_id,
            key.request_key ?? null,
            key.resource_id ?? null,
          ],
        )
      ).rows;
      if (rows.length !== 1) return null;
      return {
        command_id: rows[0]!.id,
        external_request_key: rows[0]!.logical_key,
        resource_id: rows[0]!.receipt?.resource_ref?.external_id ?? null,
      };
    },
  });
  const target = async (
    ctx: Parameters<BusinessPort['getOrder']>[0],
  ): Promise<BusinessPort> => {
    const c = await load(ctx.tenant_id, ctx.connection_id);
    if (c?.connector_key === 'shopify') return shopify;
    if (c?.connector_key === 'rest_bridge') return bridge;
    throw new BusinessError('business_connector_unsupported');
  };
  const business: BusinessPort = {
    verifyOrderAccess: async (c, i) =>
      (await target(c)).verifyOrderAccess(c, i),
    findOrders: async (c, i) => (await target(c)).findOrders(c, i),
    getOrder: async (c, i) => (await target(c)).getOrder(c, i),
    getShipments: async (c, i) => (await target(c)).getShipments(c, i),
    checkEligibility: async (c, i) => (await target(c)).checkEligibility(c, i),
    findRequests: async (c, i) => (await target(c)).findRequests(c, i),
    validateRequest: async (c, i) => (await target(c)).validateRequest(c, i),
    createRequest: async (c, i) => (await target(c)).createRequest(c, i),
    getRequest: async (c, i) => (await target(c)).getRequest(c, i),
    lookupSubmission: async (c, i) => (await target(c)).lookupSubmission(c, i),
  };
  const flow = new WorkflowService(db, {
    business: () => business,
    conversation: () => chat,
    classify: options.classify,
    ...(options.answerPolicy ? { answerPolicy: options.answerPolicy } : {}),
  });
  executor = new WorkflowExecutor(flow);
  const operator = new WorkflowOperatorService(flow),
    reply = new ReplyService(flow),
    instructions = new WorkflowInstructionService(operator, executor),
    worker = new BusinessWorkflowWorker(executor, (tenant, id) =>
      instructions.run(tenant, id),
    );
  return {
    flow,
    operator,
    reply,
    instructions,
    executor,
    worker,
    chat,
    bridge,
    shopify,
  };
}
