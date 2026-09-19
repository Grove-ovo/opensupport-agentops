import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type {
  ConnectorCallContext,
  ConversationExecutionCoordinator,
  ExternalRef,
  OperationProfile,
  SendMessageCommand,
  SubmissionReceipt,
} from '@opensupport/shared';
import {
  ChatwootConversationAdapter,
  type ChatwootPlatformConnection,
} from './conversation-adapter.js';

const ctx: ConnectorCallContext = {
  tenant_id: 'tenant',
  connection_id: 'chat-a',
  config_version: '3',
  store_scope_id: 'store',
  work_item_id: 'work',
  trace_id: 'trace',
  request_id: 'request',
  auth_context_ref: 'server:auth',
  deadline_at: new Date(Date.now() + 3600000).toISOString(),
};
const ref = (type: ExternalRef['resource_type'], id: string): ExternalRef => ({
  tenant_id: ctx.tenant_id,
  connection_id: ctx.connection_id,
  resource_type: type,
  external_id: id,
});
const conversation = ref('conversation', '42');
const profile = (operation: string): OperationProfile => ({
  operation,
  contract_version: '1.0',
  effect: operation.endsWith('.read') ? 'read' : 'conversation_write',
  enabled: true,
  required_scopes: [operation],
  completion: 'sync',
  idempotency: 'none',
  idempotency_retention_seconds: null,
  lookup: 'resource_only',
  consistency_window_seconds: null,
  callback: 'none',
  poll_supported: true,
  conditional_write: false,
  limits: { timeout_ms: 5000, max_attempts: 1, max_concurrency: 1 },
  constraints_ref: 'fixture',
});
const connection: ChatwootPlatformConnection = {
  ...ctx,
  status: 'active',
  base_url: 'https://chat.example.test',
  account_id: '1',
  credential_ref: 'env:TEST',
  write_enabled: true,
  inbox_ids: ['2'],
  agent_ids: ['7'],
  team_ids: ['8'],
  bot_actor_ids: ['9'],
  max_text_length: 200,
  operations: [
    'conversation.context.read',
    'conversation.delivery.read',
    'conversation.message.create',
    'conversation.note.create',
    'conversation.assign',
    'conversation.status.set',
  ].map(profile),
};
const message = (id: number, props: Record<string, unknown> = {}) => ({
  id,
  account_id: 1,
  inbox_id: 2,
  conversation_id: 42,
  message_type: 0,
  private: false,
  content: 'Customer question',
  content_type: 'text',
  created_at: 1700000000,
  updated_at: 1700000000,
  sender: { id: 4, type: 'contact' },
  ...props,
});
const messages = [
  message(1),
  message(2, {
    message_type: 1,
    content: 'Agent response',
    sender: { id: 7, type: 'user' },
  }),
  message(3, {
    message_type: 1,
    private: true,
    content: 'Internal note',
    sender: { id: 7, type: 'user' },
  }),
  message(4, { message_type: 1, sender: { id: 9, type: 'agent_bot' } }),
  message(5, { message_type: 1, sender: { id: 10, type: 'agent_bot' } }),
  message(6, { message_type: 2, sender: null }),
  message(7, { message_type: 1, sender: { id: 11, type: 'other' } }),
];

/** Fixture coordinator only. These tests prove transport mapping and delegation;
 * production persistence/authorization requires the M1-C core implementation. */
