import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { StatusBadge } from './StatusBadge.js';
import { useLocale } from '../locales/index.js';
import type { AssistCard, ReplyDraft, RequeryRequest } from '../types.js';

interface ReplyPanelProps {
  tenantId: string;
  workId: string;
  /** 工作项已关闭或整体不可操作。 */
  disabled: boolean;
  /** 当前账号是否具备回复权限(服务端仍会独立校验)。 */
  canReply: boolean;
  onChanged(): void;
}

const CERTAINTY_ORDER = ['confirmed', 'customer_stated', 'unverified'] as const;

/**
 * 回复路径面板(指令 §4.1、§4.2)。
 *
 * 两个**独立**区域:
 * - 回复辅助卡片:展示客户信息、诉求、查得的资料、来源与待核实事项。
 *   这是读模型,**不对客发送**,也**没有**通过/不通过或"退回重新拟案"。
 * - 草稿编辑区:客服组织对客文字,点击发送后发送的是**草稿文字**。
 *
 * 辅助卡片的纠错入口是"指出问题/重新核实",是给 AI 的调查反馈,
 * 不是对客回复,也不直接修改已确认的业务事实。
 */
export function ReplyPanel({
  tenantId,
  workId,
  disabled,
  canReply,
  onChanged,
}: ReplyPanelProps) {
  const { t } = useLocale();
  const [card, setCard] = useState<AssistCard | null>(null);
  const [draft, setDraft] = useState<ReplyDraft | null>(null);
  const [requeries, setRequeries] = useState<RequeryRequest[]>([]);
  const [body, setBody] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [nextCard, drafts, open] = await Promise.all([
      api.assistCard(tenantId, workId),
      api.replyDrafts(tenantId, workId),
      api.requeries(tenantId, workId),
    ]);
    setCard(nextCard);
    setDraft(drafts.active);
    setRequeries(open);
    setBody(drafts.active?.body ?? '');
  }, [tenantId, workId]);

  useEffect(() => {
    let ignore = false;
    void load().catch((reason: unknown) => {
      if (!ignore)
        setError(reason instanceof Error ? reason.message : t('work.failed'));
    });
    return () => {
      ignore = true;
    };
  }, [load, t]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('work.failed'));
    } finally {
      setBusy(false);
    }
  };

  const blocked = disabled || busy;
  // 防御性处理:响应形状异常时不应让整个任务详情崩溃。
  const materials = card?.materials
    ? CERTAINTY_ORDER.flatMap((certainty) =>
        card.materials
          .filter((m) => m.certainty === certainty)
          .map((m) => ({ ...m, certainty })),
      )
    : [];
  const toVerify = card?.to_verify ?? [];
  const sources = card?.sources ?? [];

  return (
    <>
      <section className="business-record">
        <h3>{t('work.reply.assist')}</h3>
        <p className="business-notice">{t('work.reply.assist.notice')}</p>
        <p className="muted">{t('work.reply.no.approval')}</p>
        {card ? (
          <>
            <dl className="key-values">
              <div>
                <dt>{t('work.customer')}</dt>
                <dd>{card.customer.contact_id ?? '—'}</dd>
              </div>
              <div>
                <dt>{t('work.kind.unknown')}</dt>
                <dd>{card.request.summary || '—'}</dd>
              </div>
            </dl>
            <h4>{t('work.reply.materials')}</h4>
            {materials.length === 0 ? (
              <p className="muted">{t('work.none')}</p>
            ) : (
              materials.map((m, index) => (
                <div className="business-record" key={`${m.label}-${index}`}>
                  <strong>{m.label}</strong>
                  <StatusBadge value={m.certainty} />
                  <p>{m.value || '—'}</p>
                  <p className="muted">
                    {m.source_ref ?? '—'}
                    {m.observed_at
                      ? ` · ${new Date(m.observed_at).toLocaleString()}`
                      : ''}
                  </p>
                </div>
              ))
            )}
            <h4>{t('work.reply.to_verify')}</h4>
            {toVerify.length === 0 ? (
              <p className="muted">{t('work.none')}</p>
            ) : (
              <ul>
                {toVerify.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
            <h4>{t('work.reply.sources')}</h4>
            {sources.length === 0 ? (
              <p className="muted">{t('work.none')}</p>
            ) : (
              <ul>
                {sources.map((s) => (
                  <li key={s.ref}>
                    {s.ref} · {s.kind} ·{' '}
                    {new Date(s.fetched_at).toLocaleString()}
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <p className="muted">{t('work.none')}</p>
        )}
      </section>

      <section className="business-record">
        <h3>{t('work.reply.requery')}</h3>
        <p className="muted">{t('work.reply.requery.hint')}</p>
        <label>
          {t('work.reply.requery')}
          <input
            value={problem}
            maxLength={2000}
            onChange={(e) => setProblem(e.target.value)}
          />
        </label>
        <button
          className="button button-secondary"
          type="button"
          disabled={blocked || !canReply || !problem.trim()}
          onClick={() =>
            run(async () => {
              await api.requestRequery(
                tenantId,
                workId,
                { note: problem },
                crypto.randomUUID(),
              );
              setProblem('');
              setNotice(t('work.reply.requery.sent'));
            })
          }
        >
          {t('work.reply.requery.submit')}
        </button>
        {requeries.length ? (
          <ul>
            {requeries.map((r) => (
              <li key={r.id}>
                <StatusBadge value={r.state} /> {r.note}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="business-record">
        <h3>{t('work.reply.draft')}</h3>
        <p className="muted">{t('work.reply.draft.notice')}</p>
        <label>
          {t('work.reply.draft')}
          <textarea
            value={body}
            maxLength={20000}
            onChange={(e) => setBody(e.target.value)}
          />
        </label>
        {draft ? (
          <p className="muted">
            v{draft.version} · <StatusBadge value={draft.state} />
          </p>
        ) : (
          <p className="muted">{t('work.reply.empty')}</p>
        )}
        <div className="action-row">
          <button
            className="button button-secondary"
            type="button"
            disabled={blocked || !canReply || !body.trim()}
            onClick={() =>
              run(async () => {
                await api.saveReplyDraft(
                  tenantId,
                  workId,
                  {
                    body,
                    ...(draft ? { expected_draft_version: draft.version } : {}),
                  },
                  crypto.randomUUID(),
                );
                setNotice(t('work.reply.saved'));
              })
            }
          >
            {t('work.reply.save')}
          </button>
          <button
            className="button button-primary"
            type="button"
            disabled={blocked || !canReply || !draft || !body.trim()}
            onClick={() =>
              run(async () => {
                if (!draft) return;
                await api.sendReplyDraft(
                  tenantId,
                  workId,
                  draft.id,
                  {
                    expected_draft_version: draft.version,
                    expected_draft_hash: draft.body_hash,
                  },
                  crypto.randomUUID(),
                );
                setNotice(t('work.reply.sent'));
              })
            }
          >
            {t('work.reply.send')}
          </button>
          <button
            className="button button-danger"
            type="button"
            disabled={blocked || !canReply || !draft}
            onClick={() =>
              run(async () => {
                if (!draft) return;
                await api.discardReplyDraft(
                  tenantId,
                  workId,
                  draft.id,
                  { expected_draft_version: draft.version },
                  crypto.randomUUID(),
                );
              })
            }
          >
            {t('work.reply.discard')}
          </button>
        </div>
        <p className="muted">{t('work.reply.send.detail')}</p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="business-notice">{notice}</p> : null}
    </>
  );
}
