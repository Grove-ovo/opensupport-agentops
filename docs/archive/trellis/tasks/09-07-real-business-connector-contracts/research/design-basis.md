> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 设计依据与当前实现核对

核对日期：2026-09-07。代码工作区包含用户已有未提交修改；以下是本次读取的现状，不代表新增功能已经实现。外部文档用于核对语义，本任务制定的超时、授权和验收规则是本产品的设计决策。

## 1. 当前仓库证据

| 主题 | 证据 | 对本次设计的约束 |
|---|---|---|
| 平台端口 | `packages/shared/src/platform.ts` 的 `ConversationPlatformPort` 仅有 `platform`、`capabilities()` | 已有命名基础，仍需补操作端口和提供商无关 DTO |
| 在线耦合 | `apps/api/src/ticket-service.ts`、`packages/runtime-orchestrator/src/orchestrator.ts` 直接使用 Chatwoot 服务与连接 | 接口改名不足以解耦；组合根注入端口、仓储及审批返回类型均要改造 |
| 会话能力 | `packages/chatwoot/src/platform.ts` 已声明历史读取；`ticket-service.ts` 调用 `fetchRecentCustomerMessages` | `docs/platform_port.md` 中历史读取为 false 的描述已落后；现有读取也不能等同完整客服对话上下文 |
| 身份命名空间 | `infra/migrations/0017_conversation_automation_state.sql` 主键是 tenant + conversation | 两个 Chatwoot 账号或两种平台同号会冲突；连接实例必须参与唯一键 |
| 真实业务缺口 | `apps/api/src/ticket-service.ts` 的 `listMockOrders`、`new MockBusinessRepository`；`apps/api/src/e2e-repository.ts` 查询 `mock_orders` | 在线业务事实仍来自本系统模拟表；Mock 保留为显式测试提供商，禁止真实连接失败后回退 Mock |
| 工具边界 | `packages/shared/src/tools.ts`、`packages/tools/src/executor.ts`、`docs/tool_contract.md` | 已有 schema、权限、超时、重试等结构；依赖 Mock、进程内治理、dry-run 不能证明真实写入安全 |
| 审批边界 | `packages/shared/src/approval.ts`、`packages/approvals/src/snapshot.ts` 仅允许 `generated_action: public_reply`；`apps/api/src/operations.ts` 批准后发送回复 | 需要新增业务 ActionPlan 审批；旧回复审批不能当作业务写授权 |
| 在线持久化 | `ticket-service.ts` 在 202 后使用进程内 inflight Promise；`docs/async_monitor_worker.md` 的 worker 面向监控、评测和聚合 | 业务执行需要独立的持久化任务类型与恢复逻辑，不能声称既有监控队列已覆盖 |
| 远端不确定性 | `docs/adr/ADR-003-approval-delivery-locking.md` 记录远端成功、本地提交失败的窗口 | Outbox 只能保证本地意图不丢失，仍需外部幂等或对账；不能承诺跨系统 exactly-once |
| AI 提供商 | `packages/llm-runtime/src/types.ts` 的 `LLMProviderAdapter`，`apps/api/src/provider.ts` | 保留现有模型边界；模型、聊天平台、业务平台是三类独立适配边界 |

## 2. 外部协议核对

### Chatwoot：事件和操作是两条独立通道

