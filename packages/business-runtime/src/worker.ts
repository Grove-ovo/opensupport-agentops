import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { WorkflowExecutor } from './executor.js';
import { BusinessError } from './validation.js';
import type { WorkItem } from './types.js';
import { WorkflowPlanner } from './planner.js';
import { WorkflowOperatorService } from './operator-service.js';

interface Job {
  id: string;
  tenant_id: string;
  kind: string;
  resource_id: string;
  lease_token: string;
  attempts: number;
}
/** Job leases only schedule work. The executor separately fences every effect. */
export class BusinessWorkflowWorker {
  constructor(
    readonly executor: WorkflowExecutor,
    readonly instruction?: (tenant: string, id: string) => Promise<void>,
  ) {}
  get flow() {
    return this.executor.flow;
  }
  async tick(): Promise<boolean> {
    const token = randomUUID();
    const result = await this.flow.db.pool.query<Job>(
      `WITH candidate AS (
   SELECT id FROM business_jobs WHERE (state='queued' AND available_at<=now()) OR (state='running' AND lease_until<=now())
   ORDER BY available_at,created_at,id FOR UPDATE SKIP LOCKED LIMIT 1
  ) UPDATE business_jobs j SET state='running',lease_token=$1,lease_until=now()+interval '90 seconds',fence=fence+1,attempts=attempts+1
    FROM candidate c WHERE j.id=c.id RETURNING j.*`,
      [token],
    );
    const job = result.rows[0];
    if (!job) return false;
    try {
      switch (job.kind) {
        case 'event':
          await this.flow.processEvent(job.tenant_id, job.resource_id);
          await new WorkflowPlanner(new WorkflowOperatorService(this.flow)).processEvent(job.tenant_id, job.resource_id);
          break;
        case 'command':
          await this.executor.run(job.tenant_id, job.resource_id);
          break;
        case 'reconcile':
          await this.executor.reconcile(job.tenant_id, job.resource_id);
          break;
        case 'notification':
          await this.executor.notify(job.tenant_id, job.resource_id);
          break;
        case 'instruction':
          if (!this.instruction)
            throw new BusinessError('instruction_handler_unavailable');
          await this.instruction(job.tenant_id, job.resource_id);
          break;
        case 'tracking':
          await this.track(job.tenant_id, job.resource_id);
          break;
        case 'callback':
          await this.callback(job.tenant_id, job.resource_id);
          break;
        default:
          throw new BusinessError('unsupported_job');
      }
      await this.flow.db.pool.query(
        "UPDATE business_jobs SET state='completed',lease_token=NULL,lease_until=NULL,error_code=NULL WHERE id=$1 AND lease_token=$2 AND state='running'",
        [job.id, token],
      );
    } catch (e) {
      const code =
        e instanceof BusinessError ? e.code : 'dependency_unavailable';
      await this.flow.db.transaction(job.tenant_id, async (tx) => {
        const changed = await tx.query(
          `UPDATE business_jobs SET state=$3,available_at=now()+interval '15 seconds',lease_token=NULL,lease_until=NULL,error_code=$4 WHERE id=$1 AND lease_token=$2 AND state='running' RETURNING id`,
          [
            job.id,
            token,
            job.attempts >= 5 ? 'needs_attention' : 'queued',
            code,
          ],
        );
        if (changed.rows.length && job.attempts >= 5) {
          if (job.kind === 'callback') await tx.query("UPDATE business_callbacks SET state='quarantined' WHERE tenant_id=$1 AND id=$2 AND state='pending'", [job.tenant_id, job.resource_id]);
          if (job.kind === 'event') {
            const works = (await tx.query<WorkItem>(
              "SELECT w.* FROM business_work_items w JOIN business_work_events e ON e.tenant_id=w.tenant_id AND e.work_item_id=w.id WHERE e.tenant_id=$1 AND e.event_id=$2 AND w.state='collecting' AND w.next_action='review_input'",
              [job.tenant_id, job.resource_id],
            )).rows;
            for (const work of works) await this.flow.attention(tx, work, code, 'contact_integration_owner');
          }
          const work = await this.jobWork(tx, job);
          if (work)
            await this.flow.attention(
              tx,
              work,
              code,
              job.kind === 'notification'
                ? 'retry_notification'
                : 'review_failed_job',
            );
          await this.flow.db.audit(
            tx,
            job.tenant_id,
            'job.needs_attention',
            job.id,
            { kind: job.kind, resource_id: job.resource_id, code },
          );
        }
      });
    }
    return true;
  }
  async run(signal: AbortSignal): Promise<void> {
    let maintenance = 0;
    while (!signal.aborted) {
      try {
        if (Date.now() >= maintenance) {
          await this.maintain();
          maintenance = Date.now() + 30000;
        }
        if (await this.tick()) continue;
      } catch {
        /* Keep the durable queue available after transient database outages. */
      }
      await pause(signal, 500);
    }
  }
  async maintain(): Promise<void> {
    const tenants = (
      await this.flow.db.pool.query<{ tenant_id: string }>(
        `SELECT DISTINCT tenant_id FROM business_work_items WHERE state<>'closed' UNION SELECT DISTINCT tenant_id FROM business_tracking WHERE state='tracking'`,
      )
    ).rows;
    for (const { tenant_id: tenant } of tenants)
      await this.flow.db.transaction(tenant, async (tx) => {
        const expired = (
          await tx.query<{ work_item_id: string; id: string }>(
            "UPDATE business_plans SET state='expired' WHERE tenant_id=$1 AND state='pending' AND expires_at<=now() RETURNING id,work_item_id",
            [tenant],
          )
        ).rows;
        for (const plan of expired)
          await this.flow.attention(
            tx,
            await this.flow.db.work(tenant, plan.work_item_id, tx),
            'approval_expired',
            'prepare_plan',
          );
        const instructions = (
          await tx.query<{ id: string; work_item_id: string }>(
            "UPDATE business_instructions SET state='expired',reason_code='instruction_expired' WHERE tenant_id=$1 AND state IN ('queued','running','waiting_customer') AND expires_at<=now() RETURNING id,work_item_id",
            [tenant],
          )
        ).rows;
        for (const i of instructions) {
          await tx.query(
            "UPDATE business_commands SET state='cancelled_before_send',reason_code='instruction_expired' WHERE tenant_id=$1 AND instruction_id=$2 AND state IN ('queued','prechecking')",
            [tenant, i.id],
          );
          await this.flow.attention(
            tx,
            await this.flow.db.work(tenant, i.work_item_id, tx),
            'instruction_expired',
            'review_instruction',
          );
        }
        const questions = (
          await tx.query<{
            id: string;
            work_item_id: string;
            instruction_id: string;
          }>(
            "SELECT * FROM business_questions WHERE tenant_id=$1 AND state='waiting' AND deadline_at<=now() FOR UPDATE",
            [tenant],
          )
        ).rows;
        for (const q of questions) {
          const pending = (
            await tx.query(
              `SELECT e.id FROM business_events e JOIN business_work_items w ON w.tenant_id=e.tenant_id AND w.connection_id=e.connection_id AND w.conversation_id=e.conversation_id WHERE w.tenant_id=$1 AND w.id=$2 AND e.state='queued' LIMIT 1`,
              [tenant, q.work_item_id],
            )
          ).rows;
          if (pending.length) continue;
          const work = await this.flow.db.work(tenant, q.work_item_id, tx);
          await tx.query(
            "UPDATE business_questions SET state='expired' WHERE id=$1 AND state='waiting'",
            [q.id],
          );
          await tx.query(
            "UPDATE business_instructions SET state='expired',reason_code='no_response' WHERE tenant_id=$1 AND id=$2 AND state='waiting_customer'",
            [tenant, q.instruction_id],
          );
          await this.flow.closeInTransaction(
            tx,
            work,
            'no_response',
            'service:business-worker',
            null,
          );
        }
        const commands = (
          await tx.query<{
            id: string;
            state: string;
            lease_until: Date | null;
          }>(
            `SELECT id,state,lease_until FROM business_commands WHERE tenant_id=$1 AND ((state IN ('sending','prechecking') AND lease_until<=now()) OR (state='queued' AND created_at<now()-interval '90 seconds'))`,
            [tenant],
          )
        ).rows;
        for (const c of commands)
          await this.flow.db.enqueue(
            tx,
            tenant,
            'command',
            c.id,
            `recover:${c.id}:${c.lease_until?.toISOString() ?? 'queued'}`,
          );
        const tracking = (
          await tx.query<{ id: string; due_at: Date; next_poll_at: Date }>(
            "SELECT id,due_at,next_poll_at FROM business_tracking WHERE tenant_id=$1 AND state='tracking' AND next_poll_at<=now() FOR UPDATE",
            [tenant],
          )
        ).rows;
        for (const t of tracking) {
          if (t.due_at.getTime() <= Date.now()) {
            await tx.query(
              "UPDATE business_tracking SET state='needs_attention' WHERE id=$1",
              [t.id],
            );
            await this.flow.db.audit(tx, tenant, 'tracking.deadline_reached', t.id, { next_action: 'review_tracking', reason_code: 'tracking_overdue' });
            continue;
          }
          await this.flow.db.enqueue(
            tx,
            tenant,
            'tracking',
            t.id,
            `tracking:${t.id}:${t.next_poll_at.toISOString()}`,
          );
          await tx.query(
            "UPDATE business_tracking SET next_poll_at=now()+interval '5 minutes' WHERE id=$1",
            [t.id],
          );
        }
      });
  }
  private async jobWork(tx: PoolClient, job: Job): Promise<WorkItem | null> {
    const table = ['command', 'reconcile', 'notification'].includes(job.kind)
      ? 'business_commands'
      : job.kind === 'instruction'
        ? 'business_instructions'
        : null;
    if (!table) return null;
    const row = (
      await tx.query<{ work_item_id: string }>(
        `SELECT work_item_id FROM ${table} WHERE tenant_id=$1 AND id=$2`,
        [job.tenant_id, job.resource_id],
      )
    ).rows[0];
    return row ? this.flow.db.work(job.tenant_id, row.work_item_id, tx) : null;
  }
  async track(tenant: string, id: string) {
    const tracking = (
      await this.flow.db.pool.query(
        'SELECT * FROM business_tracking WHERE tenant_id=$1 AND id=$2',
        [tenant, id],
      )
    ).rows[0];
    if (!tracking || tracking.state !== 'tracking') return;
    const command = await this.executor.get(tenant, tracking.command_id),
      plan = this.executor.payload(command).snapshot,
      work = await this.flow.db.work(tenant, command.work_item_id),
      connection = await this.flow.connection(tenant, command.connection_id),
      ctx = this.flow.callContext(work, connection, `reconcile:${command.id}`);
    const result = await this.flow.ports
      .business(ctx)
      .getRequest(ctx, {
        request_ref: tracking.resource_ref,
        customer_ref: {
          tenant_id: tenant,
          connection_id: command.connection_id,
          resource_type: 'customer',
          external_id: plan.customer_id!,
        },
      });
    if (!result.ok) throw new BusinessError(result.error.code);
    this.executor.matchRequest(command, plan, result.data);
    await this.flow.db.transaction(tenant, async (tx) => {
      const updated = await tx.query(
        "UPDATE business_tracking SET source_revision=$3,source_status=$4,state=$5 WHERE tenant_id=$1 AND id=$2 AND state='tracking' AND source_revision IS NOT DISTINCT FROM $6 AND source_status=$7 AND due_at=$8 RETURNING id",
        [
          tenant,
          id,
          result.data.source_version,
          result.data.source_status,
          ['completed', 'rejected', 'cancelled'].includes(result.data.status)
            ? 'stopped'
            : 'tracking',
          tracking.source_revision,
          tracking.source_status,
          tracking.due_at,
        ],
      );
      if (!updated.rows.length) return;
      await this.flow.db.audit(tx, tenant, 'tracking.observed', id, {
        observation_id: result.data.observation_id,
        status: result.data.status,
      });
    });
  }
  async callback(tenant: string, id: string) {
    await this.flow.db.transaction(tenant, async (tx) => {
      const callback = (
        await tx.query(
          "SELECT * FROM business_callbacks WHERE tenant_id=$1 AND id=$2 AND state='pending' FOR UPDATE",
          [tenant, id],
        )
      ).rows[0];
      if (!callback) return;
      const signal = this.flow.db.open<{event_type?: string;subject?: {external_id?: string}}>(tenant, `callback:${id}`, callback.payload_ciphertext);
      const resource = signal.event_type === 'aftersales.request.updated' ? signal.subject?.external_id ?? null : null;
      const command = (
        await tx.query(
          "SELECT id,state FROM business_commands WHERE tenant_id=$1 AND connection_id=$2 AND (logical_key=$3 OR ($4::text IS NOT NULL AND receipt->'resource_ref'->>'external_id'=$4)) AND operation='aftersales.request.create' AND sent_at IS NOT NULL",
          [tenant, callback.connection_id, callback.request_key, resource],
        )
      ).rows[0];
      if (!command) throw new BusinessError('callback_command_not_found');
      // Callback payloads are signals, never proof that money or a request changed.
      if (command.state === 'succeeded') {
        const t = (
          await tx.query(
            'SELECT id FROM business_tracking WHERE tenant_id=$1 AND command_id=$2',
            [tenant, command.id],
          )
        ).rows[0];
        if (t)
          await this.flow.db.enqueue(
            tx,
            tenant,
            'tracking',
            t.id,
            `callback-track:${id}`,
          );
      } else
        await this.flow.db.enqueue(
          tx,
          tenant,
          'reconcile',
          command.id,
          `callback:${id}`,
        );
      await tx.query(
        "UPDATE business_callbacks SET state='processed' WHERE id=$1",
        [id],
      );
    });
  }
}
async function pause(signal: AbortSignal, ms: number) {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
