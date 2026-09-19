> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 附件 A：系统交互与连接器协议 v1.1

状态：待开发的规范性契约。覆盖 FR-01～04、FR-13～16、FR-18～21。本文的 MUST/必须是产品约束；类型示意不表示已有实现。文档为 1.1，通用线协议示例版本仍为 1.0。

## 1. 边界、方向与事实归属

| 交互 | 发起方 → 接收方 | 含义 | 不能据此推断 |
|---|---|---|---|
| Event | 会话/业务系统 → 本系统 | 某条消息或外部记录发生变化 | 客户已授权写入、审批已通过 |
| Query | 本系统 → 业务/会话系统 | 查询有权限读取的事实 | 允许后续写操作 |
| Command | 本系统 → 外部系统 | 执行一项已经过核心授权的操作 | HTTP 202 等于业务已完成 |
| Receipt / Observation | 外部响应、回调或查询 → 本系统 | 证明提交、创建、拒绝或未知结果 | 创建申请等于批准退款 |
| Delivery | 本系统 → 原会话系统 | 投递客户回复、私有备注或状态更新 | 客户已经收到、读到或售后已经办结 |

事实来源：会话系统拥有会话内容、参与者和平台状态；订单系统拥有订单与商品；物流系统拥有其提供的履约事实；售后系统拥有售后记录；本系统拥有处理任务、授权决策、审批与调用记录。跨系统有冲突时按管理员配置的事实所有者重新查询，禁止用模型推断覆盖外部主记录。

入站事件只触发任务。模型只提出意图和参数；授权执行服务才能生成可调用外部写接口的 Command。客服平台不会收到数据库指令，ERP 不需要理解模型 Prompt。

## 2. 连接器模型与生命周期

### 2.1 五个不同对象

| 对象 | 必填信息 | 管理规则 |
|---|---|---|
| ConnectorDefinition | `connector_key`、类别、适配器版本、契约版本、配置 schema、认证方式、能力 Profile、支持的外部 API 版本 | 项目维护者发布并经过契约测试；不是租户上传任意代码 |
| Connection | `connection_id`、`tenant_id`、`connector_key`、环境、外部实例地址、账号/店铺范围、凭证引用、配置版本、状态 | 同品牌可有多个实例；一个连接只属于一个租户和一个明确外部账号/店铺范围 |
| CredentialReference | 安全存储引用、读/写用途、授权范围、过期信息 | 原始密钥不进入模型、工具参数、Trace、浏览器或普通日志 |
| CapabilityProfile | 每项操作的语义、输入输出版本、权限、限额、幂等和结果恢复能力 | 定义能力 ∩ 实际账号权限 ∩ 渠道约束 ∩ 商家启用项；未知项视为禁用 |
| RouteBinding | 入口连接/inbox、`store_scope_id`、各业务能力目标连接、人工队列、映射版本 | 管理员配置且无歧义；模型不能猜测目标店铺、主机或凭证 |

连接保存 `external_instance_id`（本系统为部署实例生成的稳定标识）、`external_account_id` 和 `scope_namespace`。如果提供商的资源 ID 只在 inbox、订单等父资源内唯一，适配器必须把父路径编码进 `external_id` 或声明稳定的命名空间映射，不能误认为所有 ID 都全局唯一。

### 2.2 必须声明的能力字段

```ts
type OperationProfile = {
  operation: string;                 // 如 aftersales.request.create
  contract_version: string;          // 如 1.0
  effect: 'read' | 'conversation_write' | 'evidence_upload' | 'submit_for_review';
  enabled: boolean;
  required_scopes: string[];
  completion: 'sync' | 'async' | 'either';
  idempotency: 'native_key' | 'unique_external_reference' | 'none';
  idempotency_retention_seconds: number | null;
  lookup: 'by_command_key' | 'by_external_reference' | 'resource_only' | 'none';
  consistency_window_seconds: number | null;
  callback: 'signed' | 'authenticated_bridge' | 'none';
  poll_supported: boolean;
  conditional_write: boolean;       // 外部是否原子验证版本/前置条件
  limits: { timeout_ms: number; max_attempts: number; max_concurrency: number };
  constraints_ref: string;           // 字段、状态、材料、语义映射及其验证报告
};
```

