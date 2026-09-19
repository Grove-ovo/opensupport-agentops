import { createHash, randomUUID } from 'node:crypto';
import type { Pool,PoolClient } from 'pg';
import type {
  CanonicalMessage,
  ConnectorCallContext,
  ConversationCommand,
  ConversationExecutionCoordinator,
  DeliveryLookup,
  ExternalRef,
  SendMessageCommand,
  SubmissionReceipt,
} from '@opensupport/shared';
import { connectorError } from '@opensupport/shared';
import type {
  AftersalesSnapshot,
  BusinessSubmission,
  CommandRow,
  PlanSnapshot,
  WorkItem,
} from './types.js';
import { WorkflowService, unwrap, ownershipFingerprint } from './service.js';
import { BusinessError, stableHash } from './validation.js';

export interface CommandPayload {
  snapshot: PlanSnapshot;
  plan_hash: string;
  origin_ref: string;
  question_id?: string;
  notification_kind?: 'internal' | 'public';
  /**
   * 客服草稿发送的标识(指令 §4.1)。存在时表示该命令发送的是客服草稿文字,
   * 完成后只推进回复状态,不推进业务执行状态。
   */
  reply_draft_id?: string;
}
export class WorkflowExecutor implements ConversationExecutionCoordinator {
  constructor(readonly flow: WorkflowService) {}
  async get(
    tenant: string,
    id: string,
    tx:Pool|PoolClient = this.flow.db.pool,
  ): Promise<CommandRow> {
    const r = await tx.query<CommandRow>(
      'SELECT * FROM business_commands WHERE tenant_id=$1 AND id=$2',
      [tenant, id],
    );
    if (!r.rows[0]) throw new BusinessError('command_not_found', 404);
    return r.rows[0];
  }
  payload(c: CommandRow): CommandPayload {
    return this.flow.db.open(
      c.tenant_id,
      `command:${c.id}`,
      c.payload_ciphertext,
    );
  }
  async run(tenant: string, id: string): Promise<void> {
    let command = await this.claim(tenant, id);
    if (!command) return;
    const payload = this.payload(command),
      snapshot = payload.snapshot,
      work = await this.flow.db.work(tenant, command.work_item_id);
    try {
      if (snapshot.readonly_context) {
        const read = await this.flow.inspectOrder(work);
        const expected = snapshot.readonly_context;
        if (read.connection.id !== expected.connection_id ||
            read.connection.config_version !== expected.config_version ||
            read.identity.id !== expected.identity_binding_id ||
            read.order.order_ref.external_id !== expected.order_id ||
            read.identity.customer_id !== expected.customer_id)
          throw new BusinessError('identity_changed');
      }
      if (command.operation === 'aftersales.request.create') {
        const fresh = await this.flow.prepareBusinessPlan(
          tenant,
          work.id,
          snapshot.execution_origin,
        );
        if (
          fresh.ownership_fingerprint !== snapshot.ownership_fingerprint ||
          fresh.facts_hash !== snapshot.facts_hash ||
          fresh.identity_binding_id !== snapshot.identity_binding_id ||
          fresh.target_connection_id !== snapshot.target_connection_id ||
          fresh.connection_version !== snapshot.connection_version ||
          stableHash(fresh.evidence_hashes) !==
            stableHash(snapshot.evidence_hashes) ||
          !sameDraft(fresh, snapshot)
        )
          throw new BusinessError('precondition_failed');
        const c = await this.flow.connection(tenant, command.connection_id),
          ctx = this.flow.callContext(work, c, `grant:${command.grant_id}`);
        const attempt = await this.beginSend(command, payload);
        if (!attempt) return;
        const submission: BusinessSubmission = {
          ...snapshot.draft!,
          schema_version: '1.0',
          command_id: command.id,
          external_request_key: command.logical_key,
        };
        const result = await this.flow.ports
          .business({ ...ctx, request_id: attempt })
          .createRequest({ ...ctx, request_id: attempt }, submission);
        await this.record(command, result, attempt);
      } else if (
        command.operation === 'conversation.message.create' ||
        command.operation === 'conversation.note.create'
      ) {
        const c = await this.flow.connection(tenant, command.connection_id),
          ctx = this.flow.callContext(
            work,
            c,
            `grant:${command.grant_id ?? command.instruction_id}`,
          );
        const current = unwrap(
          await this.flow.ports
            .conversation(ctx)
            .loadContext(ctx, {
              conversation_ref: snapshot.conversation_ref,
              include_internal: false,
              limit: 30,
            }),
        );
        if (ownershipFingerprint(current) !== snapshot.ownership_fingerprint)
          throw new BusinessError('external_ownership_changed');
        // Text remains immutable; only the current transport precondition is refreshed
        // after the core proves generation/ownership and conditional authorization.
        const conv = await this.flow.conversation(work);
        const message: SendMessageCommand = {
          command_id: command.id,
          idempotency_key: command.logical_key,
          conversation_ref: snapshot.conversation_ref,
          work_item_ids: [work.id],
          expected_generation: Number(conv.generation),
          expected_ownership_epoch: Number(conv.ownership_epoch),
          expected_snapshot: current.snapshot_ref,
          authorization_ref:
            command.grant_id ??
            command.instruction_id ??
            'service:confirmed-result',
          execution_origin: snapshot.execution_origin,
          instruction_id:
            snapshot.execution_origin === 'operator_directed'
              ? (command.instruction_id ?? command.grant_id)
              : null,
          deadline_at: ctx.deadline_at,
          visibility:
            command.operation === 'conversation.note.create'
              ? 'internal'
              : 'public',
          content: snapshot.reply_text ?? '',
          content_hash: createHash('sha256')
            .update(snapshot.reply_text ?? '')
            .digest('hex'),
          origin_ref: payload.origin_ref,
        };
        const receipt = await this.flow.ports
          .conversation(ctx)
          .sendMessage(ctx, message);
        const after = await this.get(tenant, id);
        if (after.state === 'prechecking')
          throw new BusinessError(
            receipt.error?.code ?? 'delivery_not_attempted',
          );
      } else throw new BusinessError('operation_unsupported', 422);
    } catch (e) {
      const code =
        e instanceof BusinessError ? e.code : 'dependency_unavailable';
      await this.flow.db.transaction(tenant, async (tx) => {
        const current = (
          await tx.query<CommandRow>(
            'SELECT * FROM business_commands WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
            [tenant, id],
          )
        ).rows[0]!;
        if (current.state === 'sending') {
          await tx.query(
            "UPDATE business_commands SET state='outcome_unknown',reason_code=$3 WHERE tenant_id=$1 AND id=$2",
            [tenant, id, code],
          );
          await this.scheduleReconcile(tx, current);
        } else if (
          current.state === 'prechecking' &&
          current.lease_token === command!.lease_token
        ) {
          await tx.query(
            "UPDATE business_commands SET state='blocked',reason_code=$3,lease_token=NULL,lease_until=NULL WHERE tenant_id=$1 AND id=$2",
            [tenant, id, code],
          );
          await tx.query(
            'UPDATE business_line_claims SET active=false WHERE command_id=$1',
            [id],
          );
        }
        await this.flow.attention(tx, work, code, 'review_or_reconcile');
      });
    }
  }
  private async claim(tenant: string, id: string): Promise<CommandRow | null> {
    return this.flow.db.transaction(tenant, async (tx) => {
      const row = (
        await tx.query<CommandRow & { lease_until: Date | null }>(
          'SELECT * FROM business_commands WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
          [tenant, id],
        )
      ).rows[0];
      if (!row) return null;
      if (
        [
          'sending',
          'outcome_unknown',
          'awaiting_external',
          'confirming',
        ].includes(row.state)
      ) {
        if (
          row.state === 'sending' &&
          row.lease_until &&
          row.lease_until.getTime() > Date.now()
        )
          return null;
        if (row.state === 'sending')
          await tx.query(
            "UPDATE business_commands SET state='outcome_unknown',reason_code='sending_lease_expired' WHERE id=$1",
            [id],
          );
        await this.scheduleReconcile(tx, row);
        return null;
      }
      if (
        row.state !== 'queued' &&
        (row.state !== 'prechecking' ||
          (row.lease_until && row.lease_until.getTime() > Date.now()))
      )
        return null;
      return (
        await tx.query<CommandRow>(
          "UPDATE business_commands SET state='prechecking',lease_token=$3,lease_until=now()+interval '60 seconds',fence=fence+1 WHERE tenant_id=$1 AND id=$2 RETURNING *",
          [tenant, id, randomUUID()],
        )
      ).rows[0]!;
    });
  }
  async beginSend(
    command: CommandRow,
    payload: CommandPayload,
  ): Promise<string | null> {
    return this.flow.db.transaction(command.tenant_id, async (tx) => {
      const c = (
        await tx.query<CommandRow & { lease_until: Date }>(
          'SELECT * FROM business_commands WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
          [command.tenant_id, command.id],
        )
      ).rows[0]!;
      if (
        c.state !== 'prechecking' ||
        c.lease_token !== command.lease_token ||
        c.lease_until.getTime() <= Date.now()
      )
        return null;
      if (c.input_hash !== stableHash(payload))
        throw new BusinessError('command_payload_conflict');
      await this.authorize(tx, c, payload);
      const attempt = randomUUID();
      await tx.query(
        "UPDATE business_commands SET state='sending',sent_at=COALESCE(sent_at,now()),attempt_count=attempt_count+1,lease_until=now()+interval '60 seconds',updated_at=now() WHERE id=$1",
        [c.id],
      );
      await tx.query(
        'INSERT INTO business_attempts(id,tenant_id,command_id,fence,kind) VALUES($1,$2,$3,$4,$5)',
        [
          attempt,
          c.tenant_id,
          c.id,
          c.fence,
          c.operation === 'aftersales.request.create'
            ? 'submit'
            : 'notification',
        ],
      );
      await this.flow.db.audit(tx, c.tenant_id, 'command.sending', c.id, {
        attempt_id: attempt,
        operation: c.operation,
        input_hash: c.input_hash,
      });
      return attempt;
    });
  }
  async authorize(tx: PoolClient, c: CommandRow, payload: CommandPayload) {
    const snapshot = payload.snapshot,
      work = await this.flow.db.work(c.tenant_id, c.work_item_id, tx),
      conv = await this.flow.conversation(work, tx),
      connection = await this.flow.connection(c.tenant_id, c.connection_id, tx);
    if (work.state === 'closed' && payload.notification_kind !== 'internal')
      throw new BusinessError('work_closed');
    const sourceConnection = await this.flow.connection(
      c.tenant_id,
      work.connection_id,
      tx,
    );
    if (
      sourceConnection.status !== 'active' ||
      sourceConnection.config_version !==
        snapshot.conversation_connection_version
    )
      throw new BusinessError('conversation_connection_changed');
    if (
      connection.status !== 'active' ||
      !connection.write_enabled ||
      connection.config_version !== snapshot.connection_version
    )
      throw new BusinessError('connection_changed');
    if (
      !connection.capabilities.some(
        (p) => p.operation === c.operation && p.enabled,
      )
    )
      throw new BusinessError('capability_unsupported');
    if (conv.mode === 'shadow' || conv.control === 'paused')
      throw new BusinessError('mode_or_control_blocked');
    if (
      conv.control === 'human_owned' &&
      snapshot.execution_origin !== 'operator_directed' &&
      c.operation !== 'conversation.note.create'
    )
      throw new BusinessError('human_controlled');
    if (conv.ownership_epoch !== snapshot.ownership_epoch)
      throw new BusinessError('ownership_changed');
    if (conv.generation !== snapshot.generation) {
      const changed = await tx.query(
        "SELECT id FROM business_events WHERE tenant_id=$1 AND connection_id=$2 AND conversation_id=$3 AND generation>$4 AND (state<>'processed' OR reason_code IS DISTINCT FROM 'non_material_thanks') LIMIT 1",
        [
          c.tenant_id,
          work.connection_id,
          work.conversation_id,
          snapshot.generation,
        ],
      );
      if (changed.rows.length || c.operation !== 'aftersales.request.create')
        throw new BusinessError('generation_changed');
      await this.flow.db.audit(
        tx,
        c.tenant_id,
        'command.context_revalidated',
        c.id,
        {
          approved_generation: snapshot.generation,
          execution_generation: conv.generation,
        },
      );
    }
    if (c.grant_id) {
      const grant = (
        await tx.query(
          `SELECT g.*,a.active,a.revision AS current_authority_revision,a.roles,a.expires_at AS authority_expires FROM business_grants g JOIN business_authorities a ON a.tenant_id=g.tenant_id AND a.actor_id=g.actor_id WHERE g.tenant_id=$1 AND g.id=$2 FOR UPDATE`,
          [c.tenant_id, c.grant_id],
        )
      ).rows[0];
      if (
        !grant ||
        grant.revoked_at ||
        new Date(grant.expires_at).getTime() <= Date.now() ||
        !grant.active ||
        grant.authority_revision !== grant.current_authority_revision ||
        new Date(grant.authority_expires).getTime() <= Date.now() ||
        (!grant.roles.includes('admin') && !grant.roles.includes(grant.role)) ||
        grant.snapshot_hash !== payload.plan_hash
      )
        throw new BusinessError('authorization_expired_or_revoked', 403);
    } else if (c.instruction_id) {
      const instruction = (
        await tx.query(
          `SELECT i.*,a.active,a.revision AS current_authority_revision,a.expires_at AS authority_expires FROM business_instructions i JOIN business_authorities a ON a.tenant_id=i.tenant_id AND a.actor_id=i.actor_id WHERE i.tenant_id=$1 AND i.id=$2 FOR UPDATE`,
          [c.tenant_id, c.instruction_id],
        )
      ).rows[0];
      if (
        !instruction ||
        !['running', 'queued', 'waiting_customer'].includes(
          instruction.state,
        ) ||
        !instruction.active ||
        instruction.authority_revision !==
          instruction.current_authority_revision ||
        new Date(instruction.expires_at).getTime() <= Date.now() ||
        new Date(instruction.authority_expires).getTime() <= Date.now()
      )
        throw new BusinessError('instruction_expired_or_revoked');
    } else {
      const parent = (
        await tx.query(
          'SELECT state FROM business_commands WHERE tenant_id=$1 AND id=(SELECT parent_command_id FROM business_commands WHERE id=$2)',
          [c.tenant_id, c.id],
        )
      ).rows[0];
      if (
        c.operation !== 'conversation.note.create' ||
        parent?.state !== 'succeeded'
      )
        throw new BusinessError('authorization_required', 403);
    }
    if (snapshot.identity_binding_id) {
      const identity = await this.flow.identity(
        work,
        snapshot.target_connection_id,
        tx,
      );
      if (identity.id !== snapshot.identity_binding_id)
        throw new BusinessError('identity_changed');
    }
    if (snapshot.readonly_context) {
      const expected = snapshot.readonly_context;
      const route = await this.flow.route(work, 'order.read', tx);
      const business = await this.flow.connection(c.tenant_id, expected.connection_id, tx);
      const identity = await this.flow.identity(work, expected.connection_id, tx);
      if (route.business_connection_id !== expected.connection_id || business.status !== 'active' ||
          business.config_version !== expected.config_version || identity.id !== expected.identity_binding_id ||
          identity.customer_id !== expected.customer_id)
        throw new BusinessError('identity_changed');
    }
    if (snapshot.policy_context) {
      const policy = await tx.query(
        "SELECT id FROM policy_versions WHERE tenant_id=$1 AND id=$2 AND status='published' AND jsonb_typeof(metadata->'store_scope_ids')='array' AND metadata->'store_scope_ids' @> $3::jsonb FOR SHARE",
        [c.tenant_id, snapshot.policy_context.policy_version, JSON.stringify([snapshot.store_scope_id])],
      );
      if (policy.rows.length !== 1) throw new BusinessError('policy_changed');
    }
    if (c.operation.startsWith('conversation.')) {
      const busy = (
        await tx.query(
          `SELECT c.id FROM business_commands c JOIN business_work_items w ON w.tenant_id=c.tenant_id AND w.id=c.work_item_id WHERE c.tenant_id=$1 AND w.connection_id=$2 AND w.conversation_id=$3 AND c.operation LIKE 'conversation.%' AND c.state IN ('sending','outcome_unknown') AND c.id<>$4 LIMIT 1`,
          [c.tenant_id, work.connection_id, work.conversation_id, c.id],
        )
      ).rows;
      if (busy.length)
        throw new BusinessError('conversation_delivery_unresolved');
    }
  }
  async record(
    command: CommandRow,
    receipt: SubmissionReceipt,
    attempt: string,
  ) {
    await this.flow.db.transaction(command.tenant_id, async (tx) => {
      const current = (
        await tx.query<CommandRow>(
          'SELECT * FROM business_commands WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
          [command.tenant_id, command.id],
        )
      ).rows[0]!;
      if (
        receipt.command_id !== command.id ||
        receipt.connection_id !== command.connection_id ||
        receipt.external_request_key !== command.logical_key
      )
        throw new BusinessError('receipt_scope_mismatch');
      await tx.query(
        'UPDATE business_attempts SET receipt=$2,completed_at=now() WHERE id=$1 AND command_id=$3',
        [attempt, JSON.stringify(receipt), command.id],
      );
      if (
        ['succeeded', 'failed', 'cancelled_before_send'].includes(current.state)
      )
        return;
      const message = command.operation.startsWith('conversation.');
      const state =
        receipt.status === 'applied'
          ? message
            ? 'succeeded'
            : 'confirming'
          : receipt.status === 'accepted'
            ? 'awaiting_external'
            : receipt.status === 'rejected'
              ? 'failed'
              : 'outcome_unknown';
      await tx.query(
        "UPDATE business_commands SET state=$3,receipt=$4,reason_code=$5,confirmed_at=CASE WHEN $3='succeeded' THEN now() ELSE confirmed_at END,lease_until=NULL,updated_at=now() WHERE tenant_id=$1 AND id=$2",
        [
          command.tenant_id,
          command.id,
          state,
          JSON.stringify(receipt),
          receipt.error?.code ?? null,
        ],
      );
      const work = await this.flow.db.work(
        command.tenant_id,
        command.work_item_id,
        tx,
      );
      if (state === 'succeeded') {
        await this.messageCompleted(tx, current, work, receipt);
      } else if (state === 'failed') {
        await tx.query(
          'UPDATE business_line_claims SET active=false WHERE command_id=$1',
          [command.id],
        );
        await this.flow.attention(
          tx,
          work,
          receipt.error?.code ?? 'provider_rejected',
          'review_failure',
        );
      } else {
        await tx.query(
          "UPDATE business_work_items SET state=$3,reason_code=$4,next_action='reconcile',revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND state<>'closed'",
          [
            command.tenant_id,
            work.id,
            state === 'outcome_unknown'
              ? 'needs_attention'
              : 'waiting_external',
            state === 'outcome_unknown' ? 'outcome_unknown' : null,
          ],
        );
        await this.scheduleReconcile(tx, current);
      }
      await this.flow.db.audit(
        tx,
        command.tenant_id,
        'command.receipt',
        command.id,
        { state, attempt_id: attempt, resource_ref: receipt.resource_ref },
      );
    });
  }
  async reconcile(tenant: string, id: string): Promise<void> {
    const command = await this.get(tenant, id);
    if (
      ![
        'sending',
        'awaiting_external',
        'confirming',
        'outcome_unknown',
      ].includes(command.state)
    )
      return;
    const work = await this.flow.db.work(tenant, command.work_item_id),
      payload = this.payload(command),
      snapshot = payload.snapshot;
    try {
      const c = await this.flow.connection(tenant, command.connection_id),
        ctx = this.flow.callContext(work, c, `reconcile:${id}`);
      if (command.operation.startsWith('conversation.')) {
        const delivery = unwrap(
          await this.flow.ports
            .conversation(ctx)
            .lookupDelivery(ctx, {
              command_id: id,
              conversation_ref: snapshot.conversation_ref,
              provider_message_ref: command.receipt?.resource_ref ?? null,
              origin_ref: payload.origin_ref,
              from: command.sent_at
                ? new Date(command.sent_at).toISOString()
                : snapshot.created_at,
              to: new Date().toISOString(),
            }),
        );
        if (delivery.submission === 'created' && delivery.message_ref) {
          const receipt: SubmissionReceipt = {
            command_id: id,
            attempt_id: randomUUID(),
            connection_id: command.connection_id,
            status: 'applied',
            resource_ref: delivery.message_ref,
            operation_ref: null,
            external_request_key: command.logical_key,
            observed_at: delivery.observed_at,
            provider_request_id: null,
            error: null,
          };
          await this.record(command, receipt, receipt.attempt_id);
          return;
        }
        throw new BusinessError('delivery_unresolved');
      }
      const port = this.flow.ports.business(ctx);
      let resource = command.receipt?.resource_ref ?? null;
      if (!resource) {
        const observation = unwrap(
          await port.lookupSubmission(ctx, {
            external_request_key: command.logical_key,
            operation_ref: command.receipt?.operation_ref ?? null,
          }),
        );
        if (
          observation.status === 'confirmed_not_applied' &&
          observation.evidence_ref
        ) {
          await this.failConfirmed(command, observation.evidence_ref);
          return;
        }
        if (observation.status !== 'found_unique' || !observation.resource_ref)
          throw new BusinessError('outcome_unknown');
        resource = observation.resource_ref;
      }
      const request = unwrap(
        await port.getRequest(ctx, {
          request_ref: resource,
          customer_ref: {
            tenant_id: tenant,
            connection_id: command.connection_id,
            resource_type: 'customer',
            external_id: snapshot.customer_id!,
          },
        }),
      );
      this.matchRequest(command, snapshot, request);
      await this.flow.db.transaction(tenant, async (tx) => {
        const locked = (
          await tx.query<CommandRow>(
            'SELECT * FROM business_commands WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
            [tenant, id],
          )
        ).rows[0]!;
        if (locked.state === 'succeeded') return;
        const receipt = {
          ...(locked.receipt ?? {}),
          command_id: id,
          connection_id: command.connection_id,
          external_request_key: command.logical_key,
          status: 'applied',
          resource_ref: request.request_ref,
          observed_at: request.fetched_at,
        };
        await tx.query(
          "UPDATE business_commands SET state='succeeded',receipt=$3,confirmed_at=now(),reason_code=NULL,source_revision=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2",
          [tenant, id, JSON.stringify(receipt), request.source_version],
        );
        await tx.query(
          'UPDATE business_line_claims SET active=false WHERE command_id=$1',
          [id],
        );
        await tx.query(
          `INSERT INTO business_tracking(tenant_id,command_id,resource_ref,source_revision,source_status,owner_queue,due_at,next_poll_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '7 days',now()+interval '5 minutes') ON CONFLICT(command_id) DO NOTHING`,
          [
            tenant,
            id,
            JSON.stringify(request.request_ref),
            request.source_version,
            request.source_status,
            work.owner_queue,
          ],
        );
        await tx.query(
          "UPDATE business_work_items SET state='executing',result_refs=result_refs || $3::jsonb,revision=revision+1,next_action='notify_customer',updated_at=now() WHERE tenant_id=$1 AND id=$2 AND state<>'closed'",
          [tenant, work.id, JSON.stringify([request.request_ref])],
        );
        await this.flow.db.enqueue(
          tx,
          tenant,
          'notification',
          id,
          `notification:${id}`,
        );
        await this.flow.db.audit(tx, tenant, 'business.confirmed', id, {
          request_ref: request.request_ref,
          observation_id: request.observation_id,
          source_status: request.source_status,
        });
      });
    } catch (e) {
      await this.flow.db.transaction(tenant, async (tx) => {
        const current = (
          await tx.query<CommandRow>(
            'SELECT * FROM business_commands WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
            [tenant, id],
          )
        ).rows[0]!;
        if (current.state === 'succeeded') return;
        const expired =
          !current.reconcile_deadline ||
          new Date(current.reconcile_deadline).getTime() <= Date.now();
        await tx.query(
          "UPDATE business_commands SET state='outcome_unknown',reason_code=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2",
          [
            tenant,
            id,
            e instanceof BusinessError ? e.code : 'reconciliation_unavailable',
          ],
        );
        await this.flow.attention(
          tx,
          work,
          expired ? 'reconciliation_due' : 'outcome_unknown',
          'reconcile',
        );
        if (!expired) await this.scheduleReconcile(tx, current, 15000);
      });
    }
  }
  matchRequest(command: CommandRow, plan: PlanSnapshot, r: AftersalesSnapshot) {
    if (
      !plan.draft ||
      r.request_ref.tenant_id !== command.tenant_id ||
      r.request_ref.connection_id !== command.connection_id ||
      r.order_ref.external_id !== plan.draft.order_id ||
      r.customer_ref.external_id !== plan.draft.customer_id ||
      r.line_id !== plan.draft.items[0].order_line_id ||
      r.quantity !== plan.draft.items[0].quantity ||
      r.request_kind !== plan.draft.request_kind ||
      r.external_request_key !== command.logical_key
    )
      throw new BusinessError('request_confirmation_mismatch');
  }
  private async failConfirmed(command: CommandRow, evidence: string) {
    await this.flow.db.transaction(command.tenant_id, async (tx) => {
      await tx.query(
        "UPDATE business_commands SET state='failed',reason_code='confirmed_not_applied',updated_at=now() WHERE tenant_id=$1 AND id=$2 AND state<>'succeeded'",
        [command.tenant_id, command.id],
      );
      await tx.query(
        'UPDATE business_line_claims SET active=false WHERE command_id=$1',
        [command.id],
      );
      await this.flow.attention(
        tx,
        await this.flow.db.work(command.tenant_id, command.work_item_id, tx),
        'confirmed_not_applied',
        'revise_plan',
      );
      await this.flow.db.audit(
        tx,
        command.tenant_id,
        'command.not_applied',
        command.id,
        { evidence_ref: evidence },
      );
    });
  }
  async scheduleReconcile(tx: PoolClient, c: CommandRow, delay = 0) {
    await this.flow.db.enqueue(
      tx,
      c.tenant_id,
      'reconcile',
      c.id,
      `reconcile:${c.id}:${randomUUID()}`,
      delay,
    );
  }
  async notify(tenant: string, id: string) {
    const command = await this.get(tenant, id);
    if (
      command.state !== 'succeeded' ||
      command.operation !== 'aftersales.request.create' ||
      !command.receipt?.resource_ref
    )
      return;
    const work = await this.flow.db.work(tenant, command.work_item_id),
      plan = this.payload(command).snapshot,
      c = await this.flow.connection(tenant, command.connection_id),
      ctx = this.flow.callContext(work, c, `reconcile:${id}`);
    const request = unwrap(
      await this.flow.ports
        .business(ctx)
        .getRequest(ctx, {
          request_ref: command.receipt.resource_ref,
          customer_ref: {
            tenant_id: tenant,
            connection_id: c.id,
            resource_type: 'customer',
            external_id: plan.customer_id!,
          },
        }),
    );
    this.matchRequest(command, plan, request);
    await this.enqueueNotifications(command, request);
  }
  private async enqueueNotifications(
    command: CommandRow,
    request: AftersalesSnapshot,
  ) {
    const payload = this.payload(command),
      plan = payload.snapshot,
      work = await this.flow.db.work(command.tenant_id, command.work_item_id),
      conv = await this.flow.conversation(work),
      cc = await this.flow.connection(command.tenant_id, work.connection_id);
    const current = unwrap(
      await this.flow.ports
        .conversation(this.flow.callContext(work, cc))
        .loadContext(this.flow.callContext(work, cc), {
          conversation_ref: plan.conversation_ref,
          include_internal: false,
          limit: 30,
        }),
    );
    await this.flow.db.transaction(command.tenant_id, async (tx) => {
      for (const kind of ['internal', 'public'] as const) {
        const content =
          kind === 'internal'
            ? `售后申请已查回确认：${request.customer_visible_number ?? request.request_ref.external_id}。外部状态：${request.source_status}。处理记录：${work.id}`
            : request.customer_visible_number
              ? plan.notification_template?.replaceAll('{{request_number}}', request.customer_visible_number)
              : null;
        if (!content) continue;
        const suppressed =
          kind === 'public' &&
          (conv.control !== 'bot_active' ||
            plan.execution_origin === 'operator_directed' ||
            current.status === 'resolved' ||
            !current.can_reply ||
            conv.ownership_epoch !== plan.ownership_epoch ||
            conv.generation !== plan.generation);
        const id = randomUUID(),
          logical = `${command.id}:notification:${kind}`;
        const snapshot: PlanSnapshot = {
          ...plan,
          target_connection_id: work.connection_id,
          connection_version: cc.config_version,
          conversation_connection_version: cc.config_version,
          generation: conv.generation,
          ownership_epoch: conv.ownership_epoch,
          external_snapshot: current.snapshot_ref,
          ownership_fingerprint: ownershipFingerprint(current),
          identity_binding_id: null,
          identity_expires_at: null,
          reply_text: content,
          execution_origin:
            kind === 'internal' ? 'autonomous' : plan.execution_origin,
        };
        const body: CommandPayload = {
          snapshot,
          plan_hash: payload.plan_hash,
          origin_ref: randomUUID().replaceAll('-', ''),
          notification_kind: kind,
        };
        const inserted = await tx.query(
          `INSERT INTO business_commands(id,tenant_id,work_item_id,connection_id,operation,plan_id,grant_id,parent_command_id,logical_key,input_hash,payload_ciphertext,state,reason_code,reconcile_deadline)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now()+interval '15 minutes') ON CONFLICT(tenant_id,connection_id,operation,logical_key) DO NOTHING RETURNING id`,
          [
            id,
            command.tenant_id,
            work.id,
            work.connection_id,
            kind === 'internal'
              ? 'conversation.note.create'
              : 'conversation.message.create',
            command.plan_id,
            kind === 'public' ? command.grant_id : null,
            command.id,
            logical,
            stableHash(body),
            this.flow.db.seal(command.tenant_id, `command:${id}`, body),
            suppressed ? 'suppressed' : 'queued',
            suppressed ? 'human_notification_required' : null,
          ],
        );
        if (inserted.rows.length && !suppressed)
          await this.flow.db.enqueue(
            tx,
            command.tenant_id,
            'command',
            id,
            `command:${id}`,
          );
        if (suppressed || !plan.notification_template)
          await this.flow.attention(
            tx,
            work,
            'human_notification_required',
            'notify_or_handoff',
          );
      }
      if (!plan.notification_template || !request.customer_visible_number)
        await this.flow.attention(
          tx,
          work,
          'human_notification_required',
          'notify_or_handoff',
        );
    });
  }
  private async messageCompleted(
    tx: PoolClient,
    c: CommandRow,
    work: WorkItem,
    receipt: SubmissionReceipt,
  ) {
    // 客服草稿发送(指令 §4.1、§4.3):发送的是草稿文字,只推进回复状态。
    // 不关闭任务、不推进业务执行状态、不生成"业务完成"结论。
    const draftId = this.payload(c).reply_draft_id;
    if (draftId) {
      await tx.query(
        "UPDATE business_reply_drafts SET state='sent',sent_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2 AND state='sending'",
        [c.tenant_id, draftId],
      );
      if (work.state === 'waiting_reply') {
        const pendingPlan = (
          await tx.query(
            "SELECT 1 FROM business_plans WHERE tenant_id=$1 AND work_item_id=$2 AND state='pending' LIMIT 1",
            [c.tenant_id, work.id],
          )
        ).rows.length;
        await tx.query(
          "UPDATE business_work_items SET state=$3,next_action=$4,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND state='waiting_reply'",
          [
            c.tenant_id,
            work.id,
            pendingPlan ? 'waiting_approval' : 'collecting',
            pendingPlan ? 'approve_or_revise' : 'review_current_context',
          ],
        );
      }
      return;
    }
    const question = (
      await tx.query(
        'SELECT * FROM business_questions WHERE tenant_id=$1 AND command_id=$2 FOR UPDATE',
        [c.tenant_id, c.id],
      )
    ).rows[0];
    if (question) {
      await tx.query(
        "UPDATE business_questions SET state='waiting',message_ref=$2,requested_at=now(),deadline_at=now()+interval '48 hours' WHERE id=$1",
        [question.id, JSON.stringify(receipt.resource_ref)],
      );
      await tx.query(
        "UPDATE business_instructions SET state='waiting_customer',checkpoint='question_created' WHERE id=$1",
        [question.instruction_id],
      );
      await tx.query(
        "UPDATE business_work_items SET state='waiting_customer',revision=revision+1,next_action='await_customer',due_at=now()+interval '48 hours' WHERE tenant_id=$1 AND id=$2",
        [c.tenant_id, work.id],
      );
      return;
    }
    if (c.instruction_id)
      await tx.query(
        "UPDATE business_instructions SET state='completed',checkpoint='message_created' WHERE id=$1",
        [c.instruction_id],
      );
    const notification = this.payload(c).notification_kind;
    if (notification && c.parent_command_id) {
      const children = (await tx.query<{ operation: string; state: string; receipt: SubmissionReceipt | null }>(
        'SELECT operation,state,receipt FROM business_commands WHERE tenant_id=$1 AND parent_command_id=$2',
        [c.tenant_id, c.parent_command_id],
      )).rows;
      const publicReply = children.find(child => child.operation === 'conversation.message.create' && child.state === 'succeeded');
      const note = children.some(child => child.operation === 'conversation.note.create' && child.state === 'succeeded');
      const settled = children.every(child => ['succeeded', 'cancelled_before_send'].includes(child.state));
      if (publicReply && note && settled) {
        await this.flow.closeInTransaction(tx, work, 'aftersales_request_submitted', 'service:business-worker', null);
        await tx.query('UPDATE business_work_items SET result_refs=result_refs || $3::jsonb WHERE tenant_id=$1 AND id=$2',
          [c.tenant_id, work.id, JSON.stringify([publicReply.receipt?.resource_ref])]);
      } else if (children.some(child => ['failed', 'blocked', 'suppressed', 'outcome_unknown'].includes(child.state))) {
        await this.flow.attention(tx, work, 'notification_incomplete', 'retry_notification');
      }
      return;
    }
    if (c.operation === 'conversation.message.create') {
      const payload = this.payload(c);
      const pending = (
        await tx.query(
          "SELECT id FROM business_commands WHERE tenant_id=$1 AND work_item_id=$2 AND id<>$3 AND operation='aftersales.request.create' AND state IN ('queued','prechecking','sending','awaiting_external','confirming','outcome_unknown') LIMIT 1",
          [c.tenant_id, work.id, c.id],
        )
      ).rows;
      if (
        pending.length ||
        (!payload.notification_kind &&
          ![
            'policy_answer',
            'order_lookup',
            'logistics_lookup',
            'aftersales_followup',
          ].includes(work.kind))
      ) {
        await this.flow.attention(
          tx,
          work,
          'reply_created_task_open',
          'continue_task',
        );
        return;
      }
      const resolution =
        payload.notification_kind === 'public'
          ? 'aftersales_request_submitted'
          : 'answered';
      await tx.query(
        "UPDATE business_work_items SET state='closed',resolution_code=$3,closed_at=now(),closed_by='service:business-worker',revision=revision+1,next_action='none',result_refs=result_refs || $4::jsonb WHERE tenant_id=$1 AND id=$2 AND state<>'closed'",
        [
          c.tenant_id,
          work.id,
          resolution,
          JSON.stringify([receipt.resource_ref]),
        ],
      );
    }
  }
  // Port coordinator: no alternative route can invoke Chatwoot without the
  // persisted command and exact text/ref/idempotency checks below.
  async execute(
    ctx: ConnectorCallContext,
    command: ConversationCommand,
    operation: string,
    attempt: (id: string) => Promise<SubmissionReceipt>,
  ): Promise<SubmissionReceipt> {
    const c = await this.get(ctx.tenant_id, command.command_id),
      payload = this.payload(c);
    if (
      c.operation !== operation ||
      c.connection_id !== ctx.connection_id ||
      c.logical_key !== command.idempotency_key ||
      stableHash(command.conversation_ref) !==
        stableHash(payload.snapshot.conversation_ref)
    )
      throw new BusinessError('command_scope_mismatch', 403);
    const send = command as SendMessageCommand;
    if (
      send.content !== payload.snapshot.reply_text ||
      send.origin_ref !== payload.origin_ref
    )
      throw new BusinessError('command_content_mismatch', 403);
    if (
      c.receipt &&
      ['succeeded', 'outcome_unknown', 'failed'].includes(c.state)
    )
      return c.receipt;
    const attemptId = await this.beginSend(c, payload);
    if (!attemptId)
      return {
        command_id: c.id,
        attempt_id: randomUUID(),
        connection_id: c.connection_id,
        status: 'rejected',
        operation_ref: null,
        resource_ref: null,
        external_request_key: c.logical_key,
        observed_at: new Date().toISOString(),
        provider_request_id: null,
        error: connectorError('command_not_claimed', 'conflict'),
      };
    let receipt: SubmissionReceipt;
    try {
      receipt = await attempt(attemptId);
    } catch {
      receipt = {
        command_id: c.id,
        attempt_id: attemptId,
        connection_id: c.connection_id,
        status: 'outcome_unknown',
        operation_ref: null,
        resource_ref: null,
        external_request_key: c.logical_key,
        observed_at: new Date().toISOString(),
        provider_request_id: null,
        error: connectorError('transport_unknown', 'transport', 'unknown'),
      };
    }
    await this.record(c, receipt, attemptId);
    return receipt;
  }
  async isPaused(
    ctx: ConnectorCallContext,
    conversation: ExternalRef,
    pauseAuthorizationRef: string,
  ): Promise<boolean> {
    if (
      conversation.tenant_id !== ctx.tenant_id ||
      conversation.connection_id !== ctx.connection_id ||
      !pauseAuthorizationRef
    )
      return false;
    const r = (
      await this.flow.db.pool.query(
        'SELECT control FROM business_conversations WHERE tenant_id=$1 AND connection_id=$2 AND conversation_id=$3',
        [ctx.tenant_id, ctx.connection_id, conversation.external_id],
      )
    ).rows[0];
    return r?.control === 'paused' || r?.control === 'human_owned';
  }
  async ownsMessage(
    ctx: ConnectorCallContext,
    message: CanonicalMessage,
  ): Promise<boolean> {
    if (
      message.message_ref.tenant_id !== ctx.tenant_id ||
      message.message_ref.connection_id !== ctx.connection_id ||
      !['operator', 'self_agent', 'external_bot'].includes(message.actor.kind)
    )
      return false;
    const rows = (
      await this.flow.db.pool.query<CommandRow>(
        `SELECT c.* FROM business_commands c JOIN business_work_items w ON w.tenant_id=c.tenant_id AND w.id=c.work_item_id WHERE c.tenant_id=$1 AND c.connection_id=$2 AND w.conversation_id=$3 AND c.operation IN ('conversation.message.create','conversation.note.create') AND c.sent_at IS NOT NULL`,
        [
          ctx.tenant_id,
          ctx.connection_id,
          message.conversation_ref.external_id,
        ],
      )
    ).rows;
    return rows.some((c) => {
      if (
        c.receipt?.resource_ref?.external_id === message.message_ref.external_id
      )
        return true;
      const p = this.payload(c);
      return (
        message.actor.kind === 'self_agent' &&
        !!message.origin_ref &&
        p.origin_ref === message.origin_ref &&
        p.snapshot.reply_text === message.content.text
      );
    });
  }
  async ownsDelivery(
    ctx: ConnectorCallContext,
    input: DeliveryLookup,
    message: CanonicalMessage,
  ): Promise<boolean> {
    const c = await this.get(ctx.tenant_id, input.command_id);
    if (c.connection_id !== ctx.connection_id) return false;
    const p = this.payload(c);
    if (
      stableHash(input.conversation_ref) !==
        stableHash(p.snapshot.conversation_ref) ||
      stableHash(message.conversation_ref) !==
        stableHash(input.conversation_ref)
    )
      return false;
    return (
      c.receipt?.resource_ref?.external_id ===
        message.message_ref.external_id ||
      (message.actor.kind === 'self_agent' &&
        message.origin_ref === p.origin_ref &&
        message.content.text === p.snapshot.reply_text)
    );
  }
}
function sameDraft(a: PlanSnapshot, b: PlanSnapshot) {
  if (!a.draft || !b.draft) return false;
  const { preconditions: _ap, ...av } = a.draft,
    { preconditions: _bp, ...bv } = b.draft;
  return stableHash(av) === stableHash(bv);
}
