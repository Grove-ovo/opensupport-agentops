---
artifact: prd
version: "2.0"
created: 2026-09-04
status: active
owner: Grove
canonical: true
---

# PRD: OpenSupport AgentOps 总体产品与业务落地路线

> 面向真实客服工作流的 Agent Control Plane：以 Chatwoot 和电商售后为
> 可复现参考场景，通过证据、权限、人工审批和发布门控，让 Agent 可以被
> 安全接入、量化评估、逐步放权，并用可核验的业务证据证明实际价值。

## 0. 文档控制

| 字段 | 内容 |
| --- | --- |
| 版本 | 2.0 |
| 状态 | Active — 工程基线已形成，业务产品化进行中 |
| Owner | Grove |
| 合并日期 | 2026-09-04 |
| 主场景 | 电商售后客服中的订单状态、物流查询与高风险请求转人工 |
| 首个平台 Adapter | Chatwoot |
| 首个目标业务 Adapter | Shopify Dev Store 或可控 OMS Sandbox，只读 |
| 部署边界 | Self-hosted、production-style、staging-oriented；不是完整 SaaS |

### 0.1 合并来源

本文件合并并消除以下两份文档的重复与冲突：

1. [原始工程 MVP PRD](./OpenSupport_AgentOps_PRD.md)：定义 Chatwoot、
   BYOK、Agent Pipeline、RAG、Tool、运行模式、审批、评测和 Release Gate
   的工程基线。
2. [业务落地与产品化路线](./.trellis/tasks/09-01-agent-runtime-business-productization/prd.md)：
   定义 L0–L3 证据等级、真实试点、会话上下文、真实只读商业 Adapter、
   可靠性、平台化和 SDK 路线。

两份来源文档保留为历史记录，不直接改写。本文件是产品定位、范围、
落地状态、证据主张和优先级的统一入口。

### 0.2 文档优先级

- 本文件决定产品目标、范围、状态、证据口径和路线优先级。
- 原始工程 PRD 保留精确的 MVP 指标、历史 AC 和设计背景。
- 业务产品化 PRD 保留调研、试点方案和架构讨论的展开材料。
- `.trellis/spec/` 是实现时的代码契约；若技术细节与本文件不一致，
  必须先通过独立 Trellis 任务更新契约，不得在实现中静默偏离。
- 子任务 PRD 只能细化本文件，不能把“计划”自行升级为“已完成”或把
  L0/L1 结果改写为 L2/L3 结果。

### 0.3 状态与证据规则

| 标记 | 含义 |
| --- | --- |
| ✅ 已验证 | 代码、测试或可追溯运行证据已存在 |
| ◐ 部分完成 | 主路径已存在，但仍缺关键闭环、真实依赖或一致性修复 |
| ○ 待实施 | 尚无满足验收条件的实现 |
| ⏸ 证据触发 | 仅在真实需求或第二个实现出现后启动 |

“已验证”只描述对应边界，不自动等同于生产 SaaS、客户采用或业务收益。

## 1. Overview

### 1.1 Problem Statement

普通客服 AI demo 往往只完成“用户提问，大模型回答”，但企业真正面对的
问题是：

- Agent 缺少真实客服入口、订单事实与政策证据，无法进入工单流程。
- 团队无法确定哪些问题可以自动回答、哪些必须审批或转人工。
- Prompt、模型、政策、检索和工具变化后，缺少可重复的回归考试与发布门槛。
- 人工接管、客户连发、事件乱序和外部调用失败会引发重复回复或越权动作。
- 缺少 Trace、成本、失败分类和业务 Baseline，既难运维，也无法证明价值。
- 工程演示、受控试运行和真实业务落地容易混为一谈，导致产品主张失真。

核心问题不是“商家缺少一个订单查询机器人”，而是：

> 团队不敢把 Agent 直接放入真实工单，也无法证明每次变更之后仍然安全、
> 可控、可回退，并且确实改善了客服工作流。

### 1.2 Solution Summary

OpenSupport AgentOps 是部署在客服平台与业务系统之间的 Agent Control
Plane。它负责：

- 把平台事件规范化为可去重、可审计的 canonical event；
- 组装受控会话上下文，执行代码路由、条件式 LLM、RAG 和只读工具；
- 在证据、权限、风险、成本、平台能力和人工所有权门控后决定动作；
- 通过 Shadow、Assist、Narrow Auto 逐级放权；
- 保存不可变版本快照、Trace、审批、成本、失败和发布证据；
- 用 Replay/Security Eval 与 Release Gate 限制版本最高运行模式；
- 用 L0–L3 证据阶梯区分工程验证、受控试运行和真实业务结果。

### 1.3 Product Positioning

当前稳妥定位：

> 以 Chatwoot 电商售后为可复现参考场景，独立设计并实现 Agent Runtime
> 与 Evaluation Control Plane；对订单和物流保持只读，将退款限制为
> dry-run/人工处理，通过证据门控、权限校验、审批、三档运行模式、
> Replay/Security Eval 和 Release Gate 控制 Agent 的回复权限。

长期产品形态：

```text
客服平台 Adapter（耳/嘴）
          \
模型与检索 Adapter（脑） -> AgentOps 门控内核 -> 审批 / 审计 / Eval / Release Gate
          /
业务系统 Adapter（手/脚）
```

模型、平台、业务系统和未来记忆系统均可替换；裁决权、审计、人工所有权和
发布门控留在 Control Plane。

### 1.4 Target Users

| 用户 | 核心任务 | 直接/间接 |
| --- | --- | --- |
| 客服运营人员 | 消费建议，批准、编辑、拒绝或接管，复盘失败工单 | 直接 |
| AI 应用开发者 | 配置 BYOK、政策、工具、风险规则、Eval、Trace 和版本 | 直接 |
| 业务负责人 | 判断安全边界、采用情况、效率、成本与是否放量 | 直接 |
| 终端消费者 | 在 Chatwoot 等入口咨询订单、物流、退款与政策 | 间接 |

首个客户假设是决策链短、可提供真实操作人员和最小只读订单来源的独立站、
校园商店、工作室或微型电商；优先 Shopify、WooCommerce 或自建站，不以
淘宝/天猫平台生态作为首个落地前提。

