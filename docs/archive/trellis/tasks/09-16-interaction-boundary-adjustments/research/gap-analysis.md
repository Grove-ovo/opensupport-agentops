> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 现状 vs 调整指令差异分析

来源指令：`docs/product-interaction-boundary-adjustments.md`（2026-09-16）
分析范围：`packages/*`、`apps/api`、`apps/web`、`infra/migrations`
分析方式：只读代码走查，全部结论附 `file:line` 证据。

> 结论先行：现有代码已经有一套可用的**确定性降级引擎**（`shadow/assist/auto`）和一套
> **业务方案审批**子系统，但两者都不是指令描述的目标形态。最大的结构性缺口是：
> (1) 不存在"回复辅助卡片"与"独立草稿"实体，L1 被实现为"审批 AI 回复"；
> (2) 缺少主管角色与越权升级路径；
> (3) 缺少面向客户的进度表述校验。
> 已经做得好、应当保留的部分见第 6 节。

---

## 1. 沟通分层：L0 / L1 / L2

### 1.1 现状

代码中存在**两套并行且互不对应**的词汇，均未使用 `L0/L1/L2`。

**A. Ticket 级运行时模式** — `packages/shared/src/trace.ts:3`

```ts
export type RuntimeMode = 'shadow' | 'assist' | 'auto';
```

动作枚举 `packages/shared/src/runtime-mode.ts:7-11`：

```ts
export type RuntimeModeAction = 'private_note' | 'create_approval' | 'public_reply' | 'handoff';
```

实际语义（`packages/runtime-orchestrator/src/orchestrator.ts:130-173`）：

| 现有模式 | 实际行为 | 与指令的差距 |
| --- | --- | --- |
| `shadow` | 发内部备注，客户不可见 | 无对应层级 |
| `assist` | 用 `pipeline.response.text` 建一条**待审批的 AI 回复** | **与 L1 语义冲突**：L1 是"辅助资料 + 客服自己写草稿"，不是审批 AI 回复 |
| `auto` | 直接发公开回复 | 近似 L0，但缺少指令要求的"授权范围内表达"约束 |
| `handoff` | orchestrator 只改状态，不发消息 | 近似 L2 的起点，但没有人工作项 |

**B. 会话级自动化控制** — 两张表并存：

- 旧：`ConversationAutomationState = 'bot_active' | 'human_owned'`
  （`packages/shared/src/conversation.ts:6`，表 `conversation_automation_states`，`infra/migrations/0017_conversation_automation_state.sql:9-27`）
- 新：`business_conversations`，同时有 `mode`（`shadow|assist|auto`）与 `control`（`bot_active|human_owned|paused`）两列
  （`infra/migrations/0020_business_workflow_runtime.sql:29-30`，类型见 `packages/business-runtime/src/types.ts:52-53`）

→ 两张表两套词汇，是重复的会话控制权威（gap #12）。

### 1.2 分层决策

`decideRuntimeMode`（`packages/runtime-control/src/mode-decision.ts:44-50`）是**纯确定性代码，无 LLM 参与**，输入见 `packages/shared/src/runtime-mode.ts:43-51`。

- 只能**降级**，不能升级；`requested_mode` 是连接级静态配置（`apps/api/src/ticket-service.ts:584,409`）。
- 输入中**没有会话控制状态**（`automation_state` / `control`），因此无法实现"层级由场景规则 + 当前事实 + 控制状态共同决定"。
- LLM 只产出 `pipeline.response.text`，从不提出层级候选 → 与"模型只提供候选判断"的要求不符（方向相反，但需补候选通道）。

### 1.3 缺口清单（沟通分层）

