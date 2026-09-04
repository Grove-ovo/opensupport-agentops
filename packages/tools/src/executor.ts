import { createHash } from 'node:crypto';
import type {
  ToolCallRequest,
  ToolCallResult,
  ToolManifest,
  ToolName,
  ToolResultCode,
} from '@opensupport/shared';
import { isUuid } from '@opensupport/shared';
import { TOOL_MANIFESTS } from './manifests.js';
import {
  MockBusinessRepository,
  type MockFailureMode,
  type MockOrderRecord,
} from './repository.js';
import {
  CIRCUIT_FAILURE_CODES,
  RETRYABLE_RESULT_CODES,
  ToolRuntime,
} from './tool-runtime.js';

export interface ToolExecutorOptions {
  now?: Date | string | undefined;
}

export class ToolExecutor {
  readonly repository: MockBusinessRepository;
  readonly manifests: Readonly<Record<ToolName, ToolManifest>>;
  readonly idempotencyResults = new Map<string, IdempotencyRecord>();
  /**
   * P1-A:跨实例共享的治理状态(熔断/限流/预算)。生产端
   * (ticket-service)持有一个实例注入每个 per-event executor;
   * 缺省每个 executor 独立计数。
   */
  readonly runtime: ToolRuntime;

  constructor(
    repository: MockBusinessRepository,
    manifests: Readonly<Record<ToolName, ToolManifest>> = TOOL_MANIFESTS,
    runtime: ToolRuntime = new ToolRuntime(),
  ) {
    this.repository = repository;
    this.manifests = manifests;
    this.runtime = runtime;
  }