账户 Webhook 提供消息、会话属性和状态等事件。官方文档说明 `conversation_status_changed` 不由 Agent Bot API 覆盖，因此需要核验账户 Webhook 订阅，不能仅接机器人消息入口。签名基于时间戳和原始请求体；本方案额外要求验证时间窗口并持久化去重。[官方 Webhook 文档](https://www.chatwoot.com/hc/user-guide/articles/1677693021-how-to-use-webhooks)

公开消息和内部备注都使用创建消息 API，通过 `private` 区分。`content_attributes` 可承载适配器标记，但该页面没有承诺客户端幂等键语义；本方案把“远端创建消息成功”与“客户已经读到”区分，并要求部署版本验证标记能否读回。[创建消息 API](https://developers.chatwoot.com/api-reference/messages/create-new-message)

分配坐席/团队使用 assignments API；会话状态接口必须显式传目标状态，避免将重复调用解释为重复翻转。分配、改状态和写备注不是一个外部原子事务，转人工必须报告分步结果。[分配 API](https://developers.chatwoot.com/api-reference/conversation-assignments/assign-conversation)、[状态 API](https://developers.chatwoot.com/api-reference/conversations/toggle-status)

### Shopify：名称相似的操作可能有不同副作用

`returnRequest` 创建需商家后续审核的 REQUESTED 退货请求；`returnCreate` 面向已经批准、直接开放处理的退货。两者不能仅因都返回 Return 对象而互换。此例只证明需要核对业务语义，不代表已选择 Shopify 或证明所有破损售后都可映射到退货。[returnRequest](https://shopify.dev/docs/api/admin-graphql/latest/mutations/returnRequest)、[returnCreate](https://shopify.dev/docs/api/admin-graphql/latest/mutations/returnCreate)

### MCP：调用标准与业务授权分开

MCP 的工具具有输入输出描述；官方规范要求不要无条件信任远端工具注解。本产品因此不将工具的“只读”“幂等”注解直接当作授权依据。后续 MCP 接入必须选择并锁定协议与 SDK 版本、验证服务器能力，复用本任务的业务 DTO 和执行授权。当前不将“字段类似 MCP 工具”写成已经提供 MCP Server。[MCP Tools（固定 2025-06-18 版本，仅作语义参考）](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)

## 3. 方案取舍

| 方案 | 优点 | 代价 | 本期结论 |
|---|---|---|---|
| 核心直接写 Chatwoot / 各 ERP API | 单接口接通快 | 外部字段与副作用渗透审批、风控、存储；每个平台都改核心 | 不采用 |
| 统一领域端口 + 提供商适配器；需要时提供商家部署的 REST Bridge | 明确业务含义、便于替换、可做统一契约测试；同时容纳不同 API | 每个提供商仍需语义映射、权限和恢复能力验证 | 本期采用 |
| 优先建设通用 MCP / 工作流平台，再补业务 | 开放面广 | 不能消除订单身份、售后语义、幂等差异；延迟主场景验证 | 后续独立增量 |

## 4. 设计状态与旧文档关系

- 本任务是父任务中平台解耦、真实业务连接、审批后执行范围的细化，不覆盖模型评测等其他路线。
- `docs/platform_port.md` 的最小接口冻结与“缺省能力无约束”不满足新场景；新协议采用显式版本、未知能力默认关闭。
- `docs/tool_contract.md` 中只适用于 Mock 的重试规则，不得直接套给真实写操作；写操作超时和响应损坏都可能意味着远端已执行。
- 新 PRD 与附件是目标规格。实施时更新对应 `docs/`、`.trellis/spec/` 和 ADR；本次不把未实现的协议写成 Active 实现规范。
- 尚未指定首个业务厂商、API 版本和沙箱，故可以完成通用契约设计，不能标记真实业务联调完成。

## 5. v1.1 规则补充依据

用户本次要求补齐业务分流、人工指令与恢复、任务生命周期。主 PRD §5.4–5.6 成为三个维度的规范性入口：问题路径与连接路由分离，人工指令与消息/业务授权分离，任务关闭与外部售后办结分离。会话接管后允许明确批准的一次操作，但不自动恢复 Agent；恢复也不批量执行旧授权。

新增 waiting_customer、closed/resolution_code、指令恢复步骤、责任与提醒是待开发设计，不是当前仓库功能盘点。客户等待 48 小时、人工待办/审批 24 小时均是可配置的产品默认值；没有实际商家 SLA 调研支持，不包装为行业标准。

首个提供商建议及官方依据见[Shopify / ERPNext 测试选型](first-business-system.md)。Shopify 的退货语义、材料字段与提交恢复差异促使本版区分规范意图、本地请求键和远端能力；不能让通用字段名称冒充厂商已经实现的功能。
