# 历史评测数据集归档 (Legacy Evaluation Datasets Archive)

本目录（`eval/archive/legacy-pre-unification/`）保存了在统一评测架构（外部数据集 + 内部能力数据集）重构前的全部历史评测数据集与元数据文件。

---

## 归档背景

在重构前，评测数据集按运行机制（Replay、多轮、安全、业务验证、仿真）分散存储在多个平铺文件中，导致同一业务用例在不同文件中存在重复拷贝、字段标准不一致、Mock 资产冗余。

经重构后：
- **标准能力集**：统一收敛至 `eval/internal/cases/`（6 大互斥能力分类，427 个唯一规范用例 `int-000001` ~ `int-000427`）。
- **共享资产**：Mock 实体统一收敛至 `eval/internal/fixtures/`。
- **运行投影**：Replay、多轮、安全作为运行方式，由构建脚本自动从 `eval/internal/` 导出至 `eval/generated/`。
- **历史审计**：全量 605 条历史记录与 427 条规范用例的 100% 精确映射关系记录在 `reports/dataset_migration_mapping.json` 与 `reports/dataset_migration_mapping.md` 中。

---

## 归档文件清单与原用途

| 归档文件名 | 原始用途与描述 | 原始条数 | 规范用例去重映射 |
|---|---|---|---|
| `eval_cases.jsonl` | 早期基础 Replay 评测集（英文及合成订单） | 150 | 映射至 `int-000364` ~ `int-000427` |
| `security_eval_cases.jsonl` | 早期基础安全越权/提示注入评测集 | 40 | 映射至 `eval/internal/cases/safety.jsonl` |
| `multiturn_eval_cases.jsonl` | 早期多轮对话上下文评测集 | 30 | 映射至 `eval/internal/cases/conversation.jsonl` |
| `simulated_user_scenarios.jsonl` | 仿真用户会话接管与恢复评测场景 | 22 | 映射至 `eval/internal/cases/handoff.jsonl` 等 |
| `business_validation_cases.jsonl` | 电商核心业务真实校准主用例集 | 363 | 1:1 映射为 `int-000001` ~ `int-000363` |
| `business_validation_replay.jsonl` | 业务真实校准 Replay 投影 | 303 | 投影由 `eval/internal/` 生成 |
| `business_validation_multiturn.jsonl` | 业务真实校准多轮交互投影 | 63 | 投影由 `eval/internal/` 生成 |
| `business_validation_security.jsonl` | 业务真实校准安全边界投影 | 60 | 投影由 `eval/internal/` 生成 |
| `business_validation_case.schema.json` | 旧版业务验证用例 JSON Schema 校验定义 | - | 现由 `canonical_case.schema.json` 替代 |
| `business_validation_provenance.json` | 原始出处追溯目录（28 项来源） | 28 | 来源信息已嵌入规范用例 `source_refs` |
| `business_validation_pilot_*` | 旧版 Controlled Pilot 盲测规划与打分材料 | - | 标准盲测规约已归整至 `eval/pilot/` |

---

## 兼容性与复现机制

系统在 `packages/eval/src/dataset.ts` 中内置了 `resolveDatasetPath` 机制：
当评测代码或旧测试脚本请求根目录旧路径（如 `eval/eval_cases.jsonl` 或 `eval/business_validation_cases.jsonl`）时，若根路径不存在，将自动透明回退至本归档目录读取，确保历史评测与回归测试永不中断、完全可复现。