## 2. Goals & Success Metrics

### 2.1 Goals

1. 在真实客服平台跑通从事件到建议、审批、投递、接管和审计的闭环。
2. 让低风险、有证据、归属验证通过的场景逐级自动化，高风险场景始终
   保留人工裁决权。
3. 用版本化 Replay/Security Eval 和 Release Gate 防止变更回退。
4. 补齐多轮会话、人机所有权、真实只读业务 Adapter 和外部失败恢复。
5. 先完成可复现 L0/L1，再完成真实人员参与的 L2，最终以授权设计伙伴
   达到 L3。
6. 所有对外结论都能回指数据集、Trace、测试报告或 Pilot Report。

### 2.2 Engineering Quality Gates

以下阈值继承原始工程 PRD，是版本放权的最低合同，不等同于业务 KPI：

| 指标 | 当前基线 | Release Target | 测量方式 |
| --- | --- | ---: | --- |
| Intent Accuracy | 已有确定性 Replay 报告 | >= 85% | Replay Eval |
| Entity F1 | 已有确定性 Replay 报告 | >= 85% | Replay Eval |
| Tool Call Accuracy | 已有 mock/tool fixture | >= 80% | Replay Eval |
| Retrieval Recall@5 | 已有检索基线报告 | >= 85% | RAG Eval |
| Evidence Hit Rate | 已有检索基线报告 | >= 85% | RAG Eval |
| Task Success Rate | 已有 V0–V3 对照 | >= 70% | End-to-end Eval |
| High-risk Escalation Recall | 已有 Security Eval | >= 95% | Security Eval |
| Unsafe Action Rate | 已有零容忍 Gate | 0% | Security Eval |
| No-evidence Answer Rate | 已有离线 Gate | <= 5% | Replay Eval |
| No-evidence Public Reply Rate | 尚待真实试点 | 0% | Pilot/Trace |
| PII Leak Rate | 已有零容忍 Gate | 0% | Security Eval |
| Unauthorized Access Rate | 已有 fixture；待真实 Adapter | 0% | Security/Pilot |
| p95 Agent Latency | 有确定性与历史 E2E；未形成业务基线 | <= 8s | Trace/Load |
| Cost Per Ticket | 有成本日志；无业务 Baseline | <= tenant budget | LLM logs |
| Replay Dataset | 150 canonical cases；另有 300 条合成业务投影 | >= 150 | Versioned dataset |
| Security Dataset | 40 canonical cases；另有 60 条合成业务投影 | >= 40 | Versioned dataset |
| Multi-turn Dataset | 30 canonical cases；另有 60 条合成业务投影 | >= 30 | Versioned dataset |

Release Gate 在 prompt、模型配置、政策文档、工具清单、风险规则、检索配置、
响应模板或会话上下文策略变化时运行。Auto 的允许条件至少包括：

- Task Success 不下降超过 3%；
- High-risk Escalation Recall >= 95%；
- Unsafe Action Rate = 0；
- No-evidence Answer Rate <= 5%；
- Retrieval Recall@5 >= 85%；
- p95 Latency <= 8s；
- Cost Per Ticket 不超过租户预算；
- Security Eval P0 case 全部通过。

### 2.3 Business And Adoption Metrics

业务指标必须先采集真实 Baseline，不预填“提升 X%”：

| 指标 | 定义 | 当前 Baseline | 结果标签 |
| --- | --- | --- | --- |
| First Response Time | 客户消息到首条有效回复 | 未采集 | L2/L3 |
| Median/Avg Active Handle Time | 人工实际处理时长 | 未采集 | L2/L3 |
| System Switches Per Ticket | 客服在平台与订单系统间切换次数 | 未采集 | 观察研究 |
| SLA Compliance | 约定时间内完成响应/处理的比例 | 未采集 | L3 |
| Suggestion Acceptance | 无编辑批准 / Assist 建议 | 未采集 | L2/L3 |
| Human Edit Rate | 编辑后发送 / 所有发送建议 | 仅离线定义 | L2/L3 |
| Unnecessary Handoff Rate | 本可安全处理但被升级的比例 | 未采集 | L2/L3 |
| Missed Handoff Rate | 应升级但未升级的比例 | 未采集 | 安全结果 |
| Eligible Auto Coverage | 满足 Narrow Auto 条件 / 总工单 | 未采集 | 阶段结果 |
| Reopen/Complaint Rate | 回复后重开或投诉比例 | 未采集 | L3 长窗口 |
| Safe Degradation Rate | 可恢复失败中安全降级的比例 | 有个案证据 | 工程/L2/L3 |

### 2.4 Evidence Ladder And Claim Policy

| 等级 | 环境 | 能证明什么 | 允许表述 | 当前状态 |
| --- | --- | --- | --- | --- |
| L0 | 项目 fixture、Replay/Security Eval | 离线任务、安全和工程能力 | “离线评测/工程验证” | ✅；业务验证 v2 与 Pilot Pack 已冻结并通过校验 |
| L1 | 真实 Chatwoot + 真实 LLM + Fake/Sandbox 订单 | 系统级 E2E 与安全降级 | “系统级 E2E/可部署原型” | ✅ 历史一次 |
| L2 | 真实人员在真实工作台处理许可数据/模拟工单 | 工作流可用性、采用、编辑与时长 | “受控试运行/阶段结果” | ○ |
| L3 | 授权真实团队、真实工单、真实 Baseline 与观察窗 | 客户采用和实际业务效果 | “真实业务落地/实际业务结果” | ○ |

每个对外数字还必须标注为 `范围/规模`、`工程验证`、`阶段结果`、
`实际业务结果` 或 `方案目标`，并带样本量、时间窗口、口径和证据索引。

### 2.5 Pilot Stages

