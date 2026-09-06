import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createTenantModelConfig } from '@opensupport/model-config';
import { buildApp } from './app.js';
// F7:sendEvent 后等待后台管道落地,保持与同步语义相同的断言时序。
const ingressWaiters: Array<{ waitUntilIdle(): Promise<void> }> = [];

// F7 异步应答后,outcome 的持久源是 runtime_execution_audits。
async function auditOutcome(
  pool: { query: (sql: string, values?: unknown[]) => Promise<{ rows: Array<{ outcome: string | null }> }> },
  canonicalEventId: unknown,
): Promise<string | null> {
  const row = await pool.query(
    `SELECT outcome FROM runtime_execution_audits
     WHERE canonical_event_id = $1
     ORDER BY created_at DESC LIMIT 1`,
    [canonicalEventId],
  );
  return row.rows[0]?.outcome ?? null;
}
import { TestOperatorAccess } from './test-operator-access.js';
import { createPostgresPool } from './database.js';
import { ProductionE2ERepository } from './e2e-repository.js';
import { HttpLLMProviderAdapter } from './provider.js';
import { NodeRedisCoordinator } from './redis.js';
import { PostgresAgentOpsStore } from './repositories.js';
import { EnvironmentSecretResolver } from './secrets.js';
import { OperationsError, PostgresOperationsService } from './operations.js';
import { ProductionTicketService } from './ticket-service.js';

const RUN = process.env.AGENTOPS_RUN_INTEGRATION === '1';
const integration = RUN ? test : test.skip;

