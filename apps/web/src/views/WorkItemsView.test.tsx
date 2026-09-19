import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WorkItemsView } from './WorkItemsView.js';
import { LocaleProvider } from '../locales/index.js';
import { api } from '../api.js';
import {
  businessTenant as tenant,
  businessWorkId,
  businessPlanId,
  businessPlan,
  businessDetail,
  businessPrincipal,
} from '../business-test-fixtures.js';

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('agentops-locale', 'en');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
// 回复路径(指令 §4.1):辅助卡片是读模型,草稿独立于业务方案。
const assistCard = {
  work_item_id: businessWorkId,
  version: 1,
  customer: { contact_id: 'contact', display: null },
  request: { summary: 'Damaged product', kind: 'damage_request' },
  materials: [
    {
      label: 'order',
      value: 'O-1',
      certainty: 'confirmed',
      source_ref: 'observation:1',
      observed_at: '2026-09-10T00:00:00.000Z',
    },
  ],
  to_verify: ['quantity'],
  sources: [
    { ref: 'observation:1', kind: 'live', fetched_at: '2026-09-10T00:00:00.000Z' },
  ],
  updated_at: '2026-09-10T00:00:00.000Z',
};
const replyRoutes = (url: string): Response | null => {
  if (url.includes('/assist-card')) return response(assistCard);
  if (url.includes('/requeries')) return response([]);
  if (url.includes('/reply-drafts')) return response({ active: null, drafts: [] });
  return null;
};
it('renders the reply assist card and an independent draft area without approval controls', async () => {
  const detail = structuredClone(businessDetail);
  detail.work.facts.query_result = { policy_version: 'published-policy-7', sources: ['policy:chunk-3'] };
  detail.work.facts.reply_draft = 'A grounded policy answer';
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const reply = replyRoutes(url);
    if (reply) return reply;
    if (url.includes(`/plans/${businessPlanId}`)) return response(businessPlan);
    if (url.includes(`/work-items/${businessWorkId}`)) return response(detail);
    return response([detail.work]);
  }));
  const user = userEvent.setup();
  render(<LocaleProvider><WorkItemsView tenantId={tenant} principal={businessPrincipal} /></LocaleProvider>);
  await user.click(await screen.findByRole('button', { name: /Damaged item/ }));
  expect(await screen.findByText(/published-policy-7/)).toBeInTheDocument();
  // 辅助卡片展示已确认事实与来源,且不对客发送。
  expect(await screen.findByText('Reply assist card')).toBeInTheDocument();
  expect(screen.getByText(/not sent to the customer/)).toBeInTheDocument();
  expect(screen.getByText('Confirmed fact')).toBeInTheDocument();
  // 草稿是独立编辑区,初始为空(不复用辅助卡片内容)。
  expect(screen.getByRole('textbox', { name: 'Your reply to the customer' })).toHaveValue('');
  // 回复路径没有通过/不通过环节。
  expect(screen.queryByRole('button', { name: 'Prepare reply for review' })).not.toBeInTheDocument();
});

