import { createHash, randomUUID } from 'node:crypto';
import {
  connectorError,
  evaluateChatwootBaseUrl,
  externalRefKey,
  isScopedExternalRef,
  type AssignConversationCommand,
  type CanonicalMessage,
  type ChatwootUrlPolicy,
  type ConnectionContext,
  type ConnectorCallContext,
  type ConnectorError,
  type ConnectorQueryResult,
  type ConversationCapabilities,
  type ConversationCommand,
  type ConversationExecutionCoordinator,
  type ConversationPlatformPort,
  type DeliveryLookup,
  type DeliveryObservation,
  type ExternalRef,
  type HandoffCommand,
  type HandoffReceipt,
  type LoadContextInput,
  type OperationProfile,
  type PlatformConversationContext,
  type SendMessageCommand,
  type SetConversationStatusCommand,
  type SubmissionReceipt,
} from '@opensupport/shared';
import type { ChatwootCredentialResolver } from './delivery.js';

export interface ChatwootPlatformConnection extends ConnectionContext {
  status: 'active' | 'draft' | 'validating' | 'error' | 'suspended' | 'revoked';
  base_url: string;
  account_id: string;
  credential_ref: string;
  write_enabled: boolean;
  inbox_ids: readonly string[];
  agent_ids: readonly string[];
  team_ids: readonly string[];
  bot_actor_ids: readonly string[];
  operations: readonly OperationProfile[];
  max_text_length: number;
}
export interface ChatwootConversationAdapterOptions {
  loadConnection(
    ctx: ConnectionContext,
  ): Promise<ChatwootPlatformConnection | null>;
  credentials: ChatwootCredentialResolver;
  url_policy: ChatwootUrlPolicy;
  /** Omitted until a durable core coordinator is installed: every write denies. */
  coordinator?: ConversationExecutionCoordinator;
  fetcher?: typeof fetch;
}
class AdapterFailure extends Error {
  constructor(readonly detail: ConnectorError) {
    super(detail.code);
  }
}
const operations = new Set([
  'conversation.context.read',
  'conversation.message.create',
  'conversation.note.create',
  'conversation.assign',
  'conversation.status.set',
  'conversation.delivery.read',
]);

/** Account API adapter. No global current account, raw provider error, arbitrary
 * URL, local memory dedupe, or implicit refund/ERP action crosses this port. */