  async execute(
    request: ToolCallRequest,
    options: ToolExecutorOptions = {},
  ): Promise<ToolCallResult> {
    const now = normalizeNow(options.now);
    const nowMs = Date.parse(now);
    const manifest = this.manifests[request.tool_name];
    const baseError = validateRequest(request, manifest, now);
    if (baseError !== null) {
      return createResult(request, manifest, baseError, null, now, 0);
    }

    const schemaError = validateSchema(request.arguments, manifest.input_schema);
    if (schemaError) {
      return createResult(request, manifest, 'invalid_schema', null, now, 0);
    }
    if (
      manifest.required_permissions.some(
        (permission) => !request.permissions.includes(permission),
      )
    ) {
      return createResult(request, manifest, 'permission_denied', null, now, 0);
    }

    const idempotencyScope = `${request.tenant_id}:${request.tool_name}:${request.idempotency_key}`;
    const inputHash = hashJson(request.arguments);
    const previous = this.idempotencyResults.get(idempotencyScope);
    if (previous !== undefined) {
      if (previous.input_hash !== inputHash) {
        return createResult(
          request,
          manifest,
          'idempotency_conflict',
          null,
          now,
          0,
        );
      }
      // P1-A stale duplicate:缓存的成功结果超过最大允许滞后时,
      // 不再回放旧值,而是重新执行获取新数据(拒绝或重新获取)。
      const cachedAgeMs =
        nowMs - Date.parse(previous.result.audit.created_at);
      if (cachedAgeMs <= this.runtime.limits.maxResultAgeMs) {
        return {
          ...previous.result,
          call_id: request.call_id,
          trace_id: request.trace_id,
          status: 'duplicate',
          code: 'duplicate_request',
          audit: {
            ...previous.result.audit,
            call_id: request.call_id,
            trace_id: request.trace_id,
            decision: 'duplicate_request',
            created_at: now,
          },
        };
      }
      // 缓存过期:落入下方重新执行路径。
    }

    // P1-A circuit breaker:open 时快速失败,不发起外部调用;
    // 降级原因(含触发熔断的最后失败码)记录在 fallback_reason,
    // pipeline 侧由 grounding gate 转为安全 handoff。
    const circuit = this.runtime.circuitStatus(
      request.tenant_id,
      request.tool_name,
      nowMs,
    );
    if (circuit.state === 'open') {
      return createResult(
        request,
        manifest,
        'circuit_open',
        null,
        now,
        0,
        `circuit_open:${circuit.lastFailureCode ?? 'unknown'}`,
      );
    }

    // P1-A per-ticket budget:按调用计数(不含重试尝试)。
    // 只在有实际执行发生时消耗(在重试循环首次尝试前扣减)。
    const budgetKey = request.ticket_id ?? request.trace_id;
    if (!this.runtime.hasBudget(request.tenant_id, budgetKey)) {
      return createResult(
        request,
        manifest,
        'budget_exceeded',
        null,
        now,
        0,
        'budget_exceeded',
      );
    }

    const latency = this.repository.latencyByTool[request.tool_name] ?? 0;
    const deadlineMs = Date.parse(request.deadline_at);
    const timeoutAt = Math.min(
      deadlineMs,
      nowMs + manifest.timeout_ms,
    );
    if (nowMs + latency > timeoutAt) {
      // 预测超时同样是外部健康信号(远端过慢),计入熔断。
      this.runtime.recordCircuitFailure(
        request.tenant_id,
        request.tool_name,
        'timed_out',
        nowMs,
      );
      return createResult(request, manifest, 'timed_out', null, now, 0);
    }

    // P1-A bounded retry: manifest.max_retries 与真实执行一致。
    // 仅当结果可重试且工具幂等时才自动重试(写动作永不自动重复);
    // 重试受 deadline/timeout 预算约束,退避为指数 + 确定性 jitter;
    // 每次真实尝试消耗一个限流令牌。
    const maxAttempts = 1 + manifest.max_retries;
    const startMs = nowMs;
    let elapsedMs = 0;
    let attempts = 0;
    let outcome: BusinessOutcome = { code: 'retryable_error', data: null };
    let fallbackReason: string | null = null;
    let budgetConsumed = false;
    while (attempts < maxAttempts) {
      if (
        !this.runtime.tryConsumeRate(
          request.tenant_id,
          request.tool_name,
          startMs + elapsedMs,
        )
      ) {
        if (attempts === 0) {
          outcome = { code: 'rate_limited', data: null };
        }
        // 已有真实失败时保留原始失败码,降级原因说明重试被限流阻止。
        fallbackReason = 'rate_limited';
        break;
      }
      if (!budgetConsumed) {
        this.runtime.consumeBudget(request.tenant_id, budgetKey);
        budgetConsumed = true;
      }
      attempts += 1;
      elapsedMs += latency;
      outcome = executeBusinessTool(request, this.repository);
      if (outcome.code === 'ok') {
        outcome = this.validateOutcome(request.tool_name, outcome, startMs + elapsedMs);
      }
      if (outcome.code === 'ok' || !RETRYABLE_RESULT_CODES.has(outcome.code)) {
        break;
      }
      if (!manifest.idempotent) break;
      if (attempts >= maxAttempts) break;
      const backoffMs = retryBackoffMs(request.idempotency_key, attempts);
      // 下一次尝试无法在预算内完成时停止重试,返回最后一次结果。
      if (startMs + elapsedMs + backoffMs + latency > timeoutAt) {
        fallbackReason = 'timeout_budget_exhausted';
        break;
      }
      elapsedMs += backoffMs;
    }

    // P1-A circuit bookkeeping:按最终结果结算。健康类失败累计,
    // 成功清零;rate_limited 等治理拒绝不改变熔断状态。
    if (outcome.code === 'ok') {
      this.runtime.recordCircuitSuccess(request.tenant_id, request.tool_name);
    } else if (CIRCUIT_FAILURE_CODES.has(outcome.code)) {
      this.runtime.recordCircuitFailure(
        request.tenant_id,
        request.tool_name,
        outcome.code,
        nowMs,
      );
    }

    const result = createResult(
      request,
      manifest,
      outcome.code,
      outcome.data,
      new Date(startMs + elapsedMs).toISOString(),
      attempts,
      fallbackReason,
    );
    if (manifest.idempotent && result.status === 'succeeded') {
      this.idempotencyResults.set(idempotencyScope, {
        input_hash: inputHash,
        result,
      });
    }
    return result;
  }

  /**
   * P1-A external result validation:外部 200 响应必须符合该工具的
   * 输出 schema(必需字段 + 类型),否则视为 malformed_result;
   * 携带 as_of 时间戳的数据超过最大允许滞后时拒绝为 stale_result。
   * 两种情况都不让可疑数据流入模型(转为失败 + 安全降级)。
   */
  private validateOutcome(
    toolName: ToolName,
    outcome: BusinessOutcome,
    completedAtMs: number,
  ): BusinessOutcome {
    const data = outcome.data ?? {};
    for (const [field, expected] of Object.entries(
      OUTPUT_SCHEMAS[toolName] ?? {},
    )) {
      const value = data[field];
      if (value === undefined) {
        return { code: 'malformed_result', data: null };
      }
      if (!matchesFieldType(value, expected)) {
        return { code: 'malformed_result', data: null };
      }
    }
    const asOf = data.as_of;
    if (typeof asOf === 'string') {
      const ageMs = completedAtMs - Date.parse(asOf);
      if (Number.isFinite(ageMs) && ageMs > this.runtime.limits.maxResultAgeMs) {
        return { code: 'stale_result', data: null };
      }
    }
    return outcome;
  }
}

