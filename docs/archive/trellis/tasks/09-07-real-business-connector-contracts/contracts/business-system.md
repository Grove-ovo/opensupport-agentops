> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 附件 C：业务端口、审批与执行协议 v1.1

状态：待开发。覆盖 FR-08～12、FR-14、FR-19～21。共同字段与恢复语义继承[附件 A](system-interaction.md)，会话控制权继承[附件 B](conversation-platform.md)。本期业务写动作是提交破损售后申请，业务事实及后续资金/履约由商家系统负责；咨询和查询任务也使用统一 WorkItem。

## 1. 能力端口与事实契约

按能力拆端口，不要求一个 ERP 实现全部能力。一个连接可实现多个端口；不同连接通过配置绑定到同一店铺。方法返回通用 QueryResult 或 SubmissionReceipt，厂商的 SDK/REST/GraphQL 类型不能进入 Agent 核心。

```ts
interface OrderQueryPort {
  verifyOrderAccess(ctx: CallContext, input: OrderAccessInput): Promise<QueryResult<OrderAccessProof>>;
  findOrders(ctx: CallContext, input: OwnedOrderSearch): Promise<QueryResult<OrderPage>>;
  getOrder(ctx: CallContext, input: AuthorizedOrderRef): Promise<QueryResult<OrderSnapshot>>;
}
interface LogisticsQueryPort {
  getShipments(ctx: CallContext, input: AuthorizedOrderRef): Promise<QueryResult<ShipmentPage>>;
}
interface AftersalesPort {
  checkEligibility(ctx: CallContext, input: EligibilityInput): Promise<QueryResult<EligibilitySnapshot>>;
  findRequests(ctx: CallContext, input: AuthorizedOrderRef): Promise<QueryResult<AftersalesPage>>;
  validateRequest(ctx: CallContext, input: AftersalesDraft): Promise<QueryResult<DraftValidation>>;
  createRequest(ctx: CallContext, input: AuthorizedAftersalesCommand): Promise<SubmissionReceipt>;
  getRequest(ctx: CallContext, input: AuthorizedRequestRef): Promise<QueryResult<AftersalesSnapshot>>;
  lookupSubmission(ctx: CallContext, input: SubmissionLookup): Promise<QueryResult<SubmissionObservation>>;
}
```

`validateRequest` 是无副作用的参数/必填项检查，不创建草稿记录、不占库存、不预扣款。若厂商所谓 validate 会写入，不得映射此能力。`checkEligibility` 不存在时返回 unknown + 明确来源限制，由商家审核规则决定是否允许“待审核申请”；不得伪造 eligible=true。

### 1.1 必要业务 DTO

所有 Snapshot 带 `observation_id`、source_ref、source_kind、fetched_at、source_updated_at、source_version；timestamp/version 缺失显式为空。Snapshot 中的订单和客户引用必须经过所有权守卫后才能进入模型。

| DTO | 核心字段与规则 |
|---|---|
| OrderAccessInput | 经验证的 IdentityBinding 引用、店铺、订单 locator；不是任意客户号 + 订单号 |
| OrderAccessProof | authorized/denied/unverified、作用域、订单/客户引用、验证来源/时间、短期授权引用；失败不返回订单详情 |
| OwnedOrderSearch | 已验证 customer_ref、精确显示单号或有界时间范围、cursor/limit；不支持全店模糊检索 |
| OrderSnapshot | order_ref、customer_ref、display_number、currency、payment/fulfillment/order 状态、商品行、source 信息；金额只读 |
| OrderLine | order_line_ref、名称、SKU、购买/履约数量、已有售后占用数量或 unknown、可申请数量或 unknown；source_line_mapping_ref 用于外部履约行转换 |
| ShipmentSnapshot | shipment_ref、order_ref、涉及商品行、状态、承运商、可脱敏运单号、最近物流事实时间；“已签收”不等于“商品无破损” |
| EligibilitySnapshot | eligible/ineligible/unknown、适用操作、原因码、缺少信息、规则/来源、可申请数量或 unknown；不声称资金执行资格 |
| DraftValidation | valid、missing_fields、field_errors、unsupported_semantics；不得把资料不全交由 LLM 补造 |
| AftersalesSnapshot | request_ref、order_ref、行及数量、申请类型、source_status、标准状态、客户可见编号、外部操作台链接引用、更新时间和版本 |
| SubmissionObservation | found_unique/not_found_yet/ambiguous/confirmed_not_applied/unknown、关联的资源/操作、观察时间和依据 |

