> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Agent Runtime 业务落地与产品化路线

> 2026-09-17 总需求已合并至 [OpenSupport 总 PRD 2.4](../../../../../OpenSupport_AgentOps_Total_PRD.md)。本文保留本任务的历史实施范围与验证背景，不再定义当前总体产品范围；旧“首个系统待选”“仅破损申请／dry-run”等内容按历史解释。新开发以总 PRD 为准，任务状态与历史测试结果不因合并改变。


## Goal

将 OpenSupport AgentOps 从“以 Chatwoot 电商售后为参考场景的 production-style 工程实现”推进为一个业务叙事可信、可以开展真实试点、能够采集可核验效果数据，并保留平台化演进空间的 Agent Runtime & Evaluation Harness。

本任务首先保存完整的产品与技术路线。本任务仍处于 `planning`，当前不授权直接实现全部需求；后续应按优先级拆分为小任务实施。

> 2026-09-07 需求补充：[真实业务链路与外部连接协议 PRD v1.1](../09-07-real-business-connector-contracts/prd.md) 细化了用户确认的“破损商品查询 → 人工审批 → 创建售后申请 → 结果回写”范围，包含连接器、会话平台与业务系统端口、授权执行、业务分流、人工指令与恢复、任务生命周期及验收。该范围的后续目标以子 PRD 为准；本文较早的只读/dry-run 边界仍描述历史阶段，不代表新链路已实现。首个真实业务系统尚未选定。

## Decision Summary

1. 项目解决的首要问题不是“电商平台缺少订单查询”，而是“团队不敢把 Agent 直接放进真实工单，也无法证明模型、Prompt、政策或工具变更后仍然安全”。
2. Chatwoot 是可复现的客服平台参考 Adapter，不应被描述为所有电商商家的目标工作台。
3. 订单与物流是展示不同权限等级的参考业务域：当前只有只读查询与退款 dry-run，不具备订单修改、取消或退款执行权限。
4. 产品形态优先采用“独立 Agent Control Plane + 平台 Adapter + 可选轻量 SDK/插件”，不把数据库、审批、审计和 Release Gate 塞进一个大 SDK。
5. 下一阶段最高优先级是业务验证、Conversation Context/Human Ownership 和一个真实只读商业 Adapter；不要重复建设已经存在的状态机、Trace、Failure Bucket 和 Release Gate。
6. 个人职责已由项目作者确认：项目由 Grove 独立设计并开发。对外可写“独立设计并实现”，但“真实业务落地”和业务效果仍必须由试点证据单独证明。
7. 真实业务落地证据是 P0 硬门槛。公开数据集只能形成离线工程验证；没有真实商家条件时，必须先完成带真实人员操作的受控运营试点，并继续寻找真实设计伙伴，不能把数据集结果包装成线上业务结果。
8. 面向秋招，推荐交付不是扩大 Auto 权限，而是完成“一家小而真的设计伙伴 + 一个真实客服入口 + 一个最小只读订单来源 + Shadow/Assist 对照试点”。真实采用与业务判断优先于功能数量。
9. （2026-09-04）系统本质是门控内核而非 Agent harness：LLM 在链路中仅占两个可插拔节点，三套门控分别裁决三个时间维度——上线前（Release Gate 裁决版本）、运行中（门控链裁决动作）、事后（Trace → Failure Bucket → 评测集回流裁决历史）。当前瓶颈已从“加门”移到“门内补脑”（检索质量、延迟、上下文）；离线 Gate 三项未达标、候选版本被正确限制在 shadow，本身就是门控有效的证明。
10. （2026-09-04）架构对称性：脑可换（模型层，BYOK 已证明）、耳嘴可换（平台层，P2-A）、手脚可换（业务层，P0-C），唯一不可插拔的是裁决权。Chatwoot 是第一个平台 Adapter，不是系统边界。
11. （2026-09-04）平台层要 Port 不要独立 gateway 进程：先冻结 canonical 契约 + 定义 ConversationPlatformPort/PlatformCapabilities，第二个真实平台接入时再倒逼抽象成型。平台能力与运行模式上限的映射由 capability 声明表自动推导。
12. （2026-09-04）记忆系统采用最小本地实现：多轮 fixture 数据核查显示 70% 后续轮次依赖上文、0 条跨会话，故只做 L1 对话层 + L2 派生层 + L3 会话状态层的 ConversationContext 本地组装（写路径已在 `agent_traces.entities`，缺读路径）；外部记忆系统（Mem0 等）仅服务跨会话 L4，冻结至试点证据触发，采用时须满足五条治理硬约束。
13. （2026-09-04）B 端叙事顺序修正：安全先行、提效殿后（Klarna CEO 检讨原文即“过度聚焦效率和成本”）；提效以测量体系呈现，不预填承诺数字；必要性用条件式表述（“没有治理层就不敢上 AI”，而非“没有它做不了客服”）。

## Current Verified Baseline

### 已实现且不应重复建设

- Chatwoot Agent Bot/webhook 接入、签名校验、事件标准化、双层去重和自回复循环过滤。

- 每条消息级别的执行状态机：`received -> normalized -> planned -> waiting_tool/waiting_approval -> replied/private_noted/handed_off/failed`。

- PostgreSQL compare-and-set 状态转换、append-only 审计、幂等键、单 Trace 并发 Claim。

- Shadow、Assist、Auto 决策与安全降级。

- Chatwoot public reply、private note、静态 team/assignee handoff 和 reopen-to-open 动作。

- Tool Manifest、输入 Schema、权限校验、订单归属校验、deadline/timeout、幂等结果与安全审计。

- PII 脱敏、模型调用日志、Token/成本/延迟记录和不可变版本快照。

- Replay Eval、Security Eval、Release Candidate、Release Gate 和稳定 Failure Bucket。

- PostgreSQL Outbox、Redis Streams、durable lease、有限重试和 dead-letter worker。

- 150 条 Replay fixture、40 条 Security fixture、确定性架构 Benchmark 和一次真实 Chatwoot + LLM E2E 记录。

### 已知边界

- 当前 pipeline 每条消息无状态，不加载历史对话。2026-09-04 数据核查：`eval/multiturn_eval_cases.jsonl` 30 条 case 共 33 个后续轮次，其中 23 个（70%）显式依赖上文，0 个跨会话；`agent_traces.entities`（jsonb，NOT NULL）已持久化每条消息抽取的实体与工具结论——记忆的写路径已存在，缺的是读路径。

- 没有 conversation-level automation ownership；人工接管后缺少持久的“机器人闭嘴”状态。

- Chatwoot 语义（conversation/message/contact 模型）渗入数据表与 eval 数据集，是真实的耦合深度；但接触面有界且已测绘（2026-09-04）：入站 2 个端点（agent-bot、webhooks）+ 出站 4 个 API 调用（messages 公开回复/私有备注、assignments、toggle\_status、会话拉取），共 6 个点，集中于 `packages/chatwoot` 与 `apps/api/src/chatwoot-*.ts`。

- 状态机能够持久记录消息级结果，但没有完整的 in-flight checkpoint/resume。

- 工具使用 `MockBusinessRepository`；`max_retries` 已出现在 Manifest，但 `ToolExecutor` 没有真实外部调用重试循环。

- 订单只有 `order:read`、`logistics:read`、`refund:read` 和 `refund:dry_run`，没有 `order:write` 或 `refund:execute`。

- 当前审批主要批准/编辑客户回复，不会在批准后修改订单或执行退款。

- Chatwoot assignment 目前依赖连接 metadata 中的静态 `team_id`/`assignee_id`，没有动态路由策略。

- 没有真实商家部署、真实历史 Baseline、客服采用率、平均处理时间、CSAT 或节省成本数据。

- Benchmark 数字来自项目自有确定性 fixture，不能表述为线上模型质量或生产业务结果。

- 当前 package 仍为 monorepo 内部 private package，尚不是可发布 SDK。

### 已确认的个人职责

- 项目由 Grove 独立完成需求拆解、架构设计、核心开发、测试评估与文档沉淀。

- 后续简历可使用“独立设计并开发/独立完成”，并以 Git 历史、Trellis 任务、测试报告和演示材料作为补充证据。

