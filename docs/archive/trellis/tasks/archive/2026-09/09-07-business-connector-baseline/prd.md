> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 业务系统连接：开发基线修复与分支准备

## Goal

按用户明确要求切换到业务系统连接功能分支，保留已有工作，修复迁移 18 与迁移入口/运行要求的不一致，形成可验证、范围清楚的开发基线。完成后可在该分支继续拆分连接器实现任务；本次不实现真实 ERP/Shopify 连接。

## Confirmed scope

- 当前分支 codex/business-system-connector，从 dev@e6913516d221f6bf05226b3db1ffff8c8eb6512c 创建；dev/main 不在本次合并范围。
- 修复 package.json 的 db:migrate 遗漏 0018；保留受支持入口的兼容行为。
- 审阅已有迁移 18、API/worker 最低版本、对应测试与生产预检改动；必要时同步 `.env.example`、迁移模板和文档，保证旧库升级与完整链重复运行。
- 在隔离测试数据库验证风险转人工原因可以入库、旧数据/原约束仍有效，且迁移不破坏现有记录。
- 保存 PRD/协议文档为独立提交；基线代码为另一提交。仅包含明确属于本任务、已审阅的改动，保留无关调试与临时文件。

## Acceptance criteria

- [ ] 当前分支为 codex/business-system-connector，dev/main 引用保持不变，无原有文件丢失。
- [ ] 支持的迁移入口覆盖 0018，API/worker/生产预检的最低版本一致。
- [ ] 空库迁移、17→18 升级、含 risk_handoff_required 记录后完整链重跑均通过；非法原因仍拒绝。
- [ ] 类型检查、相关单元/集成测试与全仓测试通过，环境限制与未执行项如实记录。
- [ ] 新需求与本次基线各有明确任务/分支和提交记录；无关 WIP 保持未提交，不推送远端。

## Technical scope

主要关注 package.json、`.env.example`、infra/migrations/0007_runtime_mode_decisions.sql 与 0018_mode_decision_reason_risk_handoff.sql、API/worker config 和测试、生产 Compose/preflight、必要数据库回归验证及对应规范。同步修复被全仓检查发现的可复现 pilot protocol 生成器与文档差异，避免基线测试因生成物漂移失败。实际已有文件名通过仓库搜索确认；不改新连接器接口、不连接商家生产数据库。

现有 ticket-service.ts 的错误文本调试改动、scripts/tmp-*.mjs、.trae/ 等不是新连接器功能，先保留且不打包提交。所有数据库演练仅使用本次创建的隔离资源或明确的测试配置。

## References

- [启动检查](../09-07-real-business-connector-contracts/research/development-readiness.md)
- [真实业务链路 PRD](../09-07-real-business-connector-contracts/prd.md)

## Status

需求已由用户当前指令确认。基线与分支准备属于本次实施范围；真实业务厂商仍未选定。