| # | 缺口 | 严重度 | 证据 / 需改动处 |
| --- | --- | --- | --- |
| C1 | 无 `L0/L1/L2` 词汇；`assist` 语义 = 审批 AI 回复，而非"辅助卡 + 独立草稿" | 冲突 | `packages/shared/src/trace.ts:3`；`runtime-mode.ts:7-11`；`mode-decision.ts:131-150` |
| C2 | L1 提供 approve/reject/编辑 AI 回复，而非"编辑自己的草稿、无审批" | 冲突 | `apps/api/src/operations.ts:255-313`；`operations-routes.ts:56,74`；`0008_approval_snapshots.sql` 状态含 `pending/approved/edited/rejected/escalated` |
| C3 | 无草稿实体、无独立编辑区；辅助卡片内容即发送内容 | 缺失 | `packages/shared/src/chatwoot-delivery.ts:17-27`；`apps/api/src/operations.ts:334-337,402-412` |
| C4 | 分层决策不读会话控制状态；无 LLM 候选通道 | 部分 | `mode-decision.ts:43-51,89-202` |
| C5 | 仅两态控制，无"L1 待回复暂停同会话其他自动发送" | 缺失 | `conversation.ts:6`；`0017:20-22`；`ticket-service.ts:646-679` 仅挡 `human_owned` |
| C6 | "待回复"与"待业务审批"不可区分；业务审批实际占用沟通权 | 冲突 | `approval_requests.generated_action` 恒为 `public_reply`（`0008`）；`operations.ts:695-709`；`types.ts:116` |
| C7 | 存在显式 `resume_automation`（"交回 AI"），与"人工办结自动恢复 L0"冲突 | 冲突 | `operator-service.ts:459-541`；`instructions.ts:25`；`service.ts:320` |
| C8 | 无 L2 > L1 > L0 优先级；两套状态机并存 | 缺失 | `0020:29-30`；`0017:9-27` |
| C9 | 系统消息标记不一致（`agentops_generated` vs `agentops_origin_ref`），自发消息可能被误判为人工接管 | 部分 | `packages/chatwoot/src/payload.ts:150-152` vs `conversation-adapter.ts:163`；接管判定 `ticket-service.ts:293-305` |
| C10 | handoff 无人工工作项与交接摘要 | 部分 | `orchestrator.ts:154-172`；`ticket-service.ts:766-826`；无 `human_work_item` 表 |
| C11 | 无"指出问题／重新核实"入口（与"编辑回复"分离） | 缺失 | 迁移与 `apps/api` 全库无相关列/路由 |

### 1.4 已具备的接管检测

真实人工接管检测已存在两处：

- 旧：`apps/api/src/ticket-service.ts:293-305`（任意非客户、非自身的对外消息 → `human_owned`）
- 新：`packages/business-runtime/src/service.ts:283-296`（`operator|external_bot|unknown` 公开消息 → `human_owned`/`paused`，原因 `external_takeover`）

恢复路径：`reactivateConversationAutomation`（`apps/api/src/e2e-repository.ts:331-346`）仅在 `conversation_status_changed → open` 触发（`ticket-service.ts:307-314`）；业务运行时**刻意不在状态回调时恢复**（`packages/business-runtime/src/service.ts:320`）。

---

## 2. 业务审核卡片与方案修订

### 2.1 现状

**两套互不连通的审批子系统：**

**A. 旧 trace 审批**（`packages/approvals`）

- 状态：`'pending' | 'approved' | 'edited' | 'rejected' | 'escalated' | 'expired'`（`packages/shared/src/approval.ts:6-12`）
- 快照只针对回复：`generated_action: 'public_reply'`（`approval.ts:19`）
- 动作：`'approve' | 'edit' | 'reject' | 'escalate' | 'expire'`（`approval.ts:55-60`），校验 `actions.ts:255`
- **无 `reason` 字段，无原因分类**；`edit` 是审批动词且直接发送文本（`actions.ts:109-130`）

**B. 业务方案审批**（`packages/business-runtime`）

- `WorkState = 'collecting'|'waiting_customer'|'waiting_approval'|'executing'|'waiting_external'|'needs_attention'|'closed'`（`types.ts:18-25`）
- `business_plans.state` CHECK `('pending','approved','rejected','expired','superseded')`（`0020:88`）
- 决策只有 `'approve' | 'reject'`（`operator-service.ts:255,287`；API 枚举 `business-routes.ts:170`）
- `reason` 为自由文本、上限 1000（`operator-service.ts:270`）

### 2.2 缺口清单（业务审核）

