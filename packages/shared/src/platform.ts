// 平台无关契约(2026-09-04 冻结,见 docs/platform_port.md):
// canonical 入站事件、平台能力声明与对话平台端口在此定义。
// 各平台的翻译必须关在其 Adapter 包内;新代码一律从本模块导入,
// 禁止把具体平台(如 Chatwoot)的类型引入核心 Runtime。

export type CanonicalInboundEventSource = 'agent_bot' | 'account_webhook';

export interface CanonicalInboundEvent {
  tenant_id: string;
  source: CanonicalInboundEventSource;
  conversation_id: string;
  message_id: string;
  event_type: string;
  dedupe_key: string;
  payload_hash: string;
  is_customer_message: boolean;
  is_self_outgoing: boolean;
}

// 平台能力声明表:Adapter 必须如实上报已实现的能力面,
// 只声明已实现项——未实现的能力上报 true 属于违规声明。
export interface PlatformCapabilities {
  // 写公开回复(平台写回 API)
  can_message: boolean;
  // 写私有备注 / 内部建议
  can_private_note: boolean;
  // 分配人工团队或坐席
  can_assign: boolean;
  // 切换会话状态(如 reopen)
  can_set_status: boolean;
  // 拉取会话历史(P0-B 会话上下文补齐后置 true)
  can_fetch_conversation: boolean;
}

// 平台动作词汇表(契约层;Adapter 按能力声明决定支持范围)
export type PlatformActionKind =
  | 'public_reply'
  | 'private_note'
  | 'assign'
  | 'set_status'
  | 'handoff';

// 对话平台端口。P2-A 接第二个平台时保持该接口稳定;
// loadContext 留待 P0-B 会话上下文任务补充。
export interface ConversationPlatformPort {
  readonly platform: string;
  capabilities(): PlatformCapabilities;
}
