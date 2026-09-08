import type { FastifyInstance } from 'fastify';
import { PostgresConnectionService } from './connection-service.js';
import { createConnectionProbe } from './connection-probe.js';
import { buildApp } from './app.js';
import type { ApiConfig } from './config.js';
import { createPostgresPool } from './database.js';
import { ProductionE2ERepository } from './e2e-repository.js';
import { HttpLLMProviderAdapter } from './provider.js';
import { NodeRedisCoordinator } from './redis.js';
import { PostgresAgentOpsStore } from './repositories.js';
import { EnvironmentSecretResolver } from './secrets.js';
import { ProductionTicketService } from './ticket-service.js';
import { PostgresOperationsService } from './operations.js';
import { createStructuredLog } from './structured-log.js';
import { OidcOperatorAccess } from './operator-auth.js';

export async function createRuntimeApp(config: ApiConfig): Promise<FastifyInstance> {
  const pool = createPostgresPool(config.databaseUrl);
  const store = new PostgresAgentOpsStore(pool);
  let redis: NodeRedisCoordinator | undefined;

  try {
    await store.ping();
    redis = await NodeRedisCoordinator.connect(config.redisUrl);
    await redis.ping();
    const e2eRepository = new ProductionE2ERepository(pool);
    const secrets = new EnvironmentSecretResolver();
    const structuredLog = createStructuredLog(config.buildVersion);
    const ticketService = new ProductionTicketService(
      store,
      e2eRepository,
      redis,
      secrets,
      new HttpLLMProviderAdapter(config.providerBaseUrls, fetch, (event) =>
        structuredLog('provider_diagnostic', event),
      ),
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
    return buildApp(
      {
        store,
        redis,
        requiredMigration: config.requiredMigration,
        dedupeTtlSeconds: config.dedupeTtlSeconds,
        buildVersion: config.buildVersion,
        operatorAccess: new OidcOperatorAccess(config.operatorAuth),
        chatwootIngress: ticketService,
        connections: new PostgresConnectionService(pool, createConnectionProbe(secrets, config.chatwootUrlPolicy), config.chatwootUrlPolicy),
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
            service: 'api',
            build_version: config.buildVersion,
          },
        },
        ...config.transport,
      },
    );
  } catch (error) {
    await Promise.allSettled([store.close(), redis?.close()]);
    throw error;
  }
}
