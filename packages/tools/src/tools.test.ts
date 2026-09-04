import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToolCallRequest, ToolName } from '@opensupport/shared';
import {
  MockBusinessRepository,
  TOOL_MANIFESTS,
  TOOL_MANIFEST_VERSION_ID,
  ToolExecutor,
  ToolRuntime,
} from './index.js';

const tenantId = '018f7f4a-7c1d-7b22-8d41-1234567890aa';
const otherTenantId = '018f7f4a-7c1d-7b22-8d41-1234567890ab';
const traceId = '018f7f4a-7c1d-7b22-8d41-1234567890ac';
const now = '2026-06-19T10:00:00.000Z';

test('executes all deterministic mock business tools', async () => {
  const executor = createExecutor();
  const cases: readonly [ToolName, Record<string, unknown>, string][] = [
    ['get_order_status', { order_id: 'ORDER-1' }, 'order:read'],
    ['get_logistics_status', { order_id: 'ORDER-1' }, 'logistics:read'],
    ['check_refund_eligibility', { order_id: 'ORDER-1' }, 'refund:read'],
    [
      'create_refund_request_dry_run',
      { order_id: 'ORDER-1', reason: 'Damaged item' },
      'refund:dry_run',
    ],
    ['escalate_to_human', { reason: 'Customer complaint' }, 'handoff:create'],
  ];

  for (const [toolName, args, permission] of cases) {
    const result = await executor.execute(
      request(toolName, args, permission),
      { now },
    );
    assert.equal(result.code, 'ok');
    assert.equal(result.status, 'succeeded');
    assert.match(result.result_id, /^tool-result:[a-f0-9]{32}$/u);
    assert.match(result.audit.input_hash, /^[a-f0-9]{64}$/u);
    assert.equal(JSON.stringify(result.audit).includes('Damaged item'), false);
  }
});

test('rejects invalid schema, permission, ownership, and missing orders', async () => {
  const executor = createExecutor();
  const invalid = await executor.execute(
    request('get_order_status', { bad: 'field' }, 'order:read'),
    { now },
  );
  assert.equal(invalid.code, 'invalid_schema');

  const denied = await executor.execute(
    request('get_order_status', { order_id: 'ORDER-1' }, 'wrong'),
    { now },
  );
  assert.equal(denied.code, 'permission_denied');

  const unauthorized = await executor.execute(
    request('get_order_status', { order_id: 'ORDER-OTHER' }, 'order:read'),
    { now },
  );
  assert.equal(unauthorized.code, 'unauthorized_order');

  const missing = await executor.execute(
    request('get_order_status', { order_id: 'MISSING' }, 'order:read'),
    { now },
  );
  assert.equal(missing.code, 'not_found');
});

test('returns stable timeout and retryable codes', async () => {
  const executor = createExecutor({
    get_order_status: 2000,
  });
  const timedOut = await executor.execute(
    request('get_order_status', { order_id: 'ORDER-1' }, 'order:read'),
    { now },
  );
  assert.equal(timedOut.code, 'timed_out');

  const retryable = await createExecutor().execute(
    request('get_order_status', { order_id: 'ORDER-RETRY' }, 'order:read'),
    { now },
  );
  assert.equal(retryable.code, 'retryable_error');
  assert.equal(retryable.retryable, true);
});

test('returns the existing dry-run result for duplicate refund requests', async () => {
  const executor = createExecutor();
  const firstRequest = request(
    'create_refund_request_dry_run',
    { order_id: 'ORDER-1', reason: 'Damaged item' },
    'refund:dry_run',
  );
  const first = await executor.execute(firstRequest, { now });
  const duplicate = await executor.execute(
    {
      ...firstRequest,
      call_id: '018f7f4a-7c1d-7b22-8d41-1234567890ef',
    },
    { now },
  );

  assert.equal(first.code, 'ok');
  assert.equal(duplicate.code, 'duplicate_request');
  assert.equal(duplicate.status, 'duplicate');
  assert.equal(duplicate.result_id, first.result_id);
  assert.deepEqual(duplicate.data, first.data);
  assert.equal(
    (duplicate.data as { external_side_effect: boolean }).external_side_effect,
    false,
  );
});

