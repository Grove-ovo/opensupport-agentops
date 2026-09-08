# 外部连接管理 API（M1-A）

已实现连接、路由和客户身份绑定的持久化管理。当前为新增管理面；现有 Chatwoot 在线客服链路尚未切换，真实 ERP 提交仍未开放。

先执行迁移 19。操作人需要登录会话、租户权限及 `admin` 或 `connections.manage`。所有 API 的 `?tenant_id=<uuid>` 选择当前会话有权管理的租户。变更请求携带 `X-CSRF-Token` 和 `Idempotency-Key`，同一次请求重试复用 key；修改请求内容使用新 key。操作人身份由服务端填写。

| 接口 | 用途 |
|---|---|
| `GET /api/v1/connector-definitions` | 已知适配器、契约版本及实际实现状态 |
| `GET/POST /api/v1/connections` | 列表／创建 draft 连接 |
| `GET/PATCH /api/v1/connections/:id` | 安全投影／CAS 修改配置 |
| `POST /api/v1/connections/:id/validate` | 只读校验并保存能力观察 |
| `POST /api/v1/connections/:id/activate` | 当前校验、责任人和草稿路由齐全后激活；不启用写入或路由 |
| `POST /api/v1/connections/:id/suspend`、`/revoke` | 暂停／永久撤销 |
| `POST /api/v1/connections/:id/rotate-credential` | 更换安全引用，回到 draft 并要求重新验证 |
| `GET /api/v1/connections/:id/capabilities`、`/health` | 有效能力与上次检查时间 |
| `PUT /api/v1/route-bindings/:id` | 配置入口、店铺与业务操作目标；新记录 expected_version=0 |
| `POST /api/v1/identity-bindings`、`/:id/revoke` | 保存已核验身份映射／撤销 |

创建请求示例（所有外部编号均为字符串）：

```json
{
  "connector_key": "chatwoot",
  "environment": "sandbox",
  "external_instance_id": "merchant-chat",
  "external_account_id": "1",
  "scope_namespace": "account",
  "display_name": "商家客服测试连接",
  "base_url": "https://chat.example.com",
  "credential_ref": "env:AGENTOPS_CONNECTOR_11111111111141118111111111111111_TOKEN",
  "webhook_secret_ref": null,
  "config": {
    "inbox_ids": ["1"], "agent_ids": [], "team_ids": [],
    "bot_actor_ids": [], "api_version": "merchant-deployment-version"
  },
  "owner_queue": "merchant-support"
}
```

部署管理员预先设置上述租户命名空间内的环境变量，并将域名加入 `AGENTOPS_CHATWOOT_BASE_URL_ALLOWLIST`（具体配置名以 `.env.example` 为准）。空允许列表不能创建新连接。普通租户管理员不能引用其他租户或应用主密钥。读取接口、审计响应不会返回密钥或引用名称。

变更配置／校验／状态操作要求 `expected_config_version`。状态变更还要求 `reason`。过期版本返回 `version_conflict`；主体、账号、环境和源地址不可 PATCH。暂停后需重新验证才能激活。撤销不可恢复。

先创建双方 draft 连接和 inactive 路由，再验证、激活连接，最后按已实测能力启用路由。当前 Chatwoot 检查只验证账号下配置 Inbox 的可读性，能力为 `conversation.inbox.read`。REST Bridge 尚待提供商实现，校验返回 `capability_unsupported`，不能通过手工标记绕过。后续会话/业务适配器完成验收后扩展有效能力。

身份绑定需要来源 contact、目标 customer、store、verification_method、evidence_ref 和 expires_at（最长 30 天）。只有可信身份核验后才能填写，不允许根据相同编号或用户自报订单号认领客户。路由撤销、连接暂停、身份到期或撤销后都不能继续查用该映射。

参考：[Chatwoot Inbox 查询 API](https://developers.chatwoot.com/api-reference/inboxes/list-all-inboxes)。本批使用确定性 HTTP 样本验证协议，尚未代表真实商家沙箱验收。
