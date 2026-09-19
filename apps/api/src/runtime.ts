import type { FastifyInstance } from "fastify";
import { PostgresConnectionService } from "./connection-service.js";
import { createConnectionProbe } from "./connection-probe.js";
import { buildApp } from "./app.js";
import type { ApiConfig } from "./config.js";
import { createPostgresPool } from "./database.js";
import { ProductionE2ERepository } from "./e2e-repository.js";
import { HttpLLMProviderAdapter } from "./provider.js";
import { NodeRedisCoordinator } from "./redis.js";
import { PostgresAgentOpsStore } from "./repositories.js";
import { EnvironmentSecretResolver } from "./secrets.js";
import { ProductionTicketService } from "./ticket-service.js";
import { PostgresOperationsService } from "./operations.js";
import { createStructuredLog } from "./structured-log.js";
import { OidcOperatorAccess } from "./operator-auth.js";
import { createBusinessWorkflow } from "@opensupport/business-runtime";
import { createBusinessPolicyAnswerer } from "./business-policy.js";
import { parseMasterKey } from "@opensupport/model-config";
import { createBusinessClassifier } from "./business-classifier.js";
import { registerBusinessIngress } from "./business-ingress.js";
import { registerBusinessCallbacks } from "./business-callbacks.js";

export async function createRuntimeApp(
  config: ApiConfig,
): Promise<FastifyInstance> {
  const pool = createPostgresPool(config.databaseUrl);
  const store = new PostgresAgentOpsStore(pool);
  let redis: NodeRedisCoordinator | undefined;
  let businessKey: Buffer | undefined;

  try {
    await store.ping();
    redis = await NodeRedisCoordinator.connect(config.redisUrl);
    await redis.ping();
    const e2eRepository = new ProductionE2ERepository(pool);
    const secrets = new EnvironmentSecretResolver();
    const structuredLog = createStructuredLog(config.buildVersion);
    const provider = new HttpLLMProviderAdapter(
      config.providerBaseUrls,
      fetch,
      (event) => structuredLog("provider_diagnostic", event),
    );
    businessKey = parseMasterKey(config.masterKey);
    const business = createBusinessWorkflow({
      pool,
      masterKey: businessKey,
      keyId: config.masterKeyId,
      urlPolicy: config.chatwootUrlPolicy,
      resolveSecret: (ref, tenant) => secrets.resolve(ref, tenant),
      answerPolicy: createBusinessPolicyAnswerer(pool),
      classify: createBusinessClassifier({
        pool,
        masterKey: config.masterKey,
        provider,
        pricing: config.modelPricing,
        deadlineMs: config.pipelineDeadlineMs,
      }),
    });
    const ticketService = new ProductionTicketService(
      store,
      e2eRepository,
      redis,
      secrets,
      provider,
      {
        masterKey: config.masterKey,
        pricingByModel: config.modelPricing,
        dedupeTtlSeconds: config.dedupeTtlSeconds,
        pipelineDeadlineMs: config.pipelineDeadlineMs,
        approvalTtlMs: config.approvalTtlMs,
        chatwootUrlPolicy: config.chatwootUrlPolicy,
        log: structuredLog,
      },
    );
    const app = buildApp(
      {
        store,
        redis,
        requiredMigration: config.requiredMigration,
        dedupeTtlSeconds: config.dedupeTtlSeconds,
        buildVersion: config.buildVersion,
        operatorAccess: new OidcOperatorAccess(config.operatorAuth),
        chatwootIngress: ticketService,
        business,
        closeDependencies: false,
        connections: new PostgresConnectionService(
          pool,
          createConnectionProbe(secrets, config.chatwootUrlPolicy),
          config.chatwootUrlPolicy,
        ),
        operations: new PostgresOperationsService(
          pool,
          secrets,
          config.masterKey,
          config.masterKeyId,
          config.chatwootUrlPolicy,
        ),
      },
      {
        logger: {
          level: config.logLevel,
          base: {
            service: "api",
            build_version: config.buildVersion,
          },
        },
        ...config.transport,
      },
    );
    void app.register(async (scope) =>
      registerBusinessIngress(scope, {
        ...business,
        resolveSecret: (ref, tenant) => secrets.resolve(ref, tenant),
      }),
    );
    // A durable PostgreSQL queue can be consumed by multiple API processes.
    void app.register(async scope => registerBusinessCallbacks(scope, {
      flow: business.flow,
      resolveSecret: (ref, tenant) => secrets.resolve(ref, tenant),
    }));
    // Scheduling is independent of webhook response and uses no in-memory jobs.
    const controller = new AbortController();
    let running: Promise<void> | undefined;
    app.addHook("onReady", async () => {
      running = business.worker.run(controller.signal);
    });
    app.addHook("onClose", async () => {
      controller.abort();
      await running;
      businessKey?.fill(0);
      await Promise.allSettled([store.close(), redis?.close()]);
    });
    return app;
  } catch (error) {
    businessKey?.fill(0);
    await Promise.allSettled([store.close(), redis?.close()]);
    throw error;
  }
}