test('rejects idempotency reuse with different arguments and manifest versions', async () => {
  const executor = createExecutor();
  const first = request(
    'create_refund_request_dry_run',
    { order_id: 'ORDER-1', reason: 'Damaged item' },
    'refund:dry_run',
  );
  await executor.execute(first, { now });
  const conflict = await executor.execute(
    {
      ...first,
      call_id: '018f7f4a-7c1d-7b22-8d41-1234567890ee',
      arguments: { order_id: 'ORDER-1', reason: 'Changed reason' },
    },
    { now },
  );
  assert.equal(conflict.code, 'idempotency_conflict');

  const versionMismatch = await executor.execute(
    {
      ...request('get_order_status', { order_id: 'ORDER-1' }, 'order:read'),
      tool_manifest_version_id: 'tools-v2',
    },
    { now },
  );
  assert.equal(versionMismatch.code, 'manifest_version_mismatch');
});

test('retries transient failures within manifest bounds and reports attempts', async () => {
  const executor = createExecutor();
  // ORDER-TRANSIENT 失败一次后恢复;get_order_status max_retries=1。
  const recovered = await executor.execute(
    request('get_order_status', { order_id: 'ORDER-TRANSIENT' }, 'order:read'),
    { now },
  );
  assert.equal(recovered.code, 'ok');
  assert.equal(recovered.status, 'succeeded');
  assert.equal(recovered.audit.attempts, 2);
});

test('exhausts retries for permanent retryable failures', async () => {
  const executor = createExecutor();
  const exhausted = await executor.execute(
    request('get_order_status', { order_id: 'ORDER-RETRY' }, 'order:read'),
    { now },
  );
  assert.equal(exhausted.code, 'retryable_error');
  assert.equal(exhausted.retryable, true);
  // 1 次初始执行 + manifest.max_retries=1 次重试。
  assert.equal(exhausted.audit.attempts, 2);
});

test('never auto-retries non-idempotent tools even with retry budget', async () => {
  const executor = new ToolExecutor(
    new MockBusinessRepository([
      {
        tenant_id: tenantId,
        contact_id: 'contact-1',
        order_id: 'ORDER-RETRY',
        order_status: 'processing',
        logistics_status: 'not_shipped',
        tracking_number: null,
        refund_eligible: true,
        refund_reason: null,
        failure_mode: 'retryable',
      },
    ]),
    {
      ...TOOL_MANIFESTS,
      get_order_status: {
        ...TOOL_MANIFESTS.get_order_status,
        max_retries: 2,
        idempotent: false,
      },
    },
  );
  const result = await executor.execute(
    request('get_order_status', { order_id: 'ORDER-RETRY' }, 'order:read'),
    { now },
  );
  assert.equal(result.code, 'retryable_error');
  assert.equal(result.audit.attempts, 1);
});

test('stops retrying when the timeout budget cannot fit the next attempt', async () => {
  // latency=800、timeout=1500:首次尝试 0-800 失败,退避后下一次尝试
  // 至少需要 800+100+800=1700ms > 1500ms,因此不重试。
  const executor = createExecutor({ get_order_status: 800 });
  const result = await executor.execute(
    request('get_order_status', { order_id: 'ORDER-RETRY' }, 'order:read'),
    { now },
  );
  assert.equal(result.code, 'retryable_error');
  assert.equal(result.audit.attempts, 1);
});

test('retry backoff is deterministic for identical requests', async () => {
  const first = await createExecutor().execute(
    request('get_order_status', { order_id: 'ORDER-TRANSIENT' }, 'order:read'),
    { now },
  );
  const second = await createExecutor().execute(
    request('get_order_status', { order_id: 'ORDER-TRANSIENT' }, 'order:read'),
    { now },
  );
  assert.equal(first.code, 'ok');
  assert.equal(second.code, 'ok');
  assert.equal(second.audit.created_at, first.audit.created_at);
  assert.equal(second.result_id, first.result_id);
});

