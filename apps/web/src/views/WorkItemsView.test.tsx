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
it('reviews immutable content and retries failed confirmation with the same key and version', async () => {
  const writes: RequestInit[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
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
        principal={{ ...businessPrincipal, roles: ['work_items.read'] }}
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