function harness(options: { coordinator?: boolean; paused?: boolean } = {}) {
  const calls: {
    url: string;
    method: string;
    body: Record<string, unknown> | null;
  }[] = [];
  const state = {
    connection: { ...connection },
    detail: {
      id: 42,
      account_id: 1,
      inbox_id: 2,
      status: 'open',
      can_reply: true,
      updated_at: 1700000000,
      meta: {
        sender: { id: 4, type: 'contact' },
        assignee: { id: 7 },
        team: { id: 8 },
        channel: 'Channel::WebWidget',
      },
    },
    messages: [...messages],
    postFailure: false,
    readbackFailure: false,
    malformedWrite: false,
  };
  const receipts = new Map<string, SubmissionReceipt>();
  const coordinator: ConversationExecutionCoordinator = {
    ownsMessage: async (_ctx, m) =>
      [...receipts.values()].some(
        (r) =>
          r.resource_ref?.external_id === m.message_ref.external_id &&
          r.resource_ref.connection_id === m.message_ref.connection_id,
      ),
    execute: async (_ctx, command, _op, attempt) => {
      const previous = receipts.get(command.idempotency_key);
      if (previous) return previous;
      const result = await attempt('attempt-1');
      receipts.set(command.idempotency_key, result);
      return result;
    },
    isPaused: async () => options.paused ?? true,
    ownsDelivery: async (_ctx, input, m) =>
      [...receipts.values()].some(
        (r) =>
          r.command_id === input.command_id &&
          r.resource_ref?.external_id === m.message_ref.external_id,
      ),
  };
  const adapter = new ChatwootConversationAdapter({
    loadConnection: async () => state.connection,
    credentials: { resolve: () => 'secret-token' },
    url_policy: { allowlist: ['chat.example.test'], requireHttps: true },
    ...(options.coordinator === false ? {} : { coordinator }),
    fetcher: async (url, init) => {
      const method = init?.method ?? 'GET';
      const body =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : null;
      calls.push({ url: String(url), method, body });
      assert.equal(init?.redirect, 'error');
      if (method === 'POST') {
        if (state.postFailure) throw new Error('secret-token lost response');
        if (String(url).endsWith('/messages')) {
          if (state.malformedWrite) return Response.json({});
          const created = message(100, {
            ...body,
            message_type: 1,
            sender: { id: 9, type: 'agent_bot' },
            status: 'sent',
          });
          state.messages.push(created);
          return Response.json(created);
        }
        if (String(url).endsWith('/assignments')) {
          if (typeof body?.assignee_id === 'number')
            state.detail.meta.assignee.id = body.assignee_id;
          if (typeof body?.team_id === 'number')
            state.detail.meta.team.id = body.team_id;
        }
        if (String(url).endsWith('/toggle_status'))
          state.detail.status = String(body?.status);
        return Response.json({ success: true });
      }
      if (state.readbackFailure && calls.some((c) => c.method === 'POST'))
        throw new Error('secret-token readback failed');
      return String(url).includes('/messages')
        ? Response.json({ payload: state.messages })
        : Response.json(state.detail);
    },
  });
  const snapshot = async () => {
    const result = await adapter.loadContext(ctx, {
      conversation_ref: conversation,
      include_internal: false,
    });
    assert.ok(result.ok);
    return result.data.snapshot_ref;
  };
  const command = async (
    id = 'send-1',
    visibility: 'public' | 'internal' = 'public',
  ): Promise<SendMessageCommand> => ({
    command_id: id,
    idempotency_key: id,
    conversation_ref: conversation,
    work_item_ids: ['work'],
    expected_generation: 1,
    expected_ownership_epoch: 2,
    expected_snapshot: await snapshot(),
    authorization_ref: 'server:approved',
    execution_origin: 'operator_directed',
    instruction_id: 'instruction-1',
    deadline_at: ctx.deadline_at,
    visibility,
    content: 'Approved response',
    content_hash: createHash('sha256')
      .update('Approved response')
      .digest('hex'),
    origin_ref: 'unguessable_origin_for_test_123456',
  });
  return { adapter, state, calls, command, snapshot, receipts };
}

test('canonical context retains both parties, private visibility, bot provenance and bounded pagination', async () => {
  const h = harness();
  const result = await h.adapter.loadContext(ctx, {
    conversation_ref: conversation,
    include_internal: true,
    limit: 100,
  });
  assert.ok(result.ok);
  assert.deepEqual(
    result.data.messages.map((m) => m.actor.kind),
    [
      'customer',
      'operator',
      'operator',
      'self_agent',
      'external_bot',
      'system',
      'unknown',
    ],
  );
  assert.equal(result.data.messages[2]?.visibility, 'internal');
  assert.equal(result.data.completeness, 'bounded');
  assert.equal(result.data.pagination.next_cursor, '1');
  const publicOnly = await h.adapter.loadContext(ctx, {
    conversation_ref: conversation,
    include_internal: false,
    limit: 100,
  });
  assert.ok(publicOnly.ok);
  assert.equal(publicOnly.data.messages.length, 6);
  assert.equal(publicOnly.data.snapshot_ref, result.data.snapshot_ref);
  const page = await h.adapter.loadContext(ctx, {
    conversation_ref: conversation,
    include_internal: true,
    limit: 2,
    cursor: { direction: 'before', value: '90071992547409931234' },
  });
  assert.ok(page.ok);
  assert.equal(page.data.pagination.next_cursor, '6');
  assert.ok(h.calls.at(-1)?.url.endsWith('?before=90071992547409931234'));
});

