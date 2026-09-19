import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { StatusBadge } from './components/StatusBadge.js';
import { LocaleProvider } from './locales/index.js';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const APPROVAL_ID = '00000000-0000-4000-8000-000000000002';

describe('operations dashboard', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn(mockFetch));
    vi.stubGlobal('crypto', { randomUUID: () => '00000000-0000-4000-8000-000000000099' });
  });

  afterEach(() => {
    cleanup();
    document.documentElement.lang = 'en';
    vi.unstubAllGlobals();
  });

  it('lands an operator on the work queue and renders overview metrics after switching', async () => {
    const user = userEvent.setup();
    render(<App />);
    await ready();
    await user.click(screen.getAllByRole('button', { name: 'Overview' })[0]!);
    expect(await screen.findByText('18')).toBeInTheDocument();
    expect(screen.getByText('64.0%')).toBeInTheDocument();
    expect(screen.getByText('Runtime ready')).toBeInTheDocument();
  });

  it('requires confirmation before approving a public reply', async () => {
    const user = userEvent.setup();
    render(<App />);
    await ready();
    await user.click(screen.getAllByRole('button', { name: 'Business approval' })[0]!);
    expect(await screen.findByText('Order ORD-100 is shipped.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('public reply');
    await user.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      const fetchMock = vi.mocked(fetch);
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(`/approvals/${APPROVAL_ID}/actions`),
        expect.objectContaining({
          method: 'POST',
          credentials: 'same-origin',
          headers: expect.objectContaining({
            'x-csrf-token': 'test-csrf',
          }),
        }),
      );
    });
  });

  it('shows an unavailable state when tenant loading fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/v1/auth/session') {
          return authSession();
        }
        return new Response(
          JSON.stringify({ error: { code: 'dependency_unavailable', message: 'Unavailable' } }),
          { status: 503, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );
    render(<App />);
    expect(await screen.findByText('AgentOps unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('explains local mock identity provider on the signed-out screen', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({ error: { code: 'authentication_required', message: 'Sign in' } }, 401),
      ),
    );
    render(<App />);
    expect(await screen.findByText(/Local demo uses the bundled mock identity provider/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in with identity provider' })).toHaveAttribute('href', '/api/v1/auth/login');
  });

  it('prefills dry-run tool samples and runs the selected tool', async () => {
    const user = userEvent.setup();
    render(<App />);
    await ready();
    await user.click(screen.getAllByRole('button', { name: 'Tools' })[0]!);
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Tool' }), 'check_refund_eligibility');
    expect(screen.getByDisplayValue(/DRYRUN-100/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByText('Dry-run succeeded (ok)')).toBeInTheDocument();
  });

  it('switches the interface language between English and Simplified Chinese', async () => {
    const user = userEvent.setup();
    render(<App />);
    await ready();
    expect(screen.getAllByRole('button', { name: 'Overview' }).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Language' }));
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: '概览' }).length).toBeGreaterThan(0);
    });
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(localStorage.getItem('agentops-locale')).toBe('zh');
    expect(screen.getByRole('button', { name: '语言' })).toHaveAttribute('title', '切换到英文');
    await user.click(screen.getByRole('button', { name: '语言' }));
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Overview' }).length).toBeGreaterThan(0);
    });
    expect(localStorage.getItem('agentops-locale')).toBe('en');
  });

  it('restores the persisted locale before the first operator interaction', async () => {
    localStorage.setItem('agentops-locale', 'zh');
    render(<App />);
    await ready();
    expect(screen.getAllByRole('button', { name: '概览' }).length).toBeGreaterThan(0);
    expect(document.documentElement.lang).toBe('zh-CN');
  });

  it('switches every operator workflow to Chinese and persists the locale', async () => {
    const user = userEvent.setup();
    render(<App />);
    await ready();

    await user.click(screen.getByRole('button', { name: 'Language' }));

    expect(document.documentElement.lang).toBe('zh-CN');
    expect(localStorage.getItem('agentops-locale')).toBe('zh');
    // 默认落地页是工作队列(客服/主管),标题随入口语言切换。
    expect(screen.getByRole('heading', { name: '我的工作' })).toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: '知识库' })[0]!);
    expect(await screen.findByRole('heading', { name: '新策略文档' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '冒烟测试' })).toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: '工具' })[0]!);
    expect(await screen.findByRole('heading', { name: '护栏' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '工具测试' })).toBeInTheDocument();
    expect(await screen.findByText('低')).toBeInTheDocument();
    expect(screen.getByText('中')).toBeInTheDocument();
    expect(screen.getByText('P0')).toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: '业务审批' })[0]!);
    await screen.findByText('Order ORD-100 is shipped.');
    await user.click(screen.getByRole('button', { name: '通过' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '通过审批' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '通过' })).toBeInTheDocument();
  });

  it('renders unknown status values instead of translation keys', () => {
    render(
      <LocaleProvider>
        <StatusBadge value="P0" />
      </LocaleProvider>,
    );

    expect(screen.getByText('P0')).toBeInTheDocument();
    expect(screen.queryByText('status.p0')).not.toBeInTheDocument();
  });
});