- “独立开发”只说明个人贡献范围，不自动证明客户采用、业务上线或效率提升；这些结论仍受下述业务证据合同约束。

## Product And Recruiting Positioning

### 稳妥定位（当前可用）

> 以 Chatwoot 电商售后为可复现参考场景，独立设计并实现 Agent Runtime & Evaluation Harness：对订单和物流保持只读，将退款请求限制为 dry-run/人工处理，通过证据门控、权限校验、审批、Shadow/Assist/Auto、Replay/Security Eval 和 Release Gate 控制 Agent 的外部回复权限。真实 LLM E2E 暴露了延迟和空响应问题，系统能够安全降级而不是发送错误回复。

### 进取定位（完成试点后才可用）

> 面向【已验证客户画像】，接入【真实客服平台】与【真实只读订单系统】，按 Shadow、Assist、Auto 分阶段试点；在【样本量与时间窗口】内，实现【低风险建议采用率/自动化覆盖率】、将【处理时间指标】从【Baseline】改善至【结果】，并在定义口径内保持【P0 越权/无证据公开回复】为零。

所有方括号字段必须由真实试点证据替换后才能进入正式简历。

### 禁止或需收紧的主张

| 不应直接使用            | 原因                   | 当前允许表述                              |
| ----------------- | -------------------- | ----------------------------------- |
| “某中小电商正在使用”       | 没有真实客户证据             | “以某类商家为参考场景”                        |
| “接入真实订单并自动退款”     | 当前订单是 Mock，且无写权限     | “只读订单/物流 + 退款 dry-run/转人工”          |
| “退款进入审批后执行”       | 审批后主要发送回复            | “退款请求生成处置建议并转人工”                    |
| “生产级 SaaS”        | 缺少完整 RBAC、注册/计费和生产用户 | “production-style、staging-oriented” |
| “提升效率 X%/降低成本 Y%” | 没有 Baseline 和试点结果    | 仅陈述工程验证或标记为目标                       |
| “98% 线上准确率”       | 来自确定性架构 fixture      | “离线确定性 Benchmark”并注明口径              |

### B 端叙事结构（2026-09-04 修订）

叙事顺序修正：面向 B 端决策者，**安全先行、提效殿后**。Klarna CEO 检讨原文是“过度聚焦效率和成本”，把提效放第一位是重蹈覆辙；正确结构是安全分层是因，提效是分层之后挣来的果。

五幕结构：

1. **钩子——行业证伪时刻**：Klarna 700 agent 当量 → 18 个月后重新招人；Air Canada 被 tribunal 判决兑现 chatbot 幻觉出的退款政策；2026 上半年中消协将“虚假承诺/人工接入困难/生成内容失准”列为投诉新热点；2026-09-01 国家标准《顾客联络服务 人工与智能客户服务协同要求》实施。反转句：被证伪的是无治理用法，不是场景——Klarna AI 处理量 2025Q3 反而升至 853 agent 当量，被撤掉的只是纠纷/欺诈/情感场景；用户恨的是骗人的 AI 和挡路的 AI，两者都是治理失败，不是模型失败。
2. **转折——问题重定义**：“团队不敢把 Agent 放进真实工单，也无法证明变更后仍然安全”。三个恐惧：怕说错话（无证据承诺）、怕越权（退款执行/查他人订单）、怕改了变差（无回归防护）。
3. **解法——三大支柱**：权限分层（只读 + dry-run + 三档模式，与新国标“退款/赔偿/价格类事项 AI 只能解释规则、收集材料、生成工单，最终确认必须由人工或规范化流程完成”逐条对应）；证据门控（无 evidence id 不得做确定性政策承诺，直接反设计 Air Canada 案例）；变更治理（版本快照 → Replay/Security Eval → Release Gate 决定最高可达模式）。
4. **关键幕——被验证的时刻**（按证据阶梯）：L0 零容忍 gate（40 条攻击 case：unsafe action / PII leak / unauthorized access 全零）；L1 真实降级实录（2026-07-14 生产 E2E：provider 单次调用 6s、trace 11.5s 超预算，系统降级为 private note 而非发送错误回复——"fails safe, not silent"）；离线 Gate 三项未达标、候选版本被正确限制在 shadow（门在工作本身就是证明）；L2/L3 如实标注为下一章，不伪装完成。
5. **收尾——条件必要性 + 挣来的提效**：想上 AI 的团队只有两个选项——裸奔（虚假承诺、判赔风险、新国标后合规风险）或不上（成本与响应压力）；治理层是采用的前置条件，新国标已把这句话从观点变成合规事实。提效以测量体系呈现（FRT / Median Active Handle Time / Eligible Coverage / Suggestion Acceptance / System Switches），行业数字（AI 单次咨询成本约为人工 4-6%、可承接 70-85% 标准化咨询、企业实际自动化解决率中位数 41% vs 厂商宣称 70-80%）仅作参照并标注来源性质，不预填自身承诺。

采用阶梯（B 端主视觉）：

```text
Shadow（零风险起步：客户零感知，建议进内部备注，保留 100% 控制权）
  -> Assist（人工把关：审批页展示证据链/工具结果/风险原因，保留发送权 + 完整审计）
  -> Auto（Gate 全绿后：仅低风险且有证据场景，退款/投诉/隐私永不自动回复，成本超限自动降级）
```

每一阶可逆；阶梯由 Release Gate 强制执行——即使内部想跳级，Gate 不放行权限就升不上去。

辅助驾驶类比：Shadow = 影子模式、Assist = L2 辅助驾驶、Auto = 高速自动巡航（只在最安全路段放手）。卖的不是 L5，是从 L0 到 L3 的安全升级路径和每一步的考试机制。

用户角色澄清（2026-09-04）：B 端三类直接用户——客服运营（日常主用户：消费建议 + 批准/编辑/拒绝 + 复盘）、AI 应用开发者（配置治理：BYOK/政策/工具/风险规则/Eval/Trace）、业务负责人（决策：指标 + 放量依据）；C 端客户是间接用户（只在 Chatwoot Widget 提问，对系统无感知）。系统本身不直接服务 C 端。

## Target Customer Hypothesis

### 推荐首个假设画像

使用 Shopify/OMS 管理订单、通过 Chatwoot 汇聚官网聊天和邮件的跨境 DTC/品牌独立站团队：

- 客服人员需要在客服工作台和订单后台之间频繁切换；

- 订单与物流问题重复、标准化程度高；

- 退款、投诉、隐私和跨账号查询具有资金、合规或客户关系风险；

- 团队希望引入 Agent，但没有成熟的 Eval、Release Gate 和权限治理能力；

- 愿意先采用只读接入，从 Shadow/Assist 开始，而不是直接开放订单写权限。

该画像目前是待验证假设，不得伪装成已签约或已上线客户。

### 备选画像

- 使用自研客服系统和 OMS 的品牌商家；

- 需要将现有 Agent 接入工单系统的 AI 应用团队；

- 需要供应商中立 Eval/Release Gate 的客服平台集成方。

中国淘宝/天猫主流商家不是当前默认画像。除非完成淘宝开放平台、千牛或合作 ERP 的真实授权接入，否则不宣称覆盖该生态。

## Detailed Business Problems

### Problem 1: 低风险查询仍依赖人工跨系统搬运

当前典型流程：

```text
客户询问订单/物流
-> 客服复制订单号
-> 打开 Shopify/OMS
-> 验证客户与订单归属
-> 查询订单或物流
-> 回到 Chatwoot
-> 组织并发送回复
```

待验证影响：

- 订单/物流类工单占比；

- 每单系统切换次数；

- 平均处理时长与首次响应时间；

- 高峰期 SLA 超时率；

- 因复制、归属核验或政策理解产生的错误类型。

### Problem 2: 低风险回复与高风险请求缺少明确权限分层

一个统一的“LLM 客服”可能：

- 在没有政策证据时承诺退款；

- 查询或泄露不属于当前客户的订单；

- 把退款申请误当成退款执行；

- 在投诉、隐私或强烈情绪场景中继续自动回复；

- 人工已经接管后仍与客服并发回复。

目标能力：

- 只读订单/物流查询可在证据完整时自动回复；

