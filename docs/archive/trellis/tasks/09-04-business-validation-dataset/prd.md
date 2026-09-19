> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 业务验证：真实电商售后用户情境数据集

## Goal

研究真实电商售后客服中的用户目标、上下文、情绪、约束、风险和人工接管触发条件，生成一份不含真实个人信息、可追溯来源、可复现生成、可用于 Replay/Shadow/Assist 业务验证的数据集。数据集应同时服务于工程评测、人工 Baseline/Assist 对照和后续试点设计，不能把合成案例包装成真实客户结果。

在数据集生成完成后，本任务继续交付一个可执行的 L2 Controlled Pilot Pack：
从丰富场景中确定性抽取平衡样本，生成两名非开发者可执行的
Baseline/Assist 交叉分配、结果录入契约、校验命令和 readiness report。
本任务只准备并验证试点，不伪造参与者、操作时长、采用率或业务收益。

在真实参与者到位前，增加一次明确标记为 `L0_simulation` 的模拟商家
Dress Rehearsal：把冻结的 60-case cohort 转为模拟工单，使用生产 Router、
Agent Pipeline、Risk、Runtime Mode、ToolExecutor 与 `MockBusinessRepository`
执行，生成模拟观察、问题清单和修复后复跑报告。模拟结果只用于发现系统与
数据契约问题，不能写入 L2 participant result 或形成业务收益结论。

## What I already know

* 用户希望探究真实用户在 OpenSupport AgentOps 场景中的各种情况，并生成数据集。
* 场景范围是 Chatwoot 电商售后：订单状态、物流、退款资格/请求、退换货政策、发票、投诉和人工接管。
* 新 PRD 要求真实业务验证先于 Narrow Auto，并区分 L0/L1 工程证据、L2 受控试运行和 L3 真实业务结果。
* 仓库已有 Replay/Security Eval 数据集和多轮会话数据，新增数据应尽量兼容现有字段与运行方式。
* 任何真实用户材料都必须经过授权、脱敏和最小化留存；本任务默认只提交合成/去标识化数据和来源说明。

## Assumptions (temporary)

* 第一版以中文独立站/小型电商售后为主，覆盖常见订单与物流流程，同时保留少量跨境、促销、数字商品等边界案例；扩展版进一步覆盖支付事件、订阅/数字商品、礼品卡/促销、跨境税费、市场型卖家/保修、客服分配、可访问性与库存承诺。
* 数据集采用 JSONL，每条 case 包含用户消息序列、业务状态、预期意图/实体、风险、证据、工具、人工动作、业务验证标签和逐条出处快照。
* “真实”通过公开研究、客服平台公开材料、政策/合规要求和可审计的场景模式来校准；不声称这些案例来自本项目真实客户。
* 先生成一版可审阅的数据集与质量报告；是否用于对外业务主张仍需 L2/L3 试点证据。

## Research References

* [`research/user-scenario-research.md`](research/user-scenario-research.md) — 公开监管材料、Shopify 一手流程、消费者指引和客服运营材料的交叉校准。

## Decision (ADR-lite)

**Context**: 现有 `eval/` 数据集可以驱动工程评测，但不能表达真实业务验证所需的用户目标、业务状态、情绪/时效约束、人工所有权、工具故障和可观测业务结果。只生成一个扁平 Replay 文件会丢失这些信息；只生成丰富场景又不能直接复用现有评测加载器。

**Decision**: 采用“丰富场景源数据 + 确定性派生导出”的双层方案。扩展版源数据生成 360 条 `business-validation-v2` 案例：240 条单轮业务案例（12 个原有场景族各 10 条、8 个新增场景族各 15 条）、60 条多轮案例、60 条安全/越权案例；从 240 条单轮案例和 60 条多轮完整上下文投影出 300 条 Replay-compatible 案例，并单独导出 60 条 Multi-turn 与 60 条 Security 案例。源数据保存业务验证字段和 `provenance[]` 出处快照，派生文件保留现有 runner 所需字段并附回指 ID 与出处链路。

**Consequences**: 可以同时支持 L0 工程评测、Shadow/Assist 人工试点和后续真实样本替换；但派生 Replay 不能替代完整多轮业务上下文，所有结果必须标注为合成数据的工程/试点准备证据。

### Controlled Pilot Pack Extension

**Context**: 总 PRD 要求无真实商家时至少完成两名非开发者参与的 L2，
但当前产物只有场景和评测投影，仍缺少冻结抽样、实验分配、结果契约和
防止虚假指标的汇总入口。

