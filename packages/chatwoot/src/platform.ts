import type { PlatformCapabilities } from '@opensupport/shared';

// Chatwoot Adapter 的能力声明(2026-09-04,随 P0-B 更新):
// 只声明已实现并经测试验证的能力面。
// can_fetch_conversation 自 P0-B 起为 true:
// ChatwootConversationService.fetchRecentCustomerMessages 已实现会话消息拉取。
// 模式决策器据 deriveModeCeiling 消费此表推导运行模式上限。
export const CHATWOOT_PLATFORM_CAPABILITIES: PlatformCapabilities = {
  can_message: true,
  can_private_note: true,
  can_assign: true,
  can_set_status: true,
  can_fetch_conversation: true,
};
