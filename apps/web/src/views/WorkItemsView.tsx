import { useRef, useState } from 'react';
import { api } from '../api.js';
import { ConfirmDialog } from '../components/ConfirmDialog.js';
import { StatePanel } from '../components/StatePanel.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { useResource } from '../hooks/useResource.js';
import { useLocale } from '../locales/index.js';
import type {
  BusinessDetail,
  BusinessPlan,
  BusinessWork,
  OperatorPrincipal,
} from '../types.js';

interface WorkItemsViewProps {
  tenantId: string;
  principal: OperatorPrincipal;
}
const states = [
  'collecting',
  'waiting_customer',
  'waiting_approval',
  'executing',
  'waiting_external',
  'needs_attention',
  'closed',
];

export function WorkItemsView({ tenantId, principal }: WorkItemsViewProps) {
  const { t, translateDynamic } = useLocale();
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const list = useResource(`work-items:${tenantId}:${filter}`, () =>
    api.workItems(tenantId, filter),
  );
  const reload = () => list.reload();
  return (
    <div className="view-stack business-workspace">
      <section className="filter-bar">
        <label>
          {t('work.filter')}{' '}
          <select
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setSelected(null);
            }}
          >
            <option value="">{t('work.all')}</option>
            {states.map((s) => (
              <option key={s} value={s}>
                {translateDynamic(`status.${s}`) ?? s}
              </option>
            ))}
          </select>
        </label>
        <button className="button button-secondary" onClick={reload}>
          {t('work.refresh')}
        </button>
      </section>
      {list.error ? (
        <StatePanel
          kind="error"
          title={t(list.stale ? 'work.stale' : 'work.unavailable')}
          detail={list.error}
          onRetry={reload}
        />
      ) : null}
      {!list.data && list.loading ? (
        <StatePanel kind="loading" title={t('work.loading')} />
      ) : null}
      {list.data?.length === 0 ? (
        <StatePanel kind="empty" title={t('work.empty')} />
      ) : null}
      <div className="business-layout">
        <section className="panel table-panel" aria-label={t('nav.work-items')}>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('work.task')}</th>
                  <th>{t('work.state')}</th>
                  <th>{t('work.owner')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data?.map((w) => (
                  <tr
                    key={w.id}
                    className={selected === w.id ? 'selected' : ''}
                  >
                    <td>
                      <button
                        className="button button-secondary"
                        onClick={() => setSelected(w.id)}
                      >
                        {translateDynamic(`work.kind.${w.kind}`) ?? w.kind} ·{' '}
                        {w.id.slice(0, 8)}
                      </button>
                      <small>
                        {w.facts.order_locator ?? w.facts.order_id ?? '—'}
                      </small>
                    </td>
                    <td>
                      <StatusBadge value={w.state} />
                    </td>
                    <td>{w.owner_user ?? w.owner_queue}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted business-caption">{t('work.limit')}</p>
        </section>
        {selected ? (
          <WorkDetail
            key={`${tenantId}:${selected}`}
            tenantId={tenantId}
            id={selected}
            principal={principal}
            onChanged={reload}
          />
        ) : (
          <StatePanel kind="empty" title={t('work.select')} />
        )}
      </div>
    </div>
  );
}

function WorkDetail({
  tenantId,
  id,
  principal,
  onChanged,
}: WorkItemsViewProps & { id: string; onChanged(): void }) {
  const { t } = useLocale();
  const detail = useResource(`work:${tenantId}:${id}`, () =>
    api.workItem(tenantId, id),
  );
  const refresh = () => {
    detail.reload();
    onChanged();
  };
  return (
    <section className="panel business-detail">
      <header className="panel-header">
        <h2>{t('work.detail')}</h2>
        <button className="button button-secondary" onClick={refresh}>
          {t('work.refresh')}
        </button>
      </header>
      {detail.error ? (
        <StatePanel
          kind="error"
          title={t(detail.stale ? 'work.stale' : 'work.unavailable')}
          detail={detail.error}
          onRetry={refresh}
        />
      ) : null}
      {!detail.data && detail.loading ? (
        <StatePanel kind="loading" title={t('work.loading')} />
      ) : null}
      {detail.data ? (
        <TaskEditor
          key={`${detail.data.work.revision}:${detail.data.conversation.revision}`}
          tenantId={tenantId}
          principal={principal}
          data={detail.data}
          disabled={detail.loading || !!detail.error}
          onChanged={refresh}
        />
      ) : null}
    </section>
  );
}

type ConfirmedAction = {
  label: string;
  detail: string;
  run(): Promise<unknown>;
};
function TaskEditor({
  tenantId,
  principal,
  data,
  disabled,
  onChanged,
}: WorkItemsViewProps & {
  data: BusinessDetail;
  disabled: boolean;
  onChanged(): void;
}) {
  const { t, translateDynamic } = useLocale(),
    w = data.work;
  const label = (value: string) =>
    translateDynamic(`work.value.${value}`) ?? value;
  const [reason, setReason] = useState('');
  const [mode, setMode] = useState(data.conversation.mode);
  const [reply, setReply] = useState(w.facts.reply_draft ?? '');
  const [missingFields, setMissingFields] = useState((w.facts.missing_fields ?? []).join(', '));
  const [handoffEvidence, setHandoffEvidence] = useState('');
  const [facts, setFacts] = useState<BusinessWork['facts']>({ ...w.facts });
  const [planId, setPlanId] = useState(data.plans[0]?.id ?? '');
  const [pending, setPending] = useState<ConfirmedAction | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const can = (role: string) =>
    principal.admin || principal.roles.includes(role);
  const closed = w.state === 'closed',
    blocked = disabled || busy;
  const act = (
    label: string,
    action: Parameters<typeof api.businessAction>[2],
    body: Record<string, unknown>,
    detail = t('work.confirm.detail'),
  ) => {
    const key = crypto.randomUUID();
    setError(null);
    setPending({
      label,
      detail,
      run: () =>
        api.businessAction(
          tenantId,
          w.id,
          action,
          { expected_revision: w.revision, ...body },
          key,
        ),
    });
  };
  const apply = async () => {
    if (!pending || running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await pending.run();
      setPending(null);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('work.failed'));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const instruction = (
    action: string,
    parameters: Record<string, unknown> = {},
  ) => act(t('work.query'), 'instructions', { action, parameters, reason });
  const field = (
    key: 'order_locator' | 'line_id' | 'description',
    label: string,
  ) => (
    <label>
      {label}
      <input
        value={facts[key] ?? ''}
        onChange={(e) => setFacts({ ...facts, [key]: e.target.value })}
      />
    </label>
  );
  return (
    <div className="business-detail-body">
      <div className="business-status">
        <StatusBadge value={w.state} />
        <StatusBadge value={data.conversation.control} />
        <StatusBadge value={data.conversation.mode} />
      </div>
      <dl className="key-values">
        <div>
          <dt>{t('work.owner')}</dt>
          <dd>{w.owner_user ?? w.owner_queue}</dd>
        </div>
        <div>
          <dt>{t('work.next')}</dt>
          <dd>{label(w.next_action)}</dd>
        </div>
        <div>
          <dt>{t('work.reason')}</dt>
          <dd>{w.reason_code ?? '—'}</dd>
        </div>
        <div>
          <dt>{t('work.due')}</dt>
          <dd>{new Date(w.due_at).toLocaleString()}</dd>
        </div>
      </dl>
      {data.conversation.mode === 'shadow' ? (
        <p className="business-notice">{t('work.shadow')}</p>
      ) : null}
      <label>
        {t('work.action.reason')}
        <input
          value={reason}
          maxLength={1000}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <fieldset
        disabled={blocked || !reason.trim()}
        className="business-controls"
      >
        <legend>{t('work.control')}</legend>
        {can('connections.manage') ? (
          <>
            <label>
              {t('work.mode')}
              <select value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="shadow">Shadow</option>
                <option value="assist">Assist</option>
                <option value="auto">Auto</option>
              </select>
            </label>
            <button
              className="button button-secondary"
              disabled={mode === data.conversation.mode}
              onClick={() =>
                act(
                  t('work.mode.apply'),
                  'mode',
                  {
                    mode,
                    reason,
                    expected_conversation_revision: data.conversation.revision,
                  },
                  t('work.mode.detail'),
                )
              }
            >
              {t('work.mode.apply')}
            </button>
          </>
        ) : null}
        {can('conversation.control') ? (
          <>
            <button
              className="button button-secondary"
              onClick={() =>
                act(t('work.takeover'), 'control', {
                  action: 'take_over',
                  reason,
                })
              }
            >
              {t('work.takeover')}
            </button>
            <button
              className="button button-secondary"
              onClick={() =>
                act(
                  t('work.resume'),
                  'control',
                  { action: 'resume_automation', reason },
                  t('work.resume.detail'),
                )
              }
            >
              {t('work.resume')}
            </button>
          </>
        ) : null}
        {can('work_items.manage') && !closed ? (
          <button
            className="button button-secondary"
            onClick={() => instruction('query_facts')}
          >
            {t('work.query')}
          </button>
        ) : null}
      </fieldset>
      {can('work_items.manage') && !closed ? (
        <fieldset disabled={blocked || !reason.trim()}>
          <legend>{t('work.owner')}</legend>
          <button className="button button-secondary" onClick={() => act(t('work.claim'), 'transition', { action: 'claim', reason })}>{t('work.claim')}</button>
          <label>{t('work.handoff.evidence')}<input value={handoffEvidence} onChange={e => setHandoffEvidence(e.target.value)} /></label>
          <button className="button button-secondary" disabled={!handoffEvidence.trim() || !w.owner_user}
            onClick={() => act(t('work.handoff.close'), 'transition', { action: 'close', resolution_code: 'manual_handoff', evidence_ref: handoffEvidence, reason })}>{t('work.handoff.close')}</button>
        </fieldset>
      ) : null}
      <fieldset disabled={blocked || closed || !can('aftersales.propose')}>
        <legend>{t('work.facts')}</legend>
        {w.facts.query_result?.order ? (
          <section className="business-record">
            <strong>{w.facts.query_result.order.display_number}</strong>
            <StatusBadge value={w.facts.query_result.order.order_status} />
            <StatusBadge
              value={w.facts.query_result.order.fulfillment_status}
            />
            <p>
              {new Date(w.facts.query_result.order.fetched_at).toLocaleString()}
            </p>
            {w.facts.query_result.order.lines.map((line) => (
              <p key={line.order_line_ref.external_id}>
                {line.name} · {line.order_line_ref.external_id} ·{' '}
                {t('work.quantity')}: {line.available_quantity ?? '—'}
              </p>
            ))}
            {(w.facts.query_result.shipments ?? []).map((s, index) => (
              <p key={index}>
                <StatusBadge value={s.status} />
                {s.tracking_masked ?? ''}
              </p>
            ))}
          </section>
        ) : null}
        {w.facts.query_result?.request ? (
          <p>{w.facts.query_result.request.customer_visible_number ?? '—'} · {w.facts.query_result.request.source_status}</p>
        ) : null}
        {w.facts.query_result?.policy_version ? (
          <p>{w.facts.query_result.policy_version} · {(w.facts.query_result.sources ?? []).join(', ')}</p>
        ) : null}
        {w.facts.missing_fields?.length ? <p>{w.facts.missing_fields.map(label).join('、')}</p> : null}
        <div className="form-grid">
          {field('order_locator', t('work.order'))}
          {field('line_id', t('work.line'))}
          <label>
            {t('work.quantity')}
            <input
              type="number"
              min={1}
              step={1}
              value={facts.quantity ?? ''}
              onChange={(e) =>
                setFacts({
                  ...facts,
                  quantity: e.target.value ? Number(e.target.value) : undefined,
                })
              }
            />
          </label>
          <label>
            {t('work.request.kind')}
            <select
              value={facts.request_kind ?? ''}
              onChange={(e) =>
                setFacts({
                  ...facts,
                  request_kind: e.target
                    .value as BusinessWork['facts']['request_kind'],
                })
              }
            >
              <option value="">{t('work.choose')}</option>
              <option value="return_request">{t('work.return')}</option>
              <option value="damage_review">{t('work.damage.review')}</option>
            </select>
          </label>
        </div>
        {field('description', t('work.description'))}
        <label>
          {t('work.evidence.ids')}
          <input
            value={(facts.evidence_ids ?? []).join(', ')}
            onChange={(e) =>
              setFacts({
                ...facts,
                evidence_ids: e.target.value
                  .split(',')
                  .map((v) => v.trim())
                  .filter(Boolean),
              })
            }
          />
        </label>
        {can('aftersales.propose') ? <label>{t('work.upload')}
          <input type="file" accept="image/png,image/jpeg" onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            if (!['image/png', 'image/jpeg'].includes(file.type) || !file.size || file.size > 10485760) {
              setError(t('work.upload.invalid')); return;
            }
            const key = crypto.randomUUID();
            setPending({ label: t('work.upload'), detail: `${file.name} · ${t('work.upload.detail')}`, run: async () => {
              const content = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
                reader.onerror = () => reject(new Error(t('work.upload.invalid')));
                reader.readAsDataURL(file);
              });
              const result = await api.uploadBusinessEvidence(tenantId, w.id, file.type, content, key);
              await api.businessAction(tenantId, w.id, 'facts', { expected_revision: w.revision,
                facts: { evidence_ids: [...new Set([...(w.facts.evidence_ids ?? []), result.id])] }, reason: reason || t('work.upload') }, `${key}:attach`);
            } });
          }} />
        </label> : null}
        {(w.facts.evidence_ids ?? []).map(id => <p key={id}><a href={api.businessEvidenceUrl(tenantId, w.id, id)} target="_blank" rel="noreferrer">{t('work.evidence.view')} · {id}</a></p>)}
        {error && !pending ? <p className="form-error" role="alert">{error}</p> : null}
        <button
          className="button button-secondary"
          disabled={!reason.trim()}
          onClick={() => {
            const edited = Object.fromEntries(
              Object.entries(facts).filter(
                ([k, v]) =>
                  [
                    'order_locator',
                    'order_id',
                    'line_id',
                    'quantity',
                    'description',
                    'request_kind',
                    'resolution_preference',
                    'evidence_ids',
                    'missing_fields',
                  ].includes(k) &&
                  v !== '' &&
                  v !== undefined,
              ),
            );
            act(t('work.save.facts'), 'facts', { facts: edited, reason });
          }}
        >
          {t('work.save.facts')}
        </button>
      </fieldset>
      <fieldset
        disabled={blocked || closed || data.conversation.mode === 'shadow'}
      >
        <legend>{t('work.propose')}</legend>
        {can('aftersales.propose') ? (
          <button
            className="button button-secondary"
            onClick={() =>
              act(
                t('work.propose.business'),
                'plans',
                {},
                t('work.propose.detail'),
              )
            }
          >
            {t('work.propose.business')}
          </button>
        ) : null}
        {can('conversation.reply.approve') ? (
          <>
            <label>
              {t('work.reply')}
              <textarea
                value={reply}
                maxLength={20000}
                onChange={(e) => setReply(e.target.value)}
              />
            </label>
            <button
              className="button button-secondary"
              disabled={!reply.trim()}
              onClick={() =>
                act(
                  t('work.propose.reply'),
                  'plans',
                  { reply_text: reply },
                  t('work.propose.detail'),
                )
              }
            >
              {t('work.propose.reply')}
            </button>
            <label>{t('work.ask.fields')}<input value={missingFields} onChange={e => setMissingFields(e.target.value)} /></label>
            <button className="button button-secondary" disabled={!reason.trim() || !reply.trim() || !missingFields.trim()}
              onClick={() => act(t('work.ask'), 'instructions', { action: 'ask_customer', parameters: { text: reply,
                missing_fields: missingFields.split(',').map(v => v.trim()).filter(Boolean) }, reason })}>{t('work.ask')}</button>
            {data.conversation.control === 'human_owned' ? <button className="button button-secondary" disabled={!reason.trim() || !reply.trim()}
              onClick={() => act(t('work.send.once'), 'instructions', { action: 'send_reply_once', parameters: { text: reply }, reason })}>{t('work.send.once')}</button> : null}
          </>
        ) : null}
      </fieldset>
      <section>
        <h3>{t('work.plans')}</h3>
        {data.plans.length ? (
          <>
            <label>
              {t('work.plan.version')}
              <select
                value={planId}
                onChange={(e) => setPlanId(e.target.value)}
              >
                {data.plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.version} · {p.state}
                  </option>
                ))}
              </select>
            </label>
            <PlanReview
              key={planId}
              tenantId={tenantId}
              workId={w.id}
              planId={planId}
              principal={principal}
              disabled={blocked || closed}
              reason={reason}
              onDecision={(plan, decision) => {
                const key = crypto.randomUUID();
                setError(null);
                setPending({
                  label: t(
                    decision === 'approve' ? 'work.approve' : 'work.reject',
                  ),
                  detail:
                    plan.kind === 'public_reply'
                      ? t('work.confirm.reply')
                      : t('work.confirm.business'),
                  run: () =>
                    api.businessDecision(
                      tenantId,
                      w.id,
                      plan.id,
                      {
                        expected_plan_version: plan.version,
                        expected_snapshot_hash: plan.snapshot_hash,
                        decision,
                        reason,
                      },
                      key,
                    ),
                });
              }}
            />
          </>
        ) : (
          <p className="muted">{t('work.plans.empty')}</p>
        )}
      </section>
      <section>
        <h3>{t('work.commands')}</h3>
        <p className="muted">{t('work.commands.detail')}</p>
        {data.commands.length === 0 ? (
          <p>{t('work.none')}</p>
        ) : (
          data.commands.map((command) => (
            <div className="business-record" key={command.id}>
              <strong>{label(command.operation)}</strong>
              <StatusBadge value={command.state} />
              <p>
                {command.reason_code ??
                  command.receipt?.resource_ref?.external_id ??
                  '—'}
              </p>
              {command.preview_text ? <blockquote>{command.preview_text}</blockquote> : null}
              {command.preview_hash && !command.sent_at && ['failed', 'blocked', 'suppressed'].includes(command.state) && can('conversation.reply.approve') ? (
                <button className="button button-secondary" disabled={blocked || closed || !reason.trim()}
                  onClick={() => act(t('work.retry.notification'), 'instructions', { action: 'retry_notification', parameters: {
                    command_id: command.id, expected_text_hash: command.preview_hash }, reason }, t('work.retry.detail'))}>{t('work.retry.notification')}</button>
              ) : null}
              {command.state === 'outcome_unknown' &&
              can('work_items.manage') ? (
                <button
                  className="button button-secondary"
                  disabled={blocked || !reason.trim()}
                  onClick={() =>
                    instruction('reconcile', { command_id: command.id })
                  }
                >
                  {t('work.reconcile')}
                </button>
              ) : null}
            </div>
          ))
        )}
      </section>
      <section>
        <h3>{t('work.questions')}</h3>
        {data.questions.map((q) => (
          <div className="business-record" key={q.id}>
            <StatusBadge value={q.state} />
            <p>{q.missing_fields.join(', ')}</p>
            <p>
              {q.deadline_at
                ? new Date(q.deadline_at).toLocaleString()
                : t('work.question.unsent')}
            </p>
          </div>
        ))}
        {!data.questions.length ? <p>{t('work.none')}</p> : null}
      </section>
      <section>
        <h3>{t('work.instructions')}</h3>
        {data.instructions.map((i) => (
          <div className="business-record" key={i.id}>
            <strong>{label(i.action)}</strong>
            <StatusBadge value={i.state} />
            <p>{i.reason_code ?? i.checkpoint}</p>
          </div>
        ))}
        {!data.instructions.length ? <p>{t('work.none')}</p> : null}
      </section>
      <section>
        <h3>{t('work.tracking')}</h3>
        <p className="muted">{t('work.tracking.detail')}</p>
        {data.tracking.map(record => <div className="business-record" key={record.id}>
          <StatusBadge value={record.state} />
          <p>{t('work.tracking.source')}: {record.source_status}</p>
          <p>{t('work.owner')}: {record.owner_queue} · {new Date(record.due_at).toLocaleString()}</p>
          {can('work_items.manage') && record.state !== 'stopped' ?
            (record.state === 'needs_attention' ? ['continue', 'stop'] as const : ['stop'] as const).map(action =>
              <button className="button button-secondary" key={action} disabled={blocked || !reason.trim()}
                onClick={() => {
                  const key = crypto.randomUUID();
                  setError(null);
                  setPending({ label: t(`work.tracking.${action}`), detail: t('work.tracking.confirm'),
                    run: () => api.manageBusinessTracking(tenantId, w.id, { tracking_id: record.id,
                      expected_version_hash: record.version_hash, action, reason }, key) });
                }}>{t(`work.tracking.${action}`)}</button>) : null}
        </div>)}
        {!data.tracking.length ? <p>{t('work.none')}</p> : null}
      </section>
      <ConfirmDialog
        open={!!pending}
        title={pending?.label ?? ''}
        detail={pending?.detail ?? ''}
        confirmLabel={pending?.label ?? ''}
        busy={busy || disabled}
        onCancel={() => {
          setPending(null);
          setError(null);
        }}
        onConfirm={() => void apply()}
      >
        {error ? (
          <p className="form-error" role="alert">
            {t('work.failed')}: {error}
          </p>
        ) : null}
        <p className="muted">
          {t('work.confirm.version', { revision: w.revision })}
        </p>
      </ConfirmDialog>
    </div>
  );
}

