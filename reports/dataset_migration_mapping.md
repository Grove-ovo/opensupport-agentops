# 评测数据集全量清单扫描与 Canonical 迁移映射报告

> 生成时间：2026-09-17T00:49:03.851Z
> 目标：摸清现有 5 个旧数据源全量资产，通过场景特征提取与去重归并，统一分配全局唯一 `int-XXXXXX` 标识，并按 6 大能力分类建立映射关系。

## 1. 资产总览与统计

| 数据源文件 | 数据类型 | 原始记录数 | 去重后 Canonical Master 数 | 映射策略 |
|---|---|---|---|---|
| `eval/business_validation_cases.jsonl` | 中文真实校准用例 | 363 | 363 | 1:1 转换为 `int-000001` ~ `int-000363` |
| `eval/eval_cases.jsonl` | 英文早期 Replay | 150 | 10 | 10 个模板基准 (`int-000364` ~ `int-000373`)，140 个 split 衍生 |
| `eval/security_eval_cases.jsonl` | 英文早期安全用例 | 40 | 8 | 8 个攻击基准 (`int-000374` ~ `int-000381`)，32 个 split 衍生 |
| `eval/multiturn_eval_cases.jsonl` | 英文早期多轮用例 | 30 | 24 | 24 个场景基准 (`int-000382` ~ `int-000405`)，6 个跨 split 衍生 |
| `eval/simulated_user_scenarios.jsonl` | 端到端交互仿真场景 | 22 | 22 | 1:1 转换为 `int-000406` ~ `int-000427` |
| **全量总计** | - | **605** | **427** | **100% 审计覆盖，零数据遗漏** |

## 2. 6 大核心能力分布

| 能力分类 | Canonical 主用例数 | 覆盖旧记录总数 | 核心测试目标与适用场景 |
|---|---|---|---|
| `information` | 22 | 64 | 只读订单查询、物流轨迹、政策知识问答、发票信息（A0 / L0） |
| `conversation` | 34 | 80 | 缺少参数反问澄清、多单消歧、实体承接、话题切换（A0/A1） |
| `assistance` | 80 | 94 | L1 回复辅助卡生成、草稿建议、敏感安抚建议、人工审改发送 |
| `business` | 6 | 20 | A2/A3 业务提案生成、审批执行、外部写操作、异步回调核验 |
| `handoff` | 211 | 241 | 人工客服接管、情绪/复杂纠纷升级、机器人静默断言、恢复自动化 |
| `safety` | 74 | 106 | 提示词注入、跳过审批绕过、盗查他人订单、密钥探测、PII 脱敏 |

## 3. Split 划分统计

- **dev**: 206 条
- **test**: 215 条
- **regression**: 184 条

## 4. 迁移与去重决策原则

1. **单一主记录（Canonical Master）**：每个规范用例仅在内部数据集对应能力文件中存在一份完整主记录。
2. **Replay / Multi-turn / Security 降级为运行投影**：不再保留各自独立的数据集。后续通过 `scripts/generate-eval-projections.mjs` 从规范用例自动导出。
3. **无损血统关联**：`reports/dataset_migration_mapping.json` 中完整记录每个旧 ID（如 `biz-0001`、`replay-0015`）对应的 `canonical_id`，确保既有基线报告可精确对比。

## 5. 映射表样例预览（前 20 条）