标准售后状态为 `requested / in_review / approved / rejected / processing / completed / cancelled / unknown`。这是外部记录状态投影，不等于本系统 Command 状态；它们也不能按枚举顺序机械排序。外部 approved 不能由本系统批准提交推导，completed 不能推导退款到账。

### 1.2 新鲜度与可用性

普通查询可用最多 300 秒缓存，但必须展示来源与 fetched_at；不能把缓存读取时间更新成 live。外部 source_updated_at 很早不必然过时，例如已签收的历史物流事件；判断依据是最近真实获取时间与该数据类型的更新规则。

业务写之前必须 live 查询订单状态、所有权、商品可申请数量和已有售后，成功观察到提交之间默认不超过 30 秒；超过则复核。接口源更新时延未知时显示“不保证实时”，不能假定零延迟。支持条件写时传 expected_version/ETag；不支持时采用即时复核并记录仍存在的外部并发窗口。

失败不可回退 `mock_orders` 或旧模拟工具。多个事实源不一致、必要查询不可用或可申请数量无法确认时，默认暂停提交并交人工；是否允许人工在明确核验后继续，由单独受控证明记录决定，不能只勾选一个“忽略错误”。

## 2. 客户、订单、商品的身份与权限

1. 可信身份来源可以是商家认证账号的服务端映射，或授权运营完成核验后保存的证明。客户提供订单号、聊天联系人邮箱、LLM 提取结果只是查询线索。
2. findOrders 仅在已验证 customer_ref 对应的订单集合中检索，最多返回 20 条分页候选；多候选要求选择，不能拿第一张订单执行。
3. getOrder/物流/已有售后查询都要求同店铺的访问证明。Adapter 应用提供商过滤条件或可信所有权核验，未经核验的订单明细不进入模型/客户响应。
4. 跨订单系统和售后系统使用可信 order/customer/line 映射；订单行 ID、履约行 ID 和 SKU 不等价。映射缺失返回 mapping_required，不允许用相同 SKU 猜测目标商品行。
5. 核心从调用主体和连接权限计算 scope；忽略模型或事件提供的 permissions、operator_id、approved。客户消息不获得管理员或写工具权限。
6. 人工选择/修正映射要记录 actor、方法、证据和范围，不能通过“人工批准”跨越租户边界。默认身份绑定有效 24 小时，执行前检查未撤销；商家已认证会话可使用其更短的有效期。
7. 商品行和数量需明确：首期只处理一个商品行、正整数数量，且不超过经复核的可申请量。一个订单多个包裹必须显示对应关系；不能把部分签收当全单签收。

## 3. 创建申请语义与标准 Bridge

### 3.1 唯一首期写能力

操作名：`aftersales.request.create`。语义：**把已核实的破损问题及材料登记为待商家后续审核的售后申请**。

必须产生一个可查的申请记录；不能隐式批准退款、创建已批准退货、调整库存、自动安排换货出库或扣款。适配器必须声明 `effect=submit_for_review` 并提供实际接口副作用证据。无法符合时返回 capability_unsupported，保留人工处理入口。

规范申请意图必填：客户/订单/商品行映射、数量、reason_code=product_damaged、破损描述、材料引用（按商家规则）、原会话/WorkItem 关联、稳定 external_request_key。此键在本系统唯一，不代表所有原生 API 支持远端幂等；厂商能否携带/查回/唯一约束该键分别声明，Bridge 则须满足 §3.2。`resolution_preference` 可记录 review_only/refund/replacement，表示客户诉求而非执行指令；默认 review_only。金额、运费/补货费与退款执行参数不在本期写 schema 内。