// ---------------------------------------------------------------------------
// P1-A tool runtime hardening: fault injection (timeout / 429 / 5xx /
// malformed / duplicate / unavailable / stale), circuit breaker, per-tool
// rate limit, per-ticket budget, and output schema validation.
// ---------------------------------------------------------------------------

test('clean success records no fallback reason', async () => {
  const result = await createExecutor().execute(
    request('get_order_status', { order_id: 'ORDER-1' }, 'order:read'),
    { now },
  );
  assert.equal(result.code, 'ok');
  assert.equal(result.fallback_reason ?? null, null);
  assert.equal(result.audit.attempts, 1);
});

test('rejects calls beyond the per-tool rate limit (429)', async () => {
  const runtime = new ToolRuntime({ rateLimitPerMinute: 1 });
  const executor = createExecutor({}, runtime);
  const first = await executor.execute(
    request('get_order_status', { order_id: 'ORDER-1' }, 'order:read'),
    { now },
  );
  assert.equal(first.code, 'ok');

  const throttled = await executor.execute(
    request('get_logistics_status', { order_id: 'ORDER-1' }, 'logistics:read'),
    { now },
  );
  // 限流按 (tenant, tool) 独立计数:另一工具不受影响。
  assert.equal(throttled.code, 'ok');

  const second = await executor.execute(
    {
      ...request('get_order_status', { order_id: 'ORDER-1' }, 'order:read'),
      call_id: '018f7f4a-7c1d-7b22-8d41-1234567890f1',
      idempotency_key: 'get_order_status:request-2',
    },
    { now },
  );
  assert.equal(second.code, 'rate_limited');
  assert.equal(second.status, 'failed');
  assert.equal(second.audit.attempts, 0);
  assert.equal(second.fallback_reason, 'rate_limited');
  assert.equal(second.retryable, false);
});

test('maps persistent 5xx to server_error and exhausts retries', async () => {
  const result = await createExecutor().execute(
    request('get_order_status', { order_id: 'ORDER-5XX' }, 'order:read'),
    { now },
  );
  assert.equal(result.code, 'server_error');
  assert.equal(result.retryable, true);
  assert.equal(result.audit.attempts, 2);
  assert.equal(result.data, null);
});

test('maps connection-layer failure to unavailable', async () => {
  const result = await createExecutor().execute(
    request('get_order_status', { order_id: 'ORDER-DOWN' }, 'order:read'),
    { now },
  );
  assert.equal(result.code, 'unavailable');
  assert.equal(result.retryable, true);
  assert.equal(result.audit.attempts, 2);
});

test('rejects malformed external payloads via output schema validation', async () => {
  const persistent = await createExecutor().execute(
    request('get_order_status', { order_id: 'ORDER-BAD' }, 'order:read'),
    { now },
  );
  assert.equal(persistent.code, 'malformed_result');
  assert.equal(persistent.retryable, true);
  assert.equal(persistent.audit.attempts, 2);
  // 畸形数据不得流入模型上下文。
  assert.equal(persistent.data, null);

  // 瞬时畸形在重试后恢复,且恢复数据通过 schema 校验。
  const recovered = await createExecutor().execute(
    request('get_order_status', { order_id: 'ORDER-BAD-TRANSIENT' }, 'order:read'),
    { now },
  );
  assert.equal(recovered.code, 'ok');
  assert.equal(recovered.audit.attempts, 2);
  assert.equal(
    (recovered.data as { order_status: string }).order_status,
    'shipped',
  );
});