test('context rejects foreign references, stale config, inactive connection and mismatched account/inbox', async () => {
  const h = harness();
  const foreign = await h.adapter.loadContext(ctx, {
    conversation_ref: { ...conversation, connection_id: 'chat-b' },
    include_internal: false,
  });
  assert.equal(foreign.ok, false);
  assert.equal(h.calls.length, 0);
  for (const change of [
    { config_version: 'old' },
    { status: 'suspended' as const },
  ]) {
    h.state.connection = { ...connection, ...change };
    assert.equal(
      (
        await h.adapter.loadContext(ctx, {
          conversation_ref: conversation,
          include_internal: false,
        })
      ).ok,
      false,
    );
  }
  h.state.connection = { ...connection };
  h.state.detail.account_id = 2;
  assert.equal(
    (
      await h.adapter.loadContext(ctx, {
        conversation_ref: conversation,
        include_internal: false,
      })
    ).ok,
    false,
  );
  h.state.detail.account_id = 1;
  h.state.detail.inbox_id = 99;
  assert.equal(
    (
      await h.adapter.loadContext(ctx, {
        conversation_ref: conversation,
        include_internal: false,
      })
    ).ok,
    false,
  );
});

test('context never rounds unsafe numeric IDs or stores attachment download URLs', async () => {
  const h = harness();
  h.state.messages = [message(9007199254740992)];
  assert.equal(
    (
      await h.adapter.loadContext(ctx, {
        conversation_ref: conversation,
        include_internal: true,
      })
    ).ok,
    false,
  );
  h.state.messages = [
    message(1, {
      attachments: [
        { id: '90071992547409931234', data_url: 'https://signed-private-url' },
      ],
    }),
  ];
  const result = await h.adapter.loadContext(ctx, {
    conversation_ref: conversation,
    include_internal: true,
  });
  assert.ok(result.ok);
  assert.equal(
    result.data.messages[0]?.attachment_refs[0]?.external_id,
    '90071992547409931234',
  );
  assert.ok(!JSON.stringify(result).includes('signed-private-url'));
});

test('message send requires a core coordinator and effective connection capability', async () => {
  const h = harness({ coordinator: false });
  const command = await h.command();
  const denied = await h.adapter.sendMessage(ctx, command);
  assert.equal(denied.status, 'rejected');
  assert.equal(denied.error?.code, 'execution_coordinator_required');
  assert.equal(h.calls.filter((c) => c.method === 'POST').length, 0);
  const capabilities = await h.adapter.getCapabilities(ctx);
  assert.ok(capabilities.ok);
  assert.ok(
    capabilities.data.operations
      .filter((p) => p.effect === 'conversation_write')
      .every((p) => !p.enabled),
  );
  const enabled = harness();
  const c = await enabled.command();
  enabled.state.connection.write_enabled = false;
  assert.equal(
    (await enabled.adapter.sendMessage(ctx, c)).error?.code,
    'write_disabled',
  );
});

test('approved message maps exact private/public flag and returns creation separately from transport status', async () => {
  const h = harness();
  const command = await h.command('private', 'internal');
  const result = await h.adapter.sendMessage(ctx, command);
  assert.equal(result.status, 'applied');
  assert.equal(result.resource_ref?.external_id, '100');
  const request = h.calls.find((c) => c.method === 'POST');
  assert.deepEqual(request?.body, {
    content: 'Approved response',
    message_type: 'outgoing',
    content_type: 'text',
    private: true,
    content_attributes: {
      agentops_generated: true,
      agentops_origin_ref: command.origin_ref,
    },
  });
  assert.deepEqual(await h.adapter.sendMessage(ctx, command), result);
  assert.equal(h.calls.filter((c) => c.method === 'POST').length, 1);
  const lookup = await h.adapter.lookupDelivery(ctx, {
    command_id: command.command_id,
    conversation_ref: conversation,
    provider_message_ref: result.resource_ref,
    origin_ref: null,
    from: '2023-11-14T00:00:00Z',
    to: '2023-11-15T00:00:00Z',
  });
  assert.ok(lookup.ok);
  assert.equal(lookup.data.submission, 'created');
  assert.equal(lookup.data.transport_status, 'sent');
});

test('unknown transport/invalid success response never reports a definite failure or retries', async () => {
  for (const failure of ['postFailure', 'malformedWrite'] as const) {
    const h = harness();
    const command = await h.command();
    h.state[failure] = true;
    const result = await h.adapter.sendMessage(ctx, command);
    assert.equal(result.status, 'outcome_unknown');
    assert.equal(result.error?.effect_outcome, 'unknown');
    assert.ok(!JSON.stringify(result).includes('secret-token'));
    assert.deepEqual(await h.adapter.sendMessage(ctx, command), result);
    assert.equal(h.calls.filter((c) => c.method === 'POST').length, 1);
  }
});

