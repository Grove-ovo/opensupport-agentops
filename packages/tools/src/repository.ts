import type { ToolResultCode } from '@opensupport/shared';

// P1-A 故障注入模式:模拟真实商业 Adapter 的外部失败面。
// - retryable_error:未知瞬时错误(4xx/超时类,可重试)
// - server_error:   5xx 持续服务端错误
// - unavailable:    连接层不可用(DNS/拒绝连接)
// - malformed:      HTTP 200 但响应体不符合输出 schema
// - stale:          响应携带过期的 as_of 时间戳
export type MockFailureMode =
  | 'retryable'
  | 'server_error'
  | 'unavailable'
  | 'malformed'
  | 'stale';

export interface MockOrderRecord {
  tenant_id: string;
  contact_id: string;
  order_id: string;
  order_status: 'paid' | 'processing' | 'shipped' | 'delivered' | 'cancelled';
  logistics_status: 'not_shipped' | 'in_transit' | 'delivered' | 'exception';
  tracking_number: string | null;
  refund_eligible: boolean;
  refund_reason: string | null;
  /** 持续故障:该订单的每次调用都以 failure_mode 失败。 */
  failure_mode?: MockFailureMode | undefined;
  /** 瞬时故障:前 N 次调用以 failure_mode(缺省 retryable)失败,之后恢复。 */
  transient_failures?: number | undefined;
}

export class MockBusinessRepository {
  readonly orders: readonly MockOrderRecord[];
  readonly latencyByTool: Readonly<Record<string, number>>;
  private readonly transientRemaining = new Map<string, number>();

  constructor(
    orders: readonly MockOrderRecord[],
    latencyByTool: Readonly<Record<string, number>> = {},
  ) {
    this.orders = orders.map((order) => ({ ...order }));
    this.latencyByTool = { ...latencyByTool };
    for (const order of orders) {
      if ((order.transient_failures ?? 0) > 0) {
        this.transientRemaining.set(order.order_id, order.transient_failures ?? 0);
      }
    }
  }

  findOrder(orderId: string): MockOrderRecord | undefined {
    return this.orders.find((order) => order.order_id === orderId);
  }

  /** 该订单是否仍处于瞬时故障窗口(每次消耗一次)。 */
  consumeTransientFailure(orderId: string): boolean {
    const remaining = this.transientRemaining.get(orderId);
    if (remaining === undefined || remaining <= 0) return false;
    this.transientRemaining.set(orderId, remaining - 1);
    return true;
  }
}
