import { randomUUID } from 'node:crypto';
import type { CommandRow, OperatorContext, WorkFacts } from './types.js';
import { WorkflowOperatorService } from './operator-service.js';
import { WorkflowExecutor, type CommandPayload } from './executor.js';
import {
  BusinessError,
  choice,
  integer,
  object,
  stableHash,
  stringArray,
  text,
} from './validation.js';
import { unwrap } from './service.js';

const roles = {
  query_facts: 'work_items.manage',
  ask_customer: 'conversation.reply.approve',
  revise_plan: 'aftersales.propose',
  approve_plan: 'aftersales.approve',
  reject_plan: 'aftersales.approve',
  take_over: 'conversation.control',
  execute_once: 'aftersales.approve',
  send_reply_once: 'conversation.reply.approve',
  resume_automation: 'conversation.control',
  reconcile: 'work_items.manage',
  retry_notification: 'conversation.reply.approve',
  close_work_item: 'work_items.manage',
} as const;
export type InstructionAction = keyof typeof roles;
export interface InstructionInput {
  expected_revision: number;
  action: InstructionAction;
  reason: string;
  parameters: Record<string, unknown>;
}
interface InstructionRow {
  id: string;
  tenant_id: string;
  work_item_id: string;
  action: InstructionAction;
  actor_id: string;
  authority_revision: number;
  expected_work_revision: number;
  payload_ciphertext: string;
  state: string;
  checkpoint: string;
  expires_at: Date;
}
/** Instructions encode a bounded stop point. They do not accept tool names, URLs,
 * provider arguments, identity claims or approval flags from the operator client. */