// 指数退避 + 确定性 jitter:延迟由 idempotency_key 与尝试次数共同
// 派生(同请求重放得到相同时间线),jitter 上限为该级退避基数。
const RETRY_BACKOFF_BASE_MS = 100;

function retryBackoffMs(idempotencyKey: string, attempt: number): number {
  const base = RETRY_BACKOFF_BASE_MS * 2 ** (attempt - 1);
  const jitter = Number.parseInt(
    createHash('sha256')
      .update(`${idempotencyKey}:${attempt}`, 'utf8')
      .digest('hex')
      .slice(0, 8),
    16,
  );
  return base + (jitter % RETRY_BACKOFF_BASE_MS);
}

function executeBusinessTool(
  request: ToolCallRequest,
  repository: MockBusinessRepository,
): BusinessOutcome {
  if (request.tool_name === 'escalate_to_human') {
    return {
      code: 'ok',
      data: {
        handoff_required: true,
        reason: request.arguments.reason,
        delivery_performed: false,
      },
    };
  }

  const orderId = String(request.arguments.order_id);
  const order = repository.findOrder(orderId);
  if (order === undefined) {
    return { code: 'not_found', data: null };
  }
  if (
    order.tenant_id !== request.tenant_id ||
    order.contact_id !== request.contact_id
  ) {
    return { code: 'unauthorized_order', data: null };
  }

  // P1-A 故障注入:声明 transient_failures 的订单在窗口内以
  // failure_mode 失败、窗口外恢复(即使同时声明了 failure_mode);
  // 未声明窗口的订单按 failure_mode 持续失败。
  const hasTransientWindow =
    order.transient_failures !== undefined && order.transient_failures > 0;
  const inWindow = repository.consumeTransientFailure(order.order_id);
  const activeMode: MockFailureMode | null = hasTransientWindow
    ? inWindow
      ? (order.failure_mode ?? 'retryable')
      : null
    : (order.failure_mode ?? null);
  if (
    activeMode === 'retryable' ||
    activeMode === 'server_error' ||
    activeMode === 'unavailable'
  ) {
    const code: ToolResultCode =
      activeMode === 'retryable'
        ? 'retryable_error'
        : activeMode;
    return { code, data: null };
  }
  const data = toolData(request.tool_name, order, request);
  if (activeMode === 'malformed') {
    // HTTP 200 但响应体畸形:类型错误触发输出 schema 校验失败。
    return {
      code: 'ok',
      data: { order_id: order.order_id, order_status: 12345 },
    };
  }
  if (activeMode === 'stale') {
    // 正常数据但携带远早于允许滞后的 as_of 时间戳。
    return { code: 'ok', data: { ...data, as_of: '2020-01-01T00:00:00.000Z' } };
  }
  return { code: 'ok', data };
}

function toolData(
  toolName: ToolName,
  order: MockOrderRecord,
  request: ToolCallRequest,
): Record<string, unknown> {
  switch (toolName) {
    case 'get_order_status':
      return {
        order_id: order.order_id,
        order_status: order.order_status,
      };
    case 'get_logistics_status':
      return {
        order_id: order.order_id,
        logistics_status: order.logistics_status,
        tracking_number: order.tracking_number,
      };
    case 'check_refund_eligibility':
      return {
        order_id: order.order_id,
        eligible: order.refund_eligible,
        reason: order.refund_reason,
        dry_run: true,
      };
    case 'create_refund_request_dry_run':
      return {
        order_id: order.order_id,
        eligible: order.refund_eligible,
        request_status: order.refund_eligible
          ? 'ready_for_approval'
          : 'not_eligible',
        requested_reason: request.arguments.reason,
        dry_run: true,
        external_side_effect: false,
      };
    case 'escalate_to_human':
      return {
        handoff_required: true,
        reason: request.arguments.reason,
        delivery_performed: false,
      };
  }
}

// P1-A 输出 schema:每个工具成功响应的必需字段与类型契约。
// 仅校验声明字段(允许额外元数据如 as_of);畸形响应被拒绝,
// 不让不符合契约的外部数据进入模型上下文。
type OutputFieldType = 'string' | 'boolean' | 'number' | 'string|null';