async function mockFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  if (url === '/api/v1/auth/session') {
    return authSession();
  }
  if (url === '/api/v1/tenants?limit=100&offset=0') {
    return json({
      items: [{
        id: TENANT_ID,
        slug: 'northstar',
        display_name: 'Northstar Commerce',
        status: 'active',
        metadata: {},
        created_at: '2026-06-21T00:00:00.000Z',
        updated_at: '2026-06-21T00:00:00.000Z',
      }],
      total: 1,
      limit: 100,
      offset: 0,
    });
  }
  if (url === '/health/ready') {
    return json({ status: 'ready', checks: {} });
  }
  if (url.endsWith('/overview')) {
    return json({
      active_conversations: 18,
      auto_rate: 64,
      approval_backlog: 1,
      human_owned_conversations: 2,
      p95_latency_ms: 740,
      daily_cost: 0.42,
      failure_count: 2,
      workload: [{ bucket: '2026-06-21T08:00:00.000Z', traces: 8, p95_latency_ms: 740, estimated_cost: 0.2 }],
    });
  }
  if (url.includes('/approvals?')) {
    return json({
      items: [{
        approval_id: APPROVAL_ID,
        tenant_id: TENANT_ID,
        trace_id: '00000000-0000-4000-8000-000000000003',
        state: 'pending',
        suggested_reply: 'Order ORD-100 is shipped.',
        evidence_refs: ['policy-1'],
        tool_result_refs: ['order-1'],
        risk_reason: 'human_review',
        expires_at: '2026-06-22T00:00:00.000Z',
        approver_action: null,
        approver_id: null,
        edited_reply: null,
        edit_distance: null,
        action_at: null,
        created_at: '2026-06-21T00:00:00.000Z',
      }],
      total: 1,
      limit: 100,
      offset: 0,
    });
  }
  if (url.includes(`/approvals/${APPROVAL_ID}/actions`) && init?.method === 'POST') {
    return json({ state: 'approved' });
  }
  if (url.endsWith('/policy-versions') && init?.method === 'POST') {
    return json({
      id: '00000000-0000-4000-8000-000000000005',
      tenant_id: TENANT_ID,
      version: 1,
      name: 'Returns policy',
      status: 'draft',
      content_hash: 'a'.repeat(64),
      document_count: 1,
      chunk_count: 3,
      published_at: null,
      created_at: '2026-06-23T00:00:00.000Z',
    });
  }
  if (url.endsWith('/policy-versions')) {
    return json([
      {
        id: '00000000-0000-4000-8000-000000000005',
        tenant_id: TENANT_ID,
        version: 1,
        name: 'Returns policy',
        status: 'draft',
        content_hash: 'a'.repeat(64),
        document_count: 1,
        chunk_count: 3,
        published_at: null,
        created_at: '2026-06-23T00:00:00.000Z',
      },
    ]);
  }
  if (url.includes('/policy-retrieval-smoke-test') && init?.method === 'POST') {
    return json([
      {
        chunk_id: '00000000-0000-4000-8000-000000000007',
        document_id: '00000000-0000-4000-8000-000000000006',
        chunk_index: 0,
        content: 'Returns are accepted within 30 days.',
        content_hash: 'c'.repeat(64),
        score: 0.85,
      },
    ]);
  }
  if (url.endsWith('/tool-manifest')) {
    return json([
      {
        name: 'get_order_status',
        version_id: 'tools-v1',
        description: 'Read a customer-owned order status.',
        risk_level: 'low',
        timeout_ms: 1500,
        max_retries: 1,
        required_permissions: ['order:read'],
        idempotent: true,
        dry_run: false,
      },
      {
        name: 'check_refund_eligibility',
        version_id: 'tools-v1',
        description: 'Evaluate refund eligibility without creating a refund.',
        risk_level: 'medium',
        timeout_ms: 2000,
        max_retries: 1,
        required_permissions: ['refund:read'],
        idempotent: true,
        dry_run: true,
      },
    ]);
  }
  if (url.endsWith('/risk-rules')) {
    return json([
      {
        gate: 'input',
        reason_code: 'prompt_injection',
        severity: 'P0',
        recommendation: 'block',
        blocking: true,
        description: 'Customer text matched a prompt-injection pattern.',
      },
    ]);
  }
  if (url.includes('/tool-dry-run') && init?.method === 'POST') {
    return json({
      tool_name: 'escalate_to_human',
      status: 'succeeded',
      code: 'ok',
      retryable: false,
      dry_run: true,
      data: { handoff_required: true, reason: 'refund' },
    });
  }
  throw new Error(`Unhandled request: ${url}`);
}

// 多角色账号:每个角色都必须显式授予(指令 §3.4)。这里覆盖全部入口,
// 以便逐页验证;角色与落地页的关系由 navigation.test.ts 单独覆盖。
const ALL_PERMISSIONS = [
  'work_items.read',
  'work_items.manage',
  'work_items.reassign',
  'aftersales.propose',
  'aftersales.approve',
  'conversation.reply.send',
  'conversation.control',
  'connections.manage',
  'system.settings.manage',
  'policy.import',
  'policy.publish',
  'model.config.manage',
  'releases.manage',
  'tools.dry_run',
  'overview.read',
  'traces.read',
];

/** 等待外壳渲染完成。用品牌名作锚点,避免依赖当前语言或具体入口名称。 */
async function ready() {
  await screen.findAllByText('OpenSupport');
}

function authSession() {
  return json({
    principal: {
      subject: 'provider-user-1',
      display_name: 'Provider User',
      email: 'operator@example.test',
      roles: ['operator', 'supervisor', 'admin'],
      permissions: ALL_PERMISSIONS,
      workbenches: ['my_work', 'team_queue', 'system_admin'],
      default_workbench: 'my_work',
      unrecognized_roles: [],
      tenant_ids: [TENANT_ID],
      admin: true,
    },
    csrf_token: 'test-csrf',
    expires_at: 1_800_000_000,
  });
}

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  }));
}
