import type { PlatformCapabilities } from '@opensupport/shared';

// Chatwoot Adapter 的能力声明(2026-09-04):
// 只声明已实现并经测试验证的能力面——
// 会话拉取(fetch_conversation)尚未实现,P0-B 补齐后方可置 true。
// 模式决策器据 deriveModeCeiling 消费此表推导运行模式上限。
export const CHATWOOT_PLATFORM_CAPABILITIES: PlatformCapabilities = {
  can_message: true,
  can_private_note: true,
  can_assign: true,
  can_set_status: true,
  can_fetch_conversation: false,
};