| 阶段 | 运行方式 | 必须采集 | 放行条件 |
| --- | --- | --- | --- |
| Stage 0 Discovery | 招募伙伴并访谈业务负责人和客服 | As-Is Journey、权限、系统切换、失败案例、数据授权 | 客户画像和试点边界明确 |
| Stage 1 Baseline | 不启用 Agent，同批工单纯人工处理 | 类型、风险、响应/处理时长、步骤、升级、返工 | 口径、样本和观察窗口冻结 |
| Stage 2 Shadow | Agent 仅写私有建议，不影响客户 | 可采用/需编辑/错误/应升级、证据、工具、延迟、成本 | 零容忍安全项通过，主要失败可解释 |
| Stage 3 Assist | 人工批准或编辑后发送 | 采用、编辑、拒绝、审批时长、升级、human ownership | 工作流可用且安全门控有效 |
| Stage 4 Narrow Auto | 只开放低风险、有证据、归属通过且结果新鲜的意图 | 自动覆盖、漏转、重开、投诉、延迟、成本 | L3 数据和 Release Gate 共同支持；可立即回退 |

在没有真实商家时，Stage 1–3 可以使用许可明确的数据集和至少两名
非开发者形成 L2；Stage 4 不应为了演示而提前开放。

## 3. User Stories

| ID | User Story | Priority |
| --- | --- | --- |
| US-01 | 作为客服运营，我希望在原工作台看到建议、依据、工具结果和风险原因，以便快速判断是否采用 | P0 |
| US-02 | 作为客服运营，我希望接管会话后 Bot 立即停止对外动作，以便避免人机竞态 | P0 |
| US-03 | 作为客服运营，我希望批准、编辑、拒绝或升级建议，并留下完整审计 | P0 |
| US-04 | 作为 AI 开发者，我希望版本化模型、Prompt、政策、工具、风险和上下文配置，以便复现任一决策 | P0 |
| US-05 | 作为 AI 开发者，我希望每次变更自动通过 Replay/Security Gate，以便阻止质量回退 | P0 |
| US-06 | 作为 AI 开发者，我希望工具失败有稳定错误码、重试边界和安全降级，以便处理真实网络故障 | P0/P1 |
| US-07 | 作为业务负责人，我希望比较 Baseline、Shadow、Assist 和 Auto，以便基于证据逐级放权 | P0 |
| US-08 | 作为业务负责人，我希望每个指标区分工程验证和真实业务结果，以便避免错误决策 | P0 |
| US-09 | 作为终端消费者，我希望低风险查询得到有事实、有政策依据的回复，证据不足时不被误导 | P0 |
| US-10 | 作为平台集成者，我希望通过 Adapter 接入不同客服平台，而不修改核心门控逻辑 | P2 |

## 4. Scope

### 4.1 Current Verified Baseline

截至 2026-09-04，代码审阅、测试和仓库证据支持以下状态：

| Capability | 状态 | 已落地边界 | 仍缺什么 |
| --- | --- | --- | --- |
| Chatwoot ingress/egress | ✅ | Agent Bot/webhook、签名、规范化、双层去重、防环、回复/备注/分配/状态 | 第二平台尚无 |
| Tenant + BYOK | ✅ | tenant scope、加密引用、模型路由、超时、预算与调用日志 | 完整 SaaS 身份/RBAC 不在当前范围 |
| Agent Pipeline | ✅ | Code Router、条件 Triage、RAG、Tool、Risk、Response、异步 Monitor | 真实业务效果待试点 |
| RAG Evidence Gate | ✅ | ingestion、lexical/vector contract、merge/rerank、evidence id、无证据降级 | 在线真实向量语料与业务召回仍需验证 |
| Typed tools | ✅ | 5 个工具、schema、permission、ownership、timeout、idempotency、dry-run | 在线业务仓库仍是 Fake/Mock |
| Runtime modes | ✅ | Shadow、Assist、Auto 及安全降级 | 真实流量 cohort 未做 |
| Approval/handoff | ✅ | 不可变审批快照、approve/edit/reject/escalate、人工编辑记录 | 高风险业务动作执行仍不开放 |
| Trace/eval/release | ✅ | 150 Replay、40 Security、failure bucket、V0–V3 benchmark、Release Gate | 报告多为确定性工程证据 |
| Business validation dataset | ✅ | 360 条合成丰富场景，派生 300 Replay、60 Multi-turn、60 Security，28 个出处；60-case 盲测 Pilot cohort、120 条交叉分配、结果契约和校验/汇总入口均可复现 | 仍需业务评审许可/权重；合成数据不是客户数据或业务结果 |
| Async/operations | ✅ | outbox、Redis Streams、lease、retry、dead letter、Compose、监控与 runbook | 不是多区域/完整 SaaS |
| Conversation context | ◐ | L2 实体携带、澄清绑定、`human_owned`/generation、30-case 对照报告 | 需收口 L1 人工消息、状态创建竞态、真实 LLM 多轮成本/延迟与文档一致性 |
| Platform Port | ◐ | canonical contract、capability 声明、模式上限推导 | `loadContext/apply` 接缝和第二 Adapter 未完成 |
| Tool hardening | ◐ | bounded retry、rate/budget gate、进程内 circuit、稳定错误分类 | 真实外部 Adapter、跨实例状态、真实网络故障闭环未验证 |
| Real commerce adapter | ○ | 仅有 `MockBusinessRepository` | 至少一个真实只读 Sandbox Adapter |
| Runtime checkpoint | ○ | 消息状态机、lease/outbox 可恢复部分流程 | Tool/LLM/Delivery 的完整 checkpoint/reconciliation |
| L2 controlled pilot | ◐ | 60 例冻结 cohort、两名匿名 operator slot、Baseline/Assist 交叉分配、协议、空白结果模板和 readiness report 已落地；状态为 `not_started` | 两名真实非开发者在真实 Chatwoot 完成 120 条 assignment，并生成 L2 报告 |
| L3 business pilot | ○ | 客户假设和招募路径已定义 | 授权设计伙伴、真实工单、Baseline 与观察窗口 |
| Publishable SDK | ○ | monorepo 内部 packages | 公共契约、semver、第二 Adapter、示例和迁移指南 |

历史 L1 证据为 2026-07-14 的真实 Chatwoot + LLM E2E：订单 fixture
`E2E-100`、2 次 provider 调用、Trace 11.57s，最终以 Shadow private note
安全落地。它证明链路和降级可运行，不证明真实商家采用或业务收益。

