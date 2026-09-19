> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 实施证据

## M1-A 连接管理（2026-09-08）

实现：迁移 19、通用引用/能力/回执、OIDC/租户/CSRF 管理 API、配置 CAS、短事务审计幂等、只读 Chatwoot Inbox 探测、显式路由和带期限身份映射。

验证：
- `npm run typecheck` 通过。
- 完整 `npm test` 通过；迁移号提升引出的 API 和 worker 测试旧断言已修正。
- 独立 pgvector:pg16 容器、独立 connector_test 库：Node 入口顺序执行 0001～0019，psql 入口重放全链均成功。
- `AGENTOPS_RUN_INTEGRATION=1 ... node --test apps/api/dist/connection.integration.test.js` 真 PostgreSQL 通过，覆盖幂等并发、CAS、配置校验与暂停竞态、路由唯一性/越权、身份缺失/过期/撤销、只读能力上限、主体不可变和审计不可改。
- 新增 API/HTTP fixture/ExternalRef 测试 6 个通过，未冒充真实 Chatwoot/ERP 沙箱。

对应验收：AC-CON 管理面、AC-REF 引用隔离、AC-ID 身份映射的本批部分。尚未覆盖连接停用后的在线在途任务调度、实际 ERP 客户归属核验或整个聊天协议层，不把这些 AC 整条标为通过。

未切线上旧链路；真实写无开启入口；真实提供商和商家沙箱待确认。M1-B 会话适配器、M1-C 固定旧连接/持久化入口、M2～M4 仍未完成。

## M1-B 会话适配器库（2026-09-08）

提交基础：M1-A `d2461da`。新增共享完整端口与 Chatwoot Adapter：上下文/角色/私有消息/分页/附件稳定引用；精确内容发送、受限分配、显式状态与读回；分步转人工回执；有界投递查回和可信自身消息判定。未知结果禁止重发。新端口没有生产执行协调器时拒绝全部写入。

验证：类型检查通过；11 组 HTTP fixture 协议测试通过；完整默认 npm test 通过；额外开启真实 PG/Redis 的 API+Worker 46 个测试全部通过，无 skip。独立测试容器不影响既有服务。fixture 协调器不作为持久化或真实 Chatwoot/ERP 沙箱证据。

边界：M1-B 仅适配器库，不等于在线链路已升级。分步 handoff 若前一步改变后续已授权快照，后续返回冲突，需核心持久化准备/恢复，不能自动重写审批快照。M1-C 固定旧连接、连接维度状态、持久化入口与执行协调器尚未完成；第二结构测试适配器及真实部署 Profile 验收待补。

## 最终复核

`c96d633` 为 M1-B 适配器提交。复核修正：activate 仅改变状态、不改变配置内容时，将 validated_version 同步到新的 config_version，避免活跃连接呈现过期校验版本。两类连接均增加真实 PG 断言。修正后完整 `npm test`、`npm run typecheck`、真实 PG/Redis 的 46 个 API/Worker 测试再次通过。现有未提交 ticket-service.ts DEBUG 改动、临时脚本和用户日志均未纳入本轮提交。