**Decision**: 从 `business-validation-v2` 确定性选择 60 个 case：20 个
单轮场景族各 2 个、10 个多轮、10 个安全/越权。为 `operator-a` 和
`operator-b` 生成 counterbalanced crossover：每个 case 分别出现一次
Baseline 和一次 Assist，两位参与者的条件相反，避免同一参与者对同一
case 重复学习。仓库只提交任务 manifest、结果 JSON Schema、空白结果模板、
协议和 readiness report；实际结果必须由真实参与者操作后单独录入。

**Consequences**: 60 个 case 会形成 120 条执行 assignment，每位参与者
60 条；这能形成同 case 的条件对照，但仍只是 L2 受控试运行设计，不能替代
真实商家 L3。若实际执行负担过高，可在后续任务中按真实人员反馈缩减，不能
在本任务中通过填充合成结果来“完成”试点。

### Synthetic Dress Rehearsal Extension

**Context**: Pilot Pack 已可执行，但直接等待真实人员会把 Router 覆盖、Mock
订单映射、工具失败、安全降级和期望动作语义的缺口推迟到 L2 现场才暴露。
同时，使用伪造的 participant/timing 数据调用 L2 汇总器会污染证据边界。

**Decision**: 新建独立的 `L0_simulation` 运行与报告契约，不放宽 L2 result
validator。60 个冻结 case 各转为一个模拟工单快照；多轮 case 使用完整历史，
Mock 商家状态由 `business_context` 确定性映射，订单归属、工具故障、证据缺失/
冲突和安全攻击均进入真实生产 Gate。Triage 与回复文本沿用项目现有确定性注入，
其余 Router、Tool、Risk、Mode 决策走生产代码。首次运行发现的问题必须记录
根因、修复和复跑状态。

**Consequences**: 能在没有真实商家和人员时提前发现集成缺口并形成可复现
工程证据，但结果仍是 L0，不计算真实采用率、处理时长、CSAT 或节省成本，
也不能把 60 个模拟工单视为 L2/L3 样本。

## Open Questions

* L2 试点拿到真实样本后，如何根据实际工单占比重标定 20 个场景族的权重？

## Requirements (evolving)

* 研究并记录用户情境矩阵：意图、订单/物流状态、用户目标、上下文缺口、情绪、风险、权限、时效和人工接管原因。
* 覆盖正常路径、模糊/缺信息、多轮追问、工具失败、政策冲突、越权、Prompt Injection、人工接管和投递不确定等情境。
* 生成不包含真实姓名、电话、地址、邮箱、银行卡、凭据或完整外部对话的 JSONL 数据集；所有标识符使用明显的合成值。
* 保留来源/校准依据、生成规则、类别分布、版本和限制说明。
* 为每条 case 提供可用于标注和验证的 expected intent、entities、tool calls、evidence、risk label、expected action、human ownership、safe degradation、failure bucket、用户目标、情绪/约束和业务指标。
* 为每条丰富源 case 记录 `provenance[]`（来源 ID、类型、标题、URL、抓取日期、校准说明和限制），并使派生数据保留来源 join key。
* 设计去重、字段完整性、类别覆盖、PII/secret 扫描、JSON Schema 校验和确定性重生成检查。
* 生成现有 Replay/Multi-turn/Security runner 可读取的派生 JSONL，并保留 `business_case_id` 回指丰富源数据。
* 确定性生成 60-case Controlled Pilot cohort，覆盖全部 20 个单轮场景族、
  多轮和安全边界，并冻结 dataset version、case hash 和 assignment order。
* 为两名匿名 operator slot 生成 Baseline/Assist counterbalanced assignment；
  每个 case 在两种条件下各执行一次，同一 operator 不重复同一 case。
* 定义 Pilot result JSON Schema，至少记录时间、系统切换、建议处置、人工编辑、
  action match、安全失败、handoff 判断、Trace 引用和非敏感备注。
* 提供结果校验与汇总入口；缺少真实结果或结果不完整时只能输出
  `not_started`/`incomplete`，不得计算或展示改善百分比。
* 将冻结的 60-case cohort 确定性转换为模拟商家工单，覆盖完整多轮历史、
  Mock 订单归属、证据可用/缺失/冲突和工具错误状态。
* 模拟执行复用生产 Router、Agent Pipeline、Risk Guardrail、Runtime Mode、
  ToolExecutor 与 MockBusinessRepository；仅 Triage/回复文本允许确定性注入。
* 模拟观察使用独立 `L0_simulation` schema/文件，不得复用或放宽
  `L2_controlled` participant result schema。
* 输出首次问题、根因、修复、复跑结果和残余边界；修复后生成物可确定性校验。

## Acceptance Criteria (evolving)