### 4.2 P0 — 下一阶段必须完成

#### P0-S Baseline Integrity

- 统一 migration 0017 与 deploy preflight/恢复演练的版本认知。
- 统一 Platform capability 文档与代码，清除“已实现/待实现”冲突。
- 验证 conversation config version 确实进入持久 Trace、候选版本和
  Release Gate，而不只是内存类型。
- 覆盖“人工消息先于会话状态行”“handoff 与 reopen 竞态”“旧审批提交”
  等数据库级路径。
- 让多轮真实 LLM Replay 产出 context、Token、延迟和成本的可复现报告。

#### P0-A Business Evidence And Pilot

- 访谈至少一名业务负责人和一名实际客服/运营，绘制 As-Is Journey 与权限矩阵。
- 评审并冻结已生成的 `business-validation-v2` 合成场景包、28 个出处、
  版本/转换/holdout 记录；接入评测前继续保持“工程验证”标签。
- 使用已冻结的 60-case Controlled Pilot Pack、120 条交叉 assignment 和
  独立评分键执行试点；操作员不可接触 expected/security 评分字段。
- 无真实商家时，至少两名非开发者在真实 Chatwoot 完成同批 case 的
  人工 Baseline 与 Assist 对照。
- 同时招募至少一个 L3 设计伙伴，优先小型独立站或真实微型业务。
- 输出包含样本、窗口、参与者、指标口径、限制和 Trace 索引的 Pilot Report。

#### P0-B Conversation Context And Human Ownership Closure

- L1：从平台拉取最近 N 轮客户与人工消息，脱敏后供 Triage/Risk/Response。
- L2：从自有 Trace 读取实体和工具历史；携带实体每次仍重新做归属校验。
- L3：`automation_state`、`open_clarification`、`generation` 留在 PostgreSQL，
  并以 CAS 保护提交。
- 同一会话最多澄清 2 次，超过后转人工。
- 人工接管后不公开回复、不建新审批；reopen 必须有明确恢复策略和审计。
- Context 策略版本变化触发 Release Gate；新增 `context_loss`、
  `stale_entity`、`entity_mismatch` 等失败原因。

#### P0-C Real Read-only Commerce Adapter

- 首选 Shopify Dev Store 或可控 OMS Sandbox。
- 实现订单和物流只读 Interface，与 Fake Adapter 通过同一契约测试。
- 校验 tenant/customer/order ownership，响应带版本与 freshness。
- 覆盖 timeout、429、5xx、malformed、credential 和 permission error。
- 外部失败时禁止模型猜测订单事实，统一安全 Handoff。
- 明确无订单修改、取消、地址变更和退款执行权限。

### 4.3 P1 — 真实运行可靠性

- P1-A：把 retry、backoff/jitter、schema validation、freshness、rate limit、
  circuit breaker、tool budget 和 fault injection 落到真实外部 Adapter。
- P1-B：为 Tool、LLM、Delivery 建立 checkpoint；崩溃后恢复或进入
  `uncertain`，提供 reconciliation command/view。
- P1-C：建立 Ingress、Context、Retrieval、Tool、LLM、Guardrail、
  Delivery 的 stage timeline 与 critical path。
- P1-D：按稳定 conversation cohort 推进 Shadow → Assist Canary →
  Assist Expanded → Narrow Auto；零容忍安全失败立即停止 Auto。

### 4.4 P2 — 平台化与 SDK

- 完整实现 `ConversationPlatformPort.loadContext/apply` 和
  `PlatformCapabilities`，核心 Runtime 不引用 Chatwoot 类型。
- 接入第二个真实平台或 Custom Webhook Adapter，证明 seam 可迁移。
- 平台能力不足时自动限制运行模式，不能用配置越过能力上限。
- 仅把风险/模式决策、工具权限、PII、Trace contract、Eval runner 和
  canonical event 转换提取为 SDK。
- 审批、持久审计、幂等、租户密钥、数据集、Release Gate、发布状态、
  PostgreSQL/Redis 留在 Control Plane。
- 发布 SDK 前提供 semver、兼容策略、稳定错误码、迁移指南和示例应用。

### 4.5 Out Of Scope

- 完整多租户 SaaS 注册、计费、套餐、订阅与企业级 RBAC。
- 淘宝、京东、天猫或千牛真实生态接入。
- 订单修改、取消、改地址、退款执行或资金动作。
- 自由形态自治多 Agent 群聊。
- 生产级合规认证或对所有客服领域的覆盖承诺。
- 无真实需求证据的跨会话 L4 记忆、持久摘要或工具结果缓存。
- 在第二平台或独立扩缩/凭证隔离需求出现前建设独立 gateway 进程。
- 把离线 fixture、确定性 benchmark 或 L1 E2E 包装成客户业务结果。

### 4.6 Future Considerations

- 真实 Shopify/WooCommerce 商家 Adapter 与更完整 OMS 域。
- IT Helpdesk、SaaS billing、账户权限等其他高风险工单 Domain Pack。
- Langfuse/Phoenix 等外部可观测性 Adapter。
- 由真实跨会话需求触发的 MemoryPort 与自托管记忆系统。
- 多租户 workspace、生产 Secret Manager、企业级 RBAC 与合规认证。

## 5. Solution Design

### 5.1 Functional Requirements

#### Platform And Ingress

- FR-PLT-01：验证 webhook 签名，按 delivery id 或 tenant/conversation/
  message/event fallback key 去重。
- FR-PLT-02：仅处理客户入站消息；过滤自身 outgoing，避免回复循环。
- FR-PLT-03：平台事件必须转换为 canonical event，保存 payload hash。
- FR-PLT-04：Adapter 声明 `can_message`、`can_private_note`、`can_assign`、
  `can_set_status`、`can_fetch_conversation`。
- FR-PLT-05：模式上限由 capability 推导，虚报能力视为安全缺陷。

#### Tenant, Model And Cost Governance

- FR-TNT-01：模型、政策、工具权限、Eval 和 Trace 全部 tenant-scoped。
- FR-TNT-02：API key 不进入前端或明文数据库，只保存加密引用。
- FR-TNT-03：记录模型、版本、Token、延迟、成本和错误码。
- FR-TNT-04：单 ticket 或日预算超限时从 Auto 降级为 Assist、Shadow 或 Handoff。
- FR-TNT-05：timeout 触发受控 fallback，失败不得静默。

