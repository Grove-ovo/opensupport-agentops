> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 基线核对与实现决定

2026-09-07：从 dev@e691351 切到 codex/business-system-connector，原有未提交文件保留。

- package.json 的 db:migrate 是显式 psql 文件清单，缺 0018；db:migrate:node 已自动扫描所有迁移。保留 psql 入口以兼容已有验证/用户用法，补齐 0018，并增加两入口文件集一致性回归。
- 0018 是已有未提交的约束修复，使数据库接受 RuntimeModeReasonCode 已有的 risk_handoff_required；需要 BEGIN/COMMIT 使替换约束和版本标记原子完成。
- 0007 的原始表使用 CREATE TABLE IF NOT EXISTS，重跑不会重建 reasons CHECK，因此先保留历史迁移，通过真实数据重复迁移验证；不为猜测的重跑问题修改历史 SQL。
- apps/api/src/integration.test.ts 仍断言版本 17，应与新增完整迁移链一致为 18。
- infra/verification/phase3b_runtime_mode_decisions.sql 已有事务回滚的真实数据库验证，复用它补充 handoff 原因写入以及未知/重复/空原因拒绝，比新建一套重复 harness 更直接。
- 默认 Compose 有固定容器名和持久卷。本次用独立、仅回环端口的 PostgreSQL/pgvector 与 Redis 临时容器演练，避免影响既有服务；仅清理本次创建的 ID。
- docs/local_runtime.md、`.env.example`、部署预检文档和运行规范的版本说明已同步到实际默认值 18；业务验证 pilot 生成器与协议中的既有实操清单也已同步，恢复可复现检查。

验证结果：独立临时容器内完成空库 0001～0018、17→18 升级、保留
`risk_handoff_required` 记录后的完整链重跑，以及 Phase 3B 约束回归；临时
容器已清理。`npm run typecheck`、`npm run lint`、相关 Phase 1A/3B/6/6A/7C/7E/7F、
pilot、release、Cloudflare 和 locale 检查均通过。`npm test` 已执行到 Phase 7D，
其中 API OIDC 与 Phase 7D 的本地监听用例因当前沙箱禁止监听 `127.0.0.1` 失败，
因此未将全仓套件标记为完全通过。

提交边界：迁移与配置/验证形成基线修复提交；PRD/协议形成独立文档提交；ticket-service.ts 的原始错误文本调试改动、.trae/、tmp 脚本不纳入。dev/main 与远端保持不变。