Profile 必须区分 case_type=product_damaged 与实际业务申请类别。某系统只支持 return_request 时，仅在客户明确申请退货、且商家规则允许的场景启用；不能把换货/仅退款诉求静默改成退货。

材料处理：第一期支持最多 5 个 JPEG/PNG、每个 ≤ 10 MiB；超限或其他类型交运营处理。附件来自已认证的会话/材料上传边界，记录内容哈希、所有者、类型、大小及保留期；下载校验 MIME、大小、授权和允许主机，不跟随到非允许地址，不能让模型传任意 URL。批准前核验材料可读并固定哈希；需要向业务系统复制时，只能在批准后执行。

商家规则与 Profile 固定 evidence_mode：external_attachment / authenticated_reference / internal_review_record。第三种只表示材料在本系统由有权人员审核并留证，须明确允许且在审批页展示“外部申请不附图片”；若商家要求外部后续审核人员必须取得图片，则不可用此模式代替。受控链接须登录鉴权，不把公开下载 URL 或凭证塞入备注。材料必传而无对应外部能力时关闭该场景，不能静默丢弃证据。

若外部要求先上传文件，上传是计划内子步骤，使用稳定 upload key 并记录文件引用；成功上传后主申请失败仅可清理该任务新建且未关联的文件（提供商支持且清理规则已授权时），不能删除原客服附件。上传/材料变更不能绕过计划哈希；暂时不可访问则停止申请。

### 3.2 标准 REST Bridge 参考映射

这组接口供商家自研适配层实现；现成 ERP 可由本系统 Adapter 直接转换为原生 API，不要求它提供下列 URL。Bridge 只接受附件 A 定义的连接/店铺范围内的受信服务凭证。

| 方法与 Bridge 路径 | 通用能力 | 返回 |
|---|---|---|
| `POST /v1/order-access/verify` | 核验客户与订单归属 | 200 access proof 或安全拒绝 |
| `GET /v1/orders?customer_id=...&cursor=...` | 已验证客户范围内订单列表 | 200 OrderPage |
| `GET /v1/orders/{id}` | 订单详情 | 200 OrderSnapshot；必须验证访问范围 |
| `GET /v1/orders/{id}/shipments` | 物流 | 200 ShipmentPage |
| `GET /v1/orders/{id}/aftersales-eligibility?line_id=...&quantity=...` | 资格事实 | 200 EligibilitySnapshot |
| `GET /v1/orders/{id}/aftersales-requests` | 查已有申请与冲突 | 200 AftersalesPage |
| `POST /v1/aftersales-requests/validate` | 无副作用草案校验 | 200 DraftValidation |
| `POST /v1/attachments`（可选） | 计划批准后的材料上传 | 201 外部材料引用；独立子命令和幂等键 |
| `POST /v1/aftersales-requests` | 创建待审核申请 | 201 + 资源引用，或 202 + 可核验操作/请求引用 |
| `GET /v1/aftersales-requests/{id}` | 查回申请与后续状态 | 200 AftersalesSnapshot |
| `GET /v1/operations/{id}` 或 `GET /v1/operations?request_key=...` | 提交对账 | 200 SubmissionObservation |

分页必须返回 next_cursor/has_more；不分页的提供商需声明上限，不能默默截断已有售后导致查重失效。接口的 200/201 不自动覆盖其中业务错误；例如 GraphQL HTTP 200 的错误必须由原生 Adapter 转成稳定错误码。

创建请求：`Authorization` 使用独立执行服务凭证，`Idempotency-Key` 为稳定逻辑键，`X-Request-Id` 为本次传输 ID。示例为脱敏测试值，不可当成真实账号：

```json
{
  "schema_version": "1.0",
  "command_id": "cmd_demo_1",
  "external_request_key": "agentops:work_demo_1:action_1",
  "store_scope_id": "store_demo",
  "customer_id": "customer_9",
  "order_id": "order_100",
  "request_kind": "damage_review",
  "items": [{ "order_line_id": "line_1", "quantity": 1 }],
  "reason_code": "product_damaged",
  "description": "客户报告商品破损，材料已由运营复核",
  "resolution_preference": "review_only",
  "evidence": [{ "attachment_id": "file_demo_1", "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }],
  "preconditions": { "order_version": "v8", "eligibility_observation_id": "obs_demo_7" },
  "source": { "work_item_id": "work_demo_1", "conversation_reference": "conversation_link_demo" }
}
```