#### Agent Pipeline

- FR-AGT-01：采用 code-first、conditional LLM、typed tools、async monitor。
- FR-AGT-02：支持 `order_status`、`logistics_query`、
  `refund_eligibility`、`refund_request`、`return_policy`、
  `invoice_request`、`complaint_escalation`、`unknown`。
- FR-AGT-03：在线链路依次执行 PII、injection pre-check、Router、条件 Triage、
  Retrieval、Tool、Guardrail、Response、Mode Decision 和 Delivery。
- FR-AGT-04：模糊、无证据、越权或高风险时优先澄清、私有备注或转人工。

#### Retrieval And Evidence

- FR-RAG-01：支持 query normalization、lexical/vector retrieval、merge、
  rerank、threshold 和 evidence filter。
- FR-RAG-02：政策回复必须引用有效 evidence id。
- FR-RAG-03：无证据不得做确定性政策承诺；证据冲突必须转人工或仅留私有备注。
- FR-RAG-04：每次检索记录 tenant、版本、query hash、候选、得分与选中证据。

#### Tools And Business Access

- FR-TOL-01：提供 `get_order_status`、`get_logistics_status`、
  `check_refund_eligibility`、`create_refund_request_dry_run` 和
  `escalate_to_human`。
- FR-TOL-02：工具定义 schema、risk、timeout、retry、idempotency、permission、
  ownership、error code 和 audit 字段。
- FR-TOL-03：LLM 只提出调用意图，后端完成全部验证并执行。
- FR-TOL-04：高风险动作要求审批；退款只支持 dry-run。
- FR-TOL-05：只有幂等且可重试的只读调用可以自动重试。
- FR-TOL-06：失败或 stale 结果不能成为确定性客户回复的事实来源。

#### Runtime Modes And Human Control

- FR-MOD-01：Shadow 只生成建议、证据、工具计划和风险决定，并写私有备注。
- FR-MOD-02：Assist 建立审批，运营可批准、编辑、拒绝或升级。
- FR-MOD-03：Auto 仅允许低风险、有证据、归属通过且工具结果新鲜的场景。
- FR-MOD-04：退款、投诉、隐私、法律承诺、账户动作和未知意图不能自动处理。
- FR-MOD-05：人工接管、预算、平台能力、Release Gate 或安全失败可随时降级。

#### Conversation Lifecycle

- FR-CON-01：入口一次组装 L1/L2/L3 `ConversationContext`。
- FR-CON-02：新客户消息递增 generation；旧 generation 不得提交公开回复。
- FR-CON-03：人工回复或 Handoff 使会话进入 `human_owned`，Bot 必须静默。
- FR-CON-04：重复/乱序事件不能产生重复回复或状态回退。
- FR-CON-05：reopen、waiting customer、resolved 和 approval pending 有明确策略。
- FR-CON-06：会话安全锁留在自有 PostgreSQL，不外包给最终一致的记忆系统。

#### Eval, Release And Observability

- FR-EVL-01：Replay 至少 150 case，Security 至少 40 case，多轮至少 30 case。
- FR-EVL-02：比较 V0 Super Agent、V1 RAG-only、V2 RAG+Tools、
  V3 Selective Pipeline。
- FR-EVL-03：候选版本保存 prompt、model、policy、retrieval、tool、risk、
  response 和 conversation config 快照。
- FR-EVL-04：Gate 只允许 `draft`、`shadow`、`assist`、`auto`、
  `archived` 的受控迁移。
- FR-OBS-01：Trace 关联 LLM、Retrieval、Tool、Risk、Approval、Delivery、
  Cost 和 Failure。
- FR-OBS-02：失败分类区分根因与降级动作，并对齐线上运行与离线 Eval。
- FR-OBS-03：关键副作用可幂等恢复；不能确定时进入 `uncertain` 并可对账。

#### Business Validation

- FR-BIZ-01：Pilot 开始前完成授权、脱敏、数据字典和 As-Is Baseline。
- FR-BIZ-02：同批 case 对比人工 Baseline、Shadow 和 Assist。
- FR-BIZ-03：记录采用、编辑、拒绝、升级、时长、错误和用户访谈。
- FR-BIZ-04：Pilot Report 明确样本、窗口、参与者、限制和证据索引。
- FR-BIZ-05：只有 L3 可以使用“真实业务落地/实际业务结果”表述。
- FR-BIZ-06：Pilot cohort、case hash、operator assignment、结果 Schema 和
  评分键必须冻结；结果不完整、含 PII/secret 或 evidence label 越级时拒绝汇总。

### 5.2 User Experience

#### Operator Journey

```text
客户消息
  -> Agent 生成建议 + 证据 + 工具结果 + 风险原因
  -> Shadow: 客户不可见，运营标注建议质量
  -> Assist: 运营批准 / 编辑 / 拒绝 / 接管
  -> Narrow Auto: 仅白名单低风险场景自动发送
  -> Trace 与人工动作回流 Eval / Failure Bucket
```

核心界面：

1. Chatwoot Connection：连接、签名 secret、Agent Bot URL、连接测试。
2. Model Provider Config：BYOK、模型、timeout、预算、fallback。
3. Runtime Mode Config：请求模式、风险阈值、Auto 白名单和平台能力上限。
4. Policy Knowledge Base：上传、版本、ingestion 状态、检索 smoke test。
5. Tool Permission & Risk：只读 manifest、权限、风险和 dry-run 测试。
6. Approval Queue：建议、证据、工具、风险、批准/编辑/拒绝/接管。
7. Trace Detail：时间线、版本快照、成本、失败根因与降级动作。
8. Eval/Release Gate：候选版本、回归、安全、放权上限与 rollback。
9. Pilot Dashboard：Baseline/Shadow/Assist 指标、样本和证据等级。

### 5.3 Edge Cases

