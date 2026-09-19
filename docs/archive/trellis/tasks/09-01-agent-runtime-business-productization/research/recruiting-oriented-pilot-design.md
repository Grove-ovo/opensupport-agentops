> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 面向秋招的真实业务试点设计研究

## Research Question

OpenSupport AgentOps 应如何在不虚构客户、生产规模和业务指标的前提下完成可核验落地，并让招聘方看到需求发现、范围取舍、推动采用和结果验证能力？

## Current Repository Readiness

当前仓库已具备：

- 真实 Chatwoot ingress/delivery；
- Shadow、Assist、Auto 模式与审批；
- PII、证据、Tool permission、安全降级和审计；
- Replay/Security Eval、Release Gate 和 Failure Bucket；
- PostgreSQL/Redis、API/Worker/Dashboard 与部署 Runbook；
- 一次真实 Chatwoot + LLM E2E。

当前会直接阻塞真实试点的缺口：

- 每条消息无状态，缺少受控多轮 Context；
- 缺少持久 `human_owned`，人工接管后可能继续触发 Agent；
- 业务工具仍是 `MockBusinessRepository`；
- 真实 E2E 记录存在 Docker ARM64、Dashboard 502、模型延迟和空响应问题；
- 没有 case-level 的人工 Baseline/Assist 时间与采用反馈采集协议。

因此最小试点之前应只补“稳定部署、会话所有权、真实只读 Adapter、Pilot instrumentation”四类能力。

## Official Platform Feasibility

### Chatwoot

- Chatwoot Application API 同时支持 Cloud 和 Self-hosted，可用于账户级自动化与 Agent 侧集成：https://developers.chatwoot.com/api-reference/introduction
- Conversation API 可以读取会话与消息：https://developers.chatwoot.com/api-reference/conversations/conversation-details
- Message API 可以创建 outgoing message，也支持通过 `private` 字段创建 private note：https://developers.chatwoot.com/api-reference/messages/create-new-message
- 创建 Conversation 时可以指定 `assignee_id`、`team_id` 和状态：https://developers.chatwoot.com/api-reference/conversations/create-new-conversation

结论：Chatwoot 足以承载 Shadow private note、Assist 审批后回复、会话分配和状态控制，不需要为首轮试点重做客服工作台。

### Shopify

- Dev Store 是开发测试环境，不能处理真实交易或作为生产商店：https://shopify.dev/docs/apps/build/stores/development-stores
- Shopify Admin API 使用 access scope；`read_orders` 与 `write_orders` 分离，订单默认只覆盖最近 60 天，生产商店的订单字段还涉及 protected customer data 要求：https://shopify.dev/docs/apps/build/authentication-authorization/manage-access-scopes
- `order` Query 可以读取订单、客户、行项目和履约状态：https://shopify.dev/docs/api/admin-graphql/latest/queries/order

结论：Shopify Dev Store 适合 L1 系统 E2E，但不能证明真实业务落地；L3 必须由真实商家授权最小 `read_orders` 范围，或使用商家已有的最小只读订单来源。首轮不申请 `write_orders`。

## Feasible Approaches

### Approach A: 真实独立站设计伙伴（推荐）

在一家真实小型独立站的单一客服入口上试点。先 Shadow，再只对订单/物流启用 Assist，接入最小只读订单来源。

优点：

- 有真实用户、真实工单、真实 Baseline 和业务负责人；
- 能同时证明产品发现、技术集成、权限取舍、试点推动和数据复盘；
- 即使流量不大，证据类型完整。

代价：

- 需要招募与授权；
- 数据保护和上线支持要求更高；
- 真实业务时间可能不受开发计划控制。

### Approach B: 真实微型业务共建

为校园商店、工作室、社团周边或朋友经营的微型电商搭建一个 Chatwoot 官网/邮箱入口，让真实运营人员使用。

优点：

- 更容易获得决策权、完整流程和试点配合；
- 仍然是真实业务，不需要伪装为知名客户；
- 可以从 As-Is 到 Pilot 全流程独立完成。

代价：

- 自然工单量可能低；
- 需要同时证明业务确实存在，避免被误解为纯角色扮演；
- 结果应强调原始计数和阶段性，不外推规模。

### Approach C: 数据集受控运营试点

在真实 Chatwoot 中回放 ABCD/CSDS 等公开数据，让非开发者完成 Baseline/Assist 对照。

优点：

- 可控、可复现、能立即开始；
- 能验证运营流程和人机协作；
- 适合在招募设计伙伴期间并行准备。

代价：

- 没有真实客户和自然流量；
- 只能写受控运营试点，不能写真实商家业务结果；
- 无法充分验证真实组织采用和线上异常。

## Recommended Decision

采用双轨但不混淆证据：

1. 立即执行 C，完善数据、流程、仪表和演示，降低真实伙伴试点风险；
2. 同时招募 A；若 A 暂时不可得，则以 B 获得最小真实业务闭环；
3. 秋招简历依据实际到达的最高证据等级表述，不把 C 包装成 A/B。

成功标准不是必须启用 Auto，而是：

- 找到真实流程中的可自动化与不可自动化边界；
- 让真实操作人员实际使用；
- 保留完整前后对照；
- 基于失败和反馈做出范围/发布决策；
- 所有数字可回指原始记录。

## Anti-fabrication Controls

- 客户名称可脱敏，但客户类型、业务真实性和授权状态必须保留证明；
- 目标阈值与观察结果分栏保存；
- 报告同时展示成功、失败、拒绝和未处理样本，不挑选展示；
- 小样本同时展示 `n/N` 与比例；
- 效率优先使用 active handle time，避免把夜间/客户等待混入；
- 月度 ROI 外推统一标记为 `方案测算`；
- 只有真实业务时间窗口内观察到的变化才标记 `实际结果`；
- 个人职责可写“独立开发”，但商家采用和业务结果仍分别举证。

## Evidence Package

每个对外主张至少回指：

- Discovery/访谈记录；
- 数据授权和脱敏说明；
- As-Is Journey 与 Risk/Action Matrix；
- Pilot protocol 与完整样本清单；
- immutable version snapshot 和 case-level Trace；
- Baseline/Shadow/Assist 结果表；
- 参与者反馈与 Decision Log；
- 演示录屏、部署信息和限制声明。