能力必须具体到操作，不能只给整个 ERP 一个 `can_write=true`。`unique_external_reference` 必须证明外部数据库/接口对该引用施加唯一约束，普通备注中保存一个 ID 不算幂等。`lookup` 与幂等独立：能按编号查回不代表重试不会重复创建。

constraints_ref 还必须声明支持的实际申请类别、商家必填字段、材料承载方式、可公开字段和前置身份要求。材料方式可为外部附件、经认证的引用或仅本系统审核记录；最后一种必须被商家规则明确允许，不能在上传失败时自动回退。通用 external_request_key 始终保存在本系统，原生接口不能携带它时如实声明，不能虚报远端唯一性。

默认单次超时：普通查询 5 秒、会话写入/售后提交 10 秒、附件上传 30 秒；实际采用配置 deadline 与此上限中较短者，异步后续确认使用独立任务而非无限延长 HTTP。连接配置必须提供每项操作的并发和速率预算；默认写并发 1、查询并发 5，按提供商更严格限制收紧。evidence_upload 仅作为批准计划的材料子步骤，不开放任意文件上传工具。

### 2.3 生命周期

`draft → validating → active`；失败进入 `error`；管理员可 `suspend` 或 `revoke`。健康度另记 `healthy/degraded/unavailable`，不与启停混成一个状态。

1. 选择连接器、环境、账号/店铺，保存凭证引用。
2. 只读校验身份与范围，读取能力，验证回调来源/订阅和人工接手路径。
3. 设置路由、规则、权限、限额、责任人；新连接业务写默认关闭。
4. 在验证阶段用只读/契约样本验证字段；进入 active 且限定沙箱写范围后，单独批准真实写测试以验证副作用和恢复能力。
5. 启用时固定 Profile 与配置版本。新增能力不能随远端升级自动开放。

暂停连接：停止新查询及外部写入；合法入站事件可持久化为 held；回调仍可验证并保存，已提交任务进入暂停对账列表。另提供“仅关闭写权限”开关，保留查询与对账。撤销连接：停止使用其凭证与事件授权，不再接受新业务指令；保留历史映射与未解决任务，提示人工核对。不能删除连接后丢失外部关联。

凭证原地轮换不改变连接 ID；重新验证账号和权限。账号、店铺或提供商发生变化必须创建新连接。改路由、语义映射、关键权限或能力版本会使未执行方案失效；只有凭证轮换且主体与权限不变可保留方案，执行前仍重新鉴权。

### 2.4 管理接口与网络边界

| 本系统管理接口 | 规则 |
|---|---|
| `GET /api/v1/connector-definitions` | 返回已发布定义、能力、支持版本和配置字段；不返回密钥 |
| `POST /api/v1/connections` | 从当前管理员身份确定 tenant；保存 connector_key、环境、账号范围、配置、凭证引用；返回 draft |
| `PATCH /api/v1/connections/{id}` | expected_config_version + 允许修改字段；冲突 409，主体变更必须新连接 |
| `POST /api/v1/connections/{id}/validate` | 只读测试并返回能力/权限差异、失败项和健康状态；不自动启用写入 |
| `POST /api/v1/connections/{id}/activate` | 核验范围/路由和责任人齐全；初始仍为只读，写范围需显式配置 |
| `POST /api/v1/connections/{id}/suspend`、`/revoke` | 记录原因、操作人及在途任务数；分别执行暂停/撤销规则 |
| `POST /api/v1/connections/{id}/rotate-credential` | 仅有权管理员使用；保存新安全引用并复验主体/权限，不返回原密钥 |
| `GET /api/v1/connections/{id}/capabilities`、`/health` | 显示实测有效能力、Profile 版本和更新时间；不等于全量健康保证 |
| `PUT /api/v1/route-bindings/{id}` | expected_version + 店铺/入口/能力目标映射；保存前检查歧义和租户范围 |