it('allows a confirmed tracking decision after submission is closed without another business approval', async () => {
  const detail = structuredClone(businessDetail), writes: RequestInit[] = [];
  detail.work.state = 'closed';
  detail.tracking = [{ id: 'tracking-fixture', state: 'needs_attention', source_status: 'PENDING_REVIEW',
    owner_queue: 'aftersales', due_at: '2026-09-10T00:00:00.000Z', version_hash: 'b'.repeat(64) }];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const reply = replyRoutes(url);
    if (reply) return reply;
    if (url.endsWith('/auth/session')) return response({ csrf_token: 'csrf' });
    if (url.includes('/tracking') && init?.method === 'POST') { writes.push(init); return response({ state: 'tracking' }); }
    if (url.includes(`/plans/${businessPlanId}`)) return response(businessPlan);
    if (url.includes(`/work-items/${businessWorkId}`)) return response(detail);
    return response([detail.work]);
  }));
  await api.session();
  const user = userEvent.setup();
  render(<LocaleProvider><WorkItemsView tenantId={tenant} principal={businessPrincipal} /></LocaleProvider>);
  await user.click(await screen.findByRole('button', { name: /Damaged item/ }));
  expect(await screen.findByText(/PENDING_REVIEW/)).toBeInTheDocument();
  await user.type(screen.getByRole('textbox', { name: 'Reason for this action' }), 'Review pending');
  await user.click(screen.getByRole('button', { name: 'Continue tracking for 7 days' }));
  expect(writes).toHaveLength(0);
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveTextContent('does not cancel');
  await user.click(within(dialog).getByRole('button', { name: 'Continue tracking for 7 days' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(JSON.parse(String(writes[0]?.body))).toEqual({ tracking_id: 'tracking-fixture', expected_version_hash: 'b'.repeat(64), action: 'continue', reason: 'Review pending' });
});

it('requires confirmation before a bounded customer question and sends explicit missing fields', async () => {
  const detail = structuredClone(businessDetail), writes: RequestInit[] = [];
  detail.work.facts.missing_fields = ['quantity'];
  detail.work.facts.reply_draft = 'How many items are damaged?';
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const reply = replyRoutes(url);
    if (reply) return reply;
    if (url.endsWith('/auth/session')) return response({ csrf_token: 'csrf' });
    if (url.includes('/instructions') && init?.method === 'POST') { writes.push(init); return response({ error: { code: 'version_conflict' } }, 409); }
    if (url.includes(`/plans/${businessPlanId}`)) return response(businessPlan);
    if (url.includes(`/work-items/${businessWorkId}`)) return response(detail);
    return response([detail.work]);
  }));
  await api.session();
  const user = userEvent.setup();
  render(<LocaleProvider><WorkItemsView tenantId={tenant} principal={businessPrincipal} /></LocaleProvider>);
  await user.click(await screen.findByRole('button', { name: /Damaged item/ }));
  await user.type(await screen.findByRole('textbox', { name: 'Reason for this action' }), 'Collect quantity');
  await user.click(screen.getByRole('button', { name: 'Approve this question' }));
  expect(writes).toHaveLength(0);
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approve this question' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(JSON.parse(String(writes[0]?.body))).toMatchObject({ action: 'ask_customer', parameters: { text: 'How many items are damaged?', missing_fields: ['quantity'] } });
});
it('reviews immutable content and retries failed confirmation with the same key and version', async () => {
  const writes: RequestInit[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const reply = replyRoutes(url);
      if (reply) return reply;
      if (url.endsWith('/auth/session'))
        return response({ csrf_token: 'csrf' });
      if (url.includes('/decision')) {
        writes.push(init!);
        return response({ error: { code: 'version_conflict' } }, 409);
      }
      if (url.includes(`/plans/${businessPlanId}`))
        return response(businessPlan);
      if (url.includes(`/work-items/${businessWorkId}`))
        return response(businessDetail);
      return response([businessDetail.work]);
    }),
  );
  await api.session();
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <WorkItemsView tenantId={tenant} principal={businessPrincipal} />
    </LocaleProvider>,
  );
  await user.click(await screen.findByRole('button', { name: /Damaged item/ }));
  expect(
    await screen.findByText('gid://shopify/Order/1001'),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Approve this version' }),
  ).toBeDisabled();
  await user.type(
    screen.getByRole('textbox', { name: 'Reason for this action' }),
    'Reviewed evidence',
  );
  await user.click(
    screen.getByRole('button', { name: 'Approve this version' }),
  );
  expect(writes).toHaveLength(0);
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveTextContent('merchant review');
  await user.click(
    within(dialog).getByRole('button', { name: 'Approve this version' }),
  );
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(
    'version_conflict',
  );
  await user.click(
    within(dialog).getByRole('button', { name: 'Approve this version' }),
  );
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[0]?.headers).toEqual(writes[1]?.headers);
  expect(writes[0]?.headers).toMatchObject({
    'x-csrf-token': 'csrf',
    'idempotency-key': expect.any(String),
  });
  expect(JSON.parse(String(writes[0]?.body))).toEqual({
    expected_plan_version: 2,
    expected_snapshot_hash: 'a'.repeat(64),
    decision: 'approve',
    reason: 'Reviewed evidence',
  });
});
it('hides approval controls from readers and blocks stale detail actions', async () => {
  let unavailable = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const reply = replyRoutes(String(input));
      if (reply) return reply;
      if (String(input).includes(`/plans/${businessPlanId}`))
        return response(businessPlan);
      if (String(input).includes(`/work-items/${businessWorkId}`))
        return unavailable
          ? response({ error: { code: 'unavailable' } }, 503)
          : response(businessDetail);
      return response([businessDetail.work]);
    }),
  );
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <WorkItemsView
        tenantId={tenant}
        principal={{ ...businessPrincipal, permissions: ['work_items.read'] }}
      />
    </LocaleProvider>,
  );
  await user.click(await screen.findByRole('button', { name: /Damaged item/ }));
  await screen.findByText('gid://shopify/Order/1001');
  expect(
    screen.queryByRole('button', { name: 'Approve this version' }),
  ).not.toBeInTheDocument();
  unavailable = true;
  await user.click(screen.getAllByRole('button', { name: 'Refresh' })[1]!);
  expect(
    await screen.findByText('Showing previous data. Refresh before acting.'),
  ).toBeInTheDocument();
});