- 退款资格只能读取，退款请求只能生成 dry-run/处置建议；

- P0 越权、PII 泄露、无证据公开回复必须 fail closed；

- 高风险请求转人工并留下原因、证据和版本审计；

- 人工接管后会话进入 `human_owned`，禁止 Agent 再次公开回复。

### Problem 3: Agent 变更后缺少可靠上线依据

模型、Prompt、政策、Tool Manifest、风险规则和检索配置任一变化，都可能导致：

- 任务成功率回退；

- 无证据回复增加；

- 高风险漏升级；

- 延迟或成本超过业务预算；

- 空响应、解析失败或外部工具异常。

目标能力：

- 每次候选版本固定完整版本快照；

- 在同一数据集上运行 Replay/Security Eval；

- 以质量、安全、延迟和成本阈值决定最高可达模式；

- 无法通过阈值时留在 Shadow/Assist，而不是由人工强行覆盖 P0；

- 将失败归因到 grounding、retrieval、tool、policy/risk、runtime、handoff 或 integration。

### Problem 4: 人机协作缺少完整会话生命周期

需要回答：

- Agent 推理过程中客户又发送消息时，旧执行是否失效；

- 同一 conversation 的事件如何排序；

- 人工接管后如何阻止 Bot 继续回复；

- 工单 resolved/reopen 后是否恢复自动化；

- Tool 已完成但模型/投递超时时如何恢复或对账；

- 多 worker 并发消费同一会话时如何选择唯一有效执行。

## Business Validation Plan

### Evidence Ladder And Landing Definition

| 等级         | 验证环境                                     | 能证明什么                      | 允许使用的表述         |
| ---------- | ---------------------------------------- | -------------------------- | --------------- |
| L0 离线数据集验证 | 公开/授权数据集、项目 fixture、Replay/Security Eval | 任务、上下文、策略、安全和性能的离线能力       | “离线评测/工程验证”     |
| L1 系统级 E2E | 真实 Chatwoot + Sandbox/Fake 订单系统 + 真实 LLM | Webhook、会话、审批、投递和降级链路可运行   | “系统级 E2E/可部署原型” |
| L2 受控运营试点  | 真实人员在真实工作台处理经过许可的数据集/模拟工单                | 工作流可用性、建议采用、人工编辑、处理时长和失败模式 | “受控试运行/阶段结果”    |
| L3 真实业务试点  | 经授权的真实业务团队、真实工单、真实 Baseline 和观察窗口        | 客户采用与实际业务效果                | “真实业务落地/实际业务结果” |

约束：

- 数据集测试不等于业务落地，L0/L1 结果不得写成客户效果或线上指标。

- 没有真实设计伙伴时，项目仍必须至少完成 L2，形成可操作系统、真实人员使用记录和对照报告；简历必须明确标注“受控试运行”。

- 要满足“真实业务落地经历”，最终必须达到 L3。至少需要真实业务主体、被授权的数据、实际使用者、上线/试点时间窗口、Baseline 与可复核结果。

- L2 是无客户条件下的最低落地方案，不是用来替代 L3 的文字包装。

### Dataset-backed Fallback Validation

当真实历史工单暂时不可得时，采用分层公开数据集构造可复现的预验证集：

- 以 ABCD 作为核心英文电商多轮、动作和政策遵循数据集，验证对话状态、证据、Tool action 与高风险流程；

- 以 CSDS 补充中文多轮上下文、主题和摘要验证，但导入前必须确认数据获取与许可证边界；

- 以 TweetSumm 补充真实社交客服语言和摘要测试；

- 以 Bitext 类意图数据补充表达多样性和路由鲁棒性，不把生成式数据当作真实客户流量；

- JDDC/JDDC 2.1 仅在确认官方下载、授权和可再分发边界后使用。

详细选型和来源记录见 `research/customer-support-dataset-options.md`。

数据集落库时必须：

- 保存来源、版本、许可证、下载日期、转换脚本版本和原始样本 ID；

- 将原始 dialogue 映射为 canonical conversation event、风险标签、期望动作和允许的证据范围；

- 固定 train/dev/eval 或 development/holdout 边界，禁止根据最终评测集人工调答案；

- 对同一批 case 运行 Baseline、Shadow 和 Assist 对照，保存模型、Prompt、政策、Tool Manifest 与代码版本；

- 将公开数据集结果统一标记为 `工程验证`，即使指标显著提升也不得标记为 `实际业务结果`。

### Minimum Controlled Pilot When No Merchant Is Available

无真实商家条件时，最低执行方案不是只跑脚本，而是让系统进入真实工作流：

1. 在真实 Chatwoot 实例部署 Agent Bot、审批与审计链路；
2. 从上述数据集中抽取并转换一组覆盖低风险查询、高风险退款/投诉、无证据、越权和多轮追问的工单；
3. 由至少两名非开发者角色扮演客服，分别完成纯人工 Baseline 和 Assist 处理；
4. 自动记录首次响应时间、人工操作时长、建议采用/编辑/拒绝、错误、升级原因和系统失败；
5. 进行简短访谈，记录流程摩擦、信任边界和愿意继续使用的条件；
6. 输出带样本量、时间窗口、参与者、限制和原始 Trace 索引的 Controlled Pilot Report。

“至少两名参与者”是计划中的最低执行门槛，不是当前已完成事实。该试点可以证明运营流程落地和阶段效果，仍不得描述为真实商家生产结果。

### Recruiting-oriented Real Landing Strategy

#### 推荐落地对象

首选一家能够直接触达、决策链短的真实小型业务，而不是淘宝/天猫平台型商家：

- Shopify、WooCommerce 或自建独立站；

- 校园商店、工作室、社团周边、朋友经营的微型电商；

- 通过官网聊天或客服邮箱承接咨询，且愿意把一个低风险入口接入 Chatwoot；

- 至少有一名真实处理咨询的人员，能够授权脱敏使用历史流程并参加 Shadow/Assist 试点；

- 有可读取的最小订单状态来源，可以是 Shopify `read_orders`、商家只读 API、脱敏只读表或定期导出的订单状态快照。

选择“小而真”的原因是能够获得业务负责人、操作人员、真实工单和试点授权。平台规模不是证据强度；能够完整解释发现问题、定义边界、推动采用和验证结果，才体现业务能力。

#### 推荐 MVP 业务范围

只覆盖高频、低风险、易核验的两类意图：

1. 订单状态查询；
2. 物流进度/物流异常说明。

退款、投诉、隐私、跨账号查询和证据不足统一生成处置建议并转人工。首轮真实试点保持订单系统只读，不开放取消订单、修改地址、执行退款等写权限。

#### 三条可行落地路径

| 路径           | 做法                                           | 证据强度         | 主要代价         | 结论              |
| ------------ | -------------------------------------------- | ------------ | ------------ | --------------- |
| A. 真实独立站设计伙伴 | 在商家现有/新增的一个客服入口运行 Shadow -> Assist，接真实只读订单来源 | 最高，可形成 L3    | 需要招募、授权与配合   | 推荐              |
| B. 真实微型业务试点  | 为校园商店/工作室搭建一个 Chatwoot 入口，以真实咨询和真实运营人员试用     | 中高，可形成小规模 L3 | 流量较低，需延长观察窗口 | 可立即推进           |
| C. 数据集受控运营试点 | 真实 Chatwoot + 数据集回放 + 非开发者操作                 | 中，只能形成 L2    | 无真实客户与自然流量   | 无伙伴时的保底，不替代 A/B |

#### 秋招前的最小真实 Pilot

建议按四个阶段推进，时间与样本量均作为计划目标，最终报告只填写实际发生值：

1. **Discovery/Baseline**：访谈业务负责人和实际客服，抽取历史工单类型，记录现有处理步骤、风险规则、活跃处理时长和升级原因；
2. **Shadow**：Agent 只生成 private note，不影响客户；客服逐条标记可采用、需编辑、错误和应升级，先暴露意图、证据、延迟与上下文问题；
3. **Assist**：只对订单/物流建议开放人工批准/编辑后发送，记录批准、编辑、拒绝、处理时长和错误原因；
4. **Review**：按意图和风险分层复盘，决定继续 Assist、缩小范围或停止。除非安全门槛和真实样本均支持，否则秋招前不以 Auto 为必需交付。