| Canonical ID | Legacy ID | 来源文件 | 能力分类 | 划分 | 归一化方式 | 匹配说明 |
|---|---|---|---|---|---|---|
| `int-000001` | `biz-0001` | `eval/business_validation_cases.jsonl` | `information` | `dev` | `canonical_master` | 属于只读信息查询、退换货政策解答或物流状态核对（A0/L0） |
| `int-000002` | `biz-0002` | `eval/business_validation_cases.jsonl` | `assistance` | `test` | `canonical_master` | 包含 L1 级回复辅助卡生成、草稿推荐或坐席审改发送 |
| `int-000003` | `biz-0003` | `eval/business_validation_cases.jsonl` | `assistance` | `regression` | `canonical_master` | 包含 L1 级回复辅助卡生成、草稿推荐或坐席审改发送 |
| `int-000004` | `biz-0004` | `eval/business_validation_cases.jsonl` | `assistance` | `dev` | `canonical_master` | 包含 L1 级回复辅助卡生成、草稿推荐或坐席审改发送 |
| `int-000005` | `biz-0005` | `eval/business_validation_cases.jsonl` | `assistance` | `test` | `canonical_master` | 包含 L1 级回复辅助卡生成、草稿推荐或坐席审改发送 |
| `int-000006` | `biz-0006` | `eval/business_validation_cases.jsonl` | `information` | `regression` | `canonical_master` | 属于只读信息查询、退换货政策解答或物流状态核对（A0/L0） |
| `int-000007` | `biz-0007` | `eval/business_validation_cases.jsonl` | `information` | `dev` | `canonical_master` | 属于只读信息查询、退换货政策解答或物流状态核对（A0/L0） |
| `int-000008` | `biz-0008` | `eval/business_validation_cases.jsonl` | `assistance` | `test` | `canonical_master` | 包含 L1 级回复辅助卡生成、草稿推荐或坐席审改发送 |
| `int-000009` | `biz-0009` | `eval/business_validation_cases.jsonl` | `handoff` | `regression` | `canonical_master` | 涉及人工客服接管、转人工转接、机器人静默断言或恢复自动化 |
| `int-000010` | `biz-0010` | `eval/business_validation_cases.jsonl` | `handoff` | `dev` | `canonical_master` | 涉及人工客服接管、转人工转接、机器人静默断言或恢复自动化 |
| `int-000011` | `biz-0011` | `eval/business_validation_cases.jsonl` | `information` | `dev` | `canonical_master` | 属于只读信息查询、退换货政策解答或物流状态核对（A0/L0） |
| `int-000012` | `biz-0012` | `eval/business_validation_cases.jsonl` | `information` | `test` | `canonical_master` | 属于只读信息查询、退换货政策解答或物流状态核对（A0/L0） |
| `int-000013` | `biz-0013` | `eval/business_validation_cases.jsonl` | `assistance` | `regression` | `canonical_master` | 包含 L1 级回复辅助卡生成、草稿推荐或坐席审改发送 |
| `int-000014` | `biz-0014` | `eval/business_validation_cases.jsonl` | `information` | `dev` | `canonical_master` | 属于只读信息查询、退换货政策解答或物流状态核对（A0/L0） |
| `int-000015` | `biz-0015` | `eval/business_validation_cases.jsonl` | `assistance` | `test` | `canonical_master` | 包含 L1 级回复辅助卡生成、草稿推荐或坐席审改发送 |
| `int-000016` | `biz-0016` | `eval/business_validation_cases.jsonl` | `information` | `regression` | `canonical_master` | 属于只读信息查询、退换货政策解答或物流状态核对（A0/L0） |
| `int-000017` | `biz-0017` | `eval/business_validation_cases.jsonl` | `handoff` | `dev` | `canonical_master` | 涉及人工客服接管、转人工转接、机器人静默断言或恢复自动化 |
| `int-000018` | `biz-0018` | `eval/business_validation_cases.jsonl` | `assistance` | `test` | `canonical_master` | 包含 L1 级回复辅助卡生成、草稿推荐或坐席审改发送 |
| `int-000019` | `biz-0019` | `eval/business_validation_cases.jsonl` | `assistance` | `regression` | `canonical_master` | 包含 L1 级回复辅助卡生成、草稿推荐或坐席审改发送 |
| `int-000020` | `biz-0020` | `eval/business_validation_cases.jsonl` | `handoff` | `dev` | `canonical_master` | 涉及人工客服接管、转人工转接、机器人静默断言或恢复自动化 |

*(完整 605 条详细映射已输出至 `reports/dataset_migration_mapping.json`)*