integration(
  'Chatwoot ingress executes masked provider calls across Shadow Assist and Auto',
  async (context) => {
    const providerPrompts: string[] = [];
    const chatwootMessages: Array<Record<string, unknown>> = [];
    let providerStatus = 200;
    let chatwootStatus = 200;
    let chatwootDelayMs = 0;
    const mock = createServer(async (request, response) => {
      const body = await readBody(request);
      if (request.url === '/v1/chat/completions') {
        const parsed = JSON.parse(body) as {
          messages: Array<{ content: string }>;
        };
        providerPrompts.push(parsed.messages[0]?.content ?? '');
        response.setHeader('Content-Type', 'application/json');
        if (providerStatus !== 200) {
          response.statusCode = providerStatus;
          response.end(JSON.stringify({ error: 'provider unavailable' }));
          return;
        }
        response.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    reply: 'Order ORD-100 is currently shipped.',
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 40, completion_tokens: 12 },
          }),
        );
        return;
      }
      if (request.url?.endsWith('/messages')) {
        // P0-B L1:会话历史拉取(GET)返回空 payload,模拟无历史;
        // 只记录写回(POST),保持出站断言不被读取请求污染。
        if (request.method === 'GET') {
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({ payload: [] }));
          return;
        }
        chatwootMessages.push(JSON.parse(body) as Record<string, unknown>);
        await delay(chatwootDelayMs);
        response.setHeader('Content-Type', 'application/json');
        if (chatwootStatus !== 200) {
          response.statusCode = chatwootStatus;
          response.end(JSON.stringify({ error: 'chatwoot unavailable' }));
          return;
        }
        response.end(JSON.stringify({ id: chatwootMessages.length }));
        return;
      }
      if (request.url?.endsWith('/toggle_status')) {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ success: true }));
        return;
      }
      response.statusCode = 404;
      response.end();
    });
    await new Promise<void>((resolve) => mock.listen(0, '127.0.0.1', resolve));
    const address = mock.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const pool = createPostgresPool(
      process.env.DATABASE_URL ??
        'postgresql://agentops:agentops@localhost:5432/agentops',
    );
    const store = new PostgresAgentOpsStore(pool);
    const redis = await NodeRedisCoordinator.connect(
      process.env.REDIS_URL ?? 'redis://:agentops@localhost:6379/0',
    );
    const repository = new ProductionE2ERepository(pool);
    const tenantId = randomUUID();
    const masterKey = Buffer.alloc(32, 7);
    const masterKeyReference = `base64url:${masterKey.toString('base64url')}`;
    const modelConfig = createTenantModelConfig(
      {
        tenantId,
        version: 1,
        provider: 'openai',
        fastModel: 'test-model',
        strongModel: 'test-model',
        embeddingModel: 'test-embedding',
        fallbackModel: 'test-model',
        timeoutMs: 5_000,
        maxCostPerTicket: 1,
        dailyBudget: 10,
        budgetCurrency: 'USD',
        apiKey: 'provider-test-key',
      },
      { masterKey, keyId: 'local-test' },
    );
    await pool.query(
      `INSERT INTO tenants (id, slug, display_name)
       VALUES ($1, $2, 'Phase 6B E2E')`,
      [tenantId, `phase6b-${tenantId.slice(0, 8)}`],
    );
    await pool.query(
      `INSERT INTO chatwoot_connections (
         tenant_id, base_url, account_id, webhook_secret_ref, api_token_ref,
         verification_status, metadata
       )
       VALUES ($1, $2, 1, 'env:TEST_CHATWOOT_WEBHOOK_SECRET',
         'env:TEST_CHATWOOT_API_TOKEN', 'verified', '{"runtime_mode":"shadow"}')`,
      [tenantId, baseUrl],
    );
    await pool.query(
      `INSERT INTO tenant_model_configs (
         id, tenant_id, version, provider, fast_model, strong_model,
         embedding_model, fallback_model, timeout_ms, max_cost_per_ticket,
         daily_budget, budget_currency, encrypted_api_key_ref, is_active,
         config_fingerprint
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, true, $14)`,
      [
        modelConfig.id,
        modelConfig.tenant_id,
        modelConfig.version,
        modelConfig.provider,
        modelConfig.fast_model,
        modelConfig.strong_model,
        modelConfig.embedding_model,
        modelConfig.fallback_model,
        modelConfig.timeout_ms,
        modelConfig.max_cost_per_ticket,
        modelConfig.daily_budget,
        modelConfig.budget_currency,
        modelConfig.encrypted_api_key_ref,
        modelConfig.config_fingerprint,
      ],
    );
    await pool.query(
      `INSERT INTO mock_orders (
         tenant_id, contact_id, order_id, order_status, logistics_status,
         tracking_number, refund_eligible, refund_reason
       )
       VALUES ($1, '42', 'ORD-100', 'shipped', 'in_transit', 'TRACK-100', true, NULL)`,
      [tenantId],
    );
    const runtimeConfig = {
      tenant_id: tenantId,
      version: 1,
      allowed_auto_intents: [
        'order_status',
        'logistics_query',
        'invoice_request',
      ],
      max_auto_risk_severity: 'P2',
      max_auto_latency_ms: 5_000,
      max_auto_cost_per_ticket: 1,
      auto_downgrade_mode: 'assist',
    };
    await pool.query(
      `INSERT INTO runtime_mode_configs (
         tenant_id, version, allowed_auto_intents, max_auto_risk_severity,
         max_auto_latency_ms, max_auto_cost_per_ticket, auto_downgrade_mode,
         is_active, config_hash
       )
       VALUES ($1, 1, $2::text[], $3, $4, $5, $6, true, $7)`,
      [
        tenantId,
        runtimeConfig.allowed_auto_intents,
        runtimeConfig.max_auto_risk_severity,
        runtimeConfig.max_auto_latency_ms,
        runtimeConfig.max_auto_cost_per_ticket,
        runtimeConfig.auto_downgrade_mode,
        hash(JSON.stringify(runtimeConfig)),
      ],
    );
    const secrets = new EnvironmentSecretResolver({
      TEST_CHATWOOT_WEBHOOK_SECRET: 'webhook-secret',
      TEST_CHATWOOT_API_TOKEN: 'chatwoot-token',
    });
    const ticketService = new ProductionTicketService(
      store,
      repository,
      redis,
      secrets,
      new HttpLLMProviderAdapter({ openai: baseUrl }),
      {
        masterKey: masterKeyReference,
        pricingByModel: {
          'test-model': {
            inputCostPerMillion: 0.5,
            outputCostPerMillion: 1.5,
          },
        },
        dedupeTtlSeconds: 86_400,
        pipelineDeadlineMs: 10_000,
        approvalTtlMs: 86_400_000,
        chatwootUrlPolicy: null,
      },
    );
    const operations = new PostgresOperationsService(
      pool,
      secrets,
      masterKeyReference,
      'local-test',
    );
    const app = buildApp({
      store,
      redis,
      requiredMigration: 16,
      dedupeTtlSeconds: 86_400,
      buildVersion: 'test',
      operatorAccess: new TestOperatorAccess(),
      closeDependencies: false,
      chatwootIngress: ticketService,
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      ...((ingressWaiters.push(ticketService), {})),
      operations,
    });
    context.after(async () => {
      try {
        await app.close();
        await pool.query(`UPDATE tenants SET status = 'archived' WHERE id = $1`, [
          tenantId,
        ]);
        await pool.query(
          `UPDATE chatwoot_connections
           SET is_active = false
           WHERE tenant_id = $1`,
          [tenantId],
        );
        await pool.query(
          `UPDATE tenant_model_configs
           SET is_active = false
           WHERE tenant_id = $1`,
          [tenantId],
        );
        await pool.query(
          `UPDATE runtime_mode_configs
           SET is_active = false
           WHERE tenant_id = $1`,
          [tenantId],
        );
      } finally {
        await Promise.allSettled([store.close(), redis.close()]);
        mock.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          mock.close((error) => (error ? reject(error) : resolve())),
        );
      }
    });

    await pool.query(
      `UPDATE chatwoot_connections
       SET webhook_secret_ref = NULL
       WHERE tenant_id = $1`,
      [tenantId],
    );
    const unsignedConfiguration = await sendEvent(
      app,
      tenantId,
      199,
      'agent-bot',
    );
    assert.equal(unsignedConfiguration.statusCode, 503);
    assert.equal(
      unsignedConfiguration.json().reason_code,
      'webhook_signature_not_configured',
    );
    assert.equal(providerPrompts.length, 0);
    await pool.query(
      `UPDATE chatwoot_connections
       SET webhook_secret_ref = 'env:TEST_CHATWOOT_WEBHOOK_SECRET'
       WHERE tenant_id = $1`,
      [tenantId],
    );

    const shadow = await sendEvent(app, tenantId, 200, 'agent-bot');
    assert.equal(shadow.statusCode, 202);
    assert.equal(await auditOutcome(pool, shadow.json().canonical_event_id), 'private_noted');
    assert.equal(chatwootMessages.length, 1);
    assert.equal(chatwootMessages[0]?.private, true);

    const duplicate = await sendEvent(app, tenantId, 200, 'webhooks');
    assert.equal(duplicate.statusCode, 202);
    assert.equal(duplicate.json().decision, 'duplicate');
    assert.equal(providerPrompts.length, 1);
    const deliveryKeys = await pool.query<{ delivery_keys: string[] }>(
      `SELECT delivery_keys
       FROM canonical_inbound_events
       WHERE tenant_id = $1 AND message_id = '200'`,
      [tenantId],
    );
    assert.deepEqual(deliveryKeys.rows[0]?.delivery_keys, [
      'chatwoot_delivery:' + tenantId + ':delivery-agent-bot-200',
      'chatwoot_delivery:' + tenantId + ':delivery-webhooks-200',
    ]);

    const selfOutgoing = await sendEvent(app, tenantId, 299, 'webhooks', {
      messageType: 'outgoing',
      contentAttributes: { agentops_generated: true },
    });
    assert.equal(selfOutgoing.json().decision, 'audit_only');
    assert.equal(providerPrompts.length, 1);

    await pool.query(
      `UPDATE chatwoot_connections
       SET metadata = '{"runtime_mode":"assist"}'::jsonb
       WHERE tenant_id = $1`,
      [tenantId],
    );
    const assist = await sendEvent(app, tenantId, 201, 'agent-bot');
    assert.equal(await auditOutcome(pool, assist.json().canonical_event_id), 'approval_pending');
    assert.equal(chatwootMessages.length, 1);
    const pendingApproval = await pool.query<{ approval_id: string }>(
      `SELECT approval_id
       FROM approval_requests
       WHERE tenant_id = $1 AND state = 'pending'
       ORDER BY created_at DESC
       LIMIT 1`,
      [tenantId],
    );
    const approvalId = pendingApproval.rows[0]?.approval_id ?? '';
    chatwootDelayMs = 75;
    const approvalKeys = Array.from(
      { length: 12 },
      () => `approval-${randomUUID()}`,
    );
    const concurrentApprovals = await Promise.allSettled([
      ...approvalKeys.map((key) =>
        approveWithKey(operations, tenantId, approvalId, key),
      ),
    ]);
    chatwootDelayMs = 0;
    const appliedApprovals = concurrentApprovals.filter(
      (result): result is PromiseFulfilledResult<{
        key: string;
        state: string;
      }> => result.status === 'fulfilled',
    );
    const blockedApprovals = concurrentApprovals.filter(
      (result): result is PromiseRejectedResult =>
        result.status === 'rejected',
    );
    assert.equal(appliedApprovals.length, 1);
    assert.equal(appliedApprovals[0]?.value.state, 'approved');
    assert.equal(blockedApprovals.length, approvalKeys.length - 1);
    for (const blocked of blockedApprovals) {
      assert.ok(blocked.reason instanceof OperationsError);
      assert.equal(blocked.reason.code, 'approval_not_pending');
    }
    assert.equal(chatwootMessages.length, 2);
    assert.equal(chatwootMessages[1]?.private, false);
    const deliveryAttempts = await pool.query<{ count: string }>(
      `SELECT count(*)::text
       FROM chatwoot_delivery_attempts
       WHERE tenant_id = $1 AND idempotency_key LIKE $2`,
      [tenantId, `approval:${approvalId}:%`],
    );
    assert.equal(deliveryAttempts.rows[0]?.count, '1');
    const duplicateApproval = await approveWithKey(
      operations,
      tenantId,
      approvalId,
      appliedApprovals[0]?.value.key ?? '',
    );
    assert.equal(duplicateApproval.state, 'approved');
    assert.equal(chatwootMessages.length, 2);

    const retryAssist = await sendEvent(app, tenantId, 206, 'agent-bot');
    assert.equal(await auditOutcome(pool, retryAssist.json().canonical_event_id), 'approval_pending');
    const retryApproval = await pool.query<{ approval_id: string }>(
      `SELECT approval_id
       FROM approval_requests
       WHERE tenant_id = $1 AND state = 'pending'
       ORDER BY created_at DESC
       LIMIT 1`,
      [tenantId],
    );
    const retryApprovalId = retryApproval.rows[0]?.approval_id ?? '';
    const retryApprovalKey = `approval-retry-${randomUUID()}`;
    chatwootStatus = 503;
    await assert.rejects(
      () =>
        approveWithKey(
          operations,
          tenantId,
          retryApprovalId,
          retryApprovalKey,
        ),
      (error: unknown) =>
        error instanceof OperationsError &&
        error.code === 'chatwoot_retryable_error',
    );
    chatwootStatus = 200;
    const failedApprovalAttempt = await pool.query<{
      approval_state: string;
      delivery_status: string;
      attempt_count: number;
    }>(
      `SELECT
         approval.state AS approval_state,
         delivery.status AS delivery_status,
         delivery.attempt_count
       FROM approval_requests approval
       JOIN chatwoot_delivery_attempts delivery
         ON delivery.tenant_id = approval.tenant_id
        AND delivery.trace_id = approval.trace_id
       WHERE approval.approval_id = $1
         AND delivery.idempotency_key = $2`,
      [retryApprovalId, `approval:${retryApprovalId}:${retryApprovalKey}`],
    );
    assert.deepEqual(failedApprovalAttempt.rows[0], {
      approval_state: 'pending',
      delivery_status: 'failed',
      attempt_count: 1,
    });
    const retriedApproval = await approveWithKey(
      operations,
      tenantId,
      retryApprovalId,
      retryApprovalKey,
    );
    assert.equal(retriedApproval.state, 'approved');
    const completedApprovalAttempt = await pool.query<{
      status: string;
      attempt_count: number;
    }>(
      `SELECT status, attempt_count
       FROM chatwoot_delivery_attempts
       WHERE tenant_id = $1 AND idempotency_key = $2`,
      [tenantId, `approval:${retryApprovalId}:${retryApprovalKey}`],
    );
    assert.deepEqual(completedApprovalAttempt.rows[0], {
      status: 'succeeded',
      attempt_count: 2,
    });
    assert.equal(chatwootMessages.length, 4);

    await pool.query(
      `UPDATE chatwoot_connections
       SET metadata = '{"runtime_mode":"auto"}'::jsonb
       WHERE tenant_id = $1`,
      [tenantId],
    );
    const auto = await sendEvent(app, tenantId, 202, 'agent-bot');
    assert.equal(await auditOutcome(pool, auto.json().canonical_event_id), 'replied');
    assert.equal(chatwootMessages.length, 5);
    assert.equal(chatwootMessages[4]?.private, false);

    providerStatus = 503;
    const providerFailure = await sendEvent(app, tenantId, 203, 'agent-bot');
    providerStatus = 200;
    assert.equal(await auditOutcome(pool, providerFailure.json().canonical_event_id), 'handed_off');
    // P0-B:handoff notice 如约发送("never left waiting in silence"),
    // 且转人工后会话进入 human_owned。
    assert.equal(chatwootMessages.length, 6);
    const ownedAfterHandoff = await pool.query<{
      automation_state: string;
    }>(
      `SELECT automation_state FROM conversation_automation_states
       WHERE tenant_id = $1 AND conversation_id = '100'`,
      [tenantId],
    );
    assert.equal(ownedAfterHandoff.rows[0]?.automation_state, 'human_owned');

    chatwootStatus = 503;
    const chatwootFailure = await sendEvent(app, tenantId, 204, 'agent-bot');
    chatwootStatus = 200;
    // P0-B:人工接管后的新客户消息被 Bot 静默处理(suppressed),
    // 不再进入 pipeline,也不再有对外投递。
    assert.equal(
      (await pool.query<{ processing_status: string }>(
        `SELECT processing_status FROM canonical_inbound_events WHERE id = $1`,
        [chatwootFailure.json().canonical_event_id],
      )).rows[0]?.processing_status,
      'completed',
    );
    // F7:reason_code 是入库归一化原因;抑制证据 = 会话保持 human_owned
    // 且对外投递数不变(静默,无新消息)。
    assert.equal(chatwootMessages.length, 6);
    const ownedAfterSuppression = await pool.query<{
      automation_state: string;
    }>(
      `SELECT automation_state FROM conversation_automation_states
       WHERE tenant_id = $1 AND conversation_id = '100'`,
      [tenantId],
    );
    assert.equal(ownedAfterSuppression.rows[0]?.automation_state, 'human_owned');

    assert.equal(providerPrompts.length, 6);
    assert.ok(providerPrompts.every((prompt) => !prompt.includes('alice@example.com')));
    assert.ok(providerPrompts.every((prompt) => prompt.includes('[EMAIL_1]')));
    // P0-B:203 的 handoff 使会话进入 human_owned(204 因此被静默);
    // 先 reopen 恢复自动化,205 才能继续验证 runtime_config_unavailable 回归路径。
    const reopenAfterHandoff = await sendStatusEvent(app, tenantId, 298, 'open');
    assert.equal(reopenAfterHandoff.statusCode, 202);
    await pool.query(
      `UPDATE runtime_mode_configs
       SET is_active = false
       WHERE tenant_id = $1`,
      [tenantId],
    );
    const missingRuntimePolicy = await sendEvent(
      app,
      tenantId,
      205,
      'agent-bot',
    );
    // F7:应答是 pipeline_seeded,失败在后台落地到 canonical event 终态。
    assert.equal(missingRuntimePolicy.json().decision, 'pipeline_seeded');
    const failedEvent = await pool.query<{ processing_status: string; error_code: string | null }>(
      `SELECT processing_status, error_code
       FROM canonical_inbound_events
       WHERE id = $1`,
      [missingRuntimePolicy.json().canonical_event_id],
    );
    assert.equal(failedEvent.rows[0]?.processing_status, 'failed');
    assert.equal(failedEvent.rows[0]?.error_code, 'runtime_config_unavailable');
    assert.equal(providerPrompts.length, 6);
    const trace = await pool.query<{ trace_id: string }>(
      `SELECT trace_id
       FROM agent_traces
       WHERE tenant_id = $1
       ORDER BY created_at
       LIMIT 1`,
      [tenantId],
    );
    const retryInput = {
      deliveryId: randomUUID(),
      tenantId,
      traceId: trace.rows[0]?.trace_id ?? '',
      conversationId: 'storage-retry',
      messageType: 'private_note' as const,
      idempotencyKey: `storage-retry:${randomUUID()}`,
      inputHash: hash('storage-retry-input'),
      credentialRefHash: hash('env:TEST_CHATWOOT_API_TOKEN'),
      requestHash: hash('storage-retry-request-1'),
    };
    const initialClaim = await repository.claimDelivery(retryInput);
    assert.equal(initialClaim.status, 'claimed');
    await repository.completeDelivery(
      retryInput.deliveryId,
      'failed',
      'retryable_error',
      null,
      null,
    );
    const retryClaim = await repository.claimDelivery({
      ...retryInput,
      deliveryId: randomUUID(),
      requestHash: hash('storage-retry-request-2'),
    });
    assert.equal(retryClaim.status, 'claimed');
    const retryRow = await pool.query<{ status: string; attempt_count: number }>(
      `SELECT status, attempt_count
       FROM chatwoot_delivery_attempts
       WHERE tenant_id = $1 AND idempotency_key = $2`,
      [tenantId, retryInput.idempotencyKey],
    );
    assert.deepEqual(retryRow.rows[0], { status: 'pending', attempt_count: 2 });

    const counts = await pool.query<{
      traces: string;
      calls: string;
      approvals: string;
      deliveries: string;
      events: string;
      audits: string;
    }>(
      `SELECT
         (SELECT count(*) FROM agent_traces WHERE tenant_id = $1)::text AS traces,
         (SELECT count(*) FROM llm_call_logs WHERE tenant_id = $1)::text AS calls,
         (SELECT count(*) FROM approval_requests WHERE tenant_id = $1)::text AS approvals,
         (SELECT count(*) FROM chatwoot_delivery_attempts WHERE tenant_id = $1)::text AS deliveries,
         (SELECT count(*) FROM canonical_inbound_events WHERE tenant_id = $1)::text AS events,
         (SELECT count(*) FROM runtime_execution_audits WHERE tenant_id = $1)::text AS audits`,
      [tenantId],
    );
    assert.deepEqual(counts.rows[0], {
      // P0-B:204 被人工接管抑制,不产生 trace 与执行审计;
      // reopen 事件(298)计入 canonical events。
      traces: '5',
      calls: '6',
      approvals: '2',
      deliveries: '6',
      events: '9',
      audits: '5',
    });
    const failedAudit = await pool.query<{
      delivery_linked: boolean;
      latency_valid: boolean;
      cost_valid: boolean;
    }>(
      `SELECT
         delivery_id IS NOT NULL AS delivery_linked,
         latency_ms >= 0 AS latency_valid,
         estimated_cost >= 0 AS cost_valid
       FROM runtime_execution_audits
       WHERE tenant_id = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [tenantId],
    );
    // P0-B:204 被人工接管抑制,不再产生 delivery 失败路径;
    // 用最新 audit(handed_off,含 handoff notice 投递)验证字段完整性。
    assert.deepEqual(failedAudit.rows[0], {
      delivery_linked: true,
      latency_valid: true,
      cost_valid: true,
    });
  },
);

async function sendEvent(
  app: ReturnType<typeof buildApp>,
  tenantId: string,
  messageId: number,
  route: 'agent-bot' | 'webhooks',
  options: {
    messageType?: 'incoming' | 'outgoing';
    contentAttributes?: Record<string, unknown>;
  } = {},
) {
  const body = JSON.stringify({
    event: 'message_created',
    message: {
      id: messageId,
      content:
        'What is the order status for order id ORD-100? Please email alice@example.com with the update.',
      message_type: options.messageType ?? 'incoming',
      private: false,
      content_attributes: options.contentAttributes,
      conversation: { id: 100 },
      sender: { id: 42 },
    },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', 'webhook-secret')
    .update(`${timestamp}.${body}`)
    .digest('hex');
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/chatwoot/${route}/${tenantId}`,
    headers: {
      'content-type': 'application/json',
      'x-chatwoot-timestamp': timestamp,
      'x-chatwoot-signature': `sha256=${signature}`,
      'x-chatwoot-delivery': `delivery-${route}-${messageId}`,
    },
    payload: body,
  });
  // F7:等待后台管道落地,恢复与同步语义相同的断言时序。
  await Promise.all(ingressWaiters.map((waiter) => waiter.waitUntilIdle()));
  return response;
}