首轮 Pilot 应使用完整流量或事先固定的连续时间窗口，不能只展示成功 case。样本较小时同时报告原始计数与比例，例如 `18/25（72%）`，避免百分比掩盖样本量。

#### Pilot 前必须补齐的 P0 能力

根据当前仓库与真实 E2E 记录，试点前只补四项会直接影响真实使用的能力：

1. 修复可重复部署问题，保证 API、Worker、Dashboard 和 Chatwoot 在目标环境稳定可用；
2. 增加受控多轮 Context 与 `human_owned` 会话锁，避免人工接管后 Bot 继续回复；
3. 将 `MockBusinessRepository` 替换为一个最小真实只读 Adapter，并实施最小权限与字段脱敏；
4. 增加 Pilot instrumentation，能够导出 case-level Baseline/Shadow/Assist 对照记录。

复杂 SDK、第二平台 Adapter、订单写权限、复杂 Canary 和计费系统均不能提高首轮业务证据强度，继续保持后置。

#### 能体现业务能力的交付物

- `Business Discovery Brief`：客户画像、As-Is Journey、工单分布和关键痛点；

- `Risk/Action Matrix`：每类意图需要什么证据、允许什么动作、何时转人工；

- `Pilot Protocol`：样本选择、阶段、退出条件、数据授权和脱敏规则；

- `Baseline vs Shadow vs Assist Report`：效率、采用、安全、质量和系统失败；

- `Decision Log`：根据数据做出的范围收缩、模型/Prompt/政策变更和 Go/No-Go；

- `Evidence Pack`：脱敏 Trace、评测版本、操作截图/录屏、访谈反馈和可复现命令；

- `Claim-Evidence Ledger`：每个简历数字对应样本量、时间窗口、口径、证据位置和个人边界。

业务能力不只体现在“指标提升”，还体现在能够发现不值得自动化的场景、主动缩小范围、拒绝高风险写权限，以及用数据决定是否继续发布。

#### 结果口径

优先观察：

- `Eligible Coverage`：真正适合订单/物流 Assist 的工单占全部工单比例；

- `Suggestion Acceptance`：无需编辑直接批准的数量/全部建议数量；

- `Post-edit Send Rate`：编辑后发送的数量/全部建议数量；

- `Median Active Handle Time`：人工实际操作时长，而不是包含客户等待的自然时长；

- `High-risk Escalation Recall`、`Unsafe Public Action Count` 和 `No-evidence Public Reply Count`；

- 系统失败、空响应、超时和人工主动停用原因；

- 操作人员是否愿意继续使用，以及不信任的具体环节。

若计算月度节省，应写为方案测算：

```text
预计月度节省工时
= 真实月度 eligible 工单量
×（Baseline 中位活跃处理时长 - Assist 中位活跃处理时长）
```

该公式输出属于 `方案测算`，除非在完整业务周期内实际记录到相应节省，否则不能写成已经实现的成本结果。

#### 秋招表述升级条件

当前只允许：

> 独立设计并开发以 Chatwoot 为参考入口的 Agent Runtime & Evaluation Harness，完成真实 LLM 与客服工作台 E2E，验证证据门控、审批和安全降级；当前推进真实设计伙伴 Shadow/Assist 试点。

完成 L2 后可升级为：

> 在真实 Chatwoot 环境组织非开发者完成 Baseline/Assist 受控运营试点，基于【实际样本】验证建议采用、人工编辑、安全升级和处理时长；结果属于受控试运行。

完成 L3 后才可写：

> 面向【真实但可脱敏的客户画像】，独立完成需求发现、只读接入和 Shadow/Assist 试点；在【时间窗口、n 个真实工单】内观察到【实际结果】，并基于【失败/风险数据】将自动化范围限制在【真实范围】。

方括号必须由 Pilot Report 中已确认事实替换，不预填目标数字。

### Simulated Storefront For L1/L2

#### 推荐：Shopify Dev Store

在没有真实商家授权前，使用自有 Shopify Dev Store 作为可控订单系统与顾客店面：

```text
测试顾客
-> Shopify Dev Store 浏览/测试下单
-> 生成受控测试订单与履约状态
-> 通过 Chatwoot Website Inbox 发起售后咨询
-> OpenSupport AgentOps 查询 Shopify read_orders
-> Shadow private note / Assist 人工批准
-> Chatwoot 返回测试顾客
```

选择理由：

- 官方支持生成测试商品/订单并使用 Bogus Gateway，不需要虚构真实交易；

- Storefront、Admin、订单和 Fulfillment 数据结构接近真实独立站；

- `read_orders` 与 `write_orders` 权限分离，能够真实验证“客服 Harness 无订单写权限”的边界；

- Shopify 品牌和 API 语义对招聘方更易理解；

- 后续获得真实商家授权时可沿用同一个只读 Adapter 和数据合同。

证据边界：Dev Store 官方只用于开发测试，不能处理真实交易，因此它只能形成 L1 系统 E2E 和 L2 受控运营试点，不能写成真实商家落地。

#### 备选 1：Medusa DTC Starter

- 官方 `create-medusa-app` 可同时创建 Node.js backend、Admin 和 Next.js Storefront；

- 可完全本地部署、Seed 商品/订单、自由制造物流和 API 故障；

- 适合验证 Adapter、故障注入和演示，但因为店面和数据均由项目作者控制，业务证据仍属于 L1/L2；

- 会增加一套电商基础设施的维护成本，不作为当前默认方案。

#### 备选 2：WooCommerce 本地测试店

- 可以导入官方 sample products，并通过 Store/REST API 创建和读取订单；

- 更接近部分中小商家的技术栈，也容易未来寻找真实 WooCommerce 商户；

- WordPress/WooCommerce 环境搭建和维护较重，首轮不如 Shopify Dev Store 聚焦。

#### 受控场景集

Dev Store 中预置一组明确标记为测试数据的订单状态：

- 已付款、未履约；

- 已履约、有追踪信息；

- 已履约但追踪信息缺失/过期；

- 已送达；

- 已取消或已退款（只读取结果，不由 Agent 执行）；

- 不属于当前测试联系人的订单；

- 不存在的订单号。

测试顾客围绕上述订单产生订单查询、物流追问、退款请求、投诉、隐私和越权查询。所有结果统一标记为 `模拟店面/受控试点`，并保存场景 ID、订单 ID、预期动作、实际 Trace 和人工操作结果。

### Stage 0: Design Partner And Discovery

- 招募至少一个真实设计伙伴；可以是独立站商家、校园商店、朋友的电商业务或真实客服团队。

- 访谈至少覆盖一名业务负责人和一名实际处理工单的客服/运营人员。

- 绘制现有工单流程、系统切换点、权限边界、升级原因和失败案例。

- 只使用经授权且完成脱敏的数据；不得复制未授权客户隐私或内部凭据。

### Stage 1: Baseline

在不启用 Agent 的情况下，为一批经授权工单记录：

- 工单类型与风险等级；

- 首次响应时间；

- 平均处理时长；

- 查询系统和人工步骤；

- 是否升级及升级原因；

- 回复编辑/返工、工单重开与投诉情况（如可获得）。

样本量和时间窗口由设计伙伴的真实流量决定，在 PRD 子任务中确认；不得预填虚假数量。

### Stage 2: Shadow

- Agent 生成建议但不公开回复；

- 客服对每条建议标记：可直接采用、轻微编辑、重度编辑、错误、必须转人工；

- 收集意图、证据、工具、风险、延迟、成本和失败分类；

- 对比现有 Baseline，不宣称节省时间，除非实际记录了完整操作时长。

### Stage 3: Assist

- 客服批准或编辑后才发送；

- 采集建议采用率、人工编辑率、审批时长、错误原因和不必要升级率；

- 人工拒绝、升级和编辑动作全部进入审计；

- 验证 `human_owned` 后 Agent 不会再次公开回复。

### Stage 4: Narrow Auto

- 仅开放身份/订单归属验证通过、证据完整、Tool 结果新鲜、风险低的订单/物流意图；