test('sending checks current snapshot, channel permission and exact content hash', async () => {
  for (const kind of ['snapshot', 'closed', 'content', 'deadline'] as const) {
    const h = harness();
    const command = await h.command();
    if (kind === 'snapshot') h.state.detail.meta.assignee.id = 99;
    if (kind === 'closed') {
      h.state.detail.can_reply = false;
      command.expected_snapshot = await h.snapshot();
    }
    if (kind === 'content') command.content = 'Changed promise';
    if (kind === 'deadline') command.deadline_at = '2000-01-01T00:00:00Z';
    assert.equal(
      (await h.adapter.sendMessage(ctx, command)).status,
      'rejected',
      kind,
    );
    assert.equal(h.calls.filter((c) => c.method === 'POST').length, 0, kind);
  }
});

test('assignment checks allowed targets and status always sets an explicit target with readback', async () => {
  const h = harness();
  const command = await h.command();
  const denied = await h.adapter.assignConversation(ctx, {
    ...command,
    target_agent_ref: ref('agent', '99'),
    target_team_ref: null,
  });
  assert.equal(denied.error?.code, 'assignment_target_denied');
  assert.equal(h.calls.filter((c) => c.method === 'POST').length, 0);
  const status = await h.adapter.setConversationStatus(ctx, {
    ...command,
    command_id: 'status',
    idempotency_key: 'status',
    target_status: 'pending',
  });
  assert.equal(status.status, 'applied');
  assert.deepEqual(h.calls.find((c) => c.method === 'POST')?.body, {
    status: 'pending',
  });
  const check = harness();
  const c = await check.command('assign');
  check.state.readbackFailure = true;
  const assigned = await check.adapter.assignConversation(ctx, {
    ...c,
    target_agent_ref: ref('agent', '7'),
    target_team_ref: null,
  });
  assert.equal(assigned.status, 'outcome_unknown');
  assert.equal(assigned.error?.code, 'confirmation_unavailable');
});

test('untrusted origin marker alone cannot prove delivery and missing bounded history remains unknown', async () => {
  const h = harness();
  h.state.messages = [
    message(1, {
      content_attributes: { agentops_origin_ref: 'forged-marker' },
      message_type: 1,
      sender: { id: 9, type: 'agent_bot' },
    }),
  ];
  const result = await h.adapter.lookupDelivery(ctx, {
    command_id: 'missing',
    conversation_ref: conversation,
    provider_message_ref: null,
    origin_ref: 'forged-marker',
    from: '2023-11-14T00:00:00Z',
    to: '2023-11-15T00:00:00Z',
  });
  assert.ok(result.ok);
  assert.equal(result.data.submission, 'unknown');
  assert.equal(result.data.verification, 'bounded_history_inconclusive');
});

test('handoff requires persisted local pause and keeps per-step receipts without public fallback', async () => {
  const h = harness({ paused: false });
  const base = await h.command();
  const handoff = {
    command_id: 'handoff',
    conversation_ref: conversation,
    pause_authorization_ref: 'pause',
    owner_queue: 'support',
    assignment: {
      ...base,
      command_id: 'assign',
      idempotency_key: 'assign',
      target_agent_ref: ref('agent', '7'),
      target_team_ref: null,
    },
    status: {
      ...base,
      command_id: 'status',
      idempotency_key: 'status',
      target_status: 'open' as const,
    },
    internal_note: {
      ...base,
      command_id: 'note',
      idempotency_key: 'note',
      visibility: 'internal' as const,
    },
  };
  const denied = await h.adapter.requestHandoff(ctx, handoff);
  assert.equal(denied.status, 'failed');
  assert.equal(denied.paused_locally, false);
  assert.equal(h.calls.filter((c) => c.method === 'POST').length, 0);
  const active = harness();
  const result = await active.adapter.requestHandoff(ctx, handoff);
  assert.equal(result.paused_locally, true);
  assert.equal(result.status, 'completed');
  assert.ok(
    active.calls
      .filter((c) => c.url.endsWith('/messages') && c.method === 'POST')
      .every((c) => c.body?.private === true),
  );
});

test('persisted own user-token message is self_agent; another user message stays operator', async () => {
  const h = harness();
  const command = await h.command();
  const sent = await h.adapter.sendMessage(ctx, command);
  assert.equal(sent.status, 'applied');
  h.state.messages = [
    message(100, { message_type: 1, sender: { id: 7, type: 'user' } }),
    message(101, {
      message_type: 1,
      sender: { id: 7, type: 'user' },
      content_attributes: { agentops_origin_ref: command.origin_ref },
    }),
  ];
  const history = await h.adapter.loadContext(ctx, {
    conversation_ref: conversation,
    include_internal: true,
  });
  assert.ok(history.ok);
  assert.deepEqual(
    history.data.messages.map((m) => m.actor.kind),
    ['self_agent', 'operator'],
  );
});