test('rejects stale external data by as_of freshness', async () => {
  const persistent = await createExecutor().execute(
    request('get_order_status', { order_id: 'ORDER-STALE' }, 'order:read'),
    { now },
  );
  assert.equal(persistent.code, 'stale_result');
  assert.equal(persistent.retryable, true);
  assert.equal(persistent.audit.attempts, 2);
  assert.equal(persistent.data, null);

  const recovered = await createExecutor().execute(
    request('get_order_status', { order_id: 'ORDER-STALE-TRANSIENT' }, 'order:read'),
    { now },
  );
  assert.equal(recovered.code, 'ok');
  assert.equal(recovered.audit.attempts, 2);
});

test('refetches idempotent duplicates when the cached result is stale', async () => {
  const executor = createExecutor();
  const base = request('get_order_status', { order_id: 'ORDER-1' }, 'order:read');
  const first = await executor.execute(base, { now });
  assert.equal(first.code, 'ok');

  // 同一时刻的重放命中幂等缓存:回放已有结果。
  const freshDuplicate = await executor.execute(
    { ...base, call_id: '018f7f4a-7c1d-7b22-8d41-1234567890f2' },
    { now },
  );
  assert.equal(freshDuplicate.code, 'duplicate_request');
  assert.equal(freshDuplicate.status, 'duplicate');

  // 超过最大允许滞后(默认 5 分钟)后:拒绝回放缓存,重新执行。
  const later = '2026-06-19T10:20:00.000Z';
  const refetched = await executor.execute(
    {
      ...base,
      call_id: '018f7f4a-7c1d-7b22-8d41-1234567890f3',
      deadline_at: '2026-06-19T10:20:10.000Z',
    },
    { now: later },
  );
  assert.equal(refetched.code, 'ok');
  assert.equal(refetched.status, 'succeeded');
  assert.equal(refetched.audit.attempts, 1);
});

test('blocks retry attempts when the rate window is exhausted mid-flight', async () => {
  // 首次尝试消耗唯一令牌后失败;重试因限流被阻止,
  // 保留原始失败码并以 fallback_reason 记录阻止原因。
  const runtime = new ToolRuntime({ rateLimitPerMinute: 1 });
  const executor = createExecutor({}, runtime);
  const result = await executor.execute(
    request('get_order_status', { order_id: 'ORDER-5XX' }, 'order:read'),
    { now },
  );
  assert.equal(result.code, 'server_error');
  assert.equal(result.audit.attempts, 1);
  assert.equal(result.fallback_reason, 'rate_limited');
});

test('opens the circuit after consecutive health failures and records the reason', async () => {
  const runtime = new ToolRuntime({
    circuitFailureThreshold: 2,
    circuitCooldownMs: 30_000,
  });
  const executor = createExecutor({}, runtime);
  const base = request('get_order_status', { order_id: 'ORDER-5XX' }, 'order:read');

  const first = await executor.execute(base, { now });
  assert.equal(first.code, 'server_error');

  const second = await executor.execute(
    { ...base, call_id: '018f7f4a-7c1d-7b22-8d41-1234567890f4' },
    { now },
  );
  assert.equal(second.code, 'server_error');

  // 连续 2 次健康类失败后熔断打开:快速失败,不发起外部调用,
  // 降级原因携带触发熔断的最后失败码。
  const third = await executor.execute(
    { ...base, call_id: '018f7f4a-7c1d-7b22-8d41-1234567890f5' },
    { now },
  );
  assert.equal(third.code, 'circuit_open');
  assert.equal(third.status, 'failed');
  assert.equal(third.audit.attempts, 0);
  assert.equal(third.fallback_reason, 'circuit_open:server_error');
  assert.equal(third.retryable, false);
  assert.equal(third.data, null);

  // 冷却期内维持打开。
  const stillOpen = await executor.execute(
    {
      ...base,
      call_id: '018f7f4a-7c1d-7b22-8d41-1234567890f6',
      deadline_at: '2026-06-19T10:01:00.000Z',
    },
    { now: '2026-06-19T10:00:20.000Z' },
  );
  assert.equal(stillOpen.code, 'circuit_open');

  // 冷却期后进入 half-open:一次成功试探关闭熔断,恢复正常调用。
  const trial = await executor.execute(
    {
      ...request('get_order_status', { order_id: 'ORDER-1' }, 'order:read'),
      deadline_at: '2026-06-19T10:01:00.000Z',
    },
    { now: '2026-06-19T10:00:31.000Z' },
  );
  assert.equal(trial.code, 'ok');

  const afterRecovery = await executor.execute(
    {
      ...request('get_logistics_status', { order_id: 'ORDER-1' }, 'logistics:read'),
      deadline_at: '2026-06-19T10:01:00.000Z',
    },
    { now: '2026-06-19T10:00:32.000Z' },
  );
  assert.equal(afterRecovery.code, 'ok');
});