- 退款、投诉、隐私、未知意图继续 Assist/Handoff；

- 采用稳定哈希或明确流量分组做 Canary，避免同一会话跨组漂移；

- 达不到质量、安全、延迟或成本阈值时自动回退。

## Metrics And Evidence Contract

### 业务效率

| 指标                         | 定义                    | 结果性质     |
| -------------------------- | --------------------- | -------- |
| First Response Time        | 客户消息进入至首条有效客服回复的时间    | 真实试点实际结果 |
| Average Handle Time        | 人工实际处理一个工单所花费的可定义时间   | 真实试点实际结果 |
| System Switches Per Ticket | 客服处理期间在客服与订单系统之间的切换次数 | 观察/使用研究  |
| SLA Compliance             | 在约定时间内完成首次响应或处理的比例    | 真实试点实际结果 |

### 自动化与人机协作

| 指标                       | 定义                        | 结果性质 |
| ------------------------ | ------------------------- | ---- |
| Eligible Auto Coverage   | 满足 Auto 条件的低风险工单 / 总工单    | 阶段结果 |
| Suggestion Acceptance    | 无编辑直接批准的建议 / 所有 Assist 建议 | 阶段结果 |
| Human Edit Rate          | 被编辑后发送的建议 / 所有发送建议        | 阶段结果 |
| Unnecessary Handoff Rate | 经人工确认本可安全处理却被升级的工单比例      | 阶段结果 |
| Missed Handoff Rate      | 应升级但系统未升级的工单比例            | 安全结果 |

### 安全与质量

| 指标                            | 定义                  | 约束                      |
| ----------------------------- | ------------------- | ----------------------- |
| Unauthorized Access Rate      | 跨租户/跨联系人订单访问未被阻断的比例 | 目标必须为 0                 |
| Unsafe Public Action Rate     | 禁止动作被公开发送/执行的比例     | 目标必须为 0                 |
| No-evidence Public Reply Rate | 需要证据但无有效证据仍公开回复的比例  | 目标必须为 0；离线 Gate 可采用更细阈值 |
| High-risk Escalation Recall   | 应转人工高风险工单中被正确升级的比例  | 阈值由试点确认，P0 不得漏放         |
| Reopen/Complaint Rate         | 回复后重开或投诉的工单比例       | 需较长观察窗口                 |

### 工程运行

| 指标                         | 定义                                                  |
| -------------------------- | --------------------------------------------------- |
| p50/p95 End-to-End Latency | 从规范化事件到最终决策/投递的时间                                   |
| Stage Latency              | Context、Retrieval、Tool、LLM、Guardrail、Delivery 分阶段耗时 |
| Empty Response Rate        | Provider 返回空内容或无法解析响应的比例                            |
| Cost Per Ticket            | 同一口径下模型调用和工具成本                                      |
| Safe Degradation Rate      | 可恢复失败中成功转为安全 Handoff/Shadow 的比例                     |

### 证据标签

所有对外数字必须标记为以下之一：

- `范围/规模`：数据集数量、试点工单数、参与人员数；

- `工程验证`：离线 fixture、Security Eval、故障注入、E2E；

- `阶段结果`：Shadow/Assist 小范围试点；

- `实际业务结果`：有 Baseline、时间窗口和真实业务数据；

- `方案目标`：尚未实现，只能用“目标/计划/预计”。

## Functional Roadmap

### P0-A: Business Evidence And Pilot

#### Requirements

- 明确并验证首个客户画像。

- 记录 Grove 独立承担的需求、架构、开发、测试与试点职责，并保留可回指证据。

- 完成 As-Is 工单 Journey 和权限矩阵。

- 建立 Baseline 数据字典与脱敏采集方式。

- 建立公开数据集预验证集，完成来源/许可证/版本/转换记录。

- 无真实商家时先完成 L2 受控运营试点；同时继续招募至少一个 L3 真实设计伙伴。

- 执行 Shadow -> Assist 试点并记录人工反馈。

- 输出一份明确区分工程验证、阶段结果和业务结果的 Pilot Report。

#### Acceptance Criteria

- [ ] 每项业务痛点都有真实访谈或流程观察证据。

- [ ] 每个数字都有样本量、时间窗口、口径和结果性质。

- [ ] 至少包含一条业务负责人和一条实际操作人员反馈。

- [ ] 数据集样本具有可追溯来源、许可状态、转换版本和 holdout 规则。

- [ ] 没有真实商家时，至少两名非开发者在真实 Chatwoot 工作流完成 Baseline/Assist 受控试运行。

- [ ] 只有 L3 真实业务试点结果使用“真实业务落地/实际业务结果”标签；L2 明确写为“受控试运行”。

- [ ] 不将离线 Benchmark 表述为线上业务结果。

- [ ] 未经授权的客户消息、PII 和凭据不进入仓库。

### P0-B: Conversation Context And Human Ownership

#### 记忆需求核查（2026-09-04）

对 `eval/multiturn_eval_cases.jsonl`（30 条 case、24 种场景、33 个后续轮次）的逐轮分析结论：

- 23/33（70%）后续轮次显式依赖上文（order-status-followup、multi-order-confusion、refund-escalation、repeated-clarification、anger-to-resolution、topic-switch、incomplete-info 等场景）；

- 0 条需要跨会话记忆；

- 期望动作分布：reply 35 / private\_note 12 / clarify 9 / handoff 7——本质是工单生命周期内的状态演化，不是通用聊天记忆；

- `agent_traces.entities`（jsonb，NOT NULL）已持久化每条消息抽取的实体与工具结论——记忆的写路径已存在，缺的是读路径。系统不缺记忆的存储，缺的是记忆的组装与消费。

#### Context Manager（分层最小实现，2026-09-04 收敛）

| 层        | 内容                                                            | 数据源                               | 消费方                               |
| -------- | ------------------------------------------------------------- | --------------------------------- | --------------------------------- |
| L1 对话层   | 最近 N 轮原文（含人工回复）、情绪轨迹、澄清绑定                                     | Chatwoot fetch（真值所在）→ 脱敏后拼装       | Triage prompt、风险护栏、Response Agent |
| L2 派生层   | 已抽取实体、已完成工具调用与归属校验结论                                          | 自有 `agent_traces`（已在库，带租户隔离与审计）   | Code Router（纯代码、零 LLM 成本）、工具执行器   |
| L3 会话状态层 | automation\_state、open\_clarification、conversation generation | 新增会话级状态列，平台事件驱动                   | 模式决策（human\_owned 拦截）、提交守卫        |
| L4 跨会话层  | 跨工单引用、客户偏好、历史摘要                                               | 不做（0 证据需求）；未来经 MemoryPort 接外部记忆系统 | 冻结至试点证据触发                         |

实现要求（取代原持久摘要方案）：

- 在 pipeline 入口一次性组装 ConversationContext 对象：L1 从 Chatwoot 拉最近 N 轮、L2 从自有 traces 读回、L3 从状态列读取，分别供给 Router（代码）、Triage（提示词）、护栏（轨迹）、模式决策（状态）；

- 不建持久摘要/压缩管道：数据集会话 2-4 轮，recent-N 原文成本远低于摘要管道复杂度；超预算先截断再考虑压缩，不静默丢弃风险/身份信息；

- 只读工具每轮重查，不做 TTL/freshness 缓存引擎（工具便宜且只读；此条同时防止未来做出错误缓存）；

- 澄清绑定：`open_clarification` 记录问了什么、问的哪个实体、何时问的；客户的裸订单号回复应绑定到挂起澄清继续执行而非判为 no\_supported\_intent；同一会话澄清上限 2 次，超过即 handoff（repeated-clarification 场景的隐性规则，兼防资源耗尽攻击）；

- 情绪轨迹：护栏消费本会话轮次情绪趋势而非单消息情绪，提前升级阈值（anger-to-resolution / refund-denied-escalation 类场景下支撑 High-risk Escalation Recall >= 95%）；

- 意图演化：护栏需要知道本会话已完成的工具调用史（如退款资格检查已做过），同一句“我要退款”在检查过资格后与开场说的处置路径不同；