同一 `connection + operation + Idempotency-Key`、相同规范参数返回原操作/资源；同 key 不同参数返回 409 idempotency_conflict。传输 request_id、重试时间和密钥轮换不参与语义参数哈希。Bridge 对该能力必须提供 native_key 或 unique_external_reference，固定并公示保留时间（默认至少 7 天）；超出窗口未知结果不自动重试。

同步创建响应示例（随后仍要 getRequest 确认）：

```json
{
  "schema_version": "1.0",
  "command_id": "cmd_demo_1",
  "submission_status": "applied",
  "external_request_key": "agentops:work_demo_1:action_1",
  "operation_id": null,
  "resource": {
    "id": "as_demo_88",
    "status": "requested",
    "source_status": "PENDING_REVIEW",
    "customer_visible_number": "AS-DEMO-88"
  },
  "observed_at": "2026-09-07T01:05:00Z"
}
```

原生 Adapter 把类似响应转换为 SubmissionReceipt；201/资源引用意味着已观察到创建，Command 先进入 confirming，查回匹配订单/商品/数量/申请类型及该 Profile 可验证的提交关联后才记 succeeded。支持请求键的系统还必须核验请求键；不能回显键的系统用本次可信响应绑定的资源 ID 查回，不得声称按键确认。响应丢失后仅靠相同订单/数量匹配不足以证明归属，需充分关联证据，否则人工核对。仅能提交、无申请查回能力的系统不通过首期真实闭环准入。

### 3.3 提供商语义示例