function PlanReview({
  tenantId,
  workId,
  planId,
  principal,
  disabled,
  reason,
  onDecision,
}: {
  tenantId: string;
  workId: string;
  planId: string;
  principal: OperatorPrincipal;
  disabled: boolean;
  reason: string;
  onDecision(p: BusinessPlan, d: 'approve' | 'reject'): void;
}) {
  const { t, translateDynamic } = useLocale();
  const label = (value: string) =>
    translateDynamic(`work.value.${value}`) ?? value;
  const result = useResource(`plan:${tenantId}:${planId}`, () =>
    api.businessPlan(tenantId, workId, planId),
  );
  const plan = result.data;
  if (result.error)
    return (
      <StatePanel
        kind="error"
        title={t('work.unavailable')}
        detail={result.error}
        onRetry={result.reload}
      />
    );
  if (!plan) return <StatePanel kind="loading" title={t('work.loading')} />;
  const draft = plan.snapshot.draft;
  const can =
    principal.admin ||
    principal.roles.includes(
      plan.kind === 'public_reply'
        ? 'conversation.reply.approve'
        : 'aftersales.approve',
    );
  return (
    <div className="business-plan">
      <StatusBadge value={plan.state} />
      {plan.snapshot.reply_text ? (
        <blockquote>{plan.snapshot.reply_text}</blockquote>
      ) : null}
      {draft ? (
        <>
          <p className="business-notice">{t('work.confirm.business')}</p>
          <dl className="key-values">
            <div>
              <dt>{t('work.customer')}</dt>
              <dd>{draft.customer_id}</dd>
            </div>
            <div>
              <dt>{t('work.store')}</dt>
              <dd>{plan.snapshot.store_scope_id}</dd>
            </div>
            <div>
              <dt>{t('work.preference')}</dt>
              <dd>{label(draft.resolution_preference)}</dd>
            </div>
            <div>
              <dt>{t('work.order')}</dt>
              <dd>{draft.order_id}</dd>
            </div>
            <div>
              <dt>{t('work.request.kind')}</dt>
              <dd>{label(draft.request_kind)}</dd>
            </div>
            <div>
              <dt>{t('work.description')}</dt>
              <dd>{draft.description}</dd>
            </div>
            <div>
              <dt>{t('work.evidence.ids')}</dt>
              <dd>
                {draft.evidence.length ? draft.evidence.map(e => <p key={e.attachment_id}><a href={api.businessEvidenceUrl(tenantId, workId, e.attachment_id)} target="_blank" rel="noreferrer">{t('work.evidence.view')} · {e.attachment_id}</a></p>) : '—'}
              </dd>
            </div>
            {draft.items.map((item) => (
              <div key={item.order_line_id}>
                <dt>{t('work.line')}</dt>
                <dd>
                  {item.order_line_id} × {item.quantity}
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : null}
      <dl className="key-values">
        <div>
          <dt>{t('work.target')}</dt>
          <dd>{plan.snapshot.target_connection_id}</dd>
        </div>
        <div>
          <dt>{t('work.expires')}</dt>
          <dd>{new Date(plan.expires_at).toLocaleString()}</dd>
        </div>
        <div>
          <dt>{t('work.notification')}</dt>
          <dd>{plan.snapshot.notification_template ?? t('work.none')}</dd>
        </div>
      </dl>
      <details>
        <summary>{t('work.audit')}</summary>
        <p className="business-hash">{plan.snapshot_hash}</p>
        <p>{plan.snapshot.policy_version}</p>
      </details>
      {can && plan.state === 'pending' ? (
        <div className="business-controls">
          <button
            className="button button-primary"
            disabled={
              disabled ||
              !reason.trim() ||
              Date.parse(plan.expires_at) <= Date.now()
            }
            onClick={() => onDecision(plan, 'approve')}
          >
            {t('work.approve')}
          </button>
          <button
            className="button button-secondary"
            disabled={disabled || !reason.trim()}
            onClick={() => onDecision(plan, 'reject')}
          >
            {t('work.reject')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