管理操作要求 connections.manage、tenant 范围、变更审计和请求幂等；网页会话使用 CSRF 防护，不允许 Webhook 调用者操作这些入口。Connection 状态字段统一为 draft/validating/active/error/suspended/revoked。

外部 base_url、回调目标和允许网段由管理员配置并校验；公网连接使用 HTTPS。自托管 ERP 的内网地址须明确配置访问范围，默认阻止本机控制接口、云元数据地址及任意重定向；跨主机跳转不携带凭证。请求目标和安全 header 不能由模型、客户消息、工具结果提供。

## 3. 统一引用、身份与路由

```ts
type ExternalRef = {
  tenant_id: string;
  connection_id: string;
  resource_type: 'conversation' | 'message' | 'inbox' | 'contact'
    | 'customer' | 'order' | 'order_line' | 'shipment' | 'aftersales_request'
    | 'operation' | 'agent' | 'team' | 'attachment';
  external_id: string;                // opaque，不转数字、不用显示单号替代
};
type CallContext = {
  tenant_id: string;
  connection_id: string;
  store_scope_id: string;
  work_item_id: string;
  trace_id: string;
  request_id: string;
  deadline_at: string;
  auth_context_ref: string;            // 服务端生成，只引用，不接受模型构造
  config_version: string;
};
```

- 唯一性至少包含 `(tenant_id, connection_id, resource_type, external_id)`；连接是账号隔离单元，必要时 external_id 包含父资源命名空间。
- 外部请求的租户归属从服务端验证的连接/调用凭证得出；出现与之冲突的 tenant/account/store 必须拒绝。路径中的 connection_id 本身不是认证。
- 对话联系人与 ERP 客户使用 `IdentityBinding` 关联，记录验证方式、验证者、证据、验证时间、过期和撤销。`contact.id == customer.id`、相同姓名或未验证邮箱均不构成身份授权。
- `RouteBinding` 示例：客服连接 C1 / inbox I2 / 商家店铺 S1 → 订单读 B1、物流读 B1、售后创建 B2；从 B1 到 B2 的订单/客户映射必须由可信外部关联字段或管理员验证映射提供。
- 第一版一个业务能力在每个店铺只能绑定一个生效目标。匹配 0 个返回 `route_not_found`，多个返回 `route_ambiguous`。不广播查询所有店铺，也不因一个 ERP 失败切换到另一个有写权限的 ERP。
- WorkItem 在首次路由成功时保存绑定版本；后续回写使用原 conversation_ref，业务操作使用冻结的目标连接。管理员改路由不会把运行中的申请移到新店铺。
- 同会话同一破损问题的补充消息关联原 WorkItem；多个独立问题允许多个 WorkItem。不能仅按订单号合并不同客户/店铺，也不能每条消息自动创建新的售后任务。

### 3.1 问题路由、归属与人工输入