| # | 缺口 | 严重度 | 证据 / 需改动处 |
| --- | --- | --- | --- |
| A1 | 无"回复辅助卡片"；旧审批把回复编辑与 approve/reject/escalate 混在一起 | 冲突 | `ApprovalsView.tsx:15-22,173-176` |
| A2 | 业务审核卡缺少"人工接手"按钮（目前只有 `control` 接管） | 部分 | `WorkItemsView.tsx:849-869`；`:337-350` |
| A3 | 动作标签笼统（"批准当前版本"/"通过"/"退回当前版本"），非"批准创建申请／退款／换货方案" | 冲突 | `apps/web/src/locales/zh.ts:99-100,310` |
| A4 | 无原因分类（5 项单选、"其他"必填说明） | 缺失 | 拒绝仅自由文本 `operator-service.ts:270`；`business-routes.ts:170` |
| A5 | 卡片必须先填表才能阅读／通过 | 冲突 | `WorkItemsView.tsx:303,853-855,864` |
| A6 | "退回修改 ≠ 拒绝客户/任务完成"未建模；reject 直接置 `rejected` + attention | 冲突 | `operator-service.ts:328-338`；`zh.ts:100` |
| A7 | 无修订次数上限（1 次自动 V2 后转人工） | 缺失 | 无计数字段；`instructions.ts:211-214` 无上限 |
| A8 | 反馈未带入重新拟案（`propose` 不接收 reason/note/reviewer；`PlanSnapshot` 无"改了什么/依据/未解决"字段） | 缺失 | `operator-service.ts:107-116`；`types.ts:316-349` |
| A9 | 无授权维度（动作类型／金额额度／政策例外／店铺与对象范围） | 缺失 | `operator-service.ts:818-821`；`0020:78-83` |
| A10 | 无主管角色与升级路径；无"超出哪条边界"展示 | 缺失 | 全库无 `supervisor`；旧 `escalate` 是终态 `actions.ts:311-316` |
| A11 | 卡片未区分"权限内／越权／信息不足／平台不支持" | 部分 | 错误码存在（`planner.ts:64`；`executor.ts:313`）但 UI 只按 role+state 出通用批准按钮 `WorkItemsView.tsx:849` |
| A12 | 不支持的动作未做"受限、无系统内批准按钮"处理 | 缺失 | `WorkItemsView.tsx:849-869` |
| A13 | 旧批准不可继承只做到部分（superseded/revoke 有，重批路径缺） | 部分 | `service.ts:773-781`；复用分支 `operator-service.ts:308-321` |

### 2.3 已具备的良好基础

- 方案版本化：`business_plans.version` + `UNIQUE(work_item_id,version)`（`0020:86,90`），`savePlan` 递增（`operator-service.ts:194-214`）
- `invalidate()` 作废 pending 方案并撤销授权（`service.ts:773-781`）；`decideInTransaction` 要求 `state==='pending'`（`operator-service.ts:322-326`）
- 授权绑定 plan + actor + authority revision + role + snapshot hash（`0020:93-100`；插入 `operator-service.ts:393-405`），执行时复查（`executor.ts:347-364`）
- 重新调查确实发生：`prepareBusinessPlan` 每次都重查订单/资格（`service.ts:592-734`）
- 风险判定是**规则/阈值**而非 LLM（`packages/shared/src/risk.ts:12-47`；`mode-decision.ts:97-166`）

---

## 3. 业务动作与外部集成

### 3.1 现状

**业务动作枚举**（`packages/shared/src/connectors.ts:76`，同 `infra/migrations/0019_connector_foundation.sql:61`）：

```ts
type BusinessRouteOperation = 'order.read' | 'shipment.read' | 'aftersales.read' | 'aftersales.request.create';
```

→ **只有 1 个写操作**。没有 `refund.create`、`return.approve`、`exchange.create`。

**原因分类硬编码为破损**：

- `AftersalesDraft.reason_code: 'product_damaged'`（`types.ts:231`），`validateDraft` 强制（`bridge.ts:754`），`service.ts:677` 硬编码
- `request_kind` 只有 `'damage_review' | 'return_request'`（`types.ts:90`）
- Shopify 校验原因必须是 `damaged`/`damaged-or-defective`（`shopify.ts:384-388`），拒绝 `request_kind !== 'return_request'`（`shopify.ts:349-350`）
- `resolution_preference: 'review_only' | 'refund' | 'replacement'`（`types.ts:89`）被记录但**从不执行**，仅作为偏好转发（`service.ts:679`）；`shopify.ts:480` 明确禁止退款变更

**工作类型**（`types.ts:10-17`）：`policy_answer | order_lookup | logistics_lookup | damage_request | aftersales_followup | unknown | unsupported`
→ planner 只对 `damage_request` 建业务方案，其余 → `unsupported_semantics`（`service.ts:599-600`）。

### 3.2 执行与核验

