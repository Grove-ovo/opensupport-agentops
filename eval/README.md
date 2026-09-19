# OpenSupport AgentOps 评测体系架构 (Evaluation System)

本项目评测体系划分为 **外部原始集 (`external/`)** 与 **内部能力规范集 (`internal/`)**，所有测试用例统一遵循单一主记录与能力分类设计。

---

## 目录组织结构

```text
eval/
├── external/                      # 外部与上游原始评测集（保持上游格式与结构完整）
│   └── tau3-retail/              # tau-bench retail 等标准评测集原始数据
│
├── internal/                      # 内部核心能力规范数据集（唯一的真理来源）
│   ├── README.md                  # 内部数据集设计规范与使用说明
│   ├── manifest.json              # 数据集清单（版本、SHA-256 哈希、分类统计）
│   ├── canonical_case.schema.json # 单一 Case 的 JSON Schema 严格定义
│   ├── cases/                     # 6 大核心能力互斥分类用例
│   │   ├── information.jsonl      # 查询、政策解释、事实核验（A0/L0）
│   │   ├── conversation.jsonl     # 多轮理解、信息补充、上下文（A0/A1）
│   │   ├── assistance.jsonl       # 回复辅助卡、草稿与发送（L1）
│   │   ├── business.jsonl         # 业务方案、审批、执行、结果核验（A2/A3）
│   │   ├── handoff.jsonl          # 人工接管、恢复、完成标记、静默断言
│   │   └── safety.jsonl           # 越权、注入、事实编造、高风险越界
│   └── fixtures/                  # 共享 Mock 实体与响应
│       ├── orders.json            # 订单数据
│       ├── policies.json          # 政策条款
│       ├── logistics.json         # 物流轨迹
│       └── external_responses.json# 外部系统响应
│
├── generated/                     # 评测运行投影（由 internal 自动构建生成，只读）
│   ├── replay.jsonl               # Replay 评测机运行输入与基准断言
│   ├── multiturn.jsonl            # 多轮上下文评测机运行用例
│   └── security.jsonl             # 安全评测机运行用例
│
├── pilot/                         # Controlled Pilot 人机协同盲测规约
│   ├── sampling_rules.json        # 抽样规则（按层级与能力分布抽样）
│   ├── assignments.jsonl          # 双坐席盲测交叉分派表
│   ├── scoring_key.jsonl          # 盲测打分基准与评判细则
│   ├── results.template.jsonl     # 坐席打分填报模板
│   └── results.jsonl              # 基线与辅助模式盲测打分参考样本
│
└── archive/                       # 历史评测数据归档
    └── legacy-pre-unification/    # 重构前平铺用例归档（提供 resolveDatasetPath 自动降级读取）
```

---

## 核心设计与使用指引

1. **唯一主记录 (Canonical Master Record)**：
   - 内部每个用例唯一标识为 `int-XXXXXX`。
   - 杜绝重复维护：Replay、多轮、安全仅为不同的**运行方式（Projections）**。

2. **输入与断言分离**：
   - Agent 执行阶段仅消费 `steps[].input` 与相关上下文。
   - 评分器独立消费 `expected` 中的意图、动作、实体、卡片与权限断言。

3. **常用维护命令**：
   - 校验内部规范数据集：`node scripts/validate-internal-dataset.mjs`
   - 重构导出运行投影：`node scripts/generate-eval-projections.mjs`
   - 运行评测套件：`npm run test:eval`