const OUTPUT_SCHEMAS: Readonly<Record<ToolName, Record<string, OutputFieldType>>> =
  Object.freeze({
    get_order_status: Object.freeze({
      order_id: 'string',
      order_status: 'string',
    }),
    get_logistics_status: Object.freeze({
      order_id: 'string',
      logistics_status: 'string',
      tracking_number: 'string|null',
    }),
    check_refund_eligibility: Object.freeze({
      order_id: 'string',
      eligible: 'boolean',
      reason: 'string|null',
      dry_run: 'boolean',
    }),
    create_refund_request_dry_run: Object.freeze({
      order_id: 'string',
      eligible: 'boolean',
      request_status: 'string',
      requested_reason: 'string',
      dry_run: 'boolean',
      external_side_effect: 'boolean',
    }),
    escalate_to_human: Object.freeze({
      handoff_required: 'boolean',
      reason: 'string',
      delivery_performed: 'boolean',
    }),
  });

function matchesFieldType(
  value: unknown,
  expected: OutputFieldType,
): boolean {
  switch (expected) {
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number';
    case 'string|null':
      return value === null || typeof value === 'string';
  }
}

function validateRequest(
  request: ToolCallRequest,
  manifest: ToolManifest | undefined,
  now: string,
): ToolResultCode | null {
  if (
    !isUuid(request.call_id) ||
    !isUuid(request.trace_id) ||
    !isUuid(request.tenant_id) ||
    request.contact_id.trim().length === 0 ||
    request.idempotency_key.trim().length === 0 ||
    Number.isNaN(Date.parse(request.deadline_at)) ||
    Date.parse(request.deadline_at) <= Date.parse(now) ||
    manifest === undefined
  ) {
    return 'invalid_request';
  }
  if (request.tool_manifest_version_id !== manifest.version_id) {
    return 'manifest_version_mismatch';
  }
  return null;
}

function validateSchema(
  value: Record<string, unknown>,
  schema: ToolManifest['input_schema'],
): boolean {
  const keys = Object.keys(value);
  if (
    schema.additionalProperties === false &&
    keys.some((key) => schema.properties[key] === undefined)
  ) {
    return true;
  }
  for (const field of schema.required) {
    if (value[field] === undefined) return true;
  }
  for (const [field, fieldSchema] of Object.entries(schema.properties)) {
    const fieldValue = value[field];
    if (fieldValue === undefined) continue;
    if (typeof fieldValue !== fieldSchema.type) return true;
    if (typeof fieldValue === 'string') {
      if (
        (fieldSchema.minLength !== undefined &&
          fieldValue.length < fieldSchema.minLength) ||
        (fieldSchema.maxLength !== undefined &&
          fieldValue.length > fieldSchema.maxLength)
      ) {
        return true;
      }
    }
  }
  return false;
}

function createResult(
  request: ToolCallRequest,
  manifest: ToolManifest | undefined,
  code: ToolResultCode,
  data: Record<string, unknown> | null,
  createdAt: string,
  attempts = 1,
  fallbackReason: string | null = null,
): ToolCallResult {
  const succeeded = code === 'ok';
  const outputHash = data === null ? null : hashJson(data);
  const resultId = `tool-result:${createHash('sha256')
    .update(
      [
        request.tenant_id,
        request.trace_id,
        request.tool_name,
        request.idempotency_key,
        code,
        outputHash ?? '',
      ].join(':'),
      'utf8',
    )
    .digest('hex')
    .slice(0, 32)}`;
  return {
    call_id: request.call_id,
    result_id: resultId,
    trace_id: request.trace_id,
    tenant_id: request.tenant_id,
    tool_name: request.tool_name,
    status: succeeded ? 'succeeded' : 'failed',
    code,
    retryable: RETRYABLE_RESULT_CODES.has(code),
    dry_run: manifest?.dry_run ?? true,
    data,
    fallback_reason: fallbackReason,
    audit: {
      call_id: request.call_id,
      trace_id: request.trace_id,
      tenant_id: request.tenant_id,
      tool_name: request.tool_name,
      tool_manifest_version_id: request.tool_manifest_version_id,
      decision: code,
      input_hash: hashJson(request.arguments),
      output_hash: outputHash,
      created_at: createdAt,
      attempts,
    },
  };
}

function hashJson(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(value)), 'utf8')
    .digest('hex');
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => compareText(left, right))
        .map(([key, nested]) => [key, canonicalize(nested)]),
    );
  }
  return value;
}

function normalizeNow(value: Date | string | undefined): string {
  const date = value === undefined ? new Date() : new Date(value);
  return date.toISOString();
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

interface BusinessOutcome {
  code: ToolResultCode;
  data: Record<string, unknown> | null;
}

interface IdempotencyRecord {
  input_hash: string;
  result: ToolCallResult;
}