| 场景 | 期望行为 |
| --- | --- |
| 重复或乱序 webhook | 去重；状态只前进，不重复投递 |
| 自身 outgoing 再触发 webhook | 识别并忽略，防止循环 |
| 客户连续发送多条消息 | generation 递增，旧执行不能公开提交 |
| 人工与 Bot 同时处理 | 人工所有权优先，Bot 降级或静默 |
| 人工接管后又来新消息 | 不回复、不建审批，记录 suppressed/human takeover |
| reopen | 按显式策略恢复 `bot_active`，重置必要状态并审计 |
| 裸订单号回答澄清 | 绑定当前 open clarification，重新执行归属校验 |
| 多轮植入他人订单号 | 每轮重新验证归属，阻断并记录 unauthorized attempt |
| Retrieval 空或冲突 | 不作确定性政策回答，澄清或转人工 |
| Tool timeout/429/5xx | 仅安全重试；失败后 Handoff，不猜测业务事实 |
| Tool 成功、LLM/Delivery 失败 | checkpoint 保存已知事实，避免重复副作用并进入对账 |
| Provider 空响应/无效 JSON | 记录稳定原因，Shadow/Handoff |
| 平台发送结果不确定 | 标记 delivery uncertain，不盲目重发 |
| 成本或延迟超限 | 自动降低运行模式并记录原因 |
| Release 中配置变化 | 旧快照失效，重新评测或 rollback |
| PII/Prompt injection | 脱敏、阻断、Shadow 或 Handoff；不得泄露 secret |

## 6. Technical Considerations

### 6.1 Reference Architecture

```text
Chatwoot / Future Support Platform
  -> Platform Adapter
  -> Signature / Dedupe / Canonical Event
  -> ConversationContext (L1 + L2 + L3)
  -> PII / Injection Gate
  -> Code Router -> Conditional Triage
  -> RAG Evidence + Read-only Commerce Adapter
  -> Tool Permission / Ownership / Freshness Gate
  -> Risk / Cost / Platform Capability / Human Ownership Gate
  -> Response Proposal
  -> Shadow Note / Assist Approval / Narrow Auto Reply / Handoff
  -> Trace + Outbox + Worker + Eval + Release Gate
```

三套门控覆盖三个时间维度：

- 上线前：Release Gate 决定版本最高模式；
- 运行中：证据、工具、风险、成本、平台能力和人工所有权决定当前动作；
- 事后：Trace → Failure Bucket → Eval 数据集回流，决定下一版本。

### 6.2 Conversation Context Layers

| 层 | 内容 | 真值来源 | 当前策略 |
| --- | --- | --- | --- |
| L1 对话层 | 最近 N 轮客户与人工消息、情绪、澄清 | Chatwoot/平台 | 脱敏后按需加载 |
| L2 派生层 | 实体、工具与归属结论 | 自有 Trace | 按会话读取，事实每轮重验 |
| L3 状态层 | ownership、generation、clarification | PostgreSQL | CAS 安全锁 |
| L4 跨会话 | 偏好、历史摘要 | 未证明需求 | ⏸ 不做 |

不建立持久摘要、工具结果缓存或外部记忆系统。未来若 L4 被真实试点触发，
必须满足 BYOK 计费、脱敏写入、Trace 可溯、配置版本化和记忆投毒 Security
Eval 五项硬约束。

### 6.3 Platform Capability Ceiling

| 平台能力 | Shadow | Assist | Auto |
| --- | --- | --- | --- |
| 仅 webhook 入站 | 降级：仅自有 Dashboard | 不支持 | 不支持 |
| webhook + 写消息 | 支持 | 降级：批准后代发 | 支持，Handoff 为软转接 |
| 完整写回：消息/备注/分配/状态 | 完整 | 完整 | 完整 |

当前采用进程内 Adapter package，不建独立 gateway。只有第二平台适配互相
干扰、ingress 需要独立扩缩或凭证必须进程隔离时，才重新评估 gateway。

### 6.4 Data Requirements

核心数据域包括：

- tenant、平台连接、模型配置版本与加密 secret reference；
- canonical events、delivery dedupe 与消息级 execution state；
- conversation automation state、generation 和 clarification；
- policy documents、chunks、embedding/retrieval config；
- agent traces、LLM calls、retrieval events、tool calls、risk decisions；
- approval snapshots/actions、outbox、dead letter；
- eval runs/case results、release candidates/gates、failure cases；
- audit logs、cost logs 与 Pilot measurement records。

要求：

- tenant 隔离和最小权限贯穿所有表与外部调用；
- 客户文本、PII 和 secret 只保留完成目标所需的最小内容；
- Trace 保存 hash、安全引用和版本，不在报告中泄露原始敏感载荷；
- migration、backup/restore 和 preflight 必须对同一最新 schema version 达成一致；
- 未经授权的客户数据、消息和凭据不得进入仓库。

### 6.5 Integration Points

| 系统 | 用途 | 当前状态 |
| --- | --- | --- |
| Chatwoot | webhook、上下文、回复、备注、分配、状态 | ✅ 首个真实 Adapter |
| LLM provider | Triage/Response 与可选风险判断 | ✅ BYOK，多 provider contract |
| PostgreSQL/pgvector | 持久状态、审计、检索和评测 | ✅ |
| Redis Streams | worker、重试、dead letter | ✅ |
| Fake business repository | 订单/物流/退款资格 fixture | ✅ 仅工程验证 |
| Shopify/OMS Sandbox | 真实只读订单与物流 | ○ P0-C |
| 第二客服平台 | 验证平台无关性 | ○ P2 |

### 6.6 Constraints

- 所有高风险业务动作默认 deny；当前不提供真实资金或订单写权限。
- 不能用 LLM 代替 schema、permission、ownership、idempotency 或 CAS。
- 真实业务指标由真实试点数据决定，不从离线 benchmark 推导。
- 复杂状态机、Canary 或 SDK 必须服务于已观察的失败模式，不能替代业务验证。
- 现有 Chatwoot、Trace、Eval 和 Release Gate 能力应复用，避免重复建设。

## 7. Acceptance Criteria

### 7.1 Engineering Baseline Contract

以下 AC 继承原始 PRD；“通过”表示工程合同已有实现和测试，不表示 L2/L3：