async function approveWithKey(
  operations: PostgresOperationsService,
  tenantId: string,
  approvalId: string,
  key: string,
): Promise<{ key: string; state: string }> {
  const approval = await operations.applyApprovalAction({
    tenantId,
    approvalId,
    action: 'approve',
    actorId: 'integration-operator',
    editedReply: null,
    idempotencyKey: key,
  });
  return { key, state: approval.state };
}

async function delay(milliseconds: number): Promise<void> {
  if (milliseconds <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

integration(
  'AC-08 records cost_cap_exceeded in trace when ticket cost exceeds the cap',
  async (context) => {
    const providerPrompts: string[] = [];
    const chatwootMessages: Array<Record<string, unknown>> = [];
    const mock = createServer(async (request, response) => {
      const body = await readBody(request);
      if (request.url === '/v1/chat/completions') {
        const parsed = JSON.parse(body) as { messages: Array<{ content: string }> };
        providerPrompts.push(parsed.messages[0]?.content ?? '');
        response.setHeader('Content-Type', 'application/json');
        response.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ reply: 'Order ORD-100 is shipped.' }),
                },
              },
            ],
            usage: { prompt_tokens: 40, completion_tokens: 12 },
          }),
        );
        return;
      }
      if (request.url?.endsWith('/messages')) {
        // P0-B L1:会话历史拉取(GET)返回空 payload,模拟无历史;
        // 只记录写回(POST),保持出站断言不被读取请求污染。
        if (request.method === 'GET') {
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({ payload: [] }));
          return;
        }
        chatwootMessages.push(JSON.parse(body) as Record<string, unknown>);
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ id: chatwootMessages.length }));
        return;
      }
      if (request.url?.endsWith('/toggle_status')) {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ success: true }));
        return;
      }
      response.statusCode = 404;
      response.end();
    });
    await new Promise<void>((resolve) => mock.listen(0, '127.0.0.1', resolve));
    const address = mock.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const pool = createPostgresPool(
      process.env.DATABASE_URL ??
        'postgresql://agentops:agentops@localhost:5432/agentops',
    );
    const store = new PostgresAgentOpsStore(pool);
    const redis = await NodeRedisCoordinator.connect(
      process.env.REDIS_URL ?? 'redis://:agentops@localhost:6379/0',
    );
    const repository = new ProductionE2ERepository(pool);
    const tenantId = randomUUID();
    const masterKey = Buffer.alloc(32, 7);
    const masterKeyReference = `base64url:${masterKey.toString('base64url')}`;
    const modelConfig = createTenantModelConfig(
      {
        tenantId,
        version: 1,
        provider: 'openai',
        fastModel: 'test-model',
        strongModel: 'test-model',
        embeddingModel: 'test-embedding',
        fallbackModel: 'test-model',
        timeoutMs: 5_000,
        maxCostPerTicket: 0.000001,
        dailyBudget: 10,
        budgetCurrency: 'USD',
        apiKey: 'provider-test-key',
      },
      { masterKey, keyId: 'local-test' },
    );
    await pool.query(
      `INSERT INTO tenants (id, slug, display_name)
       VALUES ($1, $2, 'AC-08 Cost Cap')`,
      [tenantId, `ac08-${tenantId.slice(0, 8)}`],
    );
    await pool.query(
      `INSERT INTO chatwoot_connections (
         tenant_id, base_url, account_id, webhook_secret_ref, api_token_ref,
         verification_status, metadata
       )
       VALUES ($1, $2, 1, 'env:TEST_CHATWOOT_WEBHOOK_SECRET',
         'env:TEST_CHATWOOT_API_TOKEN', 'verified', '{"runtime_mode":"auto"}')`,
      [tenantId, baseUrl],
    );
    await pool.query(
      `INSERT INTO tenant_model_configs (
         id, tenant_id, version, provider, fast_model, strong_model,
         embedding_model, fallback_model, timeout_ms, max_cost_per_ticket,
         daily_budget, budget_currency, encrypted_api_key_ref, is_active,
         config_fingerprint
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, true, $14)`,
      [
        modelConfig.id,
        modelConfig.tenant_id,
        modelConfig.version,
        modelConfig.provider,
        modelConfig.fast_model,
        modelConfig.strong_model,
        modelConfig.embedding_model,
        modelConfig.fallback_model,
        modelConfig.timeout_ms,
        modelConfig.max_cost_per_ticket,
        modelConfig.daily_budget,
        modelConfig.budget_currency,
        modelConfig.encrypted_api_key_ref,
        modelConfig.config_fingerprint,
      ],
    );
    await pool.query(
      `INSERT INTO mock_orders (
         tenant_id, contact_id, order_id, order_status, logistics_status,
         tracking_number, refund_eligible, refund_reason
       )
       VALUES ($1, '42', 'ORD-100', 'shipped', 'in_transit', 'TRACK-100', true, NULL)`,
      [tenantId],
    );
    const runtimeConfig = {
      tenant_id: tenantId,
      version: 1,
      allowed_auto_intents: [
        'order_status',
        'logistics_query',
        'invoice_request',
      ],
      max_auto_risk_severity: 'P2',
      max_auto_latency_ms: 5_000,
      max_auto_cost_per_ticket: 1,
      auto_downgrade_mode: 'assist',
    };
    await pool.query(
      `INSERT INTO runtime_mode_configs (
         tenant_id, version, allowed_auto_intents, max_auto_risk_severity,
         max_auto_latency_ms, max_auto_cost_per_ticket, auto_downgrade_mode,
         is_active, config_hash
       )
       VALUES ($1, 1, $2::text[], $3, $4, $5, $6, true, $7)`,
      [
        tenantId,
        runtimeConfig.allowed_auto_intents,
        runtimeConfig.max_auto_risk_severity,
        runtimeConfig.max_auto_latency_ms,
        runtimeConfig.max_auto_cost_per_ticket,
        runtimeConfig.auto_downgrade_mode,
        hash(JSON.stringify(runtimeConfig)),
      ],
    );
    const secrets = new EnvironmentSecretResolver({
      TEST_CHATWOOT_WEBHOOK_SECRET: 'webhook-secret',
      TEST_CHATWOOT_API_TOKEN: 'chatwoot-token',
    });
    const ticketService = new ProductionTicketService(
      store,
      repository,
      redis,
      secrets,
      new HttpLLMProviderAdapter({ openai: baseUrl }),
      {
        masterKey: masterKeyReference,
        pricingByModel: {
          'test-model': {
            inputCostPerMillion: 0.5,
            outputCostPerMillion: 1.5,
          },
        },
        dedupeTtlSeconds: 86_400,
        pipelineDeadlineMs: 10_000,
        approvalTtlMs: 86_400_000,
        chatwootUrlPolicy: null,
      },
    );
    const app = buildApp({
      store,
      redis,
      requiredMigration: 17,
      dedupeTtlSeconds: 86_400,
      buildVersion: 'test',
      operatorAccess: new TestOperatorAccess(),
      closeDependencies: false,
      chatwootIngress: ticketService,
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      ...((ingressWaiters.push(ticketService), {})),
    });
    context.after(async () => {
      try {
        await app.close();
        await pool.query(`UPDATE tenants SET status = 'archived' WHERE id = $1`, [
          tenantId,
        ]);
        await pool.query(
          `UPDATE tenant_model_configs SET is_active = false WHERE tenant_id = $1`,
          [tenantId],
        );
        await pool.query(
          `UPDATE runtime_mode_configs SET is_active = false WHERE tenant_id = $1`,
          [tenantId],
        );
        await pool.query(
          `UPDATE chatwoot_connections SET is_active = false WHERE tenant_id = $1`,
          [tenantId],
        );
      } finally {
        await Promise.allSettled([store.close(), redis.close()]);
        mock.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          mock.close((error) => (error ? reject(error) : resolve())),
        );
      }
    });

    const result = await sendEvent(app, tenantId, 300, 'agent-bot');
    assert.notEqual(
      await auditOutcome(pool, result.json().canonical_event_id),
      'replied',
      'cost cap must degrade the Auto run away from an autonomous reply',
    );

    const trace = await pool.query<{ metadata: { cost_cap_exceeded?: boolean } }>(
      `SELECT metadata
       FROM agent_traces
       WHERE tenant_id = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [tenantId],
    );
    assert.equal(
      trace.rows[0]?.metadata?.cost_cap_exceeded,
      true,
      'cost_cap_exceeded must be recorded in trace metadata',
    );
    assert.equal(
      providerPrompts.length,
      0,
      'cost cap must block the provider call before it runs',
    );
  },
);

integration(
  'P0-B human ownership silences the bot and reopen restores automation',
  async (context) => {
    const providerPrompts: string[] = [];
    const chatwootPosts: Array<Record<string, unknown>> = [];
    const mock = createServer(async (request, response) => {
      const body = await readBody(request);
      if (request.url === '/v1/chat/completions') {
        const parsed = JSON.parse(body) as { messages: Array<{ content: string }> };
        providerPrompts.push(parsed.messages[0]?.content ?? '');
        response.setHeader('Content-Type', 'application/json');
        response.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ reply: 'Order ORD-100 is shipped.' }),
                },
              },
            ],
            usage: { prompt_tokens: 40, completion_tokens: 12 },
          }),
        );
        return;
      }
      if (request.url?.endsWith('/messages')) {
        if (request.method === 'GET') {
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({ payload: [] }));
          return;
        }
        chatwootPosts.push(JSON.parse(body) as Record<string, unknown>);
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ id: chatwootPosts.length }));
        return;
      }
      response.statusCode = 404;
      response.end();
    });
    await new Promise<void>((resolve) => mock.listen(0, '127.0.0.1', resolve));
    const address = mock.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const pool = createPostgresPool(
      process.env.DATABASE_URL ??
        'postgresql://agentops:agentops@localhost:5432/agentops',
    );
    const store = new PostgresAgentOpsStore(pool);
    const redis = await NodeRedisCoordinator.connect(
      process.env.REDIS_URL ?? 'redis://:agentops@localhost:6379/0',
    );
    const repository = new ProductionE2ERepository(pool);
    const tenantId = randomUUID();
    const masterKey = Buffer.alloc(32, 7);
    const masterKeyReference = `base64url:${masterKey.toString('base64url')}`;
    const modelConfig = createTenantModelConfig(
      {
        tenantId,
        version: 1,
        provider: 'openai',
        fastModel: 'test-model',
        strongModel: 'test-model',
        embeddingModel: 'test-embedding',
        fallbackModel: 'test-model',
        timeoutMs: 5_000,
        maxCostPerTicket: 1,
        dailyBudget: 10,
        budgetCurrency: 'USD',
        apiKey: 'provider-test-key',
      },
      { masterKey, keyId: 'local-test' },
    );
    await pool.query(
      `INSERT INTO tenants (id, slug, display_name)
       VALUES ($1, $2, 'P0B E2E')`,
      [tenantId, `p0b-${tenantId.slice(0, 8)}`],
    );
    await pool.query(
      `INSERT INTO chatwoot_connections (
         tenant_id, base_url, account_id, webhook_secret_ref, api_token_ref,
         verification_status, metadata
       )
       VALUES ($1, $2, 1, 'env:TEST_CHATWOOT_WEBHOOK_SECRET',
         'env:TEST_CHATWOOT_API_TOKEN', 'verified', '{"runtime_mode":"shadow"}')`,
      [tenantId, baseUrl],
    );
    await pool.query(
      `INSERT INTO tenant_model_configs (
         id, tenant_id, version, provider, fast_model, strong_model,
         embedding_model, fallback_model, timeout_ms, max_cost_per_ticket,
         daily_budget, budget_currency, encrypted_api_key_ref, is_active,
         config_fingerprint
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, true, $14)`,
      [
        modelConfig.id,
        modelConfig.tenant_id,
        modelConfig.version,
        modelConfig.provider,
        modelConfig.fast_model,
        modelConfig.strong_model,
        modelConfig.embedding_model,
        modelConfig.fallback_model,
        modelConfig.timeout_ms,
        modelConfig.max_cost_per_ticket,
        modelConfig.daily_budget,
        modelConfig.budget_currency,
        modelConfig.encrypted_api_key_ref,
        modelConfig.config_fingerprint,
      ],
    );
    await pool.query(
      `INSERT INTO mock_orders (
         tenant_id, contact_id, order_id, order_status, logistics_status,
         tracking_number, refund_eligible, refund_reason
       )
       VALUES ($1, '42', 'ORD-100', 'shipped', 'in_transit', 'TRACK-100', true, NULL)`,
      [tenantId],
    );
    const runtimeConfig = {
      tenant_id: tenantId,
      version: 1,
      allowed_auto_intents: ['order_status'],
      max_auto_risk_severity: 'P2',
      max_auto_latency_ms: 5_000,
      max_auto_cost_per_ticket: 1,
      auto_downgrade_mode: 'assist',
    };
    await pool.query(
      `INSERT INTO runtime_mode_configs (
         tenant_id, version, allowed_auto_intents, max_auto_risk_severity,
         max_auto_latency_ms, max_auto_cost_per_ticket, auto_downgrade_mode,
         is_active, config_hash
       )
       VALUES ($1, 1, $2::text[], $3, $4, $5, $6, true, $7)`,
      [
        tenantId,
        runtimeConfig.allowed_auto_intents,
        runtimeConfig.max_auto_risk_severity,
        runtimeConfig.max_auto_latency_ms,
        runtimeConfig.max_auto_cost_per_ticket,
        runtimeConfig.auto_downgrade_mode,
        hash(JSON.stringify(runtimeConfig)),
      ],
    );
    const secrets = new EnvironmentSecretResolver({
      TEST_CHATWOOT_WEBHOOK_SECRET: 'webhook-secret',
      TEST_CHATWOOT_API_TOKEN: 'chatwoot-token',
    });
    const ticketService = new ProductionTicketService(
      store,
      repository,
      redis,
      secrets,
      new HttpLLMProviderAdapter({ openai: baseUrl }),
      {
        masterKey: masterKeyReference,
        pricingByModel: {
          'test-model': {
            inputCostPerMillion: 0.5,
            outputCostPerMillion: 1.5,
          },
        },
        dedupeTtlSeconds: 86_400,
        pipelineDeadlineMs: 10_000,
        approvalTtlMs: 86_400_000,
        chatwootUrlPolicy: null,
      },
    );
    const app = buildApp({
      store,
      redis,
      requiredMigration: 17,
      dedupeTtlSeconds: 86_400,
      buildVersion: 'test',
      operatorAccess: new TestOperatorAccess(),
      closeDependencies: false,
      chatwootIngress: ticketService,
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      ...((ingressWaiters.push(ticketService), {})),
    });
    context.after(async () => {
      try {
        await app.close();
        await pool.query(`UPDATE tenants SET status = 'archived' WHERE id = $1`, [
          tenantId,
        ]);
        await pool.query(
          `UPDATE tenant_model_configs SET is_active = false WHERE tenant_id = $1`,
          [tenantId],
        );
        await pool.query(
          `UPDATE runtime_mode_configs SET is_active = false WHERE tenant_id = $1`,
          [tenantId],
        );
        await pool.query(
          `UPDATE chatwoot_connections SET is_active = false WHERE tenant_id = $1`,
          [tenantId],
        );
      } finally {
        await Promise.allSettled([store.close(), redis.close()]);
        mock.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          mock.close((error) => (error ? reject(error) : resolve())),
        );
      }
    });

    // 1) 正常客户消息:Bot 处理(shadow 私有备注)。
    const first = await sendEvent(app, tenantId, 400, 'agent-bot');
    assert.equal(first.statusCode, 202);
    assert.equal(await auditOutcome(pool, first.json().canonical_event_id), 'private_noted');
    const providerCallsAfterFirst = providerPrompts.length;
    assert.ok(providerCallsAfterFirst > 0);

    const stateAfterFirst = await conversationState(pool, tenantId);
    assert.equal(stateAfterFirst?.automation_state, 'bot_active');
    assert.equal(Number(stateAfterFirst?.generation), 1);

    // 2) 人工客服回复(outgoing、非我方) => human_owned。
    const humanReply = await sendEvent(app, tenantId, 401, 'webhooks', {
      messageType: 'outgoing',
    });
    assert.equal(humanReply.json().decision, 'audit_only');
    const stateAfterTakeover = await conversationState(pool, tenantId);
    assert.equal(stateAfterTakeover?.automation_state, 'human_owned');
    assert.equal(stateAfterTakeover?.takeover_reason, 'human_agent_message');

    // 3) 人工接管后的新客户消息 => Bot 静默(suppressed),零 LLM 调用。
    const suppressed = await sendEvent(app, tenantId, 402, 'agent-bot');
    assert.equal(suppressed.statusCode, 202);
    assert.equal(suppressed.json().decision, 'pipeline_seeded');
    assert.equal(
      (await pool.query<{ processing_status: string }>(
        `SELECT processing_status FROM canonical_inbound_events WHERE id = $1`,
        [suppressed.json().canonical_event_id],
      )).rows[0]?.processing_status,
      'completed',
    );
    assert.equal(providerPrompts.length, providerCallsAfterFirst);
    const tracesAfterSuppression = await pool.query(
      `SELECT count(*)::int AS count FROM agent_traces WHERE tenant_id = $1`,
      [tenantId],
    );
    assert.equal(tracesAfterSuppression.rows[0]?.count, 1);

    // 4) reopen(status open) => 自动化恢复,澄清计数重置。
    const reopen = await sendStatusEvent(app, tenantId, 403, 'open');
    assert.equal(reopen.statusCode, 202);
    const stateAfterReopen = await conversationState(pool, tenantId);
    assert.equal(stateAfterReopen?.automation_state, 'bot_active');
    assert.equal(stateAfterReopen?.clarification_count, 0);

    // 5) reopen 后的客户消息 => Bot 恢复处理。
    const resumed = await sendEvent(app, tenantId, 404, 'agent-bot');
    assert.equal(resumed.statusCode, 202);
    assert.equal(await auditOutcome(pool, resumed.json().canonical_event_id), 'private_noted');
    assert.ok(providerPrompts.length > providerCallsAfterFirst);
  },
);

async function conversationState(
  pool: { query: ReturnType<typeof createPostgresPool>['query'] },
  tenantId: string,
) {
  const result = await pool.query<{
    automation_state: string;
    generation: string;
    clarification_count: number;
    takeover_reason: string | null;
  }>(
    `SELECT automation_state, generation, clarification_count, takeover_reason
     FROM conversation_automation_states
     WHERE tenant_id = $1 AND conversation_id = '100'`,
    [tenantId],
  );
  return result.rows[0] ?? null;
}

async function sendStatusEvent(
  app: ReturnType<typeof buildApp>,
  tenantId: string,
  eventId: number,
  status: string,
) {
  const body = JSON.stringify({
    event: 'conversation_status_changed',
    id: eventId,
    status,
    conversation: { id: 100 },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', 'webhook-secret')
    .update(`${timestamp}.${body}`)
    .digest('hex');
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/chatwoot/webhooks/${tenantId}`,
    headers: {
      'content-type': 'application/json',
      'x-chatwoot-timestamp': timestamp,
      'x-chatwoot-signature': `sha256=${signature}`,
      'x-chatwoot-delivery': `delivery-status-${eventId}`,
    },
    payload: body,
  });
  await Promise.all(ingressWaiters.map((waiter) => waiter.waitUntilIdle()));
  return response;
}

async function readBody(
  request: import('node:http').IncomingMessage,
): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}