若未来选择 Shopify，需评估其待审核退货请求能否承载本商家的破损场景；不能把 `returnCreate` 直接映射为“提交待审核申请”，它面向已经批准的退货。`returnRequest` 才具有 REQUESTED/后续审核语义，但仍需验证权限、履约行映射和恢复能力。[returnRequest](https://shopify.dev/docs/api/admin-graphql/latest/mutations/returnRequest)、[returnCreate](https://shopify.dev/docs/api/admin-graphql/latest/mutations/returnCreate)

此示例不是厂商选型，也不意味着所有“售后申请”都等价于“退货申请”。接任何 ERP 都需要一份 operation → 原生接口 → 副作用 → 返回状态 → 对账方法的映射表。

按 2026-09-07 的官方文档核对，Shopify latest 标为 2026-07；候选适配器应固定具体版本。returnRequest 输入未列出幂等键或图片附件字段，不能假定通用请求字段可原样转发；商品行需映射为 fulfillmentLineItemId，破损原因按该版本的原因定义映射，customerNote 有长度限制。材料模式、未知结果核对路径及不发送费用字段均需冻结 Profile 并实测。详见[测试选型与字段缺口](../research/first-business-system.md)，不在本次文档中标为已支持。

## 4. 业务方案审批

### 4.1 ActionPlan 快照

计划包含：`plan_id/version`、work_item/trace、case_type、conversation_ref、store/target connection、identity/order/line refs、明确 action 列表、业务参数哈希、材料哈希、事实 observation refs、policy/tool/connector/config/mapping 版本、会话 generation/ownership_epoch、风险原因、前置条件、审批角色、有效期、条件通知模板。

业务写计划首期最多一个 `aftersales.request.create` 主动作及其材料/通知子步骤。查询复核是执行前置步骤；独立补查按 §4.4 人工指令执行，不要求每次查询建立业务写计划，也不能把审批写成任意工具执行列表。用户看到的参数必须与请求 schema 的语义参数对应；不能只展示一句“建议同意售后”。

普通咨询/查询的待发回复沿用不可变 public_reply 快照，并补充 WorkItem、当前会话版本和来源引用；由 conversation.reply.approve 批准，使用 ask_customer/send_reply_once 等回复服务。pending_action_kind=reply 时 UI 不展示业务提交按钮。回复审批与 business_action_plan 明确区分，历史 v0 public_reply 仍只能发送原快照。

审批单状态：`pending → approved / rejected / expired / superseded`。人工接管/关键变化可使待处理方案 superseded；已经 approved 的授权保存历史，但可被撤销或因过期/变化不可执行，不能改写为从未批准。

### 4.2 审批 API 与角色

| 接口 | 请求与行为 |
|---|---|
| `GET /api/v1/work-items/{id}/plans/{plan_id}` | 授权运营读取方案、版本、证据与提交边界 |
| `POST /api/v1/work-items/{id}/plans/{plan_id}/revise` | expected_version + 显式修改字段 + 幂等键；生成新版本，旧待审批单失效 |
| `POST /api/v1/approvals/{approval_id}/decisions` | expected_plan_version、expected_snapshot_hash、approve/reject、说明、幂等键；actor 从登录身份读取 |
| `GET /api/v1/commands/{command_id}` | 返回执行、外部确认与通知状态，不用审批状态代替执行结果 |
| `POST /api/v1/commands/{command_id}/reconcile` | 仅触发只读查回，不能暗中重新提交申请 |
| `POST /api/v1/commands/{command_id}/reconciliation-decisions` | 有权限人员登记外部核对证据与结论；不能只填 succeeded 布尔值 |

权限至少拆为 `connections.manage`、`business.read`、`aftersales.propose`、`aftersales.approve`、`business.execute`（服务主体）、`conversation.reply.approve`、`conversation.control`、`work_items.manage`、`operations.reconcile`。第一期不强制双人审批；同一运营能否同时修改和批准取决于商家赋权，但客户、LLM、MCP 调用者不能冒充运营审批。管理任务/恢复会话不包含业务批准权。UI 深链接需要登录及 tenant 校验，不用 URL 随机 ID 代替权限。

批准使用 CAS，一次批准事务生成一个授权和一个主命令/Outbox；并发点击返回原结果或状态冲突，不重复生成命令。业务批准返回 202 + command_id + queued，禁止直接返回“售后成功”。拒绝不调用 ERP。

### 4.3 有效期与变更

- 默认方案/审批待办有效期 24 小时；批准后首次提交有效期 15 分钟，且不超过身份/连接授权有效期。超时需重新复核、必要时重新审批。
- 改店铺、系统、订单、商品、数量、原因、材料、操作类型、关键业务规则或条件回复内容：旧计划不能执行，必须新版本、新授权。人工修改后“批准”可在同一页面完成，但必须显示新快照并记录新批准动作。
- 写前 live 复核产生新 observation；对批准时固定的前置条件逐项比较。只更新时间且业务事实未变可继续并记录新证据；数量/状态/身份/已有申请变化则 precondition_failed，WorkItem 进入 needs_attention，reason_code=reapproval_required。这是原因码，不是独立状态；形成新方案后再到 waiting_approval。
- 新客户信息与控制权变更使 generation/epoch 不匹配：未提交前暂停复核；相关事实改变则新审批，不允许静默套用旧快照。
- 真实请求已发出后，审批过期、拒绝新方案或暂停机器人不撤销既成副作用；继续对账。重试只允许恢复原 key/原参数的同一意图，不允许以“授权过期”为由丢弃远端结果。
- 发送条件模板在审批页提前展示，变量只能来自允许的结果字段。之后由 LLM 重新自由生成的新文本不继承该批准，须再经过当前模式/回复审批。

generation 变化一律先停止旧快照发送并刷新上下文，但不意味着每句“谢谢”都改业务授权。核心记录相关性复核结论；只有与目标/材料/事实/承诺无关且控制 epoch 不变时，才可在保留原审批快照的情况下记录新的执行观察继续。模型单独判“无关”不够；涉及撤回、歧义或字段冲突时保守重拟。接管或恢复造成 epoch 改变时，未提交计划必须重新审阅，不沿用此例外。

### 4.4 人工指令接口与恢复记录

产品动作和停止点以[主 PRD §5.5](../prd.md#55-规则表二人工指令与恢复)为准。运营入口使用本系统已认证会话及 CSRF 防护；服务端绑定 tenant/actor，外部消息/MCP 调用者不能自行声明审批身份。

| 接口 | 请求与响应规则 |
|---|---|
| `POST /api/v1/work-items/{id}/instructions` | Idempotency-Key、expected_work_item_revision、instruction_type、类型限定参数、continue_until；接受前校验权限、状态和计划，持久化后返回 202 + instruction_id、状态、停止点；不返回业务成功 |
| `GET /api/v1/work-items/{id}/instructions/{instruction_id}` | 返回输入快照、执行步骤、已产出事实/方案/命令/消息引用、等待原因、下一步及操作者；按 tenant 和任务权限过滤 |
| `POST /api/v1/work-items/{id}/instructions/{instruction_id}/cancel` | expected_revision + 原因 + 幂等键；仅取消尚未执行步骤，已发写命令继续核对；不能谎报整体撤回 |
| `POST /api/v1/work-items/{id}/transitions` | work_items.manage；显式 close/reopen/merge、expected_revision、理由、目标引用/证据、幂等键；受主 PRD §5.6 的未知副作用、误关重开与跨对象守卫约束 |

instruction_type 白名单为 query_facts、ask_customer、revise_plan、approve_plan、reject_plan、take_over、execute_once、send_reply_once、resume_automation、reconcile、retry_notification、close_work_item，分别对应 HC-01～12。核心静态映射每种指令的能力、权限与合法停止点；没有 arbitrary_tool、raw_http 或直接设置 succeeded 的类型。

approve_plan / execute_once 使用同一个业务审批事务；revise_plan / reject_plan / reconcile 复用 §4.2 服务。指令入口与旧审批入口共用 plan/action 唯一约束，不能产生两份授权。close_work_item 与 transitions.close 共用状态服务。take_over / resume_automation 使用会话控制服务，conversation.reply.approve 不能代替 conversation.control。

query_facts 仅允许 order.get、logistics.get_shipments、aftersales.find/get、aftersales.check_eligibility 等已发布只读操作，参数为已核验引用；不开放全店扫描。请求示例：

```json
{
  "expected_work_item_revision": 7,
  "instruction_type": "query_facts",
  "parameters": {
    "operation": "logistics.get_shipments",
    "authorized_order_ref": "order_access_demo_7"
  },
  "continue_until": "facts_ready"
}
```

Instruction 保存 instruction_id、work_item_id、actor/权限依据、原始输入安全引用、规范参数/哈希、预期任务/计划/会话版本、checkpoint、continue_until、deadline、步骤结果、关联 command/message、revision 及状态 queued/running/waiting_customer/waiting_external/completed/failed/cancelled。completed 仅表示此指令抵达指定停止点，不自动关闭 WorkItem。审批和会话写的预期 generation/epoch/快照哈希为必填，不能用此查询示例省略写授权字段。

稳定幂等范围为 tenant + work_item + Idempotency-Key；相同 key/参数返回原指令，不同参数为 409。expected revision 冲突为 409 state_conflict，越权为 403，非法类型/参数为 422；不创建可执行意图。同 key 重投须返回已有结果，而非因任务 revision 已推进错误地再执行。业务执行权限在真正写前再次核验。

ask_customer 的 continue_until 固定为 facts_ready：先发送批准的问题，持久化 question_ref 和字段白名单后等待，回答到达只恢复收集/白名单读取并形成草案。缺资料继续等待或交人工，不能擅自新增一轮公开补问。HC-04/07 的停止点为申请查回及明确批准的子步骤，HC-08 为原平台创建本条消息；新业务承诺必须另行授权。

恢复使用不可变指令输入、持久化步骤与已保存外部结果；完成的查询/写入不因 worker 重启而全部重跑。业务写结果不明保持 waiting_external 并给 WorkItem 标 needs_attention；取消指令或到期不能丢弃对账工作。补查若与正在执行的申请并行，只新增观察，不改在途命令；查出冲突则通知运营。

## 5. 执行状态、冲突与补偿

### 5.1 独立状态对象与任务结束

| 对象 | 状态/作用 |
|---|---|
| WorkItem | collecting、waiting_customer、waiting_approval、executing、waiting_external、needs_attention、closed；表示本次咨询/查询/申请问题的进展；closed 必填 resolution_code |
| Instruction | §4.4 的执行状态；表示一次人工命令是否抵达指定停止点，不等于整个问题处理完 |
| Command | queued、preflighting、sending、awaiting_external、confirming、outcome_unknown、succeeded、failed、blocked、cancelled_before_send |
| AftersalesRecord | requested/in_review/approved/rejected/processing/completed/cancelled/unknown；外部后续业务生命周期 |

WorkItem 的进入/退出、归并、时限、责任人与闭合条件统一按[主 PRD §5.6](../prd.md#56-规则表三任务生命周期)，不得另实现一套只覆盖申请成功的终态。closed/application_submitted 要求申请创建已核验且有实际通知证据，**不是售后办结**。业务成功但消息仍失败时 WorkItem=needs_attention，Command=succeeded；人工明确接单且业务结果已知可按 manual_handoff 交接，但不能伪装成已通知。未解决的业务/投递 outcome_unknown 不得关闭任务。

咨询可按 answered 关闭；无响应、撤回、明确不办理、Shadow 草案分别用不同 resolution_code。人工拒绝方案进入 needs_attention/approval_rejected；关键参数或事实变化进入 needs_attention/reapproval_required，重新拟案才进入 waiting_approval。这些原因码与状态分列存储。既有 Trace、外部 completed、Command.succeeded 不按新任务枚举改写历史。

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> preflighting
    preflighting --> blocked: 前置条件或授权不满足
    preflighting --> sending: 新鲜事实与授权通过
    queued --> cancelled_before_send: 取消且尚未开始外部提交
    preflighting --> cancelled_before_send: 取消抢先于发送边界提交
    sending --> awaiting_external: 外部受理且可查询
    sending --> confirming: 返回申请引用
    sending --> outcome_unknown: 结果不明或崩溃恢复
    sending --> failed: 证明未创建且拒绝
    awaiting_external --> confirming: 查到申请
    awaiting_external --> outcome_unknown: 超过自动跟踪期限
    awaiting_external --> failed: 外部确认未创建并失败
    confirming --> succeeded: 查回内容匹配
    confirming --> outcome_unknown: 查回缺失或冲突
    outcome_unknown --> confirming: 核对找到唯一申请
    outcome_unknown --> failed: 有证据确认未创建
```

图中为主路径；同 key 安全重试是同一命令的新 attempt，不把终态改回 queued。blocked 不自动获得重试权限：解决后新计划/授权产生新的合法命令；旧命令保留。旧成功/未知命令未完成核对前不能以新命令重复申请。

进入 sending 与取消采用同一持久化 CAS 边界；sending 已被领取后不能仅凭客户端请求取消就记 cancelled_before_send，应按已发送可能性保守核对。会话投递和材料子命令遵守同样规则。

### 5.2 执行前置条件

必须同时满足：店铺路由固定、连接写权限生效、能力语义符合、审批/身份未失效、会话控制上下文有效、商品/数量有效、材料完整可读、live 业务复核通过、没有冲突申请、限额/预算允许。任一失败记录清晰原因和责任人，外部主写调用数为 0。

本地对 tenant + store + order + line 的活跃申请建立串行冲突检查，审批前和提交前查询外部已有申请。已有同问题申请优先关联并查询进度；另一项未完成/结果未知的申请占用数量不明时停止新提交。相同投诉跨会话不能绕过此检查。

外部人工可能在本系统检查之后创建申请；有外部条件写/幂等/唯一约束则使用，没有则记录竞态限制并在查回时检测冲突。模型不能通过换商品别名、改 key 或创建新 WorkItem 绕过限制。

### 5.3 失败处置

| 场景 | 产品行为 |
|---|---|
| 业务拒绝申请，例如订单已关闭、数量不足 | 不把规则拒绝当网络故障重试；显示真实原因，交运营修正方案 |
| 2xx 缺资源 ID、响应格式错误、网络超时 | outcome_unknown；先查询，不能回复已创建或直接再次提交 |
| 回执关联其他店铺/订单/商品 | 隔离并告警；不写回错误客户，当前命令待核对 |
| 创建已证实，但记录回写数据库失败 | 从预存命令/key 恢复查回，不能生成新 key 重做 |
| 售后创建成功，内部备注/公开回复失败 | 只补投通知；运营看到外部申请已存在 |
| 人工核对明确已创建 | 登记匹配资源、核验字段、证据和 actor，推进 confirming/succeeded |
| 人工无法确认是否创建 | 保持 outcome_unknown，禁止普通“重试”按钮；分派跟进 |
| 有权人员核对并有证据证明未创建 | 终结原命令为 failed；如仍需申请，重新复核并批准新计划/命令；旧终态不重置、旧请求不再在飞行 |
| 客户在提交前撤回 | 取消未提交命令或使授权失效，记录取消原因 |
| 客户在提交后撤回 | 标记撤回诉求，通知人工在外部系统处理；本期不调用未经设计的撤销 API |

“确认未创建”必须有外部终态、唯一请求查询或商家核查的充分证据，并确认不存在仍在执行的旧请求；仅搜索一次没找到不是充分证据。无法证明时保持 outcome_unknown。

不存在跨系统数据库回滚。外部申请取消、退款撤销等补偿均有独立业务语义，不在首期授权里；不得用通用“回滚”自动调用。

## 6. 工具层集成与当前代码迁移

- 将现有 MockBusinessRepository 实现成显式 mock provider 的端口实现；真实模式由 ConnectionRegistry 注入真正的 Order/Logistics/Aftersales Adapter，核心不 import Mock 类。
- 现有 get_order_status/get_logistics_status 可保留工具别名，输出转换为带来源的业务 DTO。check_refund_eligibility 不能被误标为资金执行许可；售后申请使用新能力名和新 schema。
- create_refund_request_dry_run 永远保持无副作用，不能修改配置后原地变成真实 createRequest。模型可调用提议/查询工具，真正写调用由批准后的执行服务调度。
- ToolManifest 增加输出 schema、操作语义、scope 来源、连接 Profile、结果恢复策略；risk/retryable/idempotent 注解不是最终安全判定。输入 output schema 验证在模型外执行。
- 现有 ApprovalSnapshot.generated_action=public_reply、ApprovalActionResult 中的 Chatwoot 回执保留为旧协议版本，新增 business_action_plan 类型。旧回复批准不迁移成业务授权。
- 使用持久化 WorkItem/ActionPlan/Command 关联已有 Trace；Trace 的 replied/private_noted 终态只是单次运行结果，不能复用为跨天业务工作流是否完成的唯一字段。

## 7. 首个真实提供商的准入表

| 必须回答 | 通过条件 |
|---|---|
| 怎么确认客户与订单属于同一店铺、同一主体 | 可验证身份映射和订单所有权；不能只依赖显示单号 |
| 商品行与履约行如何映射 | 稳定字段、拆包/数量语义清晰，映射样本已测试 |
| 写接口是否只创建待审核申请 | 有官方语义/商家确认及沙箱副作用检查；不会额外退款、出库或批准 |
| 如何识别重复和未知提交结果 | 提供实际幂等范围/保留期、请求引用、查回方法与一致性窗口；无幂等则明确人工恢复限制 |
| 如何获取外部状态 | 至少可查申请；异步受理必须有操作或唯一请求查询路径 |
| 材料如何传递 | 支持的类型、上传/引用、访问控制、有效期、失败处置明确 |
| 如何撤销权限和停用 | 读写 scope、凭证轮换、店铺停用与进行中任务处理可测试 |
| 如何证明已接通真实系统 | 指定 API 版本、沙箱记录、远端编号、对照查询、审批记录与会话回写证据 |

任一关键项不符合，应收紧能力或选择其他提供商；不能为“已经支持某 ERP”这个标签牺牲协议语义。
