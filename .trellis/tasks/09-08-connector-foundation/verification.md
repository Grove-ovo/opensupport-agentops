# 实施证据

## M1-A 连接管理（2026-09-08）

实现：迁移 19、通用引用/能力/回执、OIDC/租户/CSRF 管理 API、配置 CAS、短事务审计幂等、只读 Chatwoot Inbox 探测、显式路由和带期限身份映射。

验证：
- `npm run typecheck` 通过。
- 完整 `npm test` 跑至 API 均通过；迁移号提升引出的 API 和 worker 测试旧断言已修正，余下 worker/Cloudflare/web/release/business-validation 补跑通过后提交。
- 独立 pgvector:pg16 容器、独立 connector_test 库：Node 入口顺序执行 0001～0019，psql 入口重放全链均成功。
- `AGENTOPS_RUN_INTEGRATION=1 ... node --test apps/api/dist/connection.integration.test.js` 真 PostgreSQL 通过，覆盖幂等并发、CAS、配置校验与暂停竞态、路由唯一性/越权、身份缺失/过期/撤销、只读能力上限、主体不可变和审计不可改。
- 新增 API/HTTP fixture/ExternalRef 测试 6 个通过，未冒充真实 Chatwoot/ERP 沙箱。

对应验收：AC-CON 管理面、AC-REF 引用隔离、AC-ID 身份映射的本批部分。尚未覆盖连接停用后的在线在途任务调度、实际 ERP 客户归属核验或整个聊天协议层，不把这些 AC 整条标为通过。

未切线上旧链路；真实写无开启入口；真实提供商和商家沙箱待确认。M1-B 会话适配器、M1-C 固定旧连接/持久化入口、M2～M4 仍未完成。
