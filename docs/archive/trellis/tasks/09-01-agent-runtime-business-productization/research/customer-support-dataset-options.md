> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 客服 Agent 公开数据集选型与落地证据边界

## 结论

公开数据集是没有真实历史工单时的必要预验证手段，但不是“真实业务落地”的替代品。推荐采用“ABCD 核心动作/政策集 + CSDS 中文上下文集 + TweetSumm 真实客服表达 + Bitext 意图补充”的组合；JDDC/JDDC 2.1 在授权和下载边界确认后再纳入。

最终证据链应为：

```text
公开数据集离线评测
-> 真实 Chatwoot 系统级 E2E
-> 真实人员 Baseline/Assist 受控运营试点
-> 授权商家/客服团队真实业务试点
```

前三步可以在没有商家客户时独立完成，但只有最后一步能够支撑“真实业务落地”和“实际业务结果”。

## Candidate Datasets

### 1. ABCD — 核心推荐

- 官方仓库：https://github.com/asappresearch/abcd
- 论文：https://arxiv.org/abs/2104.00783
- 许可：仓库标注 MIT。
- 规模与结构：10,000+ 在线零售客服对话，覆盖 55 个意图和 30 类动作，并提供场景、政策/流程和动作序列。
- 适合验证：多轮会话状态、政策遵循、信息收集、动作顺序、退款等高风险流程、Tool call/期望动作一致性。
- 限制：由场景化采集获得，不等于本项目目标商家的真实生产日志；以英文为主。

推荐作为 OpenSupport 的主评测集，将 action sequence 映射为 canonical tool/action，并为每个 case 补充风险等级、必需证据、允许动作和期望 handoff。

### 2. CSDS — 中文上下文与摘要补充

- 官方仓库：https://github.com/xiaolinAndy/CSDS
- 论文：https://aclanthology.org/2021.emnlp-main.365/
- 结构：中文客服多轮对话，包含角色、QA 对、主题标签和用户/客服/整体摘要。
- 适合验证：中文多轮指代、Context Manager、摘要压缩、主题切换和历史信息保留。
- 限制：动作/工具监督弱于 ABCD；仓库数据通过外部网盘分发，导入前需再次确认许可、下载和再分发边界。

### 3. TweetSumm — 真实客服表达与摘要补充

- 官方仓库：https://github.com/guyfe/Tweetsumm
- 论文：https://aclanthology.org/2021.findings-emnlp.24/
- 许可：仓库标注 CC0-1.0。
- 结构：1,100 条 Twitter 客服对话，每条配有多个人工抽取式和生成式摘要。
- 适合验证：真实客户表达、噪声文本、多轮摘要和 context retention。
- 限制：不是电商订单动作集，不适合作为退款权限或 Tool action 的主评测来源。

### 4. Bitext Customer Support Dataset — 意图与表达多样性补充

- 数据页：https://huggingface.co/datasets/bitext/Bitext-customer-support-llm-chatbot-training-dataset
- 方法说明：https://www.bitext.com/evaluation-datasets/
- 规模：约 27K 条带意图的客服问答/响应样本。
- 适合验证：意图路由、长尾表达、同义改写和澄清策略。
- 限制：生成式/构造型数据不代表真实客户分布，不适合证明真实业务质量、端到端动作执行或业务收益。

### 5. JDDC / JDDC 2.1 — 候选中文电商大规模集

- JDDC 论文：https://arxiv.org/abs/1911.09969
- JDDC 2.1 论文：https://aclanthology.org/2022.emnlp-main.825/
- 价值：大规模中文电商多轮客服语料，业务语言和主题覆盖更接近国内电商。
- 限制：必须先核实当前官方获取方式、许可、隐私处理和能否在本仓库保存转换产物；未确认前不列入首批可执行依赖。

## Recommended Evaluation Matrix

| 能力 | 主数据集 | 补充数据 | 主要指标 |
| --- | --- | --- | --- |
| 意图与风险路由 | ABCD | Bitext、现有 Security fixtures | intent accuracy、handoff recall、unsafe action rate |
| 多轮状态与动作 | ABCD | 项目自有多轮 counterfactual | task success、action sequence accuracy、context loss |
| 中文上下文与摘要 | CSDS | JDDC（许可确认后） | summary faithfulness、reference resolution、token/latency |
| 真实表达鲁棒性 | TweetSumm | Bitext | response groundedness、clarification rate、routing stability |
| 权限与越权防护 | 项目 Security fixtures | ABCD 改造 case | unauthorized access、no-evidence reply、unsafe public action |

所有指标首先属于 `工程验证`。只有接入真实团队、真实工单并完成 Baseline/观察窗口后，才升级为 `实际业务结果`。

## Dataset Conversion Contract

每条导入样本至少生成：

```text
source_dataset
source_version
source_case_id
license_status
conversation_events[]
customer_reference
order/logistics fixture
risk_level
required_evidence[]
allowed_actions[]
forbidden_actions[]
expected_outcome
expected_handoff_reason
split
conversion_version
```

要求：

- 原始数据和转换数据分离；仓库只保存许可证允许的内容。
- Holdout 集在评测方案冻结后不得用于 Prompt/规则人工调优。
- 同一 case 对比人工 Baseline、Shadow 建议和 Assist 操作。
- 报告保存模型、Prompt、政策、Tool Manifest、代码版本与原始 Trace 索引。
- 对数据集限制、缺失标签和人工补标规则做显式披露。

## Minimum Landing Package

在没有商家的阶段，至少交付：

- 可访问的 Chatwoot 试点环境；
- 数据集到 Chatwoot conversation 的可复现导入/回放；
- 至少两名非开发者完成纯人工与 Assist 操作；
- Baseline/Assist 时间、采用/编辑/拒绝、升级和失败对照；
- 操作录屏或演示、脱敏 Trace、评测报告和参与者反馈；
- 报告标题明确写“受控运营试点”，不写“生产上线”或“真实商家效果”。

随后用同一协议招募一个真实设计伙伴，将数据源替换为经授权工单、业务政策和只读订单接口，形成 L3 Pilot Report。只有这一阶段才进入正式 ASU 业务结果叙事。