执行链路 `WorkflowExecutor.run`（`packages/business-runtime/src/executor.ts:52`）：

- **执行前重验很扎实**：只读上下文复查（`:59-68`）+ 完整重算 `prepareBusinessPlan` 并逐字段比对已批准快照（`:69-85`）
- `beginSend` 复查输入哈希并 `authorize`（`:239-283`），其中复查连接状态/版本、能力（`:308-313`）、generation/ownership、授权 revision+过期（`:347-364`）、身份（`:397-405`）、政策（`:416-422`）
- 结果分类：`SubmissionReceipt.status`（`connectors.ts:65`：`applied|accepted|rejected|outcome_unknown`）→ 命令态（`:456-470`）
- 查回：`reconcile`（`:522-686`）用 `lookupSubmission` + `getRequest` + `matchRequest`（`:687-700`）；仅 `succeeded` 且有 `resource_ref` 才通知（`:736-743`）
- 回调仅作信号，调度 reconcile/tracking（`worker.ts:315-362`）
- 去重：事件语义键（`service.ts:190-228`）、回调投递/语义去重+隔离（`apps/api/src/business-callbacks.ts:76-101`）、单次 POST 围栏（`composition.ts:160-195`；`0021_shopify_dispatch_fence.sql`）
- 重试安全：`retry_notification` 只查回或替换未发送失败通知，从不重建申请（`instructions.ts:237-256`）

### 3.3 完成条件

按**命令集合**而非按业务动作收口：`messageCompleted` 仅在公开回复与内部备注两条命令都 `succeeded` 且子命令全部落定时关闭，resolution `'aftersales_request_submitted'`（`executor.ts:900-916`）；只读类型在回复后关闭（`:918-957`）。

Resolution 码：`answered|aftersales_request_submitted|manual_handoff|user_withdrew|unsupported_closed|no_response`（`operator-service.ts:571-579`）

→ **无退货/换货/退款各自的完成条件，无"退款到账"终态**。

### 3.4 集成层

- 连接器**类型**：`CONNECTOR_DEFINITIONS`，含 `category: 'conversation' | 'business'` 与 `adapter_version`（`apps/api/src/connection-service.ts:75-81`）
- 连接**实例**：`integration_connections` 行（`0019:5-33`）
- 能力声明：`OperationProfile[]`（`connectors.ts:13-29`），只读探测（`connection-service.ts:142-166`）
- 路由：按 workspace + inbox + operation 经 `integration_route_bindings`（`service.ts:517-535`；`connection-service.ts:248-260`）——**未从订单号猜店铺**，符合要求
- 两类适配器接口**确实分离**：`WorkflowDependencies.business()` / `.conversation()`（`service.ts:52-53`），背后是 `BusinessPort`（`types.ts:259-315`）与 `ConversationPlatformPort`（`packages/shared/src/conversation-platform.ts:138`）
- 实现：`ShopifyBusinessAdapter`（`shopify.ts:87`）、`RestBusinessBridge`（`bridge.ts:62`）、`ChatwootConversationAdapter`（`composition.ts:70`）
- 选择：按 `connector_key` 硬编码（`composition.ts:221-228`）

### 3.5 对客表述校验

**完全缺失。** 现有保护只有：

- 静态后缀"此状态不代表退款到账"（`planner.ts:106`）
- 静态通知模板（`service.ts:727-730`）
- 模板占位符校验（`operator-service.ts:136-147`）
- 内容哈希/等值完整性校验（`executor.ts:978-982`；`instructions.ts:252`）

→ 没有任何地方把出站文本与任务真实状态比对，也没有阻断冲突表述。

### 3.6 缺口清单（业务与集成）