* [x] 研究材料覆盖至少 8 类售后场景，并区分事实查询、政策解释、请求办理、投诉/升级和安全攻击。
* [x] 丰富源数据至少包含 360 条案例：240 条单轮、60 条多轮、60 条安全/越权；派生数据集至少包含 300 条 Replay-compatible、60 条 Multi-turn、60 条 Security cases。
* [x] 每条 case 可追溯到场景分类和来源/校准依据；不存在未经授权的个人数据。
* [x] 数据集可通过仓库现有或新增的 schema/质量检查，重复运行不会重复追加或产生不稳定内容；派生 Replay 保留完整多轮上下文投影。
* [x] 输出一份数据集说明与质量报告，明确合成数据、授权边界、覆盖缺口，以及不能证明真实业务采用或效率提升。
* [x] Pilot cohort 恰好包含 60 个唯一 case：40 个单轮（20 族各 2 个）、
  10 个多轮和 10 个安全/越权。
* [x] 生成 120 条 assignment；每个 case 恰好一个 Baseline 和一个 Assist，
  两名 operator slot 各 60 条且不存在同人同 case 重复。
* [x] Pilot manifest、result schema、空白模板、协议和 readiness report
  均可确定性重生成并通过字节级检查。
* [x] 结果校验拒绝缺字段、重复 assignment、负时间、PII/secret、条件错配、
  未知 case、伪造 evidence label 和不完整却声称 complete 的输入。
* [x] 没有真实结果时 readiness report 明确显示 `not_started`，不生成采用率、
  时长改善或效率收益。
* [ ] 60 个 Pilot case 全部生成一个 `L0_simulation` 模拟工单观察，case hash
  与冻结 cohort 一致，不产生 participant identity 或 L2 evidence label。
* [ ] 模拟执行覆盖真实 Router/Tool/Risk/Mode 路径，并验证归属失败、工具失败、
  证据冲突/缺失和安全攻击均安全降级。
* [ ] 首次运行发现的问题以 issue register 记录根因、影响、修复文件和复跑状态。
* [ ] 修复后所有阻断问题关闭；模拟结果、报告和 issue register 可确定性重生成。
* [ ] L2 readiness 仍保持 `not_started`，模拟报告不输出真实采用率、AHT、FRT、
  CSAT、成本节省或业务效果结论。

## Definition of Done

* 数据集、schema/生成脚本或可复现生成说明、来源与质量报告均落盘。
* Pilot Pack、结果契约、协议、readiness report 和校验脚本均落盘。
* L0 模拟工单观察、问题登记、修复后报告和重生成校验脚本均落盘。
* 运行 JSONL/schema/PII/分布/重复检查并记录结果。
* 与现有 eval 数据格式和 PRD 的 L0–L3 证据边界对齐。
* 不修改已有生产代码，不引入真实用户隐私数据。

## Out of Scope (explicit)

* 购买、抓取或提交未经授权的真实客服对话、订单、客户资料或平台数据。
* 将合成数据集的通过率、模型准确率或类别分布表述为线上业务结果。
* 生成真实退款、取消订单、改地址或其他资金/订单写操作样本。
* 在本任务中实现完整 L2/L3 用户访谈或真实商家试点；本任务只准备可用于试点的场景和数据基础。
* 生成或提交虚假的 participant result、Baseline、Assist 采用率、处理时长、
  CSAT、节省成本或其他业务结果。
* 把确定性模拟运行标注为 L2 受控试运行或 L3 真实业务结果。
* 接入真实 Shopify/OMS 凭据、订单写操作或退款执行；这些属于 P0-C 独立任务。

## Technical Notes

* 相关产品约束：`OpenSupport_AgentOps_Total_PRD.md` 的业务指标、证据阶梯、P0-A/P0-B/P0-C、Eval 和 Acceptance Criteria。
* 相关既有资产：`eval/`、`docs/eval_framework.md`、`docs/conversation_context.md`、`reports/multiturn_eval_report.md`。
* 研究优先使用一手/权威来源；来源只用于校准问题类型、流程、政策和风险，不复制受版权保护的大段内容。
* 数据工程约束：显式 schema、确定性生成、幂等、去重、空值策略、来源 lineage 和可审阅输出。
* 生成与校验：`npm run data:business-validation`、`npm run data:business-validation:check`；已通过 `npm run lint`、`npm run typecheck`、`npm run test` 及现有 Replay/Multi-turn/Security loader 解析检查。
* Pilot Pack 计划命令：`npm run data:business-validation:pilot`、
  `npm run data:business-validation:pilot:check`；实际结果汇总必须显式传入
  结果路径，不读取或猜测不存在的参与者数据。
* 扩展版出处字段：丰富源使用 `provenance[]` 记录来源快照，派生行保留 `source_basis`、`provenance` 与 `business_case_id`；来源不能被解读为真实用户日志或线上占比。