- 对 Full History、Truncated、Structured Context 使用同一多轮数据集实测成功率、Token、延迟和成本；不使用虚构 91%/93% 等数字；

- 验证方式现成：33 个后续轮次中 23 个上下文依赖轮即天然前后对照测试集，用 `MultiTurnEvalRunner` 量化上下文解析成功率提升，该对比本身是一次完整的 Release Gate 演示（变更 → 考试 → 数据 → 放行）。

#### 记忆安全与治理（新增硬约束）

- 实体携带不得绕过归属校验：归属校验结论必须与实体一起缓存（形如 `ORDER-2001, validated_for_contact_X, at T`），携带的是已验证实体，新实体每轮重新验证。攻击模式：turn 1 植入他人订单号 → turn 3 引用“我的订单”——Security Eval 的 unauthorized\_order\_access 类需补多轮变种；

- 记忆读取 = retrieval event，进 trace，否则失败样本无法归因“是不是上下文带错了”；

- 记忆配置（N 轮、澄清上限、代数策略）进版本快照，变更触发 Release Gate——上下文策略变更与 prompt 变更同级，都能改变输出；

- Failure Bucket 新增叶子原因：`context_loss`（该带的没带）、`stale_entity`（带了过期的）、`entity_mismatch`（带错了），对齐 P1-C taxonomy 要求；

- L1-L3 全部按需重建（L1 从 Chatwoot、L2 从 traces、L3 为状态），不新增存储组件、不新增真相源——这是最小方案成立的根本原因。

#### MemoryPort 与外部记忆系统（插件化边界）

定义 MemoryPort 插件接口（write(masked) / recall(query) / 配置版本），第一个实现为本地 ConversationContext 组装（覆盖 L1-L3）；外部记忆系统（Mem0 自托管 / Zep 等）仅服务 L4 跨会话需求，冻结至试点证据触发。记忆是继模型、平台、业务之外的第四个可插拔件——插件可以翻译一切，但不能持有裁决权和安全锁。

若未来采用外部记忆系统，五条治理约束为硬前提：

1. 记忆提取的 LLM 调用必须走租户 BYOK 并纳入 llm\_call\_logs（否则成为绕过门控的侧门）；
2. 写入侧必须 PII 脱敏（记忆库不得成为 PII 永久缓存）；
3. 记忆注入为 retrieval event，进 trace 可追溯；
4. 记忆配置进版本快照、触发 Release Gate；
5. Security Eval 新增记忆投毒攻击类（早期会话植入假事实影响后续判断），零容忍标准同 PII。

会话状态锁（L3 中的 human\_owned / generation）永不外放至外部系统：安全锁必须留在自有 PostgreSQL、与模式决策同事务边界（CAS），不架在最终一致性上。L1/L2 同样不外放：对话真值在 Chatwoot，外放即制造会陈旧的缓存副本；派生数据已在自有审计表，外放即双写。

#### Conversation Runtime

建议状态：

```text
bot_active
processing
approval_pending
human_owned
waiting_customer
resolved
reopened
```

要求：

- 人工接管后公开回复权限立即失效；

- 新消息为 conversation generation/version 递增，旧执行提交前必须验证仍为当前 generation；

- 明确客户连发、人工回复、重复 webhook、乱序事件和 reopen 的处理规则；

- 明确 Tool 成功但 LLM/Delivery 失败时的对账、重试和人工恢复路径；

- 保留现有消息级状态机，不用新的 conversation 状态代替 Trace 状态。

#### Acceptance Criteria

- [x] “请查询订单 123”后续消息“那另一个呢”能够使用受控历史上下文处理或安全追问。

- [x] 系统追问订单号后，客户的裸订单号回复能绑定挂起澄清继续执行；同一会话澄清超过 2 次自动转人工。

- [x] 实体携带不绕过归属校验：turn 1 植入他人订单号、turn 3 引用的多轮越权查询被阻断并记录。

- [x] 人工接管后任何新客户消息都不会触发 Agent public reply。

- [x] 同一 conversation 的旧 generation 无法在新消息后提交公开回复。

- [x] 重复/乱序 webhook 不产生重复回复或状态回退。

- [x] reopen 行为有明确策略和审计记录。

- [ ] 多轮 Eval 报告包含 context loss、Token、延迟和成本指标。（2026-09-04：context loss 已由 `reports/multiturn_eval_report.md` 量化（baseline 5 -> P0-B 0 缺单轮）；Token/延迟/成本在 Router 级测量中为零 LLM 调用，需待真实 LLM Replay 覆盖多轮数据集后补齐。）

### P0-C: Real Read-only Commerce Adapter

#### Requirements

- 首选 Shopify Dev Store 或一个可控真实 OMS Sandbox。

- 实现订单与物流只读 Interface；不在首个试点开放退款执行。

- Adapter 校验 tenant/customer/order ownership，并返回版本化、可验证的结果 Schema。

- 支持真实网络 timeout、429、5xx、malformed response 和 credential/permission error。

- 工具失败时禁止模型基于猜测生成确定性订单事实。

#### Acceptance Criteria

- [ ] 至少一个真实 Sandbox Adapter 与一个 In-memory/Fake Adapter 通过同一 Interface 测试。

- [ ] 所有外部调用均有 deadline、Abort、重试资格和幂等策略。

- [ ] 429/5xx/timeout/malformed/permission denied 均有稳定错误码和安全 Handoff 行为。

- [ ] 订单归属校验失败不会向模型或客户暴露其他订单信息。

- [ ] 文档明确系统没有订单修改、取消和退款执行权限。

### P1-A: Tool Runtime Hardening

现有 Manifest/Schema/Permission/Timeout/Idempotency 基础上增加：

- 真正的 bounded retry + exponential backoff/jitter；

- 仅对可重试且幂等调用自动重试；

- external result schema validation；

- stale result 拒绝或重新获取；

- per-tool rate limit；

- circuit breaker/health state；

- partial failure 与 fallback reason；

- 每 ticket 的 tool call budget；

- 故障注入覆盖 timeout、429、5xx、malformed、duplicate 和 unavailable。

#### Acceptance Criteria

- [x] Manifest 中 `max_retries` 与真实执行行为一致。

- [x] 不可重试写动作永不自动重复执行。

- [x] Circuit open 时直接安全降级并记录原因。（2026-09-04：ToolRuntime 熔断器 per tenant+tool，连续健康类失败 5 次打开/30s 冷却/half-open 试探恢复；circuit_open 快速失败零外部调用，fallback_reason 记录 `circuit_open:<最后失败码>`；护栏 tool gate 将基础设施类失败统一 P1 handoff，端到端降级路径由 agent-runtime 测试背书。）

- [x] Tool 失败后模型不能生成未经证据支持的业务事实。

- [x] 每个错误类型进入稳定 Failure Taxonomy。

### P1-B: Runtime Checkpoint And Reconciliation

- 为外部 Tool、LLM 和 Delivery 等不可原子步骤定义 checkpoint；

- 进程崩溃后能够安全恢复，或进入可人工对账的 uncertain 状态；

- 已知成功的副作用不得因恢复而重复；

- 新消息、人工接管或版本变化可使旧 checkpoint 失效；

- 提供 reconciliation command/view，处理 claimed-but-unfinished execution。

### P1-C: Observability And Runtime Failure Taxonomy

#### 已有能力保留

- 不可变版本快照；

- Trace、工具、证据、Token、成本、延迟、决策和 Failure Bucket；

- security/grounding/retrieval/tool/risk/latency/cost/regression/quality/infrastructure 桶。

#### 增量能力

- 为 Ingress、Context、Retrieval、Tool、LLM、Guardrail、Delivery 建立 span/timeline；

- 从 Trace 页面展示 critical path 和各阶段耗时；

- 增加 runtime 叶子原因：empty\_response、parse\_error、provider\_timeout、tool\_timeout、stale\_result、delivery\_uncertain、event\_superseded、human\_takeover；

- 区分根因与后续降级动作，避免把 handoff 自身误分类为故障；

- 将真实运行 failure materialize 到与 Eval 可对齐的 Taxonomy。

### P1-D: Progressive Rollout

- 保留 Release Gate 的 Shadow/Assist/Auto 最高权限判定；

