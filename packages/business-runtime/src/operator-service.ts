import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { OperatorContext, PlanSnapshot, WorkItem } from './types.js';
import {
  WorkflowService,
  unwrap,
  validateFacts,
  ownershipFingerprint,
  trackingVersion,
} from './service.js';
import {
  BusinessError,
  choice,
  integer,
  object,
  stableHash,
  stringArray,
  text,
} from './validation.js';
import { validateShopifyProfile } from './shopify.js';
import { validateBusinessProfile } from './bridge.js';
import type { BusinessProfile } from './types.js';
export class WorkflowOperatorService {
  constructor(readonly flow: WorkflowService) {}
  async manageTracking(ctx: OperatorContext, workId: string, input: {
    tracking_id: string; expected_version_hash: string; action: 'continue' | 'stop'; reason: string;
  }) {
    text(input.reason, 1000);
    choice(input.action, ['continue', 'stop']);
    text(input.expected_version_hash, 64);
    return this.flow.db.operator(ctx, 'tracking.manage', input.tracking_id, { work_item_id: workId, ...input }, 'work_items.manage', async tx => {
      const row = (await tx.query(
        'SELECT t.* FROM business_tracking t JOIN business_commands c ON c.tenant_id=t.tenant_id AND c.id=t.command_id WHERE t.tenant_id=$1 AND t.id=$2 AND c.work_item_id=$3 FOR UPDATE OF t',
        [ctx.tenant_id, input.tracking_id, workId],
      )).rows[0];
      if (!row) throw new BusinessError('tracking_not_found', 404);
      if (trackingVersion(row) !== input.expected_version_hash) throw new BusinessError('version_conflict');
      if (row.state === 'stopped') throw new BusinessError('tracking_stopped');
      if (input.action === 'continue' && row.state !== 'needs_attention') throw new BusinessError('invalid_transition');
      const result = (await tx.query(
        "UPDATE business_tracking SET state=$3,due_at=CASE WHEN $3='tracking' THEN now()+interval '7 days' ELSE due_at END,next_poll_at=CASE WHEN $3='tracking' THEN now() ELSE next_poll_at END WHERE tenant_id=$1 AND id=$2 RETURNING *",
        [ctx.tenant_id, row.id, input.action === 'continue' ? 'tracking' : 'stopped'],
      )).rows[0];
      // This changes polling only. Submission, customer replies and the closed
      // work item retain their independently confirmed outcomes.
      return { ...result, version_hash: trackingVersion(result) };
    });
  }
  async setMode(ctx: OperatorContext, workId: string, input: {
    expected_revision:number;expected_conversation_revision:string;mode:'shadow'|'assist'|'auto';reason:string;
  }) {
    integer(input.expected_revision,1);
    text(input.expected_conversation_revision);text(input.reason,1000);
    choice(input.mode,['shadow','assist','auto']);
    return this.flow.db.operator(ctx,'conversation.mode',workId,input,'connections.manage',async tx=>{
      const work=await this.flow.db.work(ctx.tenant_id,workId,tx);
      this.version(work,input.expected_revision);
      const conv=await this.flow.conversation(work,tx);
      if(conv.revision!==input.expected_conversation_revision)throw new BusinessError('version_conflict');
      const c=await this.flow.connection(ctx.tenant_id,work.connection_id,tx);
      if(c.status!=='active')throw new BusinessError('connection_inactive',403);
      if(input.mode==='auto'){
        const policy=await tx.query('SELECT id FROM runtime_mode_configs WHERE tenant_id=$1 AND is_active',[ctx.tenant_id]);
        if(policy.rows.length!==1)throw new BusinessError('runtime_config_unavailable',403);
      }
      if(conv.mode!==input.mode){
        await this.flow.controlInTransaction(tx,conv,conv.control,'mode_changed');
        await tx.query('UPDATE business_conversations SET mode=$4 WHERE tenant_id=$1 AND connection_id=$2 AND conversation_id=$3',
          [ctx.tenant_id,work.connection_id,work.conversation_id,input.mode]);
      }
      return {work_item_id:workId,mode:input.mode,control:conv.control};
    });
  }
  async reviseFacts(
    ctx: OperatorContext,
    id: string,
    input: { expected_revision: number; facts: unknown; reason: string },
  ) {
    const facts = validateFacts(input.facts);
    text(input.reason, 1000);
    return this.flow.db.operator(
      ctx,
      'work.revise',
      id,
      input,
      'aftersales.propose',
      async (tx) => {
        const work = await this.flow.db.work(ctx.tenant_id, id, tx);
        this.version(work, input.expected_revision);
        if (work.state === 'closed') throw new BusinessError('work_closed');
        await this.flow.invalidate(tx, work, 'facts_revised');
        await tx.query(
          "UPDATE business_work_items SET facts_ciphertext=$3,revision=revision+1,state='collecting',pending_action_kind=NULL,reason_code=NULL,next_action='prepare_plan',updated_at=now() WHERE tenant_id=$1 AND id=$2",
          [
            ctx.tenant_id,
            id,
            this.flow.db.seal(ctx.tenant_id, `work:${id}`, {
              ...this.flow.facts(work),
              ...facts,
            }),
          ],
        );
        return { id, revision: work.revision + 1, state: 'collecting' };
      },
    );
  }
  async propose(
    ctx: OperatorContext,
    id: string,
    input: {
      expected_revision: number;
      reply_text?: string;
      notification_template?: string | null;
      expected_plan_version?: number;
    },
  ) {
    const role =
      input.reply_text !== undefined
        ? 'conversation.reply.approve'
        : 'aftersales.propose';
    this.role(ctx, role);
    const previous = await this.previous(ctx, 'plan.propose', id, input);
    if (previous) return previous;
    const work = await this.flow.db.work(ctx.tenant_id, id);
    this.version(work, input.expected_revision);
    const snapshot =
      input.reply_text !== undefined
        ? await this.replyPlan(work, text(input.reply_text, 20000))
        : await this.flow.prepareBusinessPlan(
            ctx.tenant_id,
            id,
            (await this.flow.conversation(work)).control === 'human_owned'
              ? 'operator_directed'
              : 'autonomous',
          );
    if (input.notification_template !== undefined) {
      if (input.notification_template !== null) {
        text(input.notification_template, 1000);
        if (
          (input.notification_template.match(/{{[^}]+}}/g) ?? []).some(
            (v) => v !== '{{request_number}}',
          )
        )
          throw new BusinessError('invalid_template', 400);
      }
      snapshot.notification_template = input.notification_template;
    }
    return this.flow.db.operator(
      ctx,
      'plan.propose',
      id,
      input,
      role,
      async (tx) => {
        const current = await this.flow.db.work(ctx.tenant_id, id, tx);
        this.version(current, input.expected_revision);
        if (input.expected_plan_version !== undefined) {
          const latest = await tx.query(
            'SELECT max(version)::int AS version FROM business_plans WHERE tenant_id=$1 AND work_item_id=$2',
            [ctx.tenant_id, id],
          );
          if (latest.rows[0]?.version !== input.expected_plan_version)
            throw new BusinessError('version_conflict');
        }
        await this.flow.invalidate(tx, current, 'plan_revised');
        return this.savePlan(tx, current, snapshot, ctx.actor_id);
      },
    );
  }
  async savePlan(
    tx: PoolClient,
    work: WorkItem,
    snapshot: PlanSnapshot,
    creator: string,
  ) {
    const conv = await this.flow.conversation(work, tx);
    if (conv.mode === 'shadow')
      throw new BusinessError('shadow_write_disabled', 403);
    if (
      conv.generation !== snapshot.generation ||
      conv.ownership_epoch !== snapshot.ownership_epoch
    )
      throw new BusinessError('context_changed');
    const c = await this.flow.connection(
      work.tenant_id,
      snapshot.target_connection_id,
      tx,
    );
    if (
      c.config_version !== snapshot.connection_version ||
      c.status !== 'active'
    )
      throw new BusinessError('connection_changed');
    const latest = (
      await tx.query(
        'SELECT COALESCE(max(version),0)::int AS version FROM business_plans WHERE tenant_id=$1 AND work_item_id=$2',
        [work.tenant_id, work.id],
      )
    ).rows[0]!.version as number;
    const planId = randomUUID(),
      hash = stableHash(snapshot);
    await tx.query(
      "INSERT INTO business_plans(id,tenant_id,work_item_id,version,kind,snapshot_hash,snapshot_ciphertext,creator_id,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '24 hours')",
      [
        planId,
        work.tenant_id,
        work.id,
        latest + 1,
        snapshot.kind,
        hash,
        this.flow.db.seal(work.tenant_id, `plan:${planId}`, snapshot),
        creator,
      ],
    );
    await tx.query(
      "UPDATE business_work_items SET state='waiting_approval',pending_action_kind=$3,revision=revision+1,next_action='approve_or_revise',due_at=now()+interval '24 hours',reason_code=NULL,updated_at=now() WHERE tenant_id=$1 AND id=$2",
      [
        work.tenant_id,
        work.id,
        snapshot.kind === 'public_reply' ? 'reply' : 'aftersales_create',
      ],
    );
    return {
      id: planId,
      work_item_id: work.id,
      version: latest + 1,
      snapshot_hash: hash,
      state: 'pending',
    };
  }
  async getPlan(tenant: string, work: string, plan: string) {
    const row = (
      await this.flow.db.pool.query(
        'SELECT * FROM business_plans WHERE tenant_id=$1 AND work_item_id=$2 AND id=$3',
        [tenant, work, plan],
      )
    ).rows[0];
    if (!row) throw new BusinessError('not_found', 404);
    const { snapshot_ciphertext, ...safe } = row;
    return {
      ...safe,
      snapshot: this.flow.db.open<PlanSnapshot>(
        tenant,
        `plan:${plan}`,
        snapshot_ciphertext,
      ),
    };
  }
  async decide(
    ctx: OperatorContext,
    planId: string,
    input: {
      expected_plan_version: number;
      expected_snapshot_hash: string;
      decision: 'approve' | 'reject';
      reason: string;
    },
  ) {
    const initial = (
      await this.flow.db.pool.query(
        'SELECT kind FROM business_plans WHERE tenant_id=$1 AND id=$2',
        [ctx.tenant_id, planId],
      )
    ).rows[0];
    if (!initial) throw new BusinessError('not_found', 404);
    const role =
      initial.kind === 'public_reply'
        ? 'conversation.reply.approve'
        : 'aftersales.approve';
    text(input.reason, 1000);
    return this.flow.db.operator(
      ctx,
      'plan.decide',
      planId,
      input,
      role,
      async (tx) => this.decideInTransaction(tx, ctx, planId, input),
    );
  }
  async decideInTransaction(
    tx: PoolClient,
    ctx: OperatorContext,
    planId: string,
    input: {
      expected_plan_version: number;
      expected_snapshot_hash: string;
      decision: 'approve' | 'reject';
      reason: string;
    },
  ) {
    const plan = (
      await tx.query(
        'SELECT * FROM business_plans WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
        [ctx.tenant_id, planId],
      )
    ).rows[0];
    if (!plan) throw new BusinessError('not_found', 404);
    const role =
      plan.kind === 'public_reply'
        ? 'conversation.reply.approve'
        : 'aftersales.approve';
    this.role(ctx, role);
    if (
      plan.version !== input.expected_plan_version ||
      plan.snapshot_hash !== input.expected_snapshot_hash
    )
      throw new BusinessError('version_conflict');
    if (plan.state === 'approved' && input.decision === 'approve') {
      const existing = (
        await tx.query(
          'SELECT id,state FROM business_commands WHERE tenant_id=$1 AND plan_id=$2 AND parent_command_id IS NULL',
          [ctx.tenant_id, planId],
        )
      ).rows[0];
      if (existing)
        return {
          plan_id: planId,
          command_id: existing.id as string,
          state: existing.state as string,
        };
    }
    if (
      plan.state !== 'pending' ||
      new Date(plan.expires_at).getTime() <= Date.now()
    )
      throw new BusinessError('approval_unavailable');
    const work = await this.flow.db.work(ctx.tenant_id, plan.work_item_id, tx);
    if (input.decision === 'reject') {
      await tx.query("UPDATE business_plans SET state='rejected' WHERE id=$1", [
        planId,
      ]);
      await this.flow.attention(
        tx,
        work,
        'approval_rejected',
        'revise_or_handoff',
      );
      return { plan_id: planId, state: 'rejected' };
    }
    const snapshot = this.flow.db.open<PlanSnapshot>(
      ctx.tenant_id,
      `plan:${planId}`,
      plan.snapshot_ciphertext,
    );
    const conv = await this.flow.conversation(work, tx),
      connection = await this.flow.connection(
        ctx.tenant_id,
        snapshot.target_connection_id,
        tx,
      );
    if (
      conv.mode === 'shadow' ||
      conv.control === 'paused' ||
      (conv.control === 'human_owned' &&
        snapshot.execution_origin !== 'operator_directed')
    )
      throw new BusinessError('control_blocked', 403);
    if (
      conv.generation !== snapshot.generation ||
      conv.ownership_epoch !== snapshot.ownership_epoch
    )
      throw new BusinessError('context_changed');
    if (
      connection.status !== 'active' ||
      !connection.write_enabled ||
      connection.config_version !== snapshot.connection_version
    )
      throw new BusinessError('write_disabled', 403);
    if (snapshot.notification_template)
      this.role(ctx, 'conversation.reply.approve');
    if (snapshot.identity_binding_id) {
      const identity = await this.flow.identity(work, connection.id, tx);
      if (identity.id !== snapshot.identity_binding_id)
        throw new BusinessError('identity_changed', 403);
    }
    const authority = (
      await tx.query(
        'SELECT revision,expires_at FROM business_authorities WHERE tenant_id=$1 AND actor_id=$2',
        [ctx.tenant_id, ctx.actor_id],
      )
    ).rows[0]!;
    const grantId = randomUUID(),
      commandId = randomUUID();
    const expiry = new Date(
      Math.min(
        Date.now() + 900000,
        new Date(authority.expires_at).getTime(),
        snapshot.identity_expires_at
          ? Date.parse(snapshot.identity_expires_at)
          : Infinity,
      ),
    ).toISOString();
    await tx.query(
      'INSERT INTO business_grants(id,tenant_id,plan_id,actor_id,authority_revision,role,snapshot_hash,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        grantId,
        ctx.tenant_id,
        planId,
        ctx.actor_id,
        authority.revision,
        role,
        plan.snapshot_hash,
        expiry,
      ],
    );
    const operation =
      snapshot.kind === 'public_reply'
        ? 'conversation.message.create'
        : 'aftersales.request.create';
    const logical = `work:${work.id}:plan:${planId}`;
    const payload = {
      snapshot,
      plan_hash: plan.snapshot_hash,
      origin_ref: randomUUID().replaceAll('-', ''),
    };
    await tx.query(
      "INSERT INTO business_commands(id,tenant_id,work_item_id,connection_id,operation,plan_id,grant_id,logical_key,input_hash,payload_ciphertext,reconcile_deadline) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()+interval '15 minutes')",
      [
        commandId,
        ctx.tenant_id,
        work.id,
        connection.id,
        operation,
        planId,
        grantId,
        logical,
        stableHash(payload),
        this.flow.db.seal(ctx.tenant_id, `command:${commandId}`, payload),
      ],
    );
    if (snapshot.draft)
      await tx.query(
        'INSERT INTO business_line_claims(tenant_id,store_scope_id,connection_id,order_id,line_id,command_id) VALUES($1,$2,$3,$4,$5,$6)',
        [
          ctx.tenant_id,
          snapshot.store_scope_id,
          connection.id,
          snapshot.draft.order_id,
          snapshot.draft.items[0].order_line_id,
          commandId,
        ],
      );
    await tx.query("UPDATE business_plans SET state='approved' WHERE id=$1", [
      planId,
    ]);
    await tx.query(
      "UPDATE business_work_items SET state='executing',revision=revision+1,next_action='await_submission',updated_at=now() WHERE tenant_id=$1 AND id=$2",
      [ctx.tenant_id, work.id],
    );
    await this.flow.db.enqueue(
      tx,
      ctx.tenant_id,
      'command',
      commandId,
      `command:${commandId}`,
    );
    return { plan_id: planId, command_id: commandId, state: 'queued' };
  }
  async control(
    ctx: OperatorContext,
    workId: string,
    input: {
      expected_revision: number;
      action: 'take_over' | 'resume_automation' | 'pause';
      reason: string;
    },
  ) {
    this.role(ctx, 'conversation.control');
    const prior = await this.previous(
      ctx,
      'conversation.control',
      workId,
      input,
    );
    if (prior) return prior;
    const work = await this.flow.db.work(ctx.tenant_id, workId);
    this.version(work, input.expected_revision);
    text(input.reason, 1000);
    const connection = await this.flow.connection(
        ctx.tenant_id,
        work.connection_id,
      ),
      call = this.flow.callContext(work, connection);
    const snapshot = unwrap(
      await this.flow.ports
        .conversation(call)
        .loadContext(call, {
          conversation_ref: this.flow.conversationRef(work),
          include_internal: true,
          limit: 30,
        }),
    );
    return this.flow.db.operator(
      ctx,
      'conversation.control',
      workId,
      input,
      'conversation.control',
      async (tx) => {
        const current = await this.flow.db.work(ctx.tenant_id, workId, tx);
        this.version(current, input.expected_revision);
        const conv = await this.flow.conversation(current, tx);
        if (
          input.action === 'resume_automation' &&
          (connection.status !== 'active' ||
            snapshot.status === 'resolved' ||
            !snapshot.can_reply)
        )
          throw new BusinessError('resume_precondition_failed');
        await this.flow.controlInTransaction(
          tx,
          conv,
          input.action === 'resume_automation'
            ? 'bot_active'
            : input.action === 'take_over'
              ? 'human_owned'
              : 'paused',
          input.action,
        );
        await tx.query(
          'UPDATE business_conversations SET snapshot_hash=$4 WHERE tenant_id=$1 AND connection_id=$2 AND conversation_id=$3',
          [
            ctx.tenant_id,
            work.connection_id,
            work.conversation_id,
            snapshot.snapshot_ref,
          ],
        );
        return {
          work_item_id: workId,
          control:
            input.action === 'resume_automation'
              ? 'bot_active'
              : input.action === 'take_over'
                ? 'human_owned'
                : 'paused',
          ownership_epoch: String(BigInt(conv.ownership_epoch) + 1n),
        };
      },
    );
  }
  async transition(
    ctx: OperatorContext,
    id: string,
    input: {
      expected_revision: number;
      action: 'close' | 'reopen' | 'merge' | 'claim';
      reason: string;
      resolution_code?: string;
      target_work_item_id?: string;
      evidence_ref?: string;
    },
  ) {
    text(input.reason, 1000);
    return this.flow.db.operator(
      ctx,
      'work.transition',
      id,
      input,
      'work_items.manage',
      async (tx) => {
        const work = await this.flow.db.work(ctx.tenant_id, id, tx);
        this.version(work, input.expected_revision);
        if (input.action === 'claim') {
          await tx.query(
            'UPDATE business_work_items SET owner_user=$3,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2',
            [ctx.tenant_id, id, ctx.actor_id],
          );
          return { id, revision: work.revision + 1, owner_user: ctx.actor_id };
        }
        if (input.action === 'close') {
          const resolution = choice(input.resolution_code, [
            'answered',
            'aftersales_request_submitted',
            'manual_handoff',
            'user_withdrew',
            'unsupported_closed',
            'no_response',
          ]);
          if (
            resolution === 'aftersales_request_submitted' ||
            resolution === 'no_response'
          )
            throw new BusinessError('system_resolution_only', 403);
          await this.flow.closeInTransaction(
            tx,
            work,
            resolution,
            ctx.actor_id,
            input.evidence_ref ?? null,
          );
          return {
            id,
            state: (await this.flow.db.work(ctx.tenant_id, id, tx)).state,
          };
        }
        const commands = (
          await tx.query(
            "SELECT id FROM business_commands WHERE tenant_id=$1 AND work_item_id=$2 AND (sent_at IS NOT NULL OR state IN ('prechecking','sending','outcome_unknown','awaiting_external','confirming'))",
            [ctx.tenant_id, id],
          )
        ).rows;
        if (commands.length)
          throw new BusinessError('work_has_external_effects');
        if (input.action === 'reopen') {
          if (work.state !== 'closed')
            throw new BusinessError('invalid_transition');
          await tx.query(
            "UPDATE business_work_items SET state='collecting',resolution_code=NULL,closed_at=NULL,closed_by=NULL,revision=revision+1,next_action='review_current_context',updated_at=now() WHERE tenant_id=$1 AND id=$2",
            [ctx.tenant_id, id],
          );
          return { id, state: 'collecting' };
        }
        const target = await this.flow.db.work(
          ctx.tenant_id,
          text(input.target_work_item_id),
          tx,
        );
        if (
          target.id === id ||
          target.state === 'closed' ||
          target.connection_id !== work.connection_id ||
          target.conversation_id !== work.conversation_id ||
          target.contact_id !== work.contact_id ||
          target.store_scope_id !== work.store_scope_id
        )
          throw new BusinessError('merge_scope_mismatch', 403);
        const targetBusy = (
          await tx.query(
            "SELECT id FROM business_commands WHERE tenant_id=$1 AND work_item_id=$2 AND state IN ('prechecking','sending','outcome_unknown','awaiting_external','confirming')",
            [ctx.tenant_id, target.id],
          )
        ).rows;
        if (targetBusy.length)
          throw new BusinessError('work_has_external_effects');
        await this.flow.invalidate(tx, work, 'duplicate_merged');
        await tx.query(
          'INSERT INTO business_work_events(tenant_id,work_item_id,event_id) SELECT tenant_id,$3,event_id FROM business_work_events WHERE tenant_id=$1 AND work_item_id=$2 ON CONFLICT DO NOTHING',
          [ctx.tenant_id, id, target.id],
        );
        await tx.query(
          "UPDATE business_work_items SET state='closed',resolution_code='duplicate_merged',closed_at=now(),closed_by=$3,merged_into=$4,revision=revision+1,next_action='none' WHERE tenant_id=$1 AND id=$2",
          [ctx.tenant_id, id, ctx.actor_id, target.id],
        );
        return { id, state: 'closed', merged_into: target.id };
      },
    );
  }
  async uploadEvidence(
    ctx: OperatorContext,
    workId: string,
    bytes: Buffer,
    mime: string,
  ) {
    if (bytes.length === 0 || bytes.length > 10485760)
      throw new BusinessError('evidence_size_invalid', 422);
    const png = bytes
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
      jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    if (!((mime === 'image/png' && png) || (mime === 'image/jpeg' && jpeg)))
      throw new BusinessError('evidence_type_invalid', 422);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return this.flow.db.operator(
      ctx,
      'evidence.upload',
      workId,
      { mime, sha256, size: bytes.length },
      'aftersales.propose',
      async (tx) => {
        const work = await this.flow.db.work(ctx.tenant_id, workId, tx);
        if (work.state === 'closed') throw new BusinessError('work_closed');
        const id = randomUUID();
        await tx.query(
          "INSERT INTO business_evidence(id,tenant_id,work_item_id,mime,size_bytes,sha256,ciphertext,creator_id,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '30 days')",
          [
            id,
            ctx.tenant_id,
            workId,
            mime,
            bytes.length,
            sha256,
            this.flow.db.seal(
              ctx.tenant_id,
              `evidence:${id}`,
              bytes.toString('base64'),
            ),
            ctx.actor_id,
          ],
        );
        return { id, mime, size_bytes: bytes.length, sha256 };
      },
    );
  }
  async publishProfile(
    ctx: OperatorContext,
    connectionId: string,
    input: {
      expected_config_version: number;
      profile: BusinessProfile;
      enable_write: boolean;
    },
  ) {
    const target=await this.flow.connection(ctx.tenant_id,connectionId);
    if(target.connector_key==='shopify')validateShopifyProfile(input.profile);else validateBusinessProfile(input.profile);
    return this.flow.db.operator(
      ctx,
      'profile.publish',
      connectionId,
      input,
      'connections.manage',
      async (tx) => {
        const c = await this.flow.connection(ctx.tenant_id, connectionId, tx);
        if (c.config_version !== input.expected_config_version)
          throw new BusinessError('version_conflict');
        if (c.status !== 'active' || !['rest_bridge','shopify'].includes(c.connector_key))
          throw new BusinessError('connection_inactive');
        const profileHash = stableHash(input.profile),
          version = c.config_version + 1;
        await tx.query(
          'INSERT INTO business_connection_profiles(tenant_id,connection_id,config_version,profile,profile_hash,actor_id) VALUES($1,$2,$3,$4,$5,$6)',
          [
            ctx.tenant_id,
            connectionId,
            version,
            JSON.stringify(input.profile),
            profileHash,
            ctx.actor_id,
          ],
        );
        const capabilities = [
          ...c.capabilities.filter(
            (p) => p.operation !== 'aftersales.request.create',
          ),
          input.profile.operation,
        ];
        await tx.query(
          'UPDATE integration_connections SET config_version=$3,validated_version=$3,write_enabled=$4,capabilities=$5,updated_at=now() WHERE tenant_id=$1 AND id=$2',
          [
            ctx.tenant_id,
            connectionId,
            version,
            input.enable_write,
            JSON.stringify(capabilities),
          ],
        );
        return {
          id: connectionId,
          config_version: version,
          profile_hash: profileHash,
          write_enabled: input.enable_write,
        };
      },
    );
  }
  async revokeAuthority(ctx: OperatorContext, actor: string) {
    text(actor);
    const resource = ctx.tenant_id;
    return this.flow.db.operator(
      ctx,
      'authority.revoke',
      resource,
      { actor },
      'connections.manage',
      async (tx) => {
        await tx.query(
          'UPDATE business_authorities SET active=false,revision=revision+1 WHERE tenant_id=$1 AND actor_id=$2',
          [ctx.tenant_id, actor],
        );
        return { actor_id: actor, active: false };
      },
    );
  }
  async replyPlan(work: WorkItem, reply: string): Promise<PlanSnapshot> {
    const conv = await this.flow.conversation(work),
      c = await this.flow.connection(work.tenant_id, work.connection_id),
      call = this.flow.callContext(work, c);
    const current = unwrap(
      await this.flow.ports
        .conversation(call)
        .loadContext(call, {
          conversation_ref: this.flow.conversationRef(work),
          include_internal: false,
          limit: 30,
        }),
    );
    return {
      work_item_id: work.id,
      kind: 'public_reply',
      conversation_ref: this.flow.conversationRef(work),
      store_scope_id: work.store_scope_id ?? '',
      target_connection_id: work.connection_id,
      connection_version: c.config_version,
      conversation_connection_version: c.config_version,
      identity_binding_id: null,
      identity_expires_at: null,
      customer_id: work.contact_id,
      generation: conv.generation,
      ownership_epoch: conv.ownership_epoch,
      external_snapshot: current.snapshot_ref,
      ownership_fingerprint: ownershipFingerprint(current),
      policy_version: 'operator-preview-v1',
      profile: null,
      draft: null,
      facts_hash: stableHash(this.flow.facts(work)),
      facts_observations: [],
      evidence_hashes: {},
      reply_text: reply,
      notification_template: null,
      execution_origin: 'operator_directed',
      created_at: new Date().toISOString(),
    };
  }
  version(work: WorkItem, expected: number) {
    integer(expected, 1);
    if (work.revision !== expected) throw new BusinessError('version_conflict');
  }
  role(ctx: OperatorContext, role: string) {
    if (!ctx.roles.includes('admin') && !ctx.roles.includes(role))
      throw new BusinessError('forbidden', 403);
  }
  private async previous(
    ctx: OperatorContext,
    action: string,
    resource: string,
    input: unknown,
  ): Promise<Record<string, unknown> | null> {
    const r = (
      await this.flow.db.pool.query(
        'SELECT input_hash,response FROM business_audits WHERE tenant_id=$1 AND idempotency_key=$2',
        [ctx.tenant_id, ctx.idempotency_key],
      )
    ).rows[0];
    if (!r) return null;
    if (
      r.input_hash !==
      stableHash({ actor: ctx.actor_id, action, resource, input })
    )
      throw new BusinessError('idempotency_conflict');
    return r.response as Record<string, unknown>;
  }
}
