export interface MockOrderRecord {
  tenant_id: string;
  contact_id: string;
  order_id: string;
  order_status: 'paid' | 'processing' | 'shipped' | 'delivered' | 'cancelled';
  logistics_status: 'not_shipped' | 'in_transit' | 'delivered' | 'exception';
  tracking_number: string | null;
  refund_eligible: boolean;
  refund_reason: string | null;
  /** 永久可重试故障(每次调用都失败,用于验证重试上限)。 */
  failure_mode?: 'retryable' | undefined;
  /** 瞬时故障次数:前 N 次调用失败,之后恢复(用于验证重试恢复)。 */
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