export class WorkflowInstructionService {
  constructor(
    readonly operator: WorkflowOperatorService,
    readonly executor: WorkflowExecutor,
  ) {}
  get flow() {
    return this.operator.flow;
  }
  async submit(ctx: OperatorContext, workId: string, input: InstructionInput) {
    object(input, ['expected_revision', 'action', 'reason', 'parameters']);
    integer(input.expected_revision, 1);
    choice(input.action, Object.keys(roles) as InstructionAction[]);
    text(input.reason, 1000);
    this.parameters(input.action, input.parameters);
    return this.flow.db.operator(
      ctx,
      'instruction.submit',
      workId,
      input,
      roles[input.action],
      async (tx) => {
        const work = await this.flow.db.work(ctx.tenant_id, workId, tx);
        this.operator.version(work, input.expected_revision);
        if (work.state === 'closed' && input.action !== 'reconcile')
          throw new BusinessError('work_closed');
        const conv = await this.flow.conversation(work, tx);
        if (
          ['ask_customer', 'execute_once', 'send_reply_once'].includes(
            input.action,
          ) &&
          (conv.mode === 'shadow' || conv.control === 'paused')
        )
          throw new BusinessError('control_blocked');
        const authority = (
          await tx.query(
            'SELECT revision,expires_at FROM business_authorities WHERE tenant_id=$1 AND actor_id=$2',
            [ctx.tenant_id, ctx.actor_id],
          )
        ).rows[0]!;
        const id = randomUUID(),
          expiry = new Date(
            input.action === 'ask_customer'
              ? Date.now() + 172800000
              : Math.min(
                  Date.now() + 900000,
                  new Date(authority.expires_at).getTime(),
                ),
          );
        await tx.query(
          'INSERT INTO business_instructions(id,tenant_id,work_item_id,action,actor_id,authority_revision,expected_work_revision,payload_ciphertext,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [
            id,
            ctx.tenant_id,
            workId,
            input.action,
            ctx.actor_id,
            authority.revision,
            input.expected_revision,
            this.flow.db.seal(ctx.tenant_id, `instruction:${id}`, input),
            expiry,
          ],
        );
        await this.flow.db.enqueue(
          tx,
          ctx.tenant_id,
          'instruction',
          id,
          `instruction:${id}`,
        );
        return { id, state: 'queued', expires_at: expiry.toISOString() };
      },
    );
  }
  async run(tenant: string, id: string) {
    const instruction = (
      await this.flow.db.pool.query<InstructionRow>(
        'SELECT * FROM business_instructions WHERE tenant_id=$1 AND id=$2',
        [tenant, id],
      )
    ).rows[0];
    if (!instruction || !['queued', 'running'].includes(instruction.state))
      return;
    const authority = (
      await this.flow.db.pool.query(
        'SELECT * FROM business_authorities WHERE tenant_id=$1 AND actor_id=$2',
        [tenant, instruction.actor_id],
      )
    ).rows[0];
    if (
      !authority?.active ||
      authority.revision !== instruction.authority_revision ||
      new Date(authority.expires_at).getTime() <= Date.now() ||
      instruction.expires_at.getTime() <= Date.now() ||
      (!authority.roles.includes('admin') &&
        !authority.roles.includes(roles[instruction.action]))
    ) {
      await this.fail(instruction, 'instruction_expired_or_revoked');
      return;
    }
    const input = this.flow.db.open<InstructionInput>(
        tenant,
        `instruction:${id}`,
        instruction.payload_ciphertext,
      ),
      p = input.parameters;
    const ctx: OperatorContext = {
      tenant_id: tenant,
      actor_id: instruction.actor_id,
      roles: authority.roles,
      idempotency_key: `instruction:${id}:apply`,
      authority_expires_at: new Date(authority.expires_at).toISOString(),
    };
    await this.flow.db.pool.query(
      "UPDATE business_instructions SET state='running' WHERE tenant_id=$1 AND id=$2 AND state='queued'",
      [tenant, id],
    );
    try {
      if (
        instruction.action === 'query_facts' ||
        (instruction.action === 'ask_customer' &&
          instruction.checkpoint === 'answer_received')
      ) {
        await this.query(instruction);
        return;
      }
      if (
        instruction.action === 'ask_customer' ||
        instruction.action === 'send_reply_once'
      ) {
        await this.message(
          instruction,
          text(p.text, 20000),
          instruction.action === 'ask_customer'
            ? stringArray(p.missing_fields, 10)
            : null,
        );
        return;
      }
      if (
        ['approve_plan', 'reject_plan', 'execute_once'].includes(
          instruction.action,
        )
      ) {
        const plan = await this.operator.getPlan(
          tenant,
          instruction.work_item_id,
          text(p.plan_id),
        );
        if (
          instruction.action === 'execute_once' &&
          plan.snapshot.execution_origin !== 'operator_directed'
        )
          throw new BusinessError('operator_directed_plan_required');
        await this.operator.decide(ctx, text(p.plan_id), {
          expected_plan_version: integer(p.plan_version, 1),
          expected_snapshot_hash: text(p.snapshot_hash),
          decision: instruction.action === 'reject_plan' ? 'reject' : 'approve',
          reason: input.reason,
        });
      } else if (instruction.action === 'revise_plan')
        await this.operator.propose(ctx, instruction.work_item_id, {
          expected_revision: input.expected_revision,
        });
      else if (
        instruction.action === 'take_over' ||
        instruction.action === 'resume_automation'
      )
        await this.operator.control(ctx, instruction.work_item_id, {
          expected_revision: input.expected_revision,
          action: instruction.action,
          reason: input.reason,
        });
      else if (instruction.action === 'close_work_item')
        await this.operator.transition(ctx, instruction.work_item_id, {
          expected_revision: input.expected_revision,
          action: 'close',
          reason: input.reason,
          resolution_code: text(p.resolution_code),
          ...(p.evidence_ref ? { evidence_ref: text(p.evidence_ref) } : {}),
        });
      else if (instruction.action === 'reconcile') {
        const c = await this.executor.get(tenant, text(p.command_id));
        if (c.work_item_id !== instruction.work_item_id)
          throw new BusinessError('scope_mismatch', 403);
        await this.executor.reconcile(tenant, c.id);
      } else if (instruction.action === 'retry_notification') {
        const c = await this.executor.get(tenant, text(p.command_id));
        if (
          c.work_item_id !== instruction.work_item_id ||
          !c.operation.startsWith('conversation.')
        )
          throw new BusinessError('scope_mismatch', 403);
        if (['sending', 'outcome_unknown', 'awaiting_external', 'confirming'].includes(c.state)) {
          await this.executor.reconcile(tenant, c.id);
        } else if (c.state === 'succeeded') {
          // Already created on the conversation platform: no new message.
        } else {
          if (c.sent_at || !['failed', 'blocked', 'suppressed', 'cancelled_before_send'].includes(c.state))
            throw new BusinessError('notification_not_safe_to_retry');
          const payload = this.executor.payload(c);
          if (!payload.snapshot.reply_text || stableHash(payload.snapshot.reply_text) !== p.expected_text_hash)
            throw new BusinessError('notification_preview_changed');
          await this.message(instruction, payload.snapshot.reply_text, null, c);
          return;
        }
      }
      await this.flow.db.pool.query(
        "UPDATE business_instructions SET state='completed',checkpoint='stop_point_reached' WHERE tenant_id=$1 AND id=$2 AND state='running'",
        [tenant, id],
      );
    } catch (e) {
      await this.fail(
        instruction,
        e instanceof BusinessError
          ? e.code
          : 'instruction_dependency_unavailable',
      );
    }
  }
  private async query(i: InstructionRow) {
    const work = await this.flow.db.work(i.tenant_id, i.work_item_id);
    if (i.checkpoint !== 'answer_received')
      this.operator.version(work, i.expected_work_revision);
    const conv = await this.flow.conversation(work);
    const read = await this.flow.inspectOrder(work);
    const shipments = unwrap(
      await read.port.getShipments(read.ctx, read.authorized),
    );
    if (shipments.has_more) throw new BusinessError('query_incomplete');
    const facts: WorkFacts = {
      ...this.flow.facts(work),
      query_result: { order: read.order, shipments: shipments.items },
      source_refs: [
        read.order.observation_id,
        ...shipments.items.map((s) => s.observation_id),
      ],
    };
    await this.flow.db.transaction(i.tenant_id, async (tx) => {
      const current = await this.flow.db.work(i.tenant_id, work.id, tx),
        now = await this.flow.conversation(current, tx);
      if (
        current.revision !== work.revision ||
        now.generation !== conv.generation ||
        now.ownership_epoch !== conv.ownership_epoch
      )
        throw new BusinessError('context_changed');
      await tx.query(
        "UPDATE business_work_items SET facts_ciphertext=$3,revision=revision+1,state='collecting',next_action='review_queried_facts',updated_at=now() WHERE tenant_id=$1 AND id=$2",
        [
          i.tenant_id,
          work.id,
          this.flow.db.seal(i.tenant_id, `work:${work.id}`, facts),
        ],
      );
      await tx.query(
        "UPDATE business_instructions SET state='completed',checkpoint='facts_ready' WHERE tenant_id=$1 AND id=$2 AND state='running'",
        [i.tenant_id, i.id],
      );
      await this.flow.db.audit(
        tx,
        i.tenant_id,
        'instruction.facts_ready',
        i.id,
        { work_item_id: work.id, observations: facts.source_refs },
      );
    });
  }
  private async message(
    i: InstructionRow,
    content: string,
    missing: string[] | null,
    original?: CommandRow,
  ) {
    const work = await this.flow.db.work(i.tenant_id, i.work_item_id),
      snapshot = await this.flow.replyDispatchSnapshot(work, content, {
        execution_origin: 'operator_directed',
        policy_version: 'operator-instruction-v1',
      });
    const priorPayload = original ? this.executor.payload(original) : null;
    if (priorPayload?.snapshot.readonly_context) snapshot.readonly_context = priorPayload.snapshot.readonly_context;
    await this.flow.db.transaction(i.tenant_id, async (tx) => {
      const prior = (
        await tx.query(
          'SELECT id FROM business_commands WHERE tenant_id=$1 AND instruction_id=$2',
          [i.tenant_id, i.id],
        )
      ).rows[0];
      if (prior) return;
      const current = await this.flow.db.work(i.tenant_id, work.id, tx);
      this.operator.version(current, i.expected_work_revision);
      const conv = await this.flow.conversation(current, tx);
      if (
        conv.mode === 'shadow' ||
        conv.control === 'paused' ||
        conv.generation !== snapshot.generation ||
        conv.ownership_epoch !== snapshot.ownership_epoch
      )
        throw new BusinessError('context_changed');
      if (original) {
        const locked = await this.executor.get(i.tenant_id, original.id, tx);
        if (locked.sent_at || !['failed', 'blocked', 'suppressed', 'cancelled_before_send'].includes(locked.state))
          throw new BusinessError('notification_not_safe_to_retry');
        await tx.query("UPDATE business_commands SET state='cancelled_before_send',reason_code='notification_replaced' WHERE tenant_id=$1 AND id=$2", [i.tenant_id, original.id]);
      }
      const command = randomUUID(),
        question = missing ? randomUUID() : undefined,
        payload: CommandPayload = {
          snapshot,
          plan_hash: stableHash(snapshot),
          origin_ref: randomUUID().replaceAll('-', ''),
          ...(question ? { question_id: question } : {}),
          ...(priorPayload?.notification_kind ? { notification_kind: priorPayload.notification_kind } : {}),
        };
      await tx.query(
        `INSERT INTO business_commands(id,tenant_id,work_item_id,connection_id,operation,instruction_id,logical_key,input_hash,payload_ciphertext,reconcile_deadline,parent_command_id) VALUES($1,$2,$3,$4,$9,$5,$6,$7,$8,now()+interval '15 minutes',$10)`,
        [
          command,
          i.tenant_id,
          work.id,
          work.connection_id,
          i.id,
          `instruction:${i.id}:message`,
          stableHash(payload),
          this.flow.db.seal(i.tenant_id, `command:${command}`, payload),
          original?.operation ?? 'conversation.message.create',
          original?.parent_command_id ?? null,
        ],
      );
      if (question)
        await tx.query(
          `INSERT INTO business_questions(id,tenant_id,work_item_id,instruction_id,command_id,missing_fields,checkpoint) VALUES($1,$2,$3,$4,$5,$6,'query_facts')`,
          [
            question,
            i.tenant_id,
            work.id,
            i.id,
            command,
            JSON.stringify(missing),
          ],
        );
      await tx.query(
        "UPDATE business_instructions SET checkpoint='await_message_creation' WHERE tenant_id=$1 AND id=$2",
        [i.tenant_id, i.id],
      );
      await this.flow.db.enqueue(
        tx,
        i.tenant_id,
        'command',
        command,
        `command:${command}`,
      );
    });
  }
  private async fail(i: InstructionRow, code: string) {
    await this.flow.db.transaction(i.tenant_id, async (tx) => {
      await tx.query(
        "UPDATE business_instructions SET state='failed',reason_code=$3 WHERE tenant_id=$1 AND id=$2 AND state IN ('queued','running')",
        [i.tenant_id, i.id, code],
      );
      await this.flow.attention(
        tx,
        await this.flow.db.work(i.tenant_id, i.work_item_id, tx),
        code,
        'review_instruction',
      );
    });
  }
  private parameters(action: InstructionAction, value: unknown) {
    const allowed: Record<InstructionAction, string[]> = {
      query_facts: [],
      ask_customer: ['text', 'missing_fields'],
      revise_plan: [],
      approve_plan: ['plan_id', 'plan_version', 'snapshot_hash'],
      reject_plan: ['plan_id', 'plan_version', 'snapshot_hash'],
      execute_once: ['plan_id', 'plan_version', 'snapshot_hash'],
      take_over: [],
      send_reply_once: ['text'],
      resume_automation: [],
      reconcile: ['command_id'],
      retry_notification: ['command_id', 'expected_text_hash'],
      close_work_item: ['resolution_code', 'evidence_ref'],
    };
    const p = object(value, allowed[action]);
    for (const key of allowed[action]) {
      if (key === 'evidence_ref' && p[key] === undefined) continue;
      if (key === 'plan_version') integer(p[key], 1);
      else if (key === 'missing_fields') {
        const fields = stringArray(p[key], 10);
        if (
          !fields.length ||
          fields.some(
            (f) =>
              ![
                'order_locator',
                'line_id',
                'quantity',
                'description',
                'evidence_ids',
                'request_kind',
              ].includes(f),
          )
        )
          throw new BusinessError('invalid_missing_fields', 400);
      } else text(p[key], key === 'text' ? 20000 : 512);
    }
  }
}