规范性规则见[主 PRD §5.4–5.6](../prd.md#54-规则表一业务分流)。店铺/系统 RouteBinding 与问题处理 RoutingDecision 分开：前者由管理员配置，后者决定本次咨询走哪条允许流程，不能修改连接与权限。

RoutingDecision 至少保存 work_item_id、input_event_refs、task_kind、意图依据、missing_fields、proposed_next_step、实际 allowed_next_step、reason_codes、政策/路由版本和 generation。规则先检查来源与权限，再识别明确撤回、会话控制和问题归属，最后选择有界回复/查询/方案步骤。未知意图先澄清，硬阻断不能由意图分类覆盖。

同会话的消息与任务为多对多引用；需要澄清的未归属消息可暂存关联候选和一个澄清记录，不能对同一事件反复建 WorkItem。question_ref 必须来自本系统已持久化发送记录或经验证的平台引用，客户自行填写一个 work_item_id 不构成归属证明。跨会话只允许可信业务引用关联，不能绕过身份核验与商品行冲突检查。

会话回复协调器串行调度公开投递，保存覆盖任务和来源消息；重读当前 generation/epoch，逐一核验各任务内容与授权。多任务允许同一消息只投递一次；不能把其中一个业务批准扩展为其他任务的写授权。

运营在本系统提交的人工指令经登录身份、tenant、角色和 CAS 验证后进入 Instruction 服务；原客服平台的内部备注/普通消息仅是上下文。若未来平台提供结构化操作按钮，也必须通过受信身份映射调用同一接口，不能仅凭签名 Webhook 中写了“approve”就批准。

## 4. 事件接入协议

### 4.1 两种接入方式

| 方式 | 本系统目标接口 | 使用者 |
|---|---|---|
| 提供商原生事件 | `POST /api/v1/connectors/{connection_id}/events/{channel}` | Chatwoot Webhook/Agent Bot、ERP 回调；由对应适配器验签并转换 |
| 标准事件 Bridge | `POST /api/v1/integrations/{connection_id}/events` | 商家自研系统/受信 Bridge；实现本产品标准事件契约 |

原生厂商无须改事件格式。标准 Bridge 仅允许其类别与权限范围内的事件；会话 Bridge 不能发送业务成功回执。标准入站用连接级 HMAC：`X-AgentOps-Key-Id`、`X-AgentOps-Timestamp`（Unix 秒）、`X-AgentOps-Delivery-Id` 和 `X-AgentOps-Signature: sha256=<hex>`，签名原文为 `timestamp + '.' + delivery_id + '.' + raw_body`。密钥、租户和连接在服务端绑定，默认允许时钟偏差/投递时间窗 300 秒；每次重投使用新时间戳和 delivery ID，保留 source_event_id。

原生事件按厂商规范验签，不能要求 Chatwoot 使用本产品的 header。对于没有可验证来源的部署，必须配置能认证原发送方的受控 Bridge，或关闭该接入；仅在公网代理补一个签名不算来源认证。

### 4.2 核心消费的事件结构

以下为经过验证与补充的**内部 canonical 事件**示例。标准 Bridge 的线缆请求必填 schema_version、source_event_id、event_type、occurred_at、subject、data；可选 source_revision、actor。外部 subject 只含 resource_type/external_id，服务端递归补充/验证引用作用域；event_id、tenant_id、connection_id、received_at、payload_hash、origin、source_delivery_id 由路由/认证/header 产生，外部不允许覆盖。actor 也必须经适配器验证，不能自行声明 operator 授权。

```json
{
  "schema_version": "1.0",
  "event_id": "evt_demo_001",
  "tenant_id": "tenant_demo",
  "connection_id": "chat_demo_1",
  "source_event_id": "message-100-created",
  "source_delivery_id": "delivery-7",
  "event_type": "message.created",
  "occurred_at": "2026-09-07T01:00:00Z",
  "received_at": "2026-09-07T01:00:01Z",
  "subject": {
    "tenant_id": "tenant_demo",
    "connection_id": "chat_demo_1",
    "resource_type": "conversation",
    "external_id": "42"
  },
  "source_revision": null,
  "origin": { "connector_key": "chatwoot", "channel": "account_webhook" },
  "actor": { "kind": "customer", "external_id": "customer-9" },
  "payload_hash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "data": {
    "message_id": "100",
    "visibility": "public",
    "content": { "type": "text", "text": "收到的商品破损了" },
    "attachments": []
  }
}
```

`actor.kind` 为 customer/operator/self_agent/external_bot/system/unknown。`origin.channel` 是适配器元信息，不能把核心事件 source 限定为 Chatwoot 的两个入口名称。签名验证只证明发送者，不证明客户文本、工具描述或事件 data 中的“已批准”可信。

事件类型 v1：`message.created/updated`、`conversation.updated/status_changed/assignment_changed`、`business.operation.updated`、`aftersales.request.updated`。未知类型经认证后以 `ignored_unsupported` 持久化接收，不触发执行；格式损坏/不支持的主版本拒绝。修改和状态事件不能一律当作新客户消息。

### 4.3 接收与去重规则

1. 限流及 body 大小检查（默认 1 MiB；附件走引用）→ 验证原始字节签名/时间 → 校验 schema 和连接范围 → 规范化 → 数据库事务写事件、去重记录、待处理任务/Outbox → ACK。
2. 对已接受事件，数据库/任务意图是事实来源。Redis 不可用但事务成功时可 accepted；数据库事务失败必须 503，不能先 ACK 再尝试保存。
3. 投递去重键：`connection_id + source_delivery_id`；语义去重键：`tenant + connection + event_type + entity_id + source_event_id/revision`。Chatwoot 同一新消息经两个入口到达时归一到相同消息语义键。
4. 同语义事件可有不同原始 body/hash，保留各投递哈希；相同 canonical 内容只触发一次。相同版本却有冲突内容进入 `event_conflict` 对账，不能简单覆盖。消息编辑使用新修订；状态来回变化不能仅用状态值做永久去重键。
5. 持久化、ACK 与执行状态分开；重投不重复建立任务，失败任务由恢复器推进而非重新创建新的任务。
6. 有单调版本按版本拒绝旧状态；无版本以事件作为重新查询提示。`occurred_at` 不能独自证明先后关系，延迟旧事件不得恢复机器人控制权或倒退售后状态。

ACK 示例：

```json
{
  "schema_version": "1.0",
  "event_id": "evt_demo_001",
  "receipt_status": "accepted",
  "processing_status": "queued"
}
```

accepted/duplicate/ignored_unsupported 均返回 202；suspended 返回 202 + held。错误：400 格式，401 认证，403 范围/已撤销，409 语义冲突，413 超限，422 不支持的 schema，429 限流附 Retry-After，503 存储或密钥基础设施暂时不可用。原生接入的响应 body 可适配提供商约束，但不能改变持久化与 ACK 的先后要求。

## 5. 查询、命令、错误的共同约束

- JSON 使用 UTF-8；时间为 UTC RFC3339；外部 ID 视为字符串；金额采用货币码和十进制字符串，禁止浮点计算资金。本期申请请求不含资金执行字段。
- 核心 schema 版本为 `major.minor`；新增可选字段可兼容，必填/枚举/副作用变化升主版本。未知业务状态映射为 unknown 并携带原始枚举摘要；未知命令/权限字段拒绝。命令禁止 additionalProperties 透传，厂商扩展只在经过 schema 校验的 `extensions[connector_key]` 中出现。
- Query 输出必须有 `source_ref`、`fetched_at`、`source_updated_at`（可空）、`source_version`（可空）和 `source_kind=live/cache/mock`。读取缓存时间不冒充源数据更新时间；真实链路禁止 mock。默认查询缓存最长 300 秒，写前复核走 live，详见业务附件。
- `request_id` 标识一次传输请求；`command_id` 标识一次逻辑操作；`attempt_id` 标识一次外部尝试；`idempotency_key` 在重试间保持不变。不能通过换 key 绕过去重。

```ts
type ConnectorError = {
  code: string;
  category: 'validation' | 'auth' | 'business' | 'conflict'
    | 'rate_limit' | 'transport' | 'provider' | 'unsupported';
  retryable: boolean;               // 提示，不是写操作重试授权
  effect_outcome: 'not_applied' | 'unknown';
  retry_after_ms: number | null;
  provider_code: string | null;     // 脱敏，不透传原始响应
  message_safe: string;
};
type QueryResult<T> =
  | { ok: true; data: T; observation_id: string }
  | { ok: false; error: ConnectorError };
```

稳定码至少包括 `invalid_schema`、`permission_denied`、`identity_unverified`、`scope_mismatch`、`not_found`、`route_not_found`、`route_ambiguous`、`capability_unsupported`、`precondition_failed`、`business_rejected`、`idempotency_conflict`、`rate_limited`、`auth_expired`、`timeout`、`unavailable`、`malformed_result`、`outcome_unknown`。面向客户统一隐藏“订单不存在/不属于本人”的差异，内部可保留安全原因码。

## 6. 持久化执行与幂等

### 6.1 提交回执

```ts
type SubmissionReceipt = {
  command_id: string;
  attempt_id: string;
  connection_id: string;
  status: 'applied' | 'accepted' | 'rejected' | 'outcome_unknown';
  operation_ref: ExternalRef | null;
  resource_ref: ExternalRef | null;
  external_request_key: string;
  observed_at: string;
  provider_request_id: string | null;
  error: ConnectorError | null;
};
```

`applied` 必须具备资源引用和该动作要求的确认依据；本场景还要查回申请。`accepted` 必须具备可查询的 operation_ref 或可查唯一 external_request_key；没有查询路径的裸 202 只能成为 outcome_unknown。`rejected` 必须能确认本次没有创建申请；HTTP 状态不能单独证明这一点。

### 6.2 调度顺序

批准事务只写不可变授权、逻辑命令和 Outbox，返回待执行；不持有数据库行锁等待 ERP 网络请求。持久化 worker 领取命令，短事务 CAS 状态/租约并写 attempt，重新验证后发请求，保存回执，再推动查询确认和通知。

核心内部授权令牌仅供可信执行器使用，绑定命令、参数哈希、连接及有效期；远端 ERP 收到的是适配后的业务字段和其凭证，不收到模型提供的 permissions 或 `approved=true`。Bridge 只能凭专用执行服务身份写入；外部终端客户不能直接调用其写接口。

worker 租约到期不意味着远端没执行。旧 attempt 可能仍在飞行：新 worker 先进入 reconciliation，不并行再发；fencing token 防止旧 worker 任意覆盖本地新状态，迟到回执作为证据追加处理。进程恢复不得重新运行已完成命令。

### 6.3 不同结果的重试规则

| 情况 | 下一步 |
|---|---|
| 查询暂时失败 | 默认总计最多 3 次，指数退避和抖动、受 deadline/限流限制 |
| 校验失败、缺权限、业务拒绝 | 不自动重试；修正原因或新审批后新建合法命令 |
| 已知请求未发出，例如本地限流/连接前失败 | 保存 not_applied；在授权仍有效和预算内可用同 key 重试 |
| 写请求超时、连接中断、5xx、2xx 解析失败 | 若不能证明未执行，记 outcome_unknown，先查结果 |
| native_key 或被证明唯一的 external_reference | 在外部幂等保留窗口内，可按相同 key/参数恢复；仍保存并核验回执 |
| 无远端幂等，仅支持查回 | 查询命中唯一结果则确认；未命中不代表没创建，等待一致性窗口；仍不确定则人工核对，禁止自动重发 |
| 相同 key 不同语义参数 | 409 idempotency_conflict；人工也不能用“重试”改参数 |

单个写命令默认最多 3 次外部提交尝试，仅适用于允许重试的情况。原生客户端/SDK 的隐式重试必须关闭或纳入 attempt 计数；不能在执行器和适配器两层独立重试导致乘法放大。

Outbox、数据库锁和本地幂等无法承诺跨系统 exactly-once；产品承诺的是不盲目重发、不伪造成功、可追溯恢复。

## 7. 回调、轮询、局部失败与观测

1. 原生回调与标准 Bridge 回调同样按连接鉴权，再核验 operation/resource 与 command 的关联。签名有效但关联未知的回调进入隔离队列，不能随 body 指定 tenant 或强制任务成功。
2. 回调可能先于 HTTP 响应到达：按预先持久化的 external_request_key 关联；暂时无法关联时保存受控孤立回执，等提交记录补全后处理。回调和轮询共享一个状态归并器。
3. 同一 operation 的重复回执幂等，旧版本不能倒退状态；冲突或无版本结果重新查询事实源。由提交响应返回的未知 URL 不能直接成为轮询地址，只能使用连接中配置的主机与已验证资源 ID。
4. 异步提交后默认在 2、5、15、30、60 秒尝试查询，此后每 60 秒，最多自动跟踪到 15 分钟；取提供商限流/Retry-After 更保守值。到期转人工待核对，不改为“创建失败”。
5. 已确认创建后的售后生命周期与提交任务分开。若无回调，每 15 分钟检查开放申请，默认跟踪 7 天；超期交运营接管、停止自动轮询并明确标记“追踪到期”，不是“售后完成”。时限均可按店铺配置。
6. 外部申请成功、会话投递失败：记录 business=succeeded、delivery=pending/failed，仅补投消息。内部备注失败不会回滚申请；客户消息失败不能触发申请重建。
7. 所有未知、超时、孤立回执及失效连接有 `owner_queue`、`next_action`、`next_check_at`。本系统 Overview/审批/处理记录显示待办；可用原会话内部备注通知，不使用未经配置的外部通知渠道。

WorkItem 统一使用 collecting/waiting_customer/waiting_approval/executing/waiting_external/needs_attention/closed；closed 必须带 resolution_code，完整口径以主 PRD §5.6 为准。每个开放任务保存 owner_queue、可选 owner_user、next_action、due_at；机器核对另保存 next_check_at，不把提醒时间当重试许可。按任务/状态版本对首次待办、转交、到期提醒去重；默认人工待办 24 小时提醒负责人，等待客户默认 48 小时，审批默认 24 小时。

申请查回成功后建立独立跟踪记录，保存 request_ref、submission_work_item_id、owner_queue、next_check_at、tracking_status（active/needs_attention/stopped）及截止时间。到期或连接失效为 needs_attention，人工明确接手/结束跟踪才 stopped；不改外部业务为 completed。原提交任务关闭不删除跟踪记录，后续查询建立关联任务，通知仍走会话控制与当前模式。

标准 Bridge 的提交结果事件示例，向该业务连接的 `/api/v1/integrations/{connection_id}/events` 发送，使用 §4 的 HMAC。此事件只是确认线索，处理器仍查回申请：

```json
{
  "schema_version": "1.0",
  "source_event_id": "op-demo-1-revision-3",
  "event_type": "business.operation.updated",
  "occurred_at": "2026-09-07T01:05:02Z",
  "source_revision": "3",
  "subject": { "resource_type": "operation", "external_id": "op_demo_1" },
  "data": {
    "external_request_key": "agentops:work_demo_1:action_1",
    "submission_status": "applied",
    "resource_id": "as_demo_88"
  }
}
```

business.operation.updated 的 data 必须含 external_request_key 与 submission_status；applied 时必须有 resource_id，rejected 时必须含标准错误及 not_applied 证明引用。aftersales.request.updated 则以申请为 subject，携带其 source_status、更新版本/时间；不能用它设置本系统审批状态。外部回调不允许传另一个通知目标 URL 或改变 original conversation_ref。

观测记录包括 tenant/connection/store、work_item/trace/plan/approval/command/attempt、配置/规则/适配器版本、来源观察、状态变化、耗时及错误。凭证、完整地址、联系方式、原始附件、未经脱敏的客户消息不进普通日志。

默认最小保留：规范事件内容 7 天；受控业务参数和凭证材料保留至任务结束后 30 天；哈希、幂等键、外部引用、授权与结果审计 180 天。运行中或 outcome_unknown 的恢复所需数据不能按普通 TTL 自动删除，进入受控保留并指定处理人；显式删除请求需先处置任务并记录删除。可按商家政策调整，但不能短于活跃恢复所需周期。以上是产品默认，不是法律合规结论。

## 8. 对外开放与接入成本边界

P0 为连接器开发提供进程内端口与 REST Bridge 参考契约。Bridge HTTP 认证采用限定连接/店铺、只读或写入范围的服务凭证，经 TLS 传输；不把本系统终端用户会话令牌转交 ERP。

P1 可增加外部处理入口：`start_support_work`（返回 work_item_id）、`get_support_work`（查结果）、`provide_support_input`（补信息）、`request_human_handoff`。HTTP/MCP 都调用同一应用服务；不得直接调用 Adapter。修改他人 WorkItem、读取其他租户、设置 actor_type=operator、传入已批准布尔值均拒绝。

本产品作为 MCP Server 与本产品作为 MCP Client 调 ERP 工具是两个独立方向。MCP 注解不充当可信风险声明；工具发现、启用和版本更新由管理员审核。P1 实施时选择协议版本、授权方式与 SDK，另做协议兼容测试；不把本期 JSON schema 宣称为已上线 MCP 服务。

新增提供商仍需完成：认证、身份/对象映射、操作语义、限额、幂等/对账、错误及契约测试。统一协议减少核心修改，不能消除每个 ERP 的适配工作。

外部资料与方案取舍见[设计依据](../research/design-basis.md)。
