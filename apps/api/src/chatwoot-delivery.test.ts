import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  ChatwootCredentialResolver,
  ChatwootTransport,
} from '@opensupport/chatwoot';
import type { ChatwootDeliveryCommand, ChatwootUrlPolicy } from '@opensupport/shared';
import {
  ChatwootConversationService,
  PersistentChatwootDeliveryService,
} from './chatwoot-delivery.js';
import type {
  ChatwootRuntimeConnection,
  ProductionE2ERepository,
} from './e2e-repository.js';

const PRODUCTION_POLICY: ChatwootUrlPolicy = {
  allowlist: ['chatwoot.example.test'],
  requireHttps: true,
};

test('persistent delivery rejects a disallowed stored URL before any side effect', async () => {
  let repositoryCalls = 0;
  let secretCalls = 0;
  let transportCalls = 0;
  const service = new PersistentChatwootDeliveryService(
    rejectingRepository(() => {
      repositoryCalls += 1;
    }),
    resolver(() => {
      secretCalls += 1;
    }),
    PRODUCTION_POLICY,
    transport(() => {
      transportCalls += 1;
    }),
  );

  const result = await service.deliver(
    deliveryCommand(),
    connection('https://[::1]'),
  );

  assert.equal(result.code, 'invalid_command');
  assert.equal(result.status, 'failed');
  assert.deepEqual(
    { repositoryCalls, secretCalls, transportCalls },
    { repositoryCalls: 0, secretCalls: 0, transportCalls: 0 },
  );
});

test('conversation handoff rejects a stale non-allowlisted URL before credentials or fetch', async () => {
  let secretCalls = 0;
  let fetchCalls = 0;
  const fetchFn: typeof fetch = async () => {
    fetchCalls += 1;
    return new Response(null, { status: 204 });
  };
  const service = new ChatwootConversationService(
    resolver(() => {
      secretCalls += 1;
    }),
    PRODUCTION_POLICY,
    fetchFn,
  );

  await assert.rejects(
    service.handoff(
      connection('https://chatwoot.attacker.test'),
      '42',
      new Date(Date.now() + 10_000).toISOString(),
    ),
    /chatwoot_url_policy_rejected:not_in_allowlist/,
  );
  assert.deepEqual(
    { secretCalls, fetchCalls },
    { secretCalls: 0, fetchCalls: 0 },
  );
});

function deliveryCommand(): ChatwootDeliveryCommand {
  return {
    delivery_id: '10000000-0000-4000-8000-000000000001',
    tenant_id: '20000000-0000-4000-8000-000000000001',
    trace_id: '30000000-0000-4000-8000-000000000001',
    conversation_id: '42',
    message_type: 'public_reply',
    content: 'hello',
    content_hash: 'content-hash',
    idempotency_key: 'approval:test',
    deadline_at: new Date(Date.now() + 10_000).toISOString(),
  };
}

function connection(baseUrl: string): ChatwootRuntimeConnection {
  return {
    id: '40000000-0000-4000-8000-000000000001',
    tenant_id: '20000000-0000-4000-8000-000000000001',
    base_url: baseUrl,
    account_id: 7,
    webhook_secret_ref: 'env:CHATWOOT_WEBHOOK_SECRET',
    api_token_ref: 'env:CHATWOOT_API_TOKEN',
    requested_mode: 'assist',
    assignee_id: null,
    team_id: null,
  };
}

function resolver(onCall: () => void): ChatwootCredentialResolver {
  return {
    resolve: () => {
      onCall();
      return 'token';
    },
  };
}

function transport(onCall: () => void): ChatwootTransport {
  return {
    send: async () => {
      onCall();
      return { status: 200, body: { id: 1 } };
    },
  };
}

function rejectingRepository(onCall: () => void): ProductionE2ERepository {
  return new Proxy(
    {},
    {
      get: () => () => {
        onCall();
        throw new Error('repository must not be called');
      },
    },
  ) as ProductionE2ERepository;
}