| # | 缺口 | 严重度 | 需改动处 |
| --- | --- | --- | --- |
| B1 | 无 A0–A3 授权分层；只有二元角色 | 缺失 | `operator-service.ts:818-821`、`storage.ts:64-65`、`instructions.ts:16-29` |
| B2 | "创建申请／批准退货／实际退款"被合并为一个操作 | 冲突 | 扩展 `connectors.ts:76` 与 `types.ts:259-315`；拆分 `plan.kind`/`pending_action_kind`（`types.ts:116,326`） |
| B3 | 原因硬编码 `product_damaged` | 冲突 | `types.ts:231`、`bridge.ts:754`、`service.ts:677` |
| B4 | 无换货动作与替换商品处理 | 缺失 | `types.ts:90,196,215,229`；`shopify.ts:736` |
| B5 | `resolution_preference` 的 refund/replacement 从不执行；无退款阶段区分 | 冲突 | `types.ts:233`；`shopify.ts:480` |
| B6 | 不支持动作无"受限展示"与能力缺口记录 | 缺失 | `planner.ts:63-64`、`service.ts:478-480`；`0020` 无相应字段 |
| B7 | 工作/命令词汇缺少独立"结果待核对" | 部分 | `types.ts:18-37`；`executor.ts:456-511` |
| B8 | 消息状态缺"平台已接受发送"与"发送结果待核对" | 部分 | `connectors.ts:65`；`executor.ts:460-470` |
| B9 | **无出站表述校验**（自动与人工草稿均无） | 缺失 | 需在 `executor.ts:764-867`（`enqueueNotifications`）与 `instructions.ts:319-401`（`message`）加发送前检查 |
| B10 | 分类器在 `human_controlled` 时拒绝（与 A2"先审"冲突） | 部分 | `apps/api/src/business-classifier.ts:57-58` |
| B11 | 适配器按硬编码 `connector_key` 选择，非注册表 | 部分 | `composition.ts:221-228` |
| B12 | 无主管升级/越权路径 | 缺失 | `operator-service.ts:249-279`、`decideInTransaction:280-458` |
| B13 | 完成条件是"申请已创建"终态，非按动作 | 部分 | `executor.ts:900-916` |
| B14 | 不支持动作仍可能暴露系统内批准按钮 | 部分 | 仅 `damage_request` 建方案（`service.ts:599`）；UI/路由 `business-routes.ts:130-173` |

---

## 4. 角色、界面与服务端鉴权

### 4.1 现状

**只有单一 `OperatorPrincipal`，无 Operator/Supervisor/Admin 角色体系，无 workspace 实体。**

```ts
// apps/api/src/contracts.ts:429-436
export interface OperatorPrincipal {
  subject: string; display_name: string | null; email: string | null;
  roles: readonly string[]; tenant_ids: readonly string[]; admin: boolean;
}
```

- 角色来自 **OIDC claims**，非数据库授予：`mapOperatorClaims` 读 `agentops_roles` / `agentops_tenants`（`operator-auth.ts:180-199`）
- 真正的**门禁角色**只有 `operator` / `admin`（`config.ts:244-245`）；其余是权限串：`work_items.read`、`work_items.manage`、`aftersales.propose`、`aftersales.approve`、`conversation.reply.approve`、`conversation.control`、`connections.manage`（`business-routes.ts:57-65`；`operator-service.ts:117-121,266-269,468`；`connection-routes.ts:49`）
- **全库无 `supervisor`**
- 会话：`@fastify/secure-session` cookie `agentops_operator` + CSRF 头（`operator-auth.ts:11-12,59-70,143-155`）；**无登录页、无角色选择器** → "不能选 Admin 提权"天然满足
- 角色也按租户持久化：`business_authorities(tenant_id, actor_id, roles jsonb, revision, active, expires_at)`（`0020:78-83`），每次操作员变更时从会话角色 upsert（`storage.ts:86-102`）
- **tenant 即 workspace 代理**；Admin 得通配范围 `tenant_ids: admin ? ['*'] : tenantIds`（`operator-auth.ts:197`）。无 `users`/`roles`/`workspaces` 表（`0014` 只有 `canonical_inbound_events`、`async_job_outbox`、`operational_aggregates`）

### 4.2 服务端鉴权现状

| 端点组 | 现有检查 | file:line |
| --- | --- | --- |
| `/api/v1/tenants/*` 核心 | 仅 `requireSession` + `assertTenant` | `app.ts:173-177,197-299` |
| `overview`/`settings*`/`model-config`/`policy-versions*`/`policy-retrieval-smoke-test`/`tool-manifest`/`risk-rules`/`tool-dry-run`/`releases/*` | 仅 `assertTenant` + 变更时 CSRF；**无任何角色检查** | `operations-routes.ts:25-30,524-537` |
| `approvals/:id/actions` | `assertTenant` + CSRF + 拒收 `actor_id`；**无角色检查** | `operations-routes.ts:53-100` |
| `/api/v1/work-items*` | GET 需 5 个权限串之一；变更在服务内校验角色 | `business-routes.ts:37-69`；`storage.ts:64-65`；`operator-service.ts:818-821` |
| 连接路由 | 需 `connections.manage` 或 admin | `connection-routes.ts:46-50` |