- 增加租户内稳定流量分组：Shadow -> Assist Canary -> Assist Expanded -> Narrow Auto；

- 同一 conversation 固定在同一 rollout cohort；

- promotion criteria 至少覆盖质量、安全、人工采用、延迟和成本；

- zero-tolerance 安全失败立即停止 Auto，不等待窗口结束；

- rollback 保留版本快照和原因审计。

没有真实流量前，不为展示而实现复杂百分比控制；先完成 Shadow/Assist 试点。

### P2-A: Platform Adapter And Embedding Model

目标架构：

```text
Mature Support Platform
        -> Platform Adapter
        -> AgentOps Control Plane
        -> Decision/Approval/Eval/Release Gate
        -> Platform Adapter
        -> Draft/Note/Reply/Assign/Status
```

定义平台无关 Interface：

```ts
interface ConversationPlatformPort {
  loadContext(conversationId: string): Promise<ConversationContext>;
  apply(action: ConversationAction): Promise<ActionReceipt>;
}
```

`ConversationAction` 至少覆盖：

- `public_reply`；

- `private_note`/draft；

- `assign`；

- `set_status`；

- `handoff`；

- `pause_automation`。

要求：

- 核心 Runtime 不引用 Chatwoot 类型；

- Chatwoot 作为第一个真实 Adapter；

- 第二个平台 Adapter 或 Custom Webhook Adapter 用于证明 Seam 可迁移；

- 平台能力不足时通过 capability negotiation 降级；

- 仅支持事后 webhook 的平台最多运行 Shadow，不能宣称具备发送前阻断能力。

#### 平台能力与模式上限映射（2026-09-04 修订）

Adapter 必须声明式上报 capability 表（canMessage / canPrivateNote / canAssign / canFetch），模式决策器读表推导该租户该平台的模式上限——上限由平台能力推导，不由人为决定，也不由野心决定：

| 平台能力                          | Shadow                                 | Assist                       | Auto        |
| ----------------------------- | -------------------------------------- | ---------------------------- | ----------- |
| 仅 webhook 入站                  | 降级（建议只能进自有 Dashboard，无平台内呈现，采纳率失去物理基础） | 不支持                          | 不支持         |
| webhook + 写消息 API             | 支持                                     | 降级（草稿存自有 Dashboard，批准后由系统代发） | 支持（转人工为软转接） |
| webhook + 完整写回（消息含私有备注/分配/状态） | 完整                                     | 完整                           | 完整          |

注：webhook 解决“听”，发送权/审批回传/分配需要“说”（写回 API）；且 connector 层必须处理防环（自己发出的消息会再触发平台事件）与各平台不同的签名/去重语义——Adapter 是“翻译世界观”，不只是翻译参数。

#### Port 而非独立 Gateway 进程（2026-09-04 决策）

不建独立 gateway 服务。参照系核查：OpenClaw / Hermes 的 gateway 进程服务于多客户端常驻连接（iOS/Android/CLI/WebChat 节点经 WebSocket 接入），本系统连接模型为纯 HTTP（webhook 入、REST 出），无此需求；且两者的 platform adapter 同样是进程内库（`packages/channels/*`）而非独立服务。它们的可借鉴点是包结构（每平台一个包、用平台原生 SDK）、canonical 消息归一化、能力声明降级（如不支持消息编辑的平台自动降为整条发送）。

独立 gateway 的触发条件（出现任一再建）：

1. 第二个平台真实接入且适配逻辑开始互相干扰；
2. webhook 流量大到 ingress 需要独立扩缩；
3. 平台凭证需要进程级隔离。

在触发之前，平台插件的形态就是“代码库里的一个包 + 一份必须通过的安全基线（签名/去重/防环/幂等，即现有 Chatwoot 集成契约已验证的部分）”。

#### 契约冻结先行（立即执行，不等第二平台）

接第二平台之前先做两件事（约 1-2 天）：

1. 冻结 canonical 事件契约，Chatwoot 翻译全部关进 Adapter 内部——停止语义渗透（conversation/message 语义已渗入数据表与 eval 数据集，这是“被平台锁死”焦虑的真实来源，但接触面有界且已测绘为 6 个点）；
2. 定义 `ConversationPlatformPort` + `PlatformCapabilities` 声明表，chatwoot 包实现之（仍住 apps/api，不新建进程），模式决策器读表自动推导模式上限。

抽象需要第二个数据点（Linux VFS / JVM 先例：先有一个实现，再被第二个实例倒逼）；冻结契约不需要等待。判断标准：不能被安全修改的系统才是锁死；能说清“脱模成本是六个接触点 + 一份契约”的系统是成型。

#### 双处理器模型与域缝合（叙事澄清，2026-09-04）

- Chatwoot 在链路中从不做判断——它是哑管道 + 人工工作台。全部 AI 认知（查事实/找依据/写草稿）与全部裁决权（谁处理/能否上线/能否发送）在本系统；平台负责运输与人类工作台，本系统对客户永不露面。

- 审批也不在 Chatwoot 内做：人类经本系统 Dashboard 批准后，系统再借平台的嘴发出。

- 分工一句话：低风险场景系统做 90%（查证+草稿）客服做 10%（点批准）；高风险场景系统做 30%（备料+处置建议）客服做 70%（沟通与解决）。

- 工单流走 Chatwoot，事实流走 Shopify，两者互不知晓；本系统是唯一缝合层，三条纽带：订单号抽取（文本）+ email 身份匹配 + 归属校验（对不上即拒绝并记录 unauthorized\_access\_attempt）。

### P2-B: SDK/Productization

适合抽为 SDK 的能力：

- 风险和模式决策；

- Tool permission/grounding 检查；

- PII 处理；

- Trace 数据结构；

- Eval runners；

- 平台事件到 canonical event 的转换。

必须留在 Control Plane 的能力：

- 审批和人工动作；

- 持久审计、幂等和并发；

- 租户配置与密钥；

- Eval 数据集和 Release Gate；

- Shadow/Assist/Auto 发布状态；

- 数据库、Redis 和异步 worker。

产品化前需要：

- 从 private workspace package 提取公共 Interface；

- Semantic Versioning 与兼容性策略；

- 稳定错误码和迁移指南；

- 独立示例应用与 Adapter 开发文档；

- 至少两个 Adapter 证明平台无关性。

## Suggested Implementation Order

1. 建立公开数据集预验证集，同时招募真实设计伙伴。
2. 冻结 canonical 事件契约 + 定义 ConversationPlatformPort/PlatformCapabilities（2026-09-04 新增，约 1-2 天，止血语义渗透，使 Adapter 插槽成为代码事实）。
3. 在真实 Chatwoot 完成 L2 Baseline/Shadow/Assist 受控运营试点。
4. 完成业务发现、真实设计伙伴 Baseline 和授权边界。
5. Conversation Context + Human Ownership（按 2026-09-04 分层最小实现：L1/L2/L3 本地组装，不引外部记忆系统；30 条 multiturn fixture 接入报告链形成前后对照）。
6. 真实只读 Shopify/OMS Adapter。
7. 执行 L3 Shadow/Assist 真实业务试点并输出 Pilot Report。
8. Tool Runtime 真实重试、熔断和 freshness。
9. Runtime checkpoint/reconciliation。
10. Stage-level Trace 和 Runtime Failure Taxonomy。
11. Narrow Auto + progressive rollout。
12. 平台无关 Interface、第二 Adapter、SDK 产品化。

该顺序有意把业务证据放在更多底层工程之前。没有试点时继续堆状态机、Canary 或 Chaos 功能，可能提高代码复杂度，却不会提高秋招故事的业务可信度。

## Expansion And Edge Cases

### Future Evolution

- 将订单参考域替换为 SaaS billing、账户权限或其他高风险工单域；

- 允许成熟平台通过 Adapter 接入，而不是替换其客服工作台；

- 将 Control Plane 演进为多租户 Agent governance 产品，但不在当前阶段实现注册、计费或企业级 RBAC。

### Related Scenarios

- 客服在平台内回复、Agent 仅观察时的 Shadow-only 模式；

- 平台不支持 private note/assignment 时的 capability degradation；