export class ChatwootConversationAdapter implements ConversationPlatformPort {
  readonly platform = 'chatwoot';
  constructor(private readonly options: ChatwootConversationAdapterOptions) {}
  capabilities() {
    // The legacy static surface cannot establish connection permissions.
    return {
      can_message: false,
      can_private_note: false,
      can_assign: false,
      can_set_status: false,
      can_fetch_conversation: true,
    };
  }
  async getCapabilities(
    ctx: ConnectionContext,
  ): Promise<ConnectorQueryResult<ConversationCapabilities>> {
    return this.query(async () => {
      const c = await this.connection(ctx);
      return {
        operations: c.operations
          .filter((p) => operations.has(p.operation))
          .map((p) => ({
            ...p,
            enabled:
              p.enabled &&
              (p.operation.endsWith('.read')
                ? p.effect === 'read'
                : p.effect === 'conversation_write' &&
                  c.write_enabled &&
                  !!this.options.coordinator),
          })),
        roles: [
          'customer',
          'operator',
          'self_agent',
          'external_bot',
          'system',
          'unknown',
        ],
        statuses: ['open', 'pending', 'resolved', 'unknown'],
        content_types: ['text'],
        max_text_length: c.max_text_length,
        history_pagination: true,
        internal_visibility: true,
        delivery_lookup: 'bounded_history',
        atomic_handoff: false,
      };
    });
  }
  async loadContext(
    ctx: ConnectorCallContext,
    input: LoadContextInput,
  ): Promise<ConnectorQueryResult<PlatformConversationContext>> {
    return this.query(async () => {
      const c = await this.connection(ctx, 'conversation.context.read');
      return this.context(ctx, c, input);
    });
  }
  async sendMessage(
    ctx: ConnectorCallContext,
    command: SendMessageCommand,
  ): Promise<SubmissionReceipt> {
    ctx = commandContext(ctx, command);
    const op =
      command.visibility === 'internal'
        ? 'conversation.note.create'
        : 'conversation.message.create';
    return this.write(ctx, command, op, async (c, current, attempt) => {
      if (
        !['public', 'internal'].includes(command.visibility) ||
        typeof command.content !== 'string' ||
        !command.content.trim() ||
        [...command.content].length > c.max_text_length ||
        hash(command.content) !== command.content_hash ||
        !/^[A-Za-z0-9_-]{24,128}$/u.test(command.origin_ref)
      )
        fail('invalid_command', 'validation');
      if (
        command.visibility === 'public' &&
        (!current.can_reply || current.status === 'resolved')
      )
        fail('conversation_not_replyable', 'conflict');
      const response = await this.http(
        ctx,
        c,
        this.path(c, command.conversation_ref) + '/messages',
        'POST',
        {
          content: command.content,
          message_type: 'outgoing',
          content_type: 'text',
          private: command.visibility === 'internal',
          content_attributes: {
            // 与旧投递路径使用同一组标记:agentops_generated 供事件归一化识别,
            // agentops_origin_ref 供会话适配器回读来源。二者必须同时写入,
            // 避免本系统发出的消息被误判为人工接管(指令 §11.3)。
            agentops_generated: true,
            agentops_origin_ref: command.origin_ref,
          },
        },
      );
      // A 2xx without a trustworthy matching resource is still ambiguous.
      try {
        const raw = record(response);
        const message = this.message(c, command.conversation_ref, raw);
        if (
          message.content.text !== command.content ||
          message.visibility !== command.visibility ||
          !(raw.message_type === 1 || raw.message_type === 'outgoing')
        )
          fail('invalid_response', 'provider', 'unknown');
        return this.receipt(
          ctx,
          command,
          attempt,
          'applied',
          message.message_ref,
          null,
        );
      } catch {
        fail('invalid_response', 'provider', 'unknown');
      }
    });
  }
  async assignConversation(
    ctx: ConnectorCallContext,
    command: AssignConversationCommand,
  ): Promise<SubmissionReceipt> {
    ctx = commandContext(ctx, command);
    return this.write(
      ctx,
      command,
      'conversation.assign',
      async (c, _current, attempt) => {
        if (!command.target_agent_ref && !command.target_team_ref)
          fail('invalid_command', 'validation');
        const body: Record<string, number> = {};
        for (const [ref, type, allowed, key] of [
          [command.target_agent_ref, 'agent', c.agent_ids, 'assignee_id'],
          [command.target_team_ref, 'team', c.team_ids, 'team_id'],
        ] as const) {
          if (ref) {
            this.ref(ctx, ref, type);
            if (!allowed.includes(ref.external_id))
              fail('assignment_target_denied', 'auth');
            const numeric = Number(ref.external_id);
            if (!Number.isSafeInteger(numeric))
              fail('invalid_provider_id', 'validation');
            body[key] = numeric;
          }
        }
        await this.http(
          ctx,
          c,
          this.path(c, command.conversation_ref) + '/assignments',
          'POST',
          body,
        );
        // Assignment response schemas differ. Confirm from the account-scoped
        // conversation instead of interpreting any 200 as proof of assignment.
        const after = await confirmAfterWrite(() =>
          this.context(ctx, c, {
            conversation_ref: command.conversation_ref,
            include_internal: false,
            limit: 1,
          }),
        );
        if (
          (command.target_agent_ref &&
            after.assignee_ref?.external_id !==
              command.target_agent_ref.external_id) ||
          (command.target_team_ref &&
            after.team_ref?.external_id !== command.target_team_ref.external_id)
        )
          fail('assignment_unconfirmed', 'provider', 'unknown');
        return this.receipt(
          ctx,
          command,
          attempt,
          'applied',
          command.conversation_ref,
          null,
        );
      },
    );
  }
  async setConversationStatus(
    ctx: ConnectorCallContext,
    command: SetConversationStatusCommand,
  ): Promise<SubmissionReceipt> {
    ctx = commandContext(ctx, command);
    return this.write(
      ctx,
      command,
      'conversation.status.set',
      async (c, _current, attempt) => {
        if (!['open', 'pending', 'resolved'].includes(command.target_status))
          fail('invalid_command', 'validation');
        await this.http(
          ctx,
          c,
          this.path(c, command.conversation_ref) + '/toggle_status',
          'POST',
          { status: command.target_status },
        );
        const after = await confirmAfterWrite(() =>
          this.context(ctx, c, {
            conversation_ref: command.conversation_ref,
            include_internal: false,
            limit: 1,
          }),
        );
        if (after.status !== command.target_status)
          fail('status_unconfirmed', 'provider', 'unknown');
        return this.receipt(
          ctx,
          command,
          attempt,
          'applied',
          command.conversation_ref,
          null,
        );
      },
    );
  }
  async requestHandoff(
    ctx: ConnectorCallContext,
    command: HandoffCommand,
  ): Promise<HandoffReceipt> {
    let paused = false;
    try {
      this.ref(ctx, command.conversation_ref, 'conversation');
      paused =
        !!this.options.coordinator &&
        (await this.options.coordinator.isPaused(
          ctx,
          command.conversation_ref,
          command.pause_authorization_ref,
        ));
    } catch {
      /* Fail closed with step receipts. */
    }
    const valid =
      paused &&
      command.internal_note.visibility === 'internal' &&
      command.owner_queue.length > 0 &&
      [command.assignment, command.status, command.internal_note].every(
        (s) =>
          externalRefKey(s.conversation_ref) ===
          externalRefKey(command.conversation_ref),
      ) &&
      new Set([
        command.assignment.command_id,
        command.status.command_id,
        command.internal_note.command_id,
      ]).size === 3 &&
      new Set([
        command.assignment.idempotency_key,
        command.status.idempotency_key,
        command.internal_note.idempotency_key,
      ]).size === 3;
    const denied = (c: ConversationCommand) =>
      this.receipt(
        ctx,
        c,
        randomUUID(),
        'rejected',
        null,
        connectorError('handoff_precondition_failed', 'auth'),
      );
    // Steps retain their authorized snapshot/keys. If an earlier step changes
    // that snapshot, later steps fail closed; core must prepare/resume them with
    // a fresh approved snapshot, never blindly overwrite it inside the adapter.
    const assignment = valid
      ? await this.assignConversation(ctx, command.assignment)
      : denied(command.assignment);
    const status = valid
      ? await this.setConversationStatus(ctx, command.status)
      : denied(command.status);
    const internal_note = valid
      ? await this.sendMessage(ctx, command.internal_note)
      : denied(command.internal_note);
    const states = [assignment, status, internal_note].map((s) => s.status);
    return {
      command_id: command.command_id,
      paused_locally: paused,
      owner_queue: command.owner_queue,
      status: states.every((s) => s === 'applied')
        ? 'completed'
        : states.every((s) => s === 'rejected')
          ? 'failed'
          : 'partial',
      steps: { assignment, status, internal_note },
    };
  }
  async lookupDelivery(
    ctx: ConnectorCallContext,
    input: DeliveryLookup,
  ): Promise<ConnectorQueryResult<DeliveryObservation>> {
    return this.query(async () => {
      const c = await this.connection(ctx, 'conversation.delivery.read');
      this.ref(ctx, input.conversation_ref, 'conversation');
      if (input.provider_message_ref)
        this.ref(ctx, input.provider_message_ref, 'message');
      const from = Date.parse(input.from),
        to = Date.parse(input.to);
      if (
        !Number.isFinite(from) ||
        !Number.isFinite(to) ||
        from > to ||
        to - from > 86400000 ||
        (!input.provider_message_ref && !input.origin_ref)
      )
        fail('invalid_lookup', 'validation');
      const history = await this.context(ctx, c, {
        conversation_ref: input.conversation_ref,
        limit: 100,
        include_internal: true,
      });
      const candidates = history.messages.filter(
        (m) =>
          Date.parse(m.created_at) >= from &&
          Date.parse(m.created_at) <= to &&
          (input.provider_message_ref
            ? m.message_ref.external_id ===
              input.provider_message_ref.external_id
            : m.origin_ref === input.origin_ref),
      );
      const owned: CanonicalMessage[] = [];
      for (const m of candidates)
        if (
          this.options.coordinator &&
          (await this.options.coordinator.ownsDelivery(ctx, input, m))
        )
          owned.push(m);
      const found = owned.length === 1 ? owned[0] : null;
      return {
        observation_id: randomUUID(),
        message_ref: found?.message_ref ?? null,
        submission: found ? 'created' : 'unknown',
        transport_status: found?.transport_status ?? 'unknown',
        observed_at: new Date().toISOString(),
        verification: found
          ? input.provider_message_ref
            ? 'persisted_message_id'
            : 'trusted_origin'
          : 'bounded_history_inconclusive',
      };
    });
  }

