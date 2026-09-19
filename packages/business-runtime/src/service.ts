import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type {
  ConnectorCallContext,
  ConversationPlatformPort,
  PlatformConversationContext,
  ExternalRef,
} from '@opensupport/shared';
import type {
  AccessProof,
  AftersalesDraft,
  AuthorizedOrder,
  BusinessPort,
  BusinessProfile,
  CommandRow,
  ConversationRow,
  EligibilitySnapshot,
  OperatorContext,
  OrderSnapshot,
  PlanSnapshot,
  SupportEvent,
  TaskProposal,
  WorkFacts,
  WorkItem,
} from './types.js';
import { WorkflowStorage } from './storage.js';
import {
  BusinessError,
  choice,
  integer,
  object,
  stableHash,
  stringArray,
  text,
  unresolvedStates,
} from './validation.js';
import { validateShopifyProfile } from './shopify.js';
import { validateBusinessProfile } from './bridge.js';

export interface WorkflowConnection {
  id: string;
  tenant_id: string;
  connector_key: string;
  config_version: number;
  status: string;
  write_enabled: boolean;
  owner_queue: string;
  config: { inbox_ids: string[] };
  capabilities: { operation: string; enabled: boolean }[];
}
export interface WorkflowDependencies {
  business(ctx: ConnectorCallContext): BusinessPort;
  conversation(ctx: ConnectorCallContext): ConversationPlatformPort;
  classify(
    event: SupportEvent,
    works: readonly { id: string; kind: string; facts: WorkFacts }[],
  ): Promise<TaskProposal[]>;
  answerPolicy?(
    tenant: string,
    store: string,
    message: string,
  ): Promise<{ text: string; sources: string[]; policy_version: string }>;
}
export class WorkflowService {
  constructor(
    readonly db: WorkflowStorage,
    readonly ports: WorkflowDependencies,
  ) {}
  async connection(
    tenant: string,
    id: string,
    tx: Pool | PoolClient = this.db.pool,
  ): Promise<WorkflowConnection> {
    const r = await tx.query<WorkflowConnection>(
      'SELECT * FROM integration_connections WHERE tenant_id=$1 AND id=$2',
      [tenant, id],
    );
    if (!r.rows[0]) throw new BusinessError('connection_not_found', 404);
    return r.rows[0];
  }
  async conversation(
    work: Pick<WorkItem, 'tenant_id' | 'connection_id' | 'conversation_id'>,
    tx: Pool | PoolClient = this.db.pool,
  ): Promise<ConversationRow> {
    const r = await tx.query<ConversationRow>(
      `SELECT * FROM business_conversations WHERE tenant_id=$1 AND connection_id=$2 AND conversation_id=$3${tx === this.db.pool ? '' : ' FOR UPDATE'}`,
      [work.tenant_id, work.connection_id, work.conversation_id],
    );
    if (!r.rows[0]) throw new BusinessError('conversation_not_found', 404);
    return r.rows[0];
  }
  callContext(
    work: Pick<WorkItem, 'id' | 'tenant_id' | 'store_scope_id'>,
    connection: WorkflowConnection,
    auth = 'service:business-read',
  ): ConnectorCallContext {
    return {
      tenant_id: work.tenant_id,
      connection_id: connection.id,
      config_version: String(connection.config_version),
      store_scope_id: work.store_scope_id ?? '',
      work_item_id: work.id,
      trace_id: work.id,
      request_id: randomUUID(),
      deadline_at: new Date(Date.now() + 30000).toISOString(),
      auth_context_ref: auth,
    };
  }
  facts(work: WorkItem): WorkFacts {
    return this.db.open(
      work.tenant_id,
      `work:${work.id}`,
      work.facts_ciphertext,
    );
  }
  async list(tenant: string, state?: string) {
    const rows = await this.db.pool.query<WorkItem>(
      `SELECT * FROM business_work_items WHERE tenant_id=$1 AND ($2::text IS NULL OR state=$2) ORDER BY updated_at DESC,id LIMIT 100`,
      [tenant, state ?? null],
    );
    return rows.rows.map((w) => this.safeWork(w));
  }
  safeWork(work: WorkItem) {
    const { facts_ciphertext, ...safe } = work;
    return { ...safe, facts: this.facts(work) };
  }
  async detail(tenant: string, id: string) {
    const work = await this.db.work(tenant, id);
    const [plans, commands, instructions, questions, tracking] =
      await Promise.all([
        this.db.pool.query(
          'SELECT id,version,kind,state,snapshot_hash,expires_at FROM business_plans WHERE tenant_id=$1 AND work_item_id=$2 ORDER BY version DESC',
          [tenant, id],
        ),
        this.db.pool.query(
          'SELECT id,operation,state,reason_code,receipt,sent_at,confirmed_at,payload_ciphertext FROM business_commands WHERE tenant_id=$1 AND work_item_id=$2 ORDER BY created_at',
          [tenant, id],
        ),
        this.db.pool.query(
          'SELECT id,action,state,checkpoint,reason_code,expires_at FROM business_instructions WHERE tenant_id=$1 AND work_item_id=$2 ORDER BY created_at',
          [tenant, id],
        ),
        this.db.pool.query(
          'SELECT id,missing_fields,state,message_ref,requested_at,deadline_at FROM business_questions WHERE tenant_id=$1 AND work_item_id=$2',
          [tenant, id],
        ),
        this.db.pool.query(
          'SELECT t.* FROM business_tracking t JOIN business_commands c ON c.id=t.command_id AND c.tenant_id=t.tenant_id WHERE c.tenant_id=$1 AND c.work_item_id=$2',
          [tenant, id],
        ),
      ]);
    return {
      work: this.safeWork(work),
      conversation: await this.conversation(work),
      plans: plans.rows,
      commands: commands.rows.map(({ payload_ciphertext, ...command }) => {
        const payload = this.db.open<{ snapshot: PlanSnapshot }>(tenant, `command:${command.id}`, payload_ciphertext);
        const preview = command.operation.startsWith('conversation.') ? payload.snapshot.reply_text : null;
        return { ...command, preview_text: preview, preview_hash: preview ? stableHash(preview) : null };
      }),
      instructions: instructions.rows,
      questions: questions.rows,
      tracking: tracking.rows.map(row => ({ ...row, version_hash: trackingVersion(row) })),
    };
  }
  async ingest(
    event: SupportEvent,
  ): Promise<{ event_id: string; decision: string }> {
    const tenant = event.conversation_ref.tenant_id,
      connection = event.conversation_ref.connection_id;
    const c = await this.connection(tenant, connection);
    if (!['active', 'suspended'].includes(c.status))
      throw new BusinessError('connection_inactive', 403);
    for (const ref of [
      event.conversation_ref,
      event.message_ref,
      event.inbox_ref,
      ...event.attachments,
      ...(event.contact_ref ? [event.contact_ref] : []),
    ]) {
      if (ref.tenant_id !== tenant || ref.connection_id !== connection)
        throw new BusinessError('scope_mismatch', 403);
      text(ref.external_id);
    }
    if (!c.config.inbox_ids.includes(event.inbox_ref.external_id))
      throw new BusinessError('scope_mismatch', 403);
    const id = randomUUID();
    const { delivery_ref, ...semantic } = event;
    const hash = stableHash(semantic);
    const key = JSON.stringify([
      event.conversation_ref.external_id,
      event.message_ref.external_id,
      event.kind,
      event.source_revision,
    ]);
    return this.db.transaction(tenant, async (tx) => {
      const existing = await tx.query(
        'SELECT id,content_hash FROM business_events WHERE tenant_id=$1 AND connection_id=$2 AND semantic_key=$3 FOR UPDATE',
        [tenant, connection, key],
      );
      if (existing.rows[0]) {
        const row = existing.rows[0];
        if (row.content_hash !== hash) {
          await tx.query(
            "UPDATE business_events SET state='quarantined',reason_code='semantic_conflict' WHERE id=$1",
            [row.id],
          );
          const conflicted = await this.conversation(
            {
              tenant_id: tenant,
              connection_id: connection,
              conversation_id: event.conversation_ref.external_id,
            },
            tx,
          );
          await this.controlInTransaction(
            tx,
            conflicted,
            'paused',
            'semantic_conflict',
          );
          return { event_id: row.id as string, decision: 'quarantined' };
        }
        await tx.query(
          'UPDATE business_events SET delivery_refs=CASE WHEN delivery_refs @> $2::jsonb THEN delivery_refs ELSE delivery_refs || $2::jsonb END WHERE id=$1',
          [row.id, JSON.stringify([delivery_ref])],
        );
        return { event_id: row.id as string, decision: 'duplicate' };
      }
      await tx.query(
        `INSERT INTO business_conversations(tenant_id,connection_id,conversation_id,inbox_id,contact_id,owner_queue,control)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(tenant_id,connection_id,conversation_id) DO NOTHING`,
        [
          tenant,
          connection,
          event.conversation_ref.external_id,
          event.inbox_ref.external_id,
          event.contact_ref?.external_id ?? null,
          c.owner_queue,
          c.status === 'active' ? 'bot_active' : 'paused',
        ],
      );
      let conv = await this.conversation(
        {
          tenant_id: tenant,
          connection_id: connection,
          conversation_id: event.conversation_ref.external_id,
        },
        tx,
      );
      if (
        conv.inbox_id !== event.inbox_ref.external_id ||
        (conv.contact_id &&
          event.contact_ref &&
          conv.contact_id !== event.contact_ref.external_id)
      )
        throw new BusinessError('scope_mismatch', 403);
      const previous = await tx.query(
        'SELECT source_timestamp FROM business_events WHERE tenant_id=$1 AND connection_id=$2 AND external_message_id=$3 ORDER BY source_timestamp DESC NULLS LAST LIMIT 1',
        [tenant, connection, event.message_ref.external_id],
      );
      const stale =
        !!previous.rows[0]?.source_timestamp &&
        !!event.source_timestamp &&
        new Date(previous.rows[0].source_timestamp).getTime() >
          Date.parse(event.source_timestamp);
      const customer =
        event.actor === 'customer' &&
        event.visibility === 'public' &&
        event.kind.startsWith('message.');
      if (!stale && customer) {
        await tx.query(
          `UPDATE business_conversations SET generation=generation+1,revision=revision+1,last_input_at=now(),contact_id=COALESCE(contact_id,$4),updated_at=now() WHERE tenant_id=$1 AND connection_id=$2 AND conversation_id=$3`,
          [
            tenant,
            connection,
            conv.conversation_id,
            event.contact_ref?.external_id ?? null,
          ],
        );
        conv = await this.conversation(conv, tx);
      }
      const takeOver =
        !stale &&
        event.kind === 'message.created' &&
        event.visibility === 'public' &&
        ['operator', 'external_bot', 'unknown'].includes(event.actor);
      if (takeOver) {
        await this.controlInTransaction(
          tx,
          conv,
          event.actor === 'operator' ? 'human_owned' : 'paused',
          'external_takeover',
        );
        conv = await this.conversation(conv, tx);
      }
      await tx.query(
        `INSERT INTO business_events(id,tenant_id,connection_id,conversation_id,external_message_id,event_kind,generation,semantic_key,source_revision,source_timestamp,content_hash,payload_ciphertext,delivery_refs,state,reason_code)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          id,
          tenant,
          connection,
          conv.conversation_id,
          event.message_ref.external_id,
          event.kind,
          conv.generation,
          key,
          event.source_revision,
          event.source_timestamp,
          hash,
          this.db.seal(tenant, `event:${id}`, semantic),
          JSON.stringify([delivery_ref]),
          stale ? 'stale' : customer ? 'queued' : 'processed',
          stale ? 'stale_revision' : null,
        ],
      );
      if (customer && !stale)
        await this.db.enqueue(tx, tenant, 'event', id, `event:${id}`);
      // Account open/status callbacks deliberately never restore control.
      return {
        event_id: id,
        decision: stale ? 'stale' : customer ? 'queued' : 'audit_only',
      };
    });
  }
  async processEvent(tenant: string, id: string): Promise<void> {
    const row = (
      await this.db.pool.query(
        'SELECT * FROM business_events WHERE tenant_id=$1 AND id=$2',
        [tenant, id],
      )
    ).rows[0];
    if (!row || row.state !== 'queued') return;
    const event = this.db.open<SupportEvent>(
      tenant,
      `event:${id}`,
      row.payload_ciphertext,
    );
    const current = (
      await this.db.pool.query<WorkItem>(
        "SELECT * FROM business_work_items WHERE tenant_id=$1 AND connection_id=$2 AND conversation_id=$3 AND state<>'closed'",
        [tenant, row.connection_id, row.conversation_id],
      )
    ).rows;
    let proposals: TaskProposal[];
    try {
      proposals = await this.ports.classify(
        event,
        current.map((w) => ({ id: w.id, kind: w.kind, facts: this.facts(w) })),
      );
      if (!Array.isArray(proposals) || proposals.length > 5)
        throw new BusinessError('invalid_plan');
      proposals.forEach(validateProposal);
    } catch {
      proposals = [
        {
          kind: 'unknown',
          issue_key: 'unclassified',
          facts: { missing_fields: ['intent'] },
          intent: 'new',
        },
      ];
    }
    await this.db.transaction(tenant, async (tx) => {
      const locked = (
        await tx.query(
          'SELECT state FROM business_events WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
          [tenant, id],
        )
      ).rows[0];
      if (locked?.state !== 'queued') return;
      const conv = await this.conversation(
        {
          tenant_id: tenant,
          connection_id: row.connection_id,
          conversation_id: row.conversation_id,
        },
        tx,
      );
      for (const proposal of proposals) {
        if (
          proposal.intent === 'thanks' &&
          isNonMaterialThanks(event) &&
          proposals.length === 1
        ) {
          await tx.query(
            "UPDATE business_events SET reason_code='non_material_thanks' WHERE id=$1",
            [id],
          );
          continue;
        }
        const matches = (
          await tx.query<WorkItem>(
            "SELECT * FROM business_work_items WHERE tenant_id=$1 AND connection_id=$2 AND conversation_id=$3 AND state<>'closed' AND ($4::uuid IS NULL OR id=$4) AND ($4::uuid IS NOT NULL OR issue_key=$5) FOR UPDATE",
            [
              tenant,
              row.connection_id,
              row.conversation_id,
              proposal.work_item_id ?? null,
              proposal.issue_key,
            ],
          )
        ).rows;
        if (proposal.work_item_id && matches.length !== 1)
          throw new BusinessError('ambiguous_work_item');
        let work = matches[0];
        if (!work && proposal.intent === 'withdraw') continue;
        if (!work) {
          const wid = randomUUID();
          const kind = proposal.kind;
          const routes = await tx.query(
            'SELECT DISTINCT store_scope_id FROM integration_route_bindings WHERE tenant_id=$1 AND conversation_connection_id=$2 AND inbox_id=$3 AND active',
            [tenant, row.connection_id, conv.inbox_id],
          );
          const store =
            routes.rows.length === 1 ? routes.rows[0].store_scope_id : null;
          work = (
            await tx.query<WorkItem>(
              `INSERT INTO business_work_items(id,tenant_id,connection_id,conversation_id,contact_id,store_scope_id,kind,issue_key,generation,facts_ciphertext,owner_queue,next_action,due_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'review_input',now()+interval '24 hours') RETURNING *`,
              [
                wid,
                tenant,
                row.connection_id,
                row.conversation_id,
                conv.contact_id,
                store,
                kind,
                proposal.issue_key,
                row.generation,
                this.db.seal(tenant, `work:${wid}`, {}),
                conv.owner_queue,
              ],
            )
          ).rows[0]!;
        }
        await tx.query(
          'INSERT INTO business_work_events(tenant_id,work_item_id,event_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
          [tenant, work.id, id],
        );
        if (proposal.intent === 'withdraw') {
          await this.closeInTransaction(
            tx,
            work,
            'user_withdrew',
            'customer',
            null,
          );
          continue;
        }
        const waiting = (
          await tx.query(
            "SELECT missing_fields FROM business_questions WHERE tenant_id=$1 AND work_item_id=$2 AND state='waiting'",
            [tenant, work.id],
          )
        ).rows;
        const supplied =
          proposal.intent === 'supplement' && waiting.length === 1
            ? Object.fromEntries(
                Object.entries(proposal.facts).filter(([key]) =>
                  waiting[0].missing_fields.includes(key),
                ),
              )
            : proposal.facts;
        const facts = { ...this.facts(work), ...supplied };
        const changed = stableHash(this.facts(work)) !== stableHash(facts);
        if (changed) await this.invalidate(tx, work, 'input_changed');
        await tx.query(
          `UPDATE business_work_items SET facts_ciphertext=$3,generation=$4,revision=revision+1,state=$5,reason_code=$6,next_action=$7,updated_at=now() WHERE tenant_id=$1 AND id=$2`,
          [
            tenant,
            work.id,
            this.db.seal(tenant, `work:${work.id}`, facts),
            row.generation,
            conv.mode === 'shadow'
              ? 'collecting'
              : conv.control !== 'bot_active' || work.kind === 'unsupported'
                ? 'needs_attention'
                : 'collecting',
            conv.control !== 'bot_active' ? 'human_controlled' : null,
            'review_input',
          ],
        );
        const question = await tx.query(
          `SELECT q.* FROM business_questions q JOIN business_commands c ON c.id=q.command_id WHERE q.tenant_id=$1 AND q.work_item_id=$2 AND q.state='waiting'`,
          [tenant, work.id],
        );
        if (
          question.rows.length === 1 &&
          proposal.intent === 'supplement' &&
          Object.keys(supplied).length > 0
        ) {
          await tx.query(
            "UPDATE business_questions SET state='answered',answer_event_id=$2 WHERE id=$1",
            [question.rows[0].id, id],
          );
          await tx.query(
            "UPDATE business_instructions SET state='queued',checkpoint='answer_received' WHERE id=$1",
            [question.rows[0].instruction_id],
          );
          await this.db.enqueue(
            tx,
            tenant,
            'instruction',
            question.rows[0].instruction_id,
            `answer:${id}:${question.rows[0].instruction_id}`,
          );
        }
      }
      await tx.query(
        "UPDATE business_events SET state='processed' WHERE tenant_id=$1 AND id=$2",
        [tenant, id],
      );
    });
  }
  async route(
    work: WorkItem,
    operation: string,
    tx: Pool | PoolClient = this.db.pool,
  ) {
    const conv = await this.conversation(work, tx);
    const r = await tx.query(
      `SELECT r.*,c.config_version,c.status,c.write_enabled FROM integration_route_bindings r JOIN integration_connections c ON c.tenant_id=r.tenant_id AND c.id=r.business_connection_id
   WHERE r.tenant_id=$1 AND r.conversation_connection_id=$2 AND r.inbox_id=$3 AND r.operation=$4 AND r.active AND c.status='active'`,
      [work.tenant_id, work.connection_id, conv.inbox_id, operation],
    );
    if (r.rows.length !== 1)
      throw new BusinessError(
        r.rows.length ? 'route_ambiguous' : 'route_not_found',
      );
    if (work.store_scope_id && r.rows[0].store_scope_id !== work.store_scope_id)
      throw new BusinessError('route_changed');
    return r.rows[0]!;
  }
  async identity(
    work: WorkItem,
    business: string,
    tx: Pool | PoolClient = this.db.pool,
  ) {
    const result = await tx.query(
      `SELECT * FROM integration_identity_bindings WHERE tenant_id=$1 AND conversation_connection_id=$2 AND contact_id=$3 AND business_connection_id=$4 AND store_scope_id=$5 AND revoked_at IS NULL AND expires_at>now()`,
      [
        work.tenant_id,
        work.connection_id,
        work.contact_id,
        business,
        work.store_scope_id,
      ],
    );
    if (result.rows.length !== 1)
      throw new BusinessError('identity_unverified', 403);
    return result.rows[0]!;
  }
  async inspectOrder(work: WorkItem, operation = 'order.read') {
    const route = await this.route(work, operation);
    const identity = await this.identity(work, route.business_connection_id);
    const connection = await this.connection(
      work.tenant_id,
      route.business_connection_id,
    );
    const ctx = this.callContext(work, connection);
    const port = this.ports.business(ctx);
    const facts = this.facts(work);
    if (!facts.order_locator && !facts.order_id)
      throw new BusinessError('order_selection_required', 422);
    const proof = unwrap(
      await port.verifyOrderAccess(ctx, {
        identity_binding_id: identity.id,
        customer_id: identity.customer_id,
        order_locator: facts.order_id ?? facts.order_locator!,
      }),
    );
    if (
      proof.status !== 'authorized' ||
      !proof.order_ref ||
      !proof.customer_ref ||
      !proof.proof_id ||
      !proof.expires_at ||
      proof.customer_ref.external_id !== identity.customer_id
    )
      throw new BusinessError('identity_unverified', 403);
    const authorized: AuthorizedOrder = {
      order_ref: proof.order_ref,
      customer_ref: proof.customer_ref,
      proof_id: proof.proof_id,
      proof_expires_at: proof.expires_at,
    };
    const order = unwrap(await port.getOrder(ctx, authorized));
    return { route, identity, connection, ctx, port, authorized, order };
  }
  async prepareBusinessPlan(
    tenant: string,
    workId: string,
    origin: 'autonomous' | 'operator_directed' = 'autonomous',
  ): Promise<PlanSnapshot> {
    const work = await this.db.work(tenant, workId),
      facts = this.facts(work);
    if (work.kind !== 'damage_request')
      throw new BusinessError('unsupported_semantics', 422);
    const read = await this.inspectOrder(work);
    const create = await this.route(work, 'aftersales.request.create');
    if (create.business_connection_id !== read.connection.id)
      throw new BusinessError('mapping_required', 422);
    const profileRow = (
      await this.db.pool.query(
        'SELECT profile FROM business_connection_profiles WHERE tenant_id=$1 AND connection_id=$2 AND config_version=$3',
        [tenant, read.connection.id, read.connection.config_version],
      )
    ).rows[0];
    if (!profileRow) throw new BusinessError('profile_required', 422);
    const profile = profileRow.profile as BusinessProfile;
    if(read.connection.connector_key==='shopify')validateShopifyProfile(profile);else validateBusinessProfile(profile);
    const line = read.order.lines.find(
      (l) => l.order_line_ref.external_id === facts.line_id,
    );
    if (!line || !facts.quantity || !facts.description)
      throw new BusinessError('missing_fields', 422);
    integer(facts.quantity, 1);
    if (
      line.available_quantity === null ||
      facts.quantity > line.available_quantity
    )
      throw new BusinessError('quantity_unavailable', 422);
    if (facts.request_kind !== profile.request_kind)
      throw new BusinessError('unsupported_semantics', 422);
    const eligibility = unwrap(
      await read.port.checkEligibility(read.ctx, {
        ...read.authorized,
        line_id: line.order_line_ref.external_id,
        quantity: facts.quantity,
      }),
    );
    const requests = unwrap(
      await read.port.findRequests(read.ctx, read.authorized),
    );
    if (
      requests.has_more ||
      requests.items.some(
        (r) =>
          r.line_id === facts.line_id &&
          !['rejected', 'cancelled'].includes(r.status),
      )
    )
      throw new BusinessError('existing_request_conflict');
    if (
      eligibility.status === 'ineligible' ||
      eligibility.available_quantity === null ||
      eligibility.available_quantity < facts.quantity ||
      (eligibility.status === 'unknown' && !profile.allows_unknown_eligibility)
    )
      throw new BusinessError('eligibility_unverified', 422);
    const evidence = await this.evidence(
      tenant,
      workId,
      facts.evidence_ids ?? [],
    );
    if (profile.requires_evidence && !evidence.length)
      throw new BusinessError('evidence_required', 422);
    const conv = await this.conversation(work),
      cc = await this.connection(tenant, work.connection_id);
    const current = unwrap(
      await this.ports
        .conversation(this.callContext(work, cc))
        .loadContext(this.callContext(work, cc), {
          conversation_ref: this.conversationRef(work),
          include_internal: false,
          limit: 30,
        }),
    );
    const draft: AftersalesDraft = {
      store_scope_id: read.route.store_scope_id,
      customer_id: read.identity.customer_id,
      order_id: read.order.order_ref.external_id,
      request_kind: profile.request_kind,
      items: [{ order_line_id: facts.line_id!, quantity: facts.quantity }],
      reason_code: 'product_damaged',
      description: facts.description,
      resolution_preference: facts.resolution_preference ?? 'review_only',
      evidence: evidence.map((e) => ({
        attachment_id: e.id,
        sha256: e.sha256,
      })),
      preconditions: {
        order_version: read.order.source_version,
        eligibility_observation_id: eligibility.observation_id,
      },
      source: {
        work_item_id: work.id,
        conversation_reference: JSON.stringify(this.conversationRef(work)),
      },
    };
    const validation = unwrap(await read.port.validateRequest(read.ctx, draft));
    if (
      !validation.valid ||
      validation.missing_fields.length ||
      validation.unsupported_semantics.length
    )
      throw new BusinessError('draft_invalid', 422);
    return {
      work_item_id: work.id,
      kind: 'business_action_plan',
      conversation_ref: this.conversationRef(work),
      store_scope_id: read.route.store_scope_id,
      target_connection_id: read.connection.id,
      connection_version: read.connection.config_version,
      conversation_connection_version: cc.config_version,
      identity_binding_id: read.identity.id,
      identity_expires_at: new Date(read.identity.expires_at).toISOString(),
      customer_id: read.identity.customer_id,
      generation: conv.generation,
      ownership_epoch: conv.ownership_epoch,
      external_snapshot: current.snapshot_ref,
      ownership_fingerprint: ownershipFingerprint(current),
      policy_version: profile.policy_version,
      profile,
      draft,
      facts_hash: businessFactsHash(read.order, eligibility),
      facts_observations: [
        read.order.observation_id,
        eligibility.observation_id,
      ],
      evidence_hashes: Object.fromEntries(
        evidence.map((e) => [e.id, e.sha256]),
      ),
      reply_text: null,
      notification_template:
        origin === 'autonomous'
          ? '售后申请已提交审核，申请编号：{{request_number}}。审核结果以商家后续通知为准。'
          : null,
      execution_origin: origin,
      created_at: new Date().toISOString(),
    };
  }
  conversationRef(
    work: Pick<WorkItem, 'tenant_id' | 'connection_id' | 'conversation_id'>,
  ): ExternalRef {
    return {
      tenant_id: work.tenant_id,
      connection_id: work.connection_id,
      resource_type: 'conversation',
      external_id: work.conversation_id,
    };
  }
  /**
   * 构造"回复派发"快照(指令 §4.1)。
   *
   * 该快照承载"发送这段文字"所需的会话上下文,**不是**业务方案:
   * 不落 business_plans、不参与审批、不携带业务授权。
   * 自动回复(L0)、澄清追问与客服草稿发送共用同一构造,避免三处漂移。
   */
  async replyDispatchSnapshot(
    work: WorkItem,
    reply: string,
    options: {
      execution_origin: 'autonomous' | 'operator_directed';
      policy_version: string;
    },
  ): Promise<PlanSnapshot> {
    const conv = await this.conversation(work);
    const connection = await this.connection(work.tenant_id, work.connection_id);
    const call = this.callContext(work, connection);
    const current = unwrap(
      await this.ports.conversation(call).loadContext(call, {
        conversation_ref: this.conversationRef(work),
        include_internal: false,
        limit: 30,
      }),
    );
    return {
      work_item_id: work.id,
      kind: 'reply_dispatch',
      conversation_ref: this.conversationRef(work),
      store_scope_id: work.store_scope_id ?? '',
      target_connection_id: work.connection_id,
      connection_version: connection.config_version,
      conversation_connection_version: connection.config_version,
      identity_binding_id: null,
      identity_expires_at: null,
      customer_id: work.contact_id,
      generation: conv.generation,
      ownership_epoch: conv.ownership_epoch,
      external_snapshot: current.snapshot_ref,
      ownership_fingerprint: ownershipFingerprint(current),
      policy_version: options.policy_version,
      profile: null,
      draft: null,
      facts_hash: stableHash(this.facts(work)),
      facts_observations: [],
      evidence_hashes: {},
      reply_text: reply,
      notification_template: null,
      execution_origin: options.execution_origin,
      created_at: new Date().toISOString(),
    };
  }
  /**
   * 派发回复(指令 §4)。
   *
   * L0:会话允许自动发送且未被接管/暂停时,创建对外消息命令直接发送。
   * L1:否则不发送,把工作项置为"待回复",由客服阅读辅助资料后自行编辑草稿发送。
   *
   * 回复派发**不**创建业务方案、**不**进入审批,也**不**授予业务动作权限。
   */
  async dispatchReplyInTransaction(
    tx: PoolClient,
    work: WorkItem,
    snapshot: PlanSnapshot,
    conv: ConversationRow,
  ): Promise<'dispatched' | 'awaiting_reply'> {
    if (conv.mode !== 'auto' || conv.control !== 'bot_active') {
      await tx.query(
        "UPDATE business_work_items SET state='waiting_reply',pending_action_kind='reply',next_action='edit_and_send_reply',due_at=now()+interval '24 hours',revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND state<>'closed'",
        [work.tenant_id, work.id],
      );
      return 'awaiting_reply';
    }
    const command = randomUUID();
    const payload = {
      snapshot,
      plan_hash: stableHash(snapshot),
      origin_ref: randomUUID().replaceAll('-', ''),
    };
    const inserted = await tx.query(
      `INSERT INTO business_commands(id,tenant_id,work_item_id,connection_id,operation,logical_key,input_hash,payload_ciphertext,reconcile_deadline)
       VALUES($1,$2,$3,$4,'conversation.message.create',$5,$6,$7,now()+interval '15 minutes')
       ON CONFLICT(tenant_id,connection_id,operation,logical_key) DO NOTHING RETURNING id`,
      [
        command,
        work.tenant_id,
        work.id,
        work.connection_id,
        `reply:${work.id}:${snapshot.facts_hash}`,
        stableHash(payload),
        this.db.seal(work.tenant_id, `command:${command}`, payload),
      ],
    );
    if (!inserted.rows.length) return 'dispatched';
    await tx.query(
      "UPDATE business_work_items SET state='executing',next_action='await_reply_delivery',revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND state<>'closed'",
      [work.tenant_id, work.id],
    );
    await this.db.enqueue(tx, work.tenant_id, 'command', command, `command:${command}`);
    return 'dispatched';
  }
  async evidence(tenant: string, work: string, ids: readonly string[]) {
    if (ids.length > 5 || new Set(ids).size !== ids.length)
      throw new BusinessError('evidence_invalid', 422);
    const r = await this.db.pool.query<{
      id: string;
      sha256: string;
      ciphertext: string;
      mime: string;
      size_bytes: number;
    }>(
      'SELECT * FROM business_evidence WHERE tenant_id=$1 AND work_item_id=$2 AND id=ANY($3::uuid[]) AND revoked_at IS NULL AND expires_at>now()',
      [tenant, work, ids],
    );
    if (r.rows.length !== ids.length)
      throw new BusinessError('evidence_unavailable', 422);
    for (const e of r.rows) {
      const bytes = Buffer.from(
        this.db.open<string>(tenant, `evidence:${e.id}`, e.ciphertext),
        'base64',
      );
      if (
        bytes.length !== e.size_bytes ||
        createHash('sha256').update(bytes).digest('hex') !== e.sha256
      )
        throw new BusinessError('evidence_hash_mismatch', 422);
    }
    return r.rows;
  }
  async invalidate(tx: PoolClient, work: WorkItem, reason: string) {
    await tx.query(
      "UPDATE business_plans SET state='superseded' WHERE tenant_id=$1 AND work_item_id=$2 AND state='pending'",
      [work.tenant_id, work.id],
    );
    await tx.query(
      'UPDATE business_grants SET revoked_at=now() WHERE tenant_id=$1 AND plan_id IN (SELECT id FROM business_plans WHERE work_item_id=$2)',
      [work.tenant_id, work.id],
    );
    await tx.query(
      "UPDATE business_commands SET state='blocked',reason_code=$3,lease_token=NULL,lease_until=NULL WHERE tenant_id=$1 AND work_item_id=$2 AND state IN ('queued','prechecking')",
      [work.tenant_id, work.id, reason],
    );
    await tx.query(
      "UPDATE business_line_claims SET active=false WHERE tenant_id=$1 AND command_id IN (SELECT id FROM business_commands WHERE work_item_id=$2 AND state IN ('blocked','cancelled_before_send'))",
      [work.tenant_id, work.id],
    );
  }
  async controlInTransaction(
    tx: PoolClient,
    conv: ConversationRow,
    control: ConversationRow['control'],
    reason: string,
  ) {
    await tx.query(
      'UPDATE business_conversations SET control=$4,ownership_epoch=ownership_epoch+1,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND connection_id=$2 AND conversation_id=$3',
      [conv.tenant_id, conv.connection_id, conv.conversation_id, control],
    );
    const works = (
      await tx.query<WorkItem>(
        "SELECT * FROM business_work_items WHERE tenant_id=$1 AND connection_id=$2 AND conversation_id=$3 AND state<>'closed' FOR UPDATE",
        [conv.tenant_id, conv.connection_id, conv.conversation_id],
      )
    ).rows;
    for (const work of works) {
      await this.invalidate(tx, work, reason);
      await this.attention(tx, work, reason, 'review_current_context');
    }
  }
  async attention(
    tx: PoolClient,
    work: WorkItem,
    reason: string,
    next: string,
  ) {
    await tx.query(
      "UPDATE business_work_items SET state='needs_attention',reason_code=$3,next_action=$4,due_at=now()+interval '24 hours',revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND state<>'closed'",
      [work.tenant_id, work.id, reason, next],
    );
  }
  async closeInTransaction(
    tx: PoolClient,
    work: WorkItem,
    resolution: string,
    actor: string,
    evidence: string | null,
  ) {
    const commands = (
      await tx.query<CommandRow>(
        'SELECT * FROM business_commands WHERE tenant_id=$1 AND work_item_id=$2 FOR UPDATE',
        [work.tenant_id, work.id],
      )
    ).rows;
    if (
      commands.some((c) =>
        unresolvedStates.includes(c.state as (typeof unresolvedStates)[number]),
      )
    ) {
      await this.attention(
        tx,
        work,
        'external_outcome_unresolved',
        'reconcile',
      );
      return;
    }
    if (resolution === 'user_withdrew' && commands.some((c) => c.sent_at)) {
      await this.attention(
        tx,
        work,
        'withdrawal_after_submission',
        'merchant_followup',
      );
      return;
    }
    if (resolution === 'manual_handoff' && (!work.owner_user || !evidence))
      throw new BusinessError('handoff_not_acknowledged');
    if (
      resolution === 'answered' &&
      !commands.some(
        (c) =>
          c.operation === 'conversation.message.create' &&
          c.state === 'succeeded',
      )
    )
      throw new BusinessError('reply_not_confirmed');
    if (
      resolution === 'shadow_recorded' &&
      (await this.conversation(work, tx)).mode !== 'shadow'
    )
      throw new BusinessError('invalid_resolution');
    await this.invalidate(tx, work, 'work_closed');
    await tx.query(
      "UPDATE business_commands SET state='cancelled_before_send' WHERE tenant_id=$1 AND work_item_id=$2 AND state='blocked' AND sent_at IS NULL",
      [work.tenant_id, work.id],
    );
    await tx.query(
      "UPDATE business_work_items SET state='closed',resolution_code=$3,closed_at=now(),closed_by=$4,revision=revision+1,next_action='none',updated_at=now() WHERE tenant_id=$1 AND id=$2",
      [work.tenant_id, work.id, resolution, actor],
    );
  }
}

export function trackingVersion(row: { state: string; source_revision: string | null; source_status: string; owner_queue: string; due_at: Date }): string {
  return stableHash({ state: row.state, source_revision: row.source_revision, source_status: row.source_status,
    owner_queue: row.owner_queue, due_at: row.due_at.toISOString() });
}
export function unwrap<T>(
  result: { ok: true; data: T } | { ok: false; error: { code: string } },
): T {
  if (!result.ok) throw new BusinessError(result.error.code, 422);
  return result.data;
}
/**
 * 发送或审批前校验当前负责人(指令 §11.4)。
 *
 * 同一待办有明确负责人。负责人之外的人操作时必须停止并提示刷新,
 * 不能重复发送、重复批准或覆盖别人的草稿。持有改派权限的人(主管)可在其
 * 团队范围内处理他人待办 —— 越权升级正是"客服转交、主管接手"的场景。
 * 未分配的待办由队列承载,任何持相应权限的人都可以处理。
 */
export function requireWorkOwnership(
  work: WorkItem,
  ctx: OperatorContext,
): void {
  if (!work.owner_user || work.owner_user === ctx.actor_id) return;
  if (ctx.roles.includes('work_items.reassign')) return;
  throw new BusinessError('not_work_owner', 409);
}

export function businessFactsHash(
  order: OrderSnapshot,
  eligibility: EligibilitySnapshot,
): string {
  return stableHash({
    order: order.order_ref,
    customer: order.customer_ref,
    order_status: order.order_status,
    payment_status: order.payment_status,
    fulfillment_status: order.fulfillment_status,
    lines: order.lines,
    eligibility: {
      status: eligibility.status,
      quantity: eligibility.available_quantity,
      reasons: eligibility.reason_codes,
      missing: eligibility.missing_fields,
      rule: eligibility.rule_version,
    },
  });
}
export function validateFacts(value: unknown): WorkFacts {
  const r = object(value, [
    'order_locator',
    'order_id',
    'line_id',
    'quantity',
    'description',
    'request_id',
    'resolution_preference',
    'request_kind',
    'evidence_ids',
    'missing_fields',
  ]);
  for (const key of [
    'order_locator',
    'order_id',
    'line_id',
    'description',
    'request_id',
  ])
    if (r[key] !== undefined) text(r[key], key === 'description' ? 2000 : 512);
  if (r.quantity !== undefined) integer(r.quantity, 1);
  if (r.resolution_preference !== undefined)
    choice(r.resolution_preference, ['review_only', 'refund', 'replacement']);
  if (r.request_kind !== undefined)
    choice(r.request_kind, ['damage_review', 'return_request']);
  if (r.evidence_ids !== undefined) stringArray(r.evidence_ids, 5);
  if (r.missing_fields !== undefined) stringArray(r.missing_fields, 20);
  return r as WorkFacts;
}
export function validateProposal(value: TaskProposal): void {
  const r = object(value, [
    'kind',
    'issue_key',
    'facts',
    'work_item_id',
    'intent',
  ]);
  choice(r.kind, [
    'policy_answer',
    'order_lookup',
    'logistics_lookup',
    'damage_request',
    'aftersales_followup',
    'unknown',
    'unsupported',
  ]);
  text(r.issue_key);
  choice(r.intent, ['new', 'supplement', 'thanks', 'withdraw']);
  validateFacts(r.facts);
  if (r.work_item_id !== undefined) text(r.work_item_id);
}

export function isNonMaterialThanks(
  event: Pick<SupportEvent, 'text' | 'attachments'>,
): boolean {
  return (
    event.attachments.length === 0 &&
    /^(谢谢|谢谢你|谢谢您|感谢|好的谢谢|thanks|thank you)[!！。.,，\s]*$/iu.test(
      event.text.trim(),
    )
  );
}

export function ownershipFingerprint(context: PlatformConversationContext) {
  return stableHash({
    status: context.status,
    assignee: context.assignee_ref,
    team: context.team_ref,
    contact: context.contact_ref,
    inbox: context.inbox_ref,
    can_reply: context.can_reply,
  });
}