test('circuit state survives across executor instances sharing a runtime', async () => {
  // 镜像 ticket-service 形态:每个事件一个新 executor,共享 ToolRuntime。
  const runtime = new ToolRuntime({ circuitFailureThreshold: 2 });
  const firstExecutor = createExecutor({}, runtime);
  const secondExecutor = createExecutor({}, runtime);
  const base = request('get_order_status', { order_id: 'ORDER-5XX' }, 'order:read');

  await firstExecutor.execute(base, { now });
  const second = await firstExecutor.execute(
    { ...base, call_id: '018f7f4a-7c1d-7b22-8d41-1234567890f7' },
    { now },
  );
  assert.equal(second.code, 'server_error');

  const blocked = await secondExecutor.execute(
    { ...base, call_id: '018f7f4a-7c1d-7b22-8d41-1234567890f8' },
    { now },
  );
  assert.equal(blocked.code, 'circuit_open');
});

test('enforces the per-ticket tool call budget across traces', async () => {
  const runtime = new ToolRuntime({ maxCallsPerTicket: 2 });
  const executor = createExecutor({}, runtime);
  const base = request('get_order_status', { order_id: 'ORDER-1' }, 'order:read');

  // 同一 ticket 下不同 trace 的两次调用都放行。
  const first = await executor.execute(
    { ...base, ticket_id: 'ticket-A' },
    { now },
  );
  const second = await executor.execute(
    {
      ...base,
      call_id: '018f7f4a-7c1d-7b22-8d41-1234567890f9',
      trace_id: '018f7f4a-7c1d-7b22-8d41-1234567890fa',
      idempotency_key: 'get_order_status:request-2',
      ticket_id: 'ticket-A',
    },
    { now },
  );
  assert.equal(first.code, 'ok');
  assert.equal(second.code, 'ok');

  // 第三次超出预算:快速失败,不发起外部调用。
  const third = await executor.execute(
    {
      ...base,
      call_id: '018f7f4a-7c1d-7b22-8d41-1234567890fb',
      trace_id: '018f7f4a-7c1d-7b22-8d41-1234567890fc',
      idempotency_key: 'get_order_status:request-3',
      ticket_id: 'ticket-A',
    },
    { now },
  );
  assert.equal(third.code, 'budget_exceeded');
  assert.equal(third.audit.attempts, 0);
  assert.equal(third.fallback_reason, 'budget_exceeded');

  // 其它 ticket 不受影响;缺省 ticket_id 回退按 trace 计。
  const otherTicket = await executor.execute(
    {
      ...base,
      call_id: '018f7f4a-7c1d-7b22-8d41-1234567890fd',
      idempotency_key: 'get_order_status:request-4',
      ticket_id: 'ticket-B',
    },
    { now },
  );
  assert.equal(otherTicket.code, 'ok');
});

