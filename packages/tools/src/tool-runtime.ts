import type { ToolName, ToolResultCode } from '@opensupport/shared';

// P1-A tool runtime hardening:跨 executor 实例共享的治理状态。
// ticket-service 每个事件用该联系人订单构建新的 MockBusinessRepository
// 和 ToolExecutor,但熔断/限流/预算必须跨事件存活——否则一个实例的
// 故障积累随实例销毁而清零,熔断永远打不开。生产端在服务构造时创建
// 一个 ToolRuntime 并注入每个 per-event executor。

export interface ToolRuntimeLimits {
  /** 每 (tenant, tool) 滑动窗口内的最大调用次数。 */
  rateLimitPerMinute: number;
  /** 每 (tenant, ticket|trace) 的最大工具调用次数。 */
  maxCallsPerTicket: number;
  /** 连续健康类失败达到该阈值后熔断打开。 */
  circuitFailureThreshold: number;
  /** 熔断打开后经过该时长进入 half-open 试探。 */
  circuitCooldownMs: number;
  /** 外部结果 as_of 时间戳允许的最大滞后。 */
  maxResultAgeMs: number;
}

// 默认值面向单租户试点流量:宽松到不影响 e2e/负载演练
// (production-load 全程 22 个事件、e2e 无故障注入 fixture),
// 又能在真实外部故障下及时打开熔断。
export const DEFAULT_TOOL_RUNTIME_LIMITS: Readonly<ToolRuntimeLimits> =
  Object.freeze({
    rateLimitPerMinute: 600,
    maxCallsPerTicket: 20,
    circuitFailureThreshold: 5,
    circuitCooldownMs: 30_000,
    maxResultAgeMs: 300_000,
  });

// 健康类失败:计入熔断连续失败计数。业务结论(not_found/
// unauthorized_order)与请求校验错误不计——它们不是外部系统健康信号。
// rate_limited 是本方限流,同样不计。
export const CIRCUIT_FAILURE_CODES: ReadonlySet<ToolResultCode> = new Set([
  'retryable_error',
  'server_error',
  'unavailable',
  'malformed_result',
  'stale_result',
  'timed_out',
]);

// 自动重试资格:仅可重试且幂等的调用进入重试循环
// (executor 侧再叠加 manifest.idempotent 检查)。
// rate_limited 不自动重试——立即重试只会继续烧本方令牌。
export const RETRYABLE_RESULT_CODES: ReadonlySet<ToolResultCode> = new Set([
  'retryable_error',
  'server_error',
  'unavailable',
  'malformed_result',
  'stale_result',
]);

type CircuitState = 'closed' | 'open' | 'half_open';

interface CircuitEntry {
  state: CircuitState;
  consecutiveFailures: number;
  openedAtMs: number;
  lastFailureCode: ToolResultCode | null;
}

const RATE_WINDOW_MS = 60_000;

export class ToolRuntime {
  readonly limits: ToolRuntimeLimits;
  private readonly circuits = new Map<string, CircuitEntry>();
  private readonly rateWindows = new Map<string, number[]>();
  private readonly budgetCounts = new Map<string, number>();

  constructor(limits: Partial<ToolRuntimeLimits> = {}) {
    this.limits = { ...DEFAULT_TOOL_RUNTIME_LIMITS, ...limits };
  }

  /**
   * 熔断状态查询(惰性转移):open 且冷却期已过 -> half_open,
   * 允许一次试探调用;closed 直接放行。
   */
  circuitStatus(tenantId: string, toolName: ToolName, nowMs: number): {
    state: CircuitState;
    lastFailureCode: ToolResultCode | null;
  } {
    const entry = this.circuits.get(circuitKey(tenantId, toolName));
    if (entry === undefined) {
      return { state: 'closed', lastFailureCode: null };
    }
    if (
      entry.state === 'open' &&
      nowMs - entry.openedAtMs >= this.limits.circuitCooldownMs
    ) {
      entry.state = 'half_open';
    }
    return { state: entry.state, lastFailureCode: entry.lastFailureCode };
  }

  /** 最终结果为健康类失败时调用;half_open 试探失败立即重新打开。 */
  recordCircuitFailure(
    tenantId: string,
    toolName: ToolName,
    code: ToolResultCode,
    nowMs: number,
  ): void {
    const key = circuitKey(tenantId, toolName);
    const entry = this.circuits.get(key) ?? {
      state: 'closed' as CircuitState,
      consecutiveFailures: 0,
      openedAtMs: 0,
      lastFailureCode: null,
    };
    entry.consecutiveFailures += 1;
    entry.lastFailureCode = code;
    if (
      entry.state === 'half_open' ||
      entry.consecutiveFailures >= this.limits.circuitFailureThreshold
    ) {
      entry.state = 'open';
      entry.openedAtMs = nowMs;
    }
    this.circuits.set(key, entry);
  }

  /** 最终结果成功时调用:关闭熔断并清零连续失败计数。 */
  recordCircuitSuccess(tenantId: string, toolName: ToolName): void {
    this.circuits.delete(circuitKey(tenantId, toolName));
  }

  /**
   * 滑动窗口限流:窗口内有余量则消耗一个令牌并返回 true。
   * 计数的是实际发起的外部调用尝试(含重试的每次尝试)。
   */
  tryConsumeRate(tenantId: string, toolName: ToolName, nowMs: number): boolean {
    const key = rateKey(tenantId, toolName);
    const windowStart = nowMs - RATE_WINDOW_MS;
    const timestamps = (this.rateWindows.get(key) ?? []).filter(
      (ts) => ts > windowStart,
    );
    if (timestamps.length >= this.limits.rateLimitPerMinute) {
      this.rateWindows.set(key, timestamps);
      return false;
    }
    timestamps.push(nowMs);
    this.rateWindows.set(key, timestamps);
    return true;
  }

  /**
   * 每 ticket 预算:入口先查余量(hasBudget),确认会真实执行时
   * 再扣减(consumeBudget)。按调用次数计(一次 execute 计一次,
   * 不按重试尝试放大;被治理拒绝的调用不扣减)。
   */
  hasBudget(tenantId: string, budgetKey: string): boolean {
    const used = this.budgetCounts.get(`${tenantId}:${budgetKey}`) ?? 0;
    return used < this.limits.maxCallsPerTicket;
  }

  consumeBudget(tenantId: string, budgetKey: string): void {
    const key = `${tenantId}:${budgetKey}`;
    this.budgetCounts.set(key, (this.budgetCounts.get(key) ?? 0) + 1);
  }

  /** 测试辅助:清空全部治理状态。 */
  reset(): void {
    this.circuits.clear();
    this.rateWindows.clear();
    this.budgetCounts.clear();
  }
}

function circuitKey(tenantId: string, toolName: ToolName): string {
  return `${tenantId}:circuit:${toolName}`;
}

function rateKey(tenantId: string, toolName: ToolName): string {
  return `${tenantId}:rate:${toolName}`;
}
