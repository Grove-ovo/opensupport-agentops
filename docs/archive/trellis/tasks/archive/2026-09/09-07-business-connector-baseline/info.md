> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 实施交接

本任务负责开发基线修复与功能分支准备，用户已明确授权。分支 codex/business-system-connector，目标基线 dev@e691351；不合并 main，不推送。

2026-09-08：用户授权执行 PRD 并管理 Git。当前环境已解除监听限制，完整 `npm test` 退出 0（包括此前失败的 OIDC、Phase 7D 及 Web 测试）；真实外部服务集成仍为默认跳过，不计入通过。按已展示的三批提交保存基线、pilot 模板修复与 PRD，随后开始连接基础开发。

实现依据见 prd.md 和 research/baseline.md。所有数据库验证只针对本次临时创建资源；没有外部 ERP 写操作。完成后保留业务链路 PRD 为 planning，不能因完成基线就标记真实业务功能完成。

2026-09-07 基线验证：已补齐 `db:migrate` 的 0018 入口、迁移 18 事务边界和 API 版本断言；真实集成脚本增加 psql/Node 迁移文件清单一致性检查；Phase 3B 验证覆盖 `risk_handoff_required` 的可写入性及空/未知/重复原因拒绝。独立临时 PG/Redis 容器内完成 0001～0018 空库迁移、17→18 升级、含风险转人工记录的完整链重跑及 Phase 3B SQL 验证，最后已清理临时容器。`npm run typecheck`、`npm run lint`、`test:phase1a`、`test:phase3b`、`test:phase6`、`test:phase6a`、`test:phase7c`、`scripts/real-integration.test.mjs` 与部署预检均通过。