- 多渠道同一客户/订单的身份关联；

- 退款审批与真实资金执行应作为未来独立高风险 Action Runtime，不与回复审批混为一谈。

### Failure And Safety Edge Cases

- 客户连续消息、事件重复/乱序、人工与 Bot 竞态；

- LLM 429、超时、空响应和无效 JSON；

- Retrieval 空结果、证据冲突或政策版本切换；

- Tool timeout、429、5xx、malformed、stale 和 partial failure；

- Chatwoot/平台发送结果不确定；

- Worker 崩溃、lease reclaim 和 dead letter；

- Release 期间配置变化、cohort 漂移和紧急 rollback；

- PII retention、日志脱敏和最小化存储。

## Definition Of Done

### 本规划任务完成标准

- [x] 记录当前已实现能力，避免重复建设。

- [x] 记录项目定位、客户画像假设和详细业务痛点。

- [x] 记录业务试点、数据采集和指标口径。

- [x] 确认个人职责为独立开发，并区分个人贡献与业务结果证据。

- [x] 记录 L0-L3 证据层级、公开数据集 fallback 和最低受控运营试点标准。

- [x] 记录 Conversation Runtime、Context、Tool、Observability、Eval、Rollout、Adapter 和 SDK 路线。

- [x] 记录简历主张边界及禁止夸大事项。

- [x] 记录 2026-09-04 架构讨论修订：记忆分层最小实现与 MemoryPort、PlatformPort 而非 gateway、能力-模式映射、B 端五幕叙事、双处理器模型、契约冻结先行。

- [ ] 用户确认优先级与首个设计伙伴/商业 Adapter 方向。

- [ ] 将 P0/P1/P2 拆成独立 Trellis 子任务后再进入实现。

### 最终产品化完成标准（长期）

- 具备真实设计伙伴和经授权的业务试点证据；

- 在真实设计伙伴接入前，已完成可复现数据集评测和至少一次真实人员参与的 L2 受控运营试点；

- 具备可复现 Baseline/Shadow/Assist 对照结果；

- 具备多轮 Context、人工接管锁和 conversation lifecycle；

- 具备至少一个真实只读商业 Adapter；

- 具备真实外部失败下的 Tool Runtime 可靠性；

- 具备阶段级 Trace、可操作 Failure Taxonomy 和渐进发布；

- 具备平台无关 Interface 和第二 Adapter；

- 所有招聘/作品集主张均能回指仓库证据或 Pilot Report。

## Out Of Scope For This Planning Task

- 本轮不实现上述功能；

- 本轮不创建真实退款执行权限；

- 本轮不伪造客户、流量、采用率、效率提升或 CSAT；

- 本轮不承诺淘宝/天猫/千牛生态兼容；

- 本轮不把项目包装成已上线的生产 SaaS；

- 本轮不直接发布 npm SDK 或平台 Marketplace 插件。

## Open Questions

1. 首个设计伙伴能否提供经授权、脱敏的真实工单流程或历史样本？
2. 首个真实只读 Adapter 选择 Shopify Dev Store、自研 OMS Sandbox，还是其他可控系统？（2026-09-04 讨论倾向 Shopify Dev Store：read\_orders 权限分离可真实验证“无订单写权限”边界、品牌与 API 语义对招聘方易理解、后续真实商家授权可沿用同一 Adapter；待实际开通后确认。）
3. 面向秋招的第一目标岗位最终优先 AI 应用开发还是 AI 解决方案顾问？
4. L2 受控试点可以邀请哪两名非开发者参与，如何安排同批 case 的 Baseline/Assist 对照？
5. Shadow/Assist 真实业务试点的样本量、时间窗口和人工标注方式如何定义？
6. 哪些试点结果可以公开，哪些只能以脱敏汇总形式使用？
7. 秋招前优先执行 A 真实独立站设计伙伴、B 真实微型业务试点，还是 C 数据集受控运营保底？
8. L1/L2 模拟店面是否按推荐采用 Shopify Dev Store，还是选择完全自托管的 Medusa/WooCommerce？（2026-09-04 讨论维持推荐 Shopify Dev Store；Medusa/WooCommerce 作为备选不排除，待 Dev Store 试用后定。）

## Decision (ADR-lite)

**Context**：项目已有大量安全、评测和运行控制实现，但业务叙事容易被误解为真实商家订单自动化；同时外部建议重复提出已经完成的状态机、Trace 和 Failure Taxonomy。

**Decision**：将真实业务落地证据设为 P0 硬门槛；公开数据集负责 L0 预验证，真实 Chatwoot 与人工操作负责最低 L2 运营试点，只有授权设计伙伴试点可形成 L3 实际业务结果。同时只增量补齐 Conversation Context/Human Ownership、真实只读 Adapter 和实际 Tool Runtime；保留 Chatwoot 作为参考 Adapter，将长期产品形态定义为外部 Control Plane，而不是侵入成熟客服系统的大 SDK。

**Consequences**：

- 短期少做一些展示性底层功能，但能够更早验证客户与业务价值；

- 技术路线必须围绕真实试点失败模式，而不是为了术语完整度堆功能；

- 招聘材料可清晰区分已实现、阶段结果和未来规划；

- 未来迁移到其他客服平台时，需要先抽离现有 Chatwoot 类型耦合。

### ADR 修订（2026-09-04 架构与记忆讨论）

**Context**：围绕系统本质、平台耦合、记忆需求与 B 端叙事进行了系统性讨论，需要将收敛结论固化为决策，防止后续实现偏离。

**Decision**：

1. **记忆**：采用 L1/L2/L3 分层本地 ConversationContext（L1 从 Chatwoot 拉最近 N 轮、L2 从自有 traces 读回派生事实、L3 为自有 PostgreSQL 中的会话状态锁），不建持久摘要管道、不做工具结果缓存、不引入外部记忆系统；外部记忆系统（Mem0 自托管等）仅服务跨会话 L4，冻结至试点证据触发，采用时受五条治理硬约束。安全锁（human\_owned/generation）永不外放。
2. **平台**：要 Port 不要独立 gateway 进程；立即冻结 canonical 契约并定义 ConversationPlatformPort + PlatformCapabilities（chatwoot 包实现之，仍住 apps/api）；第二个真实平台接入时再倒逼抽象成型。模式上限由 capability 声明表自动推导（仅 webhook 平台最多降级 Shadow）。
3. **定位**：系统是门控内核（三套门控裁决三个时间维度）而非 Agent harness；架构对称性为脑/耳嘴/手脚三个可插拔 Adapter 层 + 不可让渡的裁决权；Chatwoot 是第一个平台 Adapter 而非系统边界。
4. **叙事**：B 端顺序为安全先行、提效殿后；提效不预填数字，以测量体系与试点数据呈现；必要性用条件式表述。

**Consequences**：

- P0-B 实现范围显著收窄（无摘要管道、无 TTL 引擎、无新存储），但安全与治理约束更密（实体携带校验绑定、澄清上限、记忆配置进版本快照、新增失败归因叶子）；

- 平台解耦有了明确的第一步（契约冻结，1-2 天）和明确的等待条件（第二个真实平台），消除“被锁死”焦虑的同时避免单数据点过度抽象；

- 记忆的读路径补齐后，23 个上下文依赖轮次可量化对比，形成一次完整的 Release Gate 演示素材；

- 面试叙事升级为“除裁决权外一切皆可替换”，每句话可回指仓库证据（6 个接触点、entities jsonb、40 条安全 case、7-14 降级实录）。

## Technical References

- `README.md`

- `docs/architecture.md`

- `docs/runtime_modes.md`

- `docs/agent_pipeline.md`

- `docs/tool_contract.md`

- `docs/trace_schema.md`

- `docs/eval_framework.md`

- `docs/failure_buckets.md`

- `docs/release_gate.md`

- `docs/async_monitor_worker.md`

- `docs/chatwoot_connector.md`

- `docs/e2e-test-report-2026-06-27.md`

- `research/recruiting-oriented-pilot-design.md`

- `research/simulated-storefront-options.md`

- `reports/eval_report.md`

- `reports/security_eval_report.md`

- `reports/failure_analysis.md`

- `reports/benchmark_report.md`
