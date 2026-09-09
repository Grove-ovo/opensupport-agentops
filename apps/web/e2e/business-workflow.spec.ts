import { expect, test } from '@playwright/test';
import {
  businessTenant as tenant,
  businessWorkId,
  businessPlanId,
  businessPlan,
  businessDetail,
  businessPrincipal,
} from '../src/business-test-fixtures.js';

test('business task review confirms exact plan before requesting execution', async ({
  page,
}, testInfo) => {
  const writes: { body: unknown; key: string | undefined }[] = [];
  await page.addInitScript(() => localStorage.setItem('agentops-locale', 'en'));
  await page.route('**/health/ready', (route) =>
    route.fulfill({ json: { status: 'ready' } }),
  );
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      url = request.url();
    if (url.endsWith('/auth/session'))
      return route.fulfill({
        json: {
          principal: businessPrincipal,
          csrf_token: 'fixture-csrf',
          expires_at: 4102444800,
        },
      });
    if (url.includes('/api/v1/tenants?'))
      return route.fulfill({
        json: {
          items: [{ id: tenant, display_name: 'Fixture shop' }],
          total: 1,
        },
      });
    if (url.endsWith('/overview'))
      return route.fulfill({
        json: {
          active_conversations: 1,
          human_owned_conversations: 0,
          auto_rate: 0,
          approval_backlog: 1,
          p95_latency_ms: 0,
          daily_cost: 0,
          failure_count: 0,
          workload: [],
        },
      });
    if (url.includes('/decision')) {
      writes.push({
        body: request.postDataJSON(),
        key: request.headers()['idempotency-key'],
      });
      return route.fulfill({ json: { state: 'queued' } });
    }
    if (url.includes(`/plans/${businessPlanId}`))
      return route.fulfill({ json: businessPlan });
    if (url.includes(`/work-items/${businessWorkId}`))
      return route.fulfill({ json: businessDetail });
    if (url.includes('/work-items?'))
      return route.fulfill({ json: [businessDetail.work] });
    return route.fulfill({
      status: 404,
      json: { error: { code: 'fixture_not_found' } },
    });
  });
  await page.goto('/');
  const nav = page.getByRole('button', { name: 'Business tasks', exact: true });
  await nav.filter({ visible: true }).click();
  await page.getByRole('button', { name: /Damaged item/ }).click();
  await expect(
    page.getByText('gid://shopify/Order/1001', { exact: true }),
  ).toBeVisible();
  await page
    .getByRole('textbox', { name: 'Reason for this action' })
    .fill('Verified item and customer');
  await page
    .getByRole('button', { name: 'Approve this version', exact: true })
    .click();
  expect(writes).toHaveLength(0);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('merchant review');
  await page.screenshot({
    path: testInfo.outputPath('business-plan-review.png'),
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await dialog
    .getByRole('button', { name: 'Approve this version', exact: true })
    .click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]?.body).toEqual({
    expected_plan_version: 2,
    expected_snapshot_hash: 'a'.repeat(64),
    decision: 'approve',
    reason: 'Verified item and customer',
  });
  expect(writes[0]?.key).toBeTruthy();
});
