export type ToolName =
  | 'get_order_status'
  | 'get_logistics_status'
  | 'check_refund_eligibility'
  | 'create_refund_request_dry_run'
  | 'escalate_to_human';

export type ToolRiskLevel = 'low' | 'medium' | 'high';

export type ToolResultCode =
  | 'ok'
  | 'duplicate_request'
  | 'invalid_schema'
  | 'invalid_request'
  | 'manifest_version_mismatch'
  | 'permission_denied'
  | 'unauthorized_order'
  | 'not_found'
  | 'timed_out'
  | 'retryable_error'
  | 'idempotency_conflict'
  | 'dry_run_only'
  // P1-A tool runtime hardening: external failure taxonomy.
  | 'rate_limited' // 429:本方限流器拒绝,未发起外部调用
  | 'server_error' // 5xx:外部系统持续服务端错误
  | 'unavailable' // 连接层不可用(DNS/拒绝连接/熔断前的网络层失败)
  | 'malformed_result' // 外部返回 200 但数据不符合输出 schema
  | 'stale_result' // 外部数据时间戳(as_of)超过最大允许滞后
  | 'circuit_open' // 熔断开启,快速失败未发起外部调用
  | 'budget_exceeded'; // 每 ticket 工具调用预算耗尽

export interface ToolJsonSchema {
  type: 'object';
  required: readonly string[];
  properties: Readonly<Record<
    string,
    {
      type: 'string' | 'number' | 'boolean';
      minLength?: number;
      maxLength?: number;
    }
  >>;
  additionalProperties: false;
}

export interface ToolManifest {
  name: ToolName;
  version_id: string;
  description: string;
  input_schema: ToolJsonSchema;
  risk_level: ToolRiskLevel;
  timeout_ms: number;
  max_retries: number;
  required_permissions: readonly string[];
  idempotent: boolean;
  dry_run: boolean;
}

export interface ToolCallRequest {
  call_id: string;
  trace_id: string;
  tenant_id: string;
  contact_id: string;
  tool_name: ToolName;
  tool_manifest_version_id: string;
  idempotency_key: string;
  arguments: Record<string, unknown>;
  permissions: string[];
  deadline_at: string;
  /** P1-A:每 ticket 工具调用预算的归属键;缺省回退 trace_id。 */
  ticket_id?: string;
}

export interface ToolAuditRecord {
  call_id: string;
  trace_id: string;
  tenant_id: string;
  tool_name: ToolName;
  tool_manifest_version_id: string;
  decision: ToolResultCode;
  input_hash: string;
  output_hash: string | null;
  created_at: string;
  /** 实际执行次数(含重试);验证 manifest.max_retries 与执行一致。 */
  attempts?: number;
}

export interface ToolCallResult<T = Record<string, unknown>> {
  call_id: string;
  result_id: string;
  trace_id: string;
  tenant_id: string;
  tool_name: ToolName;
  status: 'succeeded' | 'failed' | 'duplicate';
  code: ToolResultCode;
  retryable: boolean;
  dry_run: boolean;
  data: T | null;
  /**
   * P1-A:降级路径原因。结果来自"未发起外部调用"或"重试被阻止"的
   * 守卫路径(circuit_open/rate_limited/budget_exceeded)时记录,
   * 用于区分"工具失败"与"工具被治理拒绝";正常执行为 null。
   */
  fallback_reason?: string | null;
  audit: ToolAuditRecord;
}