关键问题：

- **operations 面完全没有 Operator/Supervisor/Admin 鉴权**。任何有租户范围的操作员都能调用 model-config、凭证/Chatwoot 设置、政策导入发布、release 流转、tool dry-run、`applyApprovalAction`。`operations.ts` 内零角色引用
- `business-routes.ts:106` 把 `admin` 并入 roles，且 `role()` / `storage.operator()` 视 `'admin'` 为无条件旁路（`operator-service.ts:819`；`storage.ts:64`）→ **Admin 能批准业务方案**，与指令直接冲突
- Admin 通配租户范围 → 默认可见全部租户业务数据，与"Admin 不默认展示全部客户会话"冲突
- 权限模型是**扁平**的，无金额额度、政策例外范围、店铺/对象范围
- 无越权升级路径：`decide` 只有 `approve|reject`（`business-routes.ts:170`）

### 4.3 前端

- **静态导航、角色无关**：`NAV_ITEMS` 常量数组（`AppShell.tsx:28-37`），所有人渲染相同（`:60-70`）；`principal` 只用于身份标签（`:93-96`）
- **默认落地页所有人都是 `overview`**（`App.tsx:99`）；无"我的工作/团队待办/系统管理"入口；locale 只有 `nav.overview/traces/approvals/releases/knowledge/tools/settings`（`locales/en.ts:130-136`）
- 视图按字符串映射选择（`App.tsx:111-120`）
- **仅 `WorkItemsView` 有客户端门禁**：`can(role) = principal.admin || principal.roles.includes(role)`（`WorkItemsView.tsx:209-210`、`772-778`）。`ApprovalsView`/`SettingsView`/`PolicyKBView`/`ToolRiskView`/`ReleasesView` **完全无角色门禁**
- **草稿编辑区**：一个回复 textarea，初值取 `w.facts.reply_draft`（`WorkItemsView.tsx:200,539-548`）。但提交调用 `propose` 建 **`public_reply` 方案，仍需审批**（`:549-562`）。直接发送只有 `send_reply_once`，且仅当 `conversation.control === 'human_owned'`（`:567-568`）
- **无独立"回复辅助卡片"组件**：事实/订单/物流/政策内联在 `work.facts` fieldset（`:383-414`），与可编辑事实输入混在一起；无"指出问题/重新核实"入口
- `ApprovalsView` 是旧的 AI 回复审批队列，含**批量通过**（`ApprovalsView.tsx:83-107,118-120`）→ 与"回复卡无审批流"冲突

### 4.4 工作项

- 队列概念存在：`business_work_items` 有 `owner_queue`、`owner_user`、`revision`、`state`（`0020:56-71`；`types.ts:120-121`）
- 负责人只能通过 `claim` 设置（`operator-service.ts:564-569`）；**无主管改派端点**——`transition` 只接受 `close|reopen|merge|claim`（`business-routes.ts:198`）
- 并发保护**扎实**：`expected_revision` → `version_conflict`（`operator-service.ts:814-817`）；plan version+snapshot hash（`:303-307`）；conversation `generation`/`ownership_epoch`（`:358-362`）；`FOR UPDATE` 行锁（`:293`）；`business_audits` 幂等（`storage.ts:74-82`）
- **缺**：发送/审批前的负责人校验。`decideInTransaction` 从不读 `work.owner_user`，任何持角色者都能批别人的项

### 4.5 任务详情组合

一个任务详情**当前可以**同时渲染回复草稿区与业务方案卡，但两者不独立：

- `WorkDetail` → `TaskEditor` 渲染回复 textarea（`WorkItemsView.tsx:539-570`）与方案列表 + `PlanReview`（`572-628,737-873`）
- 两者走**同一张 `business_plans` 表**（`kind IN ('public_reply','business_action_plan')`，`0020:86`）与**同一个 `decide` 端点**（`operator-service.ts:266-269`）
- 因此**批准回复方案会推进发送**，不存在"发送只推进回复状态"的分离
- 无"待回复"/"待业务审批"标签；只显示单一 `business_work_items.state`（`WorkItemsView.tsx:268-272`）

### 4.6 缺口清单（角色与界面）