  private async write(
    ctx: ConnectorCallContext,
    command: ConversationCommand,
    operation: string,
    perform: (
      connection: ChatwootPlatformConnection,
      current: PlatformConversationContext,
      attempt: string,
    ) => Promise<SubmissionReceipt>,
  ): Promise<SubmissionReceipt> {
    try {
      this.ref(ctx, command.conversation_ref, 'conversation');
      if (
        !command.command_id ||
        !command.idempotency_key ||
        !command.authorization_ref ||
        !command.expected_snapshot ||
        !Number.isSafeInteger(command.expected_generation) ||
        command.expected_generation < 0 ||
        !Number.isSafeInteger(command.expected_ownership_epoch) ||
        command.expected_ownership_epoch < 0 ||
        !['autonomous', 'operator_directed'].includes(
          command.execution_origin,
        ) ||
        (command.execution_origin === 'operator_directed' &&
          !command.instruction_id) ||
        !Number.isFinite(Date.parse(command.deadline_at)) ||
        Date.parse(command.deadline_at) <= Date.now()
      )
        fail('invalid_command', 'validation');
      if (!this.options.coordinator)
        fail('execution_coordinator_required', 'unsupported');
      // Coordinator is the sole durable claim/authorization boundary, before
      // entering this callback. It returns saved receipts on replay.
      return await this.options.coordinator.execute(
        ctx,
        command,
        operation,
        async (attempt) => {
          let writeStarted = false;
          try {
            const c = await this.connection(ctx, operation);
            if (!c.write_enabled) fail('write_disabled', 'auth');
            const current = await this.context(ctx, c, {
              conversation_ref: command.conversation_ref,
              include_internal: false,
              limit: 1,
            });
            if (current.snapshot_ref !== command.expected_snapshot)
              fail('snapshot_conflict', 'conflict');
            // Conservatively consider any exception during perform as unknown,
            // except errors with an explicit pre-send not_applied classification.
            writeStarted = true;
            return await perform(c, current, attempt);
          } catch (error) {
            const detail =
              error instanceof AdapterFailure
                ? error.detail
                : connectorError(
                    'unavailable',
                    'transport',
                    writeStarted ? 'unknown' : 'not_applied',
                  );
            return this.receipt(
              ctx,
              command,
              attempt,
              detail.effect_outcome === 'unknown'
                ? 'outcome_unknown'
                : 'rejected',
              null,
              detail,
            );
          }
        },
      );
    } catch (error) {
      const detail =
        error instanceof AdapterFailure
          ? error.detail
          : connectorError('coordinator_unavailable', 'transport', 'unknown');
      return this.receipt(
        ctx,
        command,
        randomUUID(),
        detail.effect_outcome === 'unknown' ? 'outcome_unknown' : 'rejected',
        null,
        detail,
      );
    }
  }
  private async connection(ctx: ConnectionContext, operation?: string) {
    const c = await this.options.loadConnection(ctx);
    if (
      !c ||
      c.tenant_id !== ctx.tenant_id ||
      c.connection_id !== ctx.connection_id
    )
      fail('scope_mismatch', 'auth');
    if (c.status !== 'active') fail('connection_inactive', 'auth');
    if (c.config_version !== ctx.config_version)
      fail('config_version_conflict', 'conflict');
    const evaluated = evaluateChatwootBaseUrl(
      c.base_url,
      this.options.url_policy,
    );
    if (!this.options.url_policy.allowlist.length || !evaluated.ok)
      fail('unsafe_connection_url', 'validation');
    const url = new URL(evaluated.normalized);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/'
    )
      fail('unsafe_connection_url', 'validation');
    providerId(c.account_id);
    if (
      !Number.isSafeInteger(c.max_text_length) ||
      c.max_text_length < 1 ||
      c.max_text_length > 20000
    )
      fail('invalid_connection_config', 'validation');
    if (
      operation &&
      !c.operations.some(
        (p) =>
          p.operation === operation &&
          p.enabled &&
          p.effect ===
            (operation.endsWith('.read') ? 'read' : 'conversation_write'),
      )
    )
      fail('capability_unsupported', 'unsupported');
    if (
      operation &&
      !operation.endsWith('.read') &&
      !c.operations.some(
        (p) =>
          p.operation === 'conversation.context.read' &&
          p.enabled &&
          p.effect === 'read',
      )
    )
      fail('capability_unsupported', 'unsupported');
    return c;
  }
  private ref(
    ctx: ConnectionContext,
    ref: ExternalRef,
    type: ExternalRef['resource_type'],
  ) {
    if (!isScopedExternalRef(ref, ctx, type)) fail('scope_mismatch', 'auth');
    providerId(ref.external_id);
  }
  private path(c: ChatwootPlatformConnection, conversation: ExternalRef) {
    return `/api/v1/accounts/${providerId(c.account_id)}/conversations/${providerId(conversation.external_id)}`;
  }
  private async context(
    ctx: ConnectorCallContext,
    c: ChatwootPlatformConnection,
    input: LoadContextInput,
  ): Promise<PlatformConversationContext> {
    this.ref(ctx, input.conversation_ref, 'conversation');
    const limit = input.limit ?? 30;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      fail('invalid_limit', 'validation');
    if (input.cursor && !['before', 'after'].includes(input.cursor.direction))
      fail('invalid_cursor', 'validation');
    const detail = record(
      await this.http(ctx, c, this.path(c, input.conversation_ref), 'GET'),
    );
    if (
      providerId(detail.id) !== input.conversation_ref.external_id ||
      (detail.account_id !== undefined &&
        providerId(detail.account_id) !== c.account_id)
    )
      fail('scope_mismatch', 'auth');
    const inbox = providerId(detail.inbox_id);
    if (!c.inbox_ids.includes(inbox)) fail('scope_mismatch', 'auth');
    const direction = input.cursor?.direction ?? 'before';
    const suffix = input.cursor
      ? `?${direction}=${providerId(input.cursor.value)}`
      : '';
    const page = record(
      await this.http(
        ctx,
        c,
        this.path(c, input.conversation_ref) + '/messages' + suffix,
        'GET',
      ),
    );
    if (!Array.isArray(page.payload) || page.payload.length > 100)
      fail('invalid_response', 'provider');
    const normalized = page.payload.map((item: unknown) =>
      this.message(c, input.conversation_ref, record(item)),
    );
    for (const message of normalized) {
      if (
        this.options.coordinator &&
        (message.actor.kind === 'operator' ||
          message.actor.kind === 'external_bot') &&
        (await this.options.coordinator.ownsMessage(ctx, message))
      )
        message.actor.kind = 'self_agent';
    }
    const all = [
      ...new Map(
        normalized.map((m) => [
          JSON.stringify([m.message_ref.external_id, m.source_revision]),
          m,
        ]),
      ).values(),
    ];
    if (
      input.cursor &&
      all.some((m) =>
        direction === 'after'
          ? BigInt(m.message_ref.external_id) <= BigInt(input.cursor!.value)
          : BigInt(m.message_ref.external_id) >= BigInt(input.cursor!.value),
      )
    )
      fail('invalid_page_boundary', 'provider');
    // Cursor follows the provider's sequence, not filtered visibility or time.
    all.sort((a, b) =>
      BigInt(a.message_ref.external_id) < BigInt(b.message_ref.external_id)
        ? -1
        : 1,
    );
    const selected =
      direction === 'after' ? all.slice(0, limit) : all.slice(-limit);
    const cursor = direction === 'after' ? selected.at(-1) : selected[0];
    const meta = recordOrEmpty(detail.meta);
    const status =
      typeof detail.status === 'string' ? detail.status : 'unknown';
    const ref = (
      type: ExternalRef['resource_type'],
      id: unknown,
    ): ExternalRef | null =>
      id === undefined || id === null ? null : makeRef(c, type, providerId(id));
    const observed = new Date().toISOString();
    const state = {
      conversation_ref: input.conversation_ref,
      inbox_ref: makeRef(c, 'inbox', inbox),
      contact_ref: ref('contact', recordOrEmpty(meta.sender).id),
      channel: typeof meta.channel === 'string' ? meta.channel : 'unknown',
      status: (status === 'open' ||
      status === 'pending' ||
      status === 'resolved'
        ? status
        : 'unknown') as PlatformConversationContext['status'],
      source_status: status,
      assignee_ref: ref('agent', recordOrEmpty(meta.assignee).id),
      team_ref: ref('team', recordOrEmpty(meta.team).id),
      can_reply: detail.can_reply === true,
      source_revision: revision(detail.updated_at ?? detail.last_activity_at),
    };
    return {
      ...state,
      messages: selected.filter(
        (m) => input.include_internal || m.visibility === 'public',
      ),
      snapshot_ref: hash(JSON.stringify(state)),
      observed_at: observed,
      pagination: {
        next_cursor: cursor?.message_ref.external_id ?? null,
        direction,
        has_more: all.length > 0,
      },
      completeness: all.length === 0 ? 'complete' : 'bounded',
    };
  }
  private message(
    c: ChatwootPlatformConnection,
    conversation: ExternalRef,
    raw: Record<string, unknown>,
  ): CanonicalMessage {
    if (
      raw.account_id !== undefined &&
      providerId(raw.account_id) !== c.account_id
    )
      fail('scope_mismatch', 'auth');
    if (
      raw.inbox_id !== undefined &&
      !c.inbox_ids.includes(providerId(raw.inbox_id))
    )
      fail('scope_mismatch', 'auth');
    if (
      raw.conversation_id !== undefined &&
      providerId(raw.conversation_id) !== conversation.external_id
    )
      fail('scope_mismatch', 'auth');
    if (typeof raw.private !== 'boolean')
      fail('invalid_visibility', 'provider');
    const sender = recordOrEmpty(raw.sender);
    const type = String(sender.type ?? raw.sender_type ?? '').toLowerCase();
    const id = sender.id ?? raw.sender_id;
    const actorId = id === undefined || id === null ? null : providerId(id);
    const incoming = raw.message_type === 0 || raw.message_type === 'incoming';
    const outgoing = raw.message_type === 1 || raw.message_type === 'outgoing';
    const kind: CanonicalMessage['actor']['kind'] =
      incoming && type === 'contact'
        ? 'customer'
        : outgoing && type === 'user'
          ? 'operator'
          : outgoing && ['agentbot', 'agent_bot'].includes(type)
            ? actorId && c.bot_actor_ids.includes(actorId)
              ? 'self_agent'
              : 'external_bot'
            : raw.message_type === 2 || raw.message_type === 'activity'
              ? 'system'
              : 'unknown';
    const attachments = Array.isArray(raw.attachments) ? raw.attachments : [];
    const attributes = recordOrEmpty(raw.content_attributes);
    const contentKind =
      raw.content_type === 'text' && typeof raw.content === 'string'
        ? 'text'
        : attachments.length
          ? 'attachment'
          : 'unsupported';
    return {
      message_ref: makeRef(c, 'message', providerId(raw.id)),
      conversation_ref: conversation,
      actor: {
        kind,
        ref: actorId
          ? makeRef(c, kind === 'customer' ? 'contact' : 'agent', actorId)
          : null,
      },
      visibility: raw.private ? 'internal' : 'public',
      content: {
        kind: contentKind,
        text: contentKind === 'text' ? (raw.content as string) : null,
      },
      attachment_refs: attachments.map((a: unknown) =>
        makeRef(c, 'attachment', providerId(record(a).id)),
      ),
      created_at: timestamp(raw.created_at),
      updated_at:
        raw.updated_at === undefined || raw.updated_at === null
          ? null
          : timestamp(raw.updated_at),
      source_revision: revision(raw.updated_at),
      origin_ref:
        typeof attributes.agentops_origin_ref === 'string'
          ? attributes.agentops_origin_ref
          : null,
      transport_status: ['sent', 'delivered', 'read', 'failed'].includes(
        String(raw.status),
      )
        ? (raw.status as CanonicalMessage['transport_status'])
        : 'unknown',
    };
  }
  private async http(
    ctx: ConnectorCallContext,
    c: ChatwootPlatformConnection,
    path: string,
    method: 'GET' | 'POST',
    body?: unknown,
  ): Promise<unknown> {
    const remaining = Date.parse(ctx.deadline_at) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0)
      fail('deadline_exceeded', 'validation');
    let token: string;
    try {
      token = await this.options.credentials.resolve(
        c.credential_ref,
        c.tenant_id,
      );
    } catch {
      fail('credential_unavailable', 'auth');
    }
    try {
      const response = await (this.options.fetcher ?? fetch)(
        new URL(c.base_url).origin + path,
        {
          method,
          headers: {
            api_access_token: token,
            accept: 'application/json',
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          redirect: 'error',
          signal: AbortSignal.timeout(Math.max(1, Math.min(5000, remaining))),
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        if ([400, 401, 403, 404, 422].includes(response.status))
          fail(
            response.status === 401 || response.status === 403
              ? 'permission_denied'
              : 'provider_rejected',
            'provider',
          );
        fail(
          'unavailable',
          'transport',
          method === 'POST' ? 'unknown' : 'not_applied',
        );
      }
      if (!response.body)
        fail(
          'invalid_response',
          'provider',
          method === 'POST' ? 'unknown' : 'not_applied',
        );
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 2_097_152)
            fail(
              'response_too_large',
              'provider',
              method === 'POST' ? 'unknown' : 'not_applied',
            );
          chunks.push(value);
        }
      } finally {
        await reader.cancel();
        reader.releaseLock();
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    } catch (error) {
      if (error instanceof AdapterFailure) throw error;
      fail(
        'unavailable',
        'transport',
        method === 'POST' ? 'unknown' : 'not_applied',
      );
    }
  }
  private receipt(
    ctx: ConnectionContext,
    c: ConversationCommand,
    attempt: string,
    status: SubmissionReceipt['status'],
    resource: ExternalRef | null,
    error: ConnectorError | null,
  ): SubmissionReceipt {
    return {
      command_id: c.command_id,
      attempt_id: attempt,
      connection_id: ctx.connection_id,
      status,
      operation_ref: null,
      resource_ref: resource,
      external_request_key: c.idempotency_key,
      observed_at: new Date().toISOString(),
      provider_request_id: null,
      error,
    };
  }
  private async query<T>(
    run: () => Promise<T>,
  ): Promise<ConnectorQueryResult<T>> {
    try {
      return { ok: true, data: await run(), observation_id: randomUUID() };
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof AdapterFailure
            ? error.detail
            : connectorError('unavailable', 'transport'),
      };
    }
  }
}
function fail(
  code: string,
  category: ConnectorError['category'],
  effect: ConnectorError['effect_outcome'] = 'not_applied',
): never {
  throw new AdapterFailure(connectorError(code, category, effect));
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail('invalid_response', 'provider');
  return value as Record<string, unknown>;
}
function recordOrEmpty(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function providerId(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
    return String(value);
  if (typeof value === 'string' && /^[1-9][0-9]{0,127}$/u.test(value))
    return value;
  fail('invalid_provider_id', 'validation');
}
function makeRef(
  ctx: ConnectionContext,
  type: ExternalRef['resource_type'],
  id: string,
): ExternalRef {
  return {
    tenant_id: ctx.tenant_id,
    connection_id: ctx.connection_id,
    resource_type: type,
    external_id: id,
  };
}
function hash(text: string) {
  return createHash('sha256').update(text).digest('hex');
}
function timestamp(value: unknown): string {
  const time =
    typeof value === 'number'
      ? value * 1000
      : typeof value === 'string'
        ? Date.parse(value)
        : NaN;
  if (!Number.isFinite(time) || Math.abs(time) > 8.64e15)
    fail('invalid_timestamp', 'provider');
  return new Date(time).toISOString();
}
function revision(value: unknown): string | null {
  return typeof value === 'number' || typeof value === 'string'
    ? String(value)
    : null;
}

async function confirmAfterWrite<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    fail('confirmation_unavailable', 'transport', 'unknown');
  }
}
function commandContext(
  ctx: ConnectorCallContext,
  command: ConversationCommand,
): ConnectorCallContext {
  return {
    ...ctx,
    deadline_at:
      Date.parse(ctx.deadline_at) < Date.parse(command.deadline_at)
        ? ctx.deadline_at
        : command.deadline_at,
  };
}