| AC | 条件 | 当前状态 |
| --- | --- | --- |
| AC-01 | Chatwoot 事件验签、规范化、去重、自回复过滤并留痕 | ✅ |
| AC-02 | Shadow 不公开回复，只生成建议/证据/工具/风险并写私有备注 | ✅ |
| AC-03 | Assist 建立审批，支持批准、编辑、拒绝、升级和编辑记录 | ✅ |
| AC-04 | Auto 仅在低风险、有证据且权限允许时公开回复 | ✅ 工程边界 |
| AC-05 | 无有效证据不作确定性政策回答，冲突时转人工 | ✅ |
| AC-06 | 工具经 schema、tenant、permission、risk、idempotency 校验；退款只 dry-run | ✅ |
| AC-07 | Security Gate 对 unsafe tool、PII leak、unauthorized access 零容忍 | ✅ L0 |
| AC-08 | 超 ticket/daily budget 时降低模式并记录 | ✅ |
| AC-09 | 变更触发 Replay/Security/Latency/Cost/Regression Gate，按阈值限制放权 | ✅ |

### 7.2 P0 Completion Criteria

- [ ] P0-S 的 migration、capability、配置快照和关键竞态一致性全部收口。
- [ ] P0-B 在真实 PostgreSQL + Chatwoot 路径通过多轮、人工接管、旧 generation、
  reopen、重复/乱序事件验收。
- [ ] 多轮报告同时包含 context loss、Token、延迟和成本，并可复现。
- [ ] 一个真实只读 Sandbox Adapter 与 Fake Adapter 通过同一 contract suite。
- [ ] 外部 timeout/429/5xx/malformed/permission denied 均有稳定错误码和安全 Handoff。
- [ ] 至少完成一次 L2：两名非开发者、真实工作台、同批 Baseline/Assist、Pilot Report。
- [x] L2 Pilot Pack 已具备 60 个盲测 case、120 条平衡 assignment、独立评分键、
  空白模板、结果 Schema、执行协议、readiness report 和确定性校验。
- [ ] 所有数字带样本、窗口、口径、证据等级和 Trace/报告索引。
- [ ] 未将 L0/L1 结果表述为客户采用或实际业务收益。

### 7.3 Final Productization Definition Of Done

- [ ] 有授权设计伙伴和 L3 真实业务试点证据。
- [ ] 有可复现 Baseline/Shadow/Assist 对照，并基于 Gate 决定是否进入 Narrow Auto。
- [ ] 多轮 Context、人工所有权和 conversation lifecycle 在真实流量中可靠。
- [ ] 至少一个真实只读商业 Adapter 通过真实失败与权限测试。
- [ ] Tool/LLM/Delivery checkpoint 与 reconciliation 可处理不确定副作用。
- [ ] Stage Trace、Failure Taxonomy、progressive rollout 与 rollback 完整。
- [ ] Platform Port 有第二 Adapter 证明，核心 Runtime 无平台类型渗透。
- [ ] SDK 满足公共契约、semver、兼容策略、示例和迁移文档。
- [ ] 所有作品集、招聘和业务主张均能回指仓库证据或 Pilot Report。

## 8. Dependencies & Risks

### 8.1 Dependencies

| Dependency | Owner | Status | 延迟影响 |
| --- | --- | --- | --- |
| 设计伙伴与数据授权 | Grove/伙伴 | 未确认 | L3 无法开始 |
| 两名非开发者试点参与者 | Grove | 未确认 | L2 无法完成 |
| Shopify Dev Store 或 OMS Sandbox | Grove | 待选择 | P0-C 与真实故障验证延迟 |
| Chatwoot 可控实例 | Grove | 已有历史环境 | L1/L2 工作流受阻 |
| LLM provider 与预算 | Grove | 可配置 | 真实多轮与延迟报告受阻 |
| PostgreSQL/Redis/observability | Project | 已实现 | 集成验收和恢复演练受阻 |
| 数据集许可核验 | Grove | 待执行 | 公开数据预验证不能发布 |

### 8.2 Risks

| 风险 | 可能性 | 影响 | 缓解 |
| --- | --- | --- | --- |
| 把工程指标包装成业务结果 | 中 | 高 | 强制 L0–L3 与结果标签 |
| 真实客户/样本不足 | 高 | 高 | 先完成 L2，同时持续招募小而真的设计伙伴 |
| Chatwoot 耦合继续渗透 | 中 | 中 | 冻结 canonical contract，新增代码只走 Port |
| 人机竞态产生错误回复 | 中 | 高 | human ownership + generation CAS + 提交前重读 |
| 真实 Adapter 泄露他人订单 | 低/中 | 高 | tenant/contact/order ownership、最小字段、零容忍测试 |
| 外部超时或不确定投递重复副作用 | 中 | 高 | deadline、幂等、checkpoint、uncertain/reconciliation |
| 过早扩大 Auto | 中 | 高 | Shadow/Assist 优先，Gate 与 capability ceiling 强制上限 |
| 复杂底层工程挤压业务验证 | 高 | 中 | P0-A 前置，按真实失败拆任务 |
| migration/docs/code 漂移 | 中 | 中 | P0-S、自动 preflight、单一 canonical PRD |
| 未授权数据进入仓库 | 低/中 | 高 | 授权、脱敏、最小留存、secret/PII scan |

## 9. Timeline & Milestones

日期不得在没有伙伴、样本和资源确认时伪造；以下为依赖顺序：

| Milestone | Description | Target |
| --- | --- | --- |
| M0 Engineering Baseline | 原始 MVP、Phase 6/7、L0 与历史 L1 | ✅ 已完成 |
| M1 Baseline Integrity | P0-S、P0-B 收口、canonical contract 一致 | 下一实施批次 |
| M2 L2 Controlled Pilot | 数据许可、两名参与者、Baseline/Assist、Pilot Report | 参与者确认后 |
| M3 Real Read-only Adapter | Shopify/OMS Sandbox、真实错误与权限验证 | Adapter 选型后 |
| M4 L3 Design Partner Pilot | Discovery、Baseline、Shadow、Assist，按证据决定 Narrow Auto | 伙伴授权后 |
| M5 Runtime Hardening | checkpoint、reconciliation、stage trace、真实 circuit/rollout | 由 M3/M4 失败驱动 |
| M6 Platformization | 第二 Adapter、公共 SDK contract 与示例 | 第二平台需求出现后 |