| # | 缺口 | 严重度 | 需改动处 |
| --- | --- | --- | --- |
| R1 | 三角色体系与角色存储缺失（无 `supervisor`） | 严重 | `config.ts:244-245` |
| R2 | operations 面无服务端角色检查（settings/model-config/政策导入发布/releases/tool-dry-run/`applyApprovalAction`） | 严重 | `operations-routes.ts:25-30` |
| R3 | Admin 业务审批旁路须移除 | 严重 | `business-routes.ts:106`、`operator-service.ts:819`、`storage.ts:64` |
| R4 | Admin 通配租户范围泄漏业务数据 | 高 | `operator-auth.ts:197` |
| R5 | 角色化导航与默认落地页 | 高 | `AppShell.tsx:28-37`、`App.tsx:99` |
| R6 | 主管改派端点缺失 | 高 | `business-routes.ts:198`、`operator-service.ts:564-569` |
| R7 | 发送/审批前负责人校验与陈旧操作提示 | 高 | `operator-service.ts:280-458` |
| R8 | 越权升级路径缺失 | 高 | `business-routes.ts:170` |
| R9 | 授权额度/例外/店铺范围缺失 | 高 | `0020:93-100` |
| R10 | 回复辅助卡片须独立于 `business_plans` | 高 | `WorkItemsView.tsx:539-570`、`0020:86` |
| R11 | 人工作业分类（待人工回复/待业务审批/待人工接手/待核对异常/已处理记录） | 中 | `WorkItemsView.tsx:19-27`；`service.ts:116-121` |
| R12 | 演示三账号同工作空间预置 | 中 | 未找到 |
| R13 | Admin"数据与知识/账号与角色/运行状态"页面与账号角色管理 | 中 | 无 users/roles 表 |

### 4.7 已符合要求、应保留

- 客服补充证明材料已存在且正确受 `aftersales.propose` 约束（`business-routes.ts:239-262`、`operator-service.ts:664-669`）——符合指令 §3.4
- 登录无法自选 Admin（仅 OIDC 重定向）；但多角色工作区切换不存在（`AppShell.tsx:84-91` 的租户选择器是租户范围，不是角色入口）
- 并发保护强（revision、plan version+hash、ownership_epoch、幂等）——应扩展而非替换
- 旧 `ApprovalsView` 的批量通过与 AI 回复审批模型需退役/改范围（`ApprovalsView.tsx:83-107`）

---

## 5. 按依赖关系排序的实施分组

按"改动一个，解锁下一个"的依赖顺序排列：

| 阶段 | 内容 | 依赖 | 主要风险 |
| --- | --- | --- | --- |
| **P0 词汇与边界统一** | 引入 L0/L1/L2 规范词汇（映射并修正 `shadow/assist/auto`）；把回复路径从 `business_plans` 拆出，回复卡无审批；合并两张会话自动化表 | — | 触及 orchestrator、ticket-service、business-runtime 三处状态机 |
| **P1 角色与鉴权** | 三角色 + 服务端鉴权 + 移除 Admin 业务旁路 + 角色化导航/落地页 | — | 影响所有 API 路由与前端导航 |
| **P2 业务审核卡** | 原因分类单选、"其他"必填；退回 ≠ 拒绝；修订上限 1；反馈带入重拟；动作化标签 | P0（方案/回复分离） | `business_plans` 迁移与既有测试 |
| **P3 越权与升级** | 授权维度（动作/额度/例外/店铺）+ 主管升级 + 边界展示 | P1、P2 | 新增 `business_authorities` 维度与 grant 语义 |
| **P4 业务动作扩展** | 退货/换货/退款拆分；原因分类扩展；换货替换商品；退款阶段 | P2 | 需 Shopify 能力核验，部分为"能力缺口"而非实现 |
| **P5 表述校验** | 发送前文本与任务状态比对、阻断已识别冲突 | P0、P4 | 误拦截处理策略未定 |
| **P6 人工作业与接管** | 人工作项 + 交接摘要 + 办结自动恢复 L0（移除"交回 AI"）+ 分类队列 | P0、P1 | 两套会话控制表合并 |

---

## 6. 明确不在本次范围

指令 §10.4 明确排除：任意 HTTP 工具配置、连接器市场、完整聊天工作台、多平台生产支持、通用流程编辑器、多租户 SaaS。指令末尾亦声明"不把本文全部内容自动扩展为新的大规模开发清单"。
