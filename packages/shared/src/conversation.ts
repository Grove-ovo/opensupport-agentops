// 会话级自动化状态与上下文契约(P0-B,见 docs/platform_port.md 与任务 PRD):
// L1 对话层(最近客户消息)、L2 派生层(携带实体)、L3 会话状态层
// (automation_state / open_clarification / generation)在此统一类型化。
// 安全锁(human_owned / generation)存于自有 PostgreSQL,永不外放。

export type ConversationAutomationState = 'bot_active' | 'human_owned';

export interface OpenClarification {
  question: string;
  entity_type: 'order_id';
  asked_at: string;
}

// Router 消费的会话上下文(纯代码,零 LLM 成本):
// carried_order_ids 仅携带已通过工具层归属校验历史的实体引用,
// 每次实际使用仍需重新经过工具层归属校验。
export interface RouterConversationContext {
  carried_order_ids: readonly string[];
  open_clarification: OpenClarification | null;
}

// 完整 ConversationContext(pipeline 入口组装)。
export interface ConversationContext {
  automation_state: ConversationAutomationState;
  generation: number;
  carried_order_ids: readonly string[];
  open_clarification: OpenClarification | null;
  clarification_count: number;
  recent_customer_messages: readonly string[];
}

export const MAX_CLARIFICATIONS_PER_CONVERSATION = 2;

// 会话上下文配置版本:recent-N 轮数、澄清上限、代数策略的当前组合。
// 任一参数变化必须递增此版本——它进入 TraceVersionSnapshot,
// 变更触发 Release Gate(与 prompt 变更同级)。
export const CONVERSATION_CONFIG_VERSION_ID = 'conversation-v1';
export const CONVERSATION_RECENT_TURNS = 5;