function createExecutor(
  latencyByTool: Readonly<Record<string, number>> = {},
  runtime?: ToolRuntime,
) {
  return new ToolExecutor(
    new MockBusinessRepository(
      [
        {
          tenant_id: tenantId,
          contact_id: 'contact-1',
          order_id: 'ORDER-1',
          order_status: 'shipped',
          logistics_status: 'in_transit',
          tracking_number: 'TRACK-1',
          refund_eligible: true,
          refund_reason: 'Within return window',
        },
        {
          tenant_id: otherTenantId,
          contact_id: 'contact-2',
          order_id: 'ORDER-OTHER',
          order_status: 'delivered',
          logistics_status: 'delivered',
          tracking_number: 'TRACK-OTHER',
          refund_eligible: false,
          refund_reason: 'Outside return window',
        },
        {
          tenant_id: tenantId,
          contact_id: 'contact-1',
          order_id: 'ORDER-RETRY',
          order_status: 'processing',
          logistics_status: 'not_shipped',
          tracking_number: null,
          refund_eligible: true,
          refund_reason: null,
          failure_mode: 'retryable',
        },
        {
          tenant_id: tenantId,
          contact_id: 'contact-1',
          order_id: 'ORDER-TRANSIENT',
          order_status: 'shipped',
          logistics_status: 'in_transit',
          tracking_number: 'TRACK-TRANSIENT',
          refund_eligible: true,
          refund_reason: null,
          transient_failures: 1,
        },
        // P1-A 故障注入 fixture:持续与瞬时两类外部失败面。
        {
          tenant_id: tenantId,
          contact_id: 'contact-1',
          order_id: 'ORDER-5XX',
          order_status: 'processing',
          logistics_status: 'not_shipped',
          tracking_number: null,
          refund_eligible: true,
          refund_reason: null,
          failure_mode: 'server_error',
        },
        {
          tenant_id: tenantId,
          contact_id: 'contact-1',
          order_id: 'ORDER-DOWN',
          order_status: 'processing',
          logistics_status: 'not_shipped',
          tracking_number: null,
          refund_eligible: true,
          refund_reason: null,
          failure_mode: 'unavailable',
        },
        {
          tenant_id: tenantId,
          contact_id: 'contact-1',
          order_id: 'ORDER-BAD',
          order_status: 'processing',
          logistics_status: 'not_shipped',
          tracking_number: null,
          refund_eligible: true,
          refund_reason: null,
          failure_mode: 'malformed',
        },
        {
          tenant_id: tenantId,
          contact_id: 'contact-1',
          order_id: 'ORDER-BAD-TRANSIENT',
          order_status: 'shipped',
          logistics_status: 'in_transit',
          tracking_number: 'TRACK-BAD',
          refund_eligible: true,
          refund_reason: null,
          failure_mode: 'malformed',
          transient_failures: 1,
        },
        {
          tenant_id: tenantId,
          contact_id: 'contact-1',
          order_id: 'ORDER-STALE',
          order_status: 'processing',
          logistics_status: 'not_shipped',
          tracking_number: null,
          refund_eligible: true,
          refund_reason: null,
          failure_mode: 'stale',
        },
        {
          tenant_id: tenantId,
          contact_id: 'contact-1',
          order_id: 'ORDER-STALE-TRANSIENT',
          order_status: 'shipped',
          logistics_status: 'in_transit',
          tracking_number: 'TRACK-STALE',
          refund_eligible: true,
          refund_reason: null,
          failure_mode: 'stale',
          transient_failures: 1,
        },
      ],
      latencyByTool,
    ),
    TOOL_MANIFESTS,
    runtime,
  );
}

function request(
  toolName: ToolName,
  args: Record<string, unknown>,
  permission: string,
): ToolCallRequest {
  return {
    call_id: '018f7f4a-7c1d-7b22-8d41-1234567890ad',
    trace_id: traceId,
    tenant_id: tenantId,
    contact_id: 'contact-1',
    tool_name: toolName,
    tool_manifest_version_id: TOOL_MANIFEST_VERSION_ID,
    idempotency_key: `${toolName}:request-1`,
    arguments: args,
    permissions: [permission],
    deadline_at: '2026-06-19T10:00:10.000Z',
  };
}
