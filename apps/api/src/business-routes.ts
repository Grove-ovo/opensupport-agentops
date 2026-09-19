import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  BusinessError,
  object,
  text,
  integer,
  choice,
  type WorkflowService,
  type WorkflowOperatorService,
  type WorkflowInstructionService,
  type ReplyService,
  type OperatorContext,
  type BusinessProfile,
} from '@opensupport/business-runtime';
import type { OperatorAccess } from './contracts.js';
export interface BusinessManagement {
  flow: WorkflowService;
  operator: WorkflowOperatorService;
  reply: ReplyService;
  instructions: WorkflowInstructionService;
}
type Scoped = {
  Querystring: { tenant_id: string; state?: string };
  Params: { id: string; plan?: string };
};
const uuid = (v: unknown) => {
  const id = text(v, 36);
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(id)
  )
    throw new BusinessError('invalid_schema', 400);
  return id;
};
export async function registerBusinessRoutes(
  app: FastifyInstance,
  services: BusinessManagement,
  access: OperatorAccess,
) {
  app.addHook('preValidation', async (r, reply) => {
    await access.requireSession(r, reply);
    const q = object(r.query, ['tenant_id', 'state']);
    access.assertTenant(r, uuid(q.tenant_id));
    if (q.state !== undefined)
      choice(q.state, [
        'collecting',
        'waiting_customer',
        'waiting_reply',
        'waiting_approval',
        'executing',
        'waiting_external',
        'needs_attention',
        'closed',
      ]);
    const params = object(r.params);
    for (const value of Object.values(params)) uuid(value);
    const principal = access.principal(r);
    if (
      r.method === 'GET' &&
      !principal.permissions.some((permission) =>
        [
          'work_items.read',
          'work_items.manage',
          'aftersales.propose',
          'aftersales.approve',
          'conversation.reply.send',
        ].includes(permission),
      )
    )
      throw new BusinessError('forbidden', 403);
    if (r.method !== 'GET') await access.requireCsrf(r, reply);
  });
  app.setErrorHandler((e, _r, reply) => {
    const status =
      e instanceof BusinessError
        ? e.statusCode
        : typeof e === 'object' &&
            e !== null &&
            'statusCode' in e &&
            typeof e.statusCode === 'number' &&
            [400, 401, 403, 404, 409, 422].includes(e.statusCode)
          ? e.statusCode
          : 503;
    void reply
      .status(status)
      .send({
        error: {
          code:
            e instanceof BusinessError
              ? e.code
              : status === 401
                ? 'authentication_required'
                : status === 403
                  ? 'forbidden'
                  : status === 400
                    ? 'invalid_schema'
                    : 'dependency_unavailable',
        },
      });
  });
  const context = (r: FastifyRequest): OperatorContext => {
    const p = access.principal(r),
      key = text(r.headers['idempotency-key'], 256);
    if (!/^[A-Za-z0-9._:-]+$/u.test(key))
      throw new BusinessError('idempotency_key_required', 400);
    return {
      tenant_id: (r.query as Scoped['Querystring']).tenant_id,
      actor_id: p.subject,
      // 只下发**权限**,不下发角色名。Admin 身份不构成业务授权:
      // `aftersales.approve` 不在 Admin 的派生权限中,因此管理员无法批准业务方案(§3.3、§5.3)。
      roles: p.permissions,
      idempotency_key: key,
      authority_expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    };
  };
  const body = (r: FastifyRequest, allowed: string[]) =>
    object(r.body, allowed);
  app.get<Scoped>('/api/v1/work-items', async (r) =>
    services.flow.list(r.query.tenant_id, r.query.state),
  );
  app.get<Scoped>('/api/v1/work-items/:id', async (r) =>
    services.flow.detail(r.query.tenant_id, r.params.id),
  );
  app.get<Scoped>('/api/v1/work-items/:id/plans/:plan', async (r) =>
    services.operator.getPlan(r.query.tenant_id, r.params.id, r.params.plan!),
  );
  app.patch<Scoped>('/api/v1/work-items/:id/facts', async (r) => {
    const b = body(r, ['expected_revision', 'facts', 'reason']);
    return services.operator.reviseFacts(context(r), r.params.id, {
      expected_revision: integer(b.expected_revision, 1),
      facts: b.facts,
      reason: text(b.reason, 1000),
    });
  });
  app.post<Scoped>('/api/v1/work-items/:id/plans', async (r) => {
    const b = body(r, [
      'expected_revision',
      'notification_template',
      'expected_plan_version',
    ]);
    return services.operator.propose(context(r), r.params.id, {
      expected_revision: integer(b.expected_revision, 1),
      ...(b.notification_template !== undefined
        ? {
            notification_template:
              b.notification_template === null
                ? null
                : text(b.notification_template, 1000),
          }
        : {}),
      ...(b.expected_plan_version !== undefined
        ? { expected_plan_version: integer(b.expected_plan_version, 1) }
        : {}),
    });
  });
  // ---------------------------------------------------------------------------
  // 回复路径(指令 §4.1、§4.2):辅助卡片是读模型,草稿是唯一发送内容。
  // 该路径没有审批与"退回拟案"。
  // ---------------------------------------------------------------------------
  app.get<Scoped>('/api/v1/work-items/:id/assist-card', async (r) =>
    services.reply.assistCard(r.query.tenant_id, r.params.id),
  );
  app.get<Scoped>('/api/v1/work-items/:id/reply-drafts', async (r) => ({
    active: await services.reply.activeDraft(r.query.tenant_id, r.params.id),
    drafts: await services.reply.listDrafts(r.query.tenant_id, r.params.id),
  }));
  app.post<Scoped>('/api/v1/work-items/:id/reply-drafts', async (r) => {
    const b = body(r, ['body', 'expected_draft_version']);
    return services.reply.saveDraft(context(r), r.params.id, {
      body: text(b.body, 20000),
      ...(b.expected_draft_version !== undefined
        ? { expected_draft_version: integer(b.expected_draft_version, 1) }
        : {}),
    });
  });
  app.post<Scoped>(
    '/api/v1/work-items/:id/reply-drafts/:draft/send',
    async (r) => {
      const b = body(r, ['expected_draft_version', 'expected_draft_hash']);
      return services.reply.sendDraft(context(r), r.params.id, {
        expected_draft_version: integer(b.expected_draft_version, 1),
        expected_draft_hash: text(b.expected_draft_hash, 64),
      });
    },
  );
  app.post<Scoped>(
    '/api/v1/work-items/:id/reply-drafts/:draft/discard',
    async (r) => {
      const b = body(r, ['expected_draft_version']);
      return services.reply.discardDraft(context(r), r.params.id, {
        expected_draft_version: integer(b.expected_draft_version, 1),
      });
    },
  );
  // 辅助卡纠错入口:给 AI 的调查反馈,不是对客回复,也不直接改事实。
  app.get<Scoped>('/api/v1/work-items/:id/requeries', async (r) =>
    services.reply.listRequery(r.query.tenant_id, r.params.id),
  );
  app.post<Scoped>('/api/v1/work-items/:id/requeries', async (r) => {
    const b = body(r, ['note', 'focus']);
    return services.reply.requestRequery(context(r), r.params.id, {
      note: text(b.note, 2000),
      ...(b.focus === undefined || b.focus === null
        ? {}
        : { focus: text(b.focus, 200) }),
    });
  });
  app.post<Scoped>('/api/v1/work-items/:id/plans/:plan/decision', async (r) => {
    const b = body(r, [
      'expected_plan_version',
      'expected_snapshot_hash',
      'decision',
      'reason',
    ]);
    await services.operator.getPlan(
      r.query.tenant_id,
      r.params.id,
      r.params.plan!,
    );
    return services.operator.decide(context(r), r.params.plan!, {
      expected_plan_version: integer(b.expected_plan_version, 1),
      expected_snapshot_hash: text(b.expected_snapshot_hash, 64),
      decision: choice(b.decision, ['approve', 'reject']),
      reason: text(b.reason, 1000),
    });
  });
  app.post<Scoped>('/api/v1/work-items/:id/control', async (r) => {
    const b = body(r, ['expected_revision', 'action', 'reason']);
    return services.operator.control(context(r), r.params.id, {
      expected_revision: integer(b.expected_revision, 1),
      action: choice(b.action, ['take_over', 'resume_automation', 'pause']),
      reason: text(b.reason, 1000),
    });
  });
  app.post<Scoped>('/api/v1/work-items/:id/mode', async r=>{
    const b=body(r,['expected_revision','expected_conversation_revision','mode','reason']);
    return services.operator.setMode(context(r),r.params.id,{expected_revision:integer(b.expected_revision,1),
      expected_conversation_revision:text(b.expected_conversation_revision),mode:choice(b.mode,['shadow','assist','auto']),reason:text(b.reason,1000)});
  });
  app.post<Scoped>('/api/v1/work-items/:id/transition', async (r) => {
    const b = body(r, [
      'expected_revision',
      'action',
      'reason',
      'resolution_code',
      'target_work_item_id',
      'target_owner',
      'evidence_ref',
    ]);
    return services.operator.transition(context(r), r.params.id, {
      expected_revision: integer(b.expected_revision, 1),
      // 主管在权限内改派负责人(指令 §3.2、§11.4);权限在服务层校验。
      action: choice(b.action, [
        'close',
        'reopen',
        'merge',
        'claim',
        'reassign',
      ]),
      reason: text(b.reason, 1000),
      ...(b.resolution_code
        ? { resolution_code: text(b.resolution_code) }
        : {}),
      ...(b.target_work_item_id
        ? { target_work_item_id: uuid(b.target_work_item_id) }
        : {}),
      // null 表示退回未分配,由队列继续承载。
      ...(b.target_owner === undefined
        ? {}
        : { target_owner: b.target_owner === null ? null : text(b.target_owner, 256) }),
      ...(b.evidence_ref ? { evidence_ref: text(b.evidence_ref) } : {}),
    });
  });
  app.post<Scoped>('/api/v1/work-items/:id/instructions', async (r, reply) => {
    const b = body(r, ['expected_revision', 'action', 'reason', 'parameters']);
    const result = await services.instructions.submit(context(r), r.params.id, {
      expected_revision: integer(b.expected_revision, 1),
      action: choice(b.action, [
        'query_facts',
        'ask_customer',
        'revise_plan',
        'approve_plan',
        'reject_plan',
        'take_over',
        'execute_once',
        'send_reply_once',
        'resume_automation',
        'reconcile',
        'retry_notification',
        'close_work_item',
      ]),
      reason: text(b.reason, 1000),
      parameters: object(b.parameters),
    });
    return reply.status(202).send(result);
  });
  app.post<Scoped>('/api/v1/work-items/:id/tracking', async r => {
    const b = body(r, ['tracking_id', 'expected_version_hash', 'action', 'reason']);
    return services.operator.manageTracking(context(r), r.params.id, {
      tracking_id: uuid(b.tracking_id), expected_version_hash: text(b.expected_version_hash, 64),
      action: choice(b.action, ['continue', 'stop']), reason: text(b.reason, 1000),
    });
  });
  app.post<Scoped>(
    '/api/v1/work-items/:id/evidence',
    { bodyLimit: 14_000_000 },
    async (r, reply) => {
      const b = body(r, ['mime', 'content_base64']);
      const encoded = text(b.content_base64, 13_981_020);
      if (
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
          encoded,
        )
      )
        throw new BusinessError('invalid_schema', 400);
      return reply
        .status(201)
        .send(
          await services.operator.uploadEvidence(
            context(r),
            r.params.id,
            Buffer.from(encoded, 'base64'),
            choice(b.mime, ['image/jpeg', 'image/png']),
          ),
        );
    },
  );
  app.get<{ Querystring: Scoped['Querystring']; Params: { id: string; evidence: string } }>(
    '/api/v1/work-items/:id/evidence/:evidence', async (r, reply) => {
      const rows = await services.flow.evidence(r.query.tenant_id, r.params.id, [r.params.evidence]);
      const item = rows[0]!;
      const bytes = Buffer.from(services.flow.db.open<string>(r.query.tenant_id, `evidence:${item.id}`, item.ciphertext), 'base64');
      return reply.header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff')
        .header('Content-Disposition', `inline; filename="evidence.${item.mime === 'image/png' ? 'png' : 'jpg'}"`)
        .type(item.mime).send(bytes);
    });
  app.post<Scoped>('/api/v1/connections/:id/business-profile', async (r) => {
    const b = body(r, ['expected_config_version', 'profile', 'enable_write']);
    if (typeof b.enable_write !== 'boolean')
      throw new BusinessError('invalid_schema', 400);
    return services.operator.publishProfile(context(r), r.params.id, {
      expected_config_version: integer(b.expected_config_version, 1),
      profile: object(b.profile) as unknown as BusinessProfile,
      enable_write: b.enable_write,
    });
  });
}