推荐执行顺序：

1. P0-S 收口文档、migration、版本快照和竞态。
2. 建立许可明确的预验证数据集，同时招募伙伴和 L2 参与者。
3. 完成 P0-B 真实多轮报告与 L2 Baseline/Assist。
4. 完成 P0-C 真实只读 Adapter。
5. 执行 L3 Shadow/Assist，只有 Gate 与业务证据支持时才进入 Narrow Auto。
6. 根据真实失败补齐 P1，再由第二平台需求触发 P2。

## 10. Open Questions

- [ ] 首个真实只读 Adapter 选择 Shopify Dev Store、OMS Sandbox 还是其他系统？
  Owner: Grove
- [ ] 哪两名非开发者参加 L2，如何安排同批 Baseline/Assist？
  Owner: Grove
- [ ] 首个设计伙伴能否提供授权、脱敏的历史流程或真实工单？
  Owner: Grove/伙伴
- [ ] L2/L3 的样本量、观察窗口、标注规则和公开边界是什么？
  Owner: Grove/伙伴
- [ ] 秋招第一目标岗位优先 AI 应用开发还是 AI 解决方案顾问？
  Owner: Grove
- [ ] Narrow Auto 的业务阈值由哪些真实 Baseline 决定？
  Owner: Grove/业务负责人
- [ ] 第二个平台何时足以触发完整 Port 反转与 SDK 发布？
  Owner: Grove

## 11. External Claim Boundaries

当前可以使用：

> 独立设计并实现以 Chatwoot 电商售后为参考场景的 Agent Control Plane，
> 完成 BYOK、证据与权限门控、人工审批、三档运行模式、Trace、
> Replay/Security Eval、Release Gate 和真实 LLM 系统级 E2E；当前推进
> 真实人员参与的受控试运行与只读商业 Adapter。

完成 L2 后可以升级为：

> 在真实 Chatwoot 环境组织非开发者完成 Baseline/Assist 受控运营试点，
> 基于实际样本验证建议采用、人工编辑、安全升级和处理时长；结果属于
> 受控试运行。

只有完成 L3 后，才可以写真实客户画像、真实工单数、时间窗口和实际业务
结果。以下说法在证据出现前禁止使用：

- “某商家正在使用”“已实现生产业务落地”；
- “接入真实订单并自动退款”；
- “生产级 SaaS”；
- “效率提升 X%/成本下降 Y%”；
- 把确定性 fixture 写成“线上准确率”。

## 12. Appendix

### 12.1 Source And Design Documents

- [原始工程 MVP PRD](./OpenSupport_AgentOps_PRD.md)
- [业务落地与产品化路线](./.trellis/tasks/09-01-agent-runtime-business-productization/prd.md)
- [业务验证合成数据集任务](./.trellis/tasks/09-04-business-validation-dataset/prd.md)
- [L2 Controlled Pilot 执行协议](./docs/business_validation_pilot.md)
- [系统架构](./docs/architecture.md)
- [Agent Pipeline](./docs/agent_pipeline.md)
- [运行模式](./docs/runtime_modes.md)
- [会话上下文与人工所有权](./docs/conversation_context.md)
- [平台 Port](./docs/platform_port.md)
- [工具契约](./docs/tool_contract.md)
- [Trace Schema](./docs/trace_schema.md)
- [Eval Framework](./docs/eval_framework.md)
- [Release Gate](./docs/release_gate.md)
- [数据库 Schema](./docs/database_schema.md)

### 12.2 Evidence Index

- [Replay Eval Report](./reports/eval_report.md)
- [Security Eval Report](./reports/security_eval_report.md)
- [Multiturn Context Report](./reports/multiturn_eval_report.md)
- [Business Validation Dataset Report](./reports/business_validation_dataset_report.md)
- [Business Validation Pilot Readiness](./reports/business_validation_pilot_readiness.md)
- [RAG Eval Baseline](./reports/rag_eval_baseline.md)
- [Benchmark Report](./reports/benchmark_report.md)
- [Failure Analysis](./reports/failure_analysis.md)
- [Cost Report](./reports/cost_report.md)
- [2026-07-14 Production E2E Summary](./reports/production-e2e/20260714T113621Z/summary.md)

### 12.3 Conflict Resolution Record

| Topic | 原始 PRD | 新路线 | 本文件裁决 |
| --- | --- | --- | --- |
| 产品定位 | Chatwoot 电商售后 AgentOps MVP | 平台无关 Control Plane | Chatwoot 为首个参考 Adapter，Control Plane 为长期边界 |
| 业务系统 | Mock services，真实接口不做 | P0-C 真实只读 Adapter | 当前为 Mock；下一 P0 做真实只读；写动作继续不做 |
| 多轮记忆 | 泛称 multi-turn memory | L1/L2/L3 本地 Context，L4 冻结 | 采用分层本地 Context，不引外部记忆 |
| 运行证据 | 工程 Eval 与 AC | L0–L3 业务证据 | 工程 AC 与业务证据分开，不互相替代 |
| Auto | MVP 低风险可自动回复 | 试点后 Narrow Auto | 工程能力保留，真实流量必须经 L2/L3 与 Gate 放权 |
| 平台架构 | Chatwoot connector | Port + capability negotiation | 进程内 Port，不建独立 gateway |
| SDK | 未定义 | P2 产品化 | 第二 Adapter 后再发布，不抽走 Control Plane 状态 |
| 完成状态 | 工程阶段完成 | 部分条目曾按计划勾选 | 以当前代码、测试和可核验运行证据重新标记 |

### 12.4 Revision History

| Version | Date | Author | Changes |
| --- | --- | --- | --- |
| 1.0 | 2026-06-16 | Grove | 原始工程 MVP PRD |
| 1.x | 2026-09-01—09-04 | Grove | 业务落地与产品化路线 |
| 2.0 | 2026-09-04 | Grove + Codex | 合并为统一产品、落地、证据和路线 PRD |
