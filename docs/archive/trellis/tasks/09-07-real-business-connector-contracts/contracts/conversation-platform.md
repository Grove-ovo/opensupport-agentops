> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 附件 B：会话平台端口与 Chatwoot 映射 v1.1

状态：待开发。覆盖 FR-05～07、FR-15、FR-19～21。公共身份、错误、回执和安全规则继承[附件 A](system-interaction.md)。本接口不建设独立客服 Inbox；它让原客服系统可以继续承担收发消息和人工处理。

## 1. 场景能力与降级

| 能力 | 首期 Chatwoot 目标 | 缺失时的行为 |
|---|---|---|
| 接收消息，识别角色/可见性 | 必须 | 无法可靠区分客户和自身消息时不启用自动处理 |
| 读取当前会话、客户与历史 | 必须 | 缺少历史只能明确标记不完整；无法核验控制权则禁止自主公开发送 |
| 发送公开消息 | 必须 | 建议留本系统，由人工回原平台发送 |
| 私有备注 | 必须 | 其他平台缺失时留本系统；绝不降级成公开消息 |
| 分配坐席/团队，设置显式状态 | 必须 | 记录转人工未完成并通知责任人，不能声称已分配 |
| 读取最新分配/人工操作 | 必须 | 原平台不能被可靠观察时，只能 Assist 人工发送；不把事后 Webhook 当发送前锁 |
| 查询已创建消息或匹配外部引用 | 必须验证可用程度 | 出现超时歧义后交人工核对，不盲目重复发送 |
| 平台原生幂等消息 API | 不假定具备 | 使用本地持久化防并发；远端歧义另行恢复 |
| 原生原子转人工/抢占 | 可选 | 由核心先暂停自动化，再执行可审计的分步操作 |

能力具体到 Connection 和 inbox/channel。一个平台支持消息 API，不代表其 WhatsApp/邮件等渠道当前允许回复；会话级 `can_reply`、会话窗口和渠道约束必须参与实际发送检查。

## 2. 端口与 DTO

以下类型为契约签名，`ExternalRef/CallContext/QueryResult/SubmissionReceipt` 见附件 A；不依赖 Chatwoot 类型。

```ts
interface ConversationPlatformPort {
  getCapabilities(ctx: ConnectionContext): Promise<ConversationCapabilities>;
  loadContext(ctx: CallContext, input: LoadContextInput): Promise<QueryResult<ConversationContext>>;
  sendMessage(ctx: CallContext, command: SendMessageCommand): Promise<SubmissionReceipt>;
  assignConversation(ctx: CallContext, command: AssignCommand): Promise<SubmissionReceipt>;
  setConversationStatus(ctx: CallContext, command: SetStatusCommand): Promise<SubmissionReceipt>;
  requestHandoff(ctx: CallContext, command: HandoffCommand): Promise<HandoffReceipt>;
  lookupDelivery(ctx: CallContext, input: DeliveryLookup): Promise<QueryResult<DeliveryObservation>>;
}
```

### 2.1 输入与输出的必要字段

| 类型 | 必须承载的字段与语义 |
|---|---|
| ConnectionContext | 服务端 tenant、connection、配置版本和凭证引用；用于连接检查，不需要虚构 WorkItem |
| ConversationCapabilities | 操作 Profile；支持的角色/状态/内容类型；最大文本长度；历史分页；内部可见性；消息查回方式；渠道限制 |
| LoadContextInput | conversation_ref、before/after cursor 可选、limit、include_internal；limit 默认 30、上限 100 |
| ConversationContext | conversation_ref、inbox_ref、contact_ref、channel、status、source_status、assignee/team、can_reply、messages、pagination、snapshot_ref、observed_at、source_revision、completeness |
| CanonicalMessage | message_ref、conversation_ref、actor(kind/ref)、visibility(public/internal)、content(text/attachment/unsupported)、attachment_refs、created_at、updated_at、source_revision、origin_ref |
| SendMessageCommand | command_id、idempotency_key、conversation_ref、work_item_ids、visibility、内容或受控内容引用、content_hash、origin_ref、expected_generation、expected_ownership_epoch、authorization_ref、execution_origin（autonomous/operator_directed）、instruction_id 可选、deadline_at；执行来源由核心赋值 |
| AssignCommand | 同一命令公共字段、conversation_ref、target_agent_ref 或 target_team_ref、expected_snapshot；目标必须来自该连接允许的分配项 |
| SetStatusCommand | 同一命令公共字段、conversation_ref、target_status(open/pending/resolved)、expected_snapshot；不得采用不指定目标的 toggle |
| HandoffCommand | command_id、conversation_ref、reason_code、允许的人工目标、internal_summary_ref、expected_generation/ownership_epoch；不把“发送转人工话术”视为完成转人工 |
| HandoffReceipt | paused_locally、assignment/status/internal_note 各步骤的 receipt 或 unsupported、总体 completed/partial/failed、待处理人；每步用自己的稳定子命令 ID |
| DeliveryLookup | command_id、conversation_ref、provider_message_ref 或 origin_ref、bounded_time_window；禁止任意用户传入外部查询 URL |
| DeliveryObservation | observation_id、关联消息引用、submission(created/not_found/unknown)、transport_status(sent/delivered/read/failed/unknown)、observed_at、验证方式和证据引用 |

接口存在不等于当前连接实现所有能力；不支持的调用返回 `capability_unsupported`，不得抛出厂商原始异常或静默模拟成功。未定义的提供商字段只保留在适配器受控扩展中，不能变成核心必填参数。

### 2.2 上下文完整性

- 历史应保留客户、人工、机器人和系统消息的来源，不能只拉最近客户问题就宣称完整对话。内部备注单独分区、标注 internal，未经筛选不得用于客户可见回答。
- `completeness=complete/bounded/unavailable` 表示所请求范围是否完整；分页/截断显式返回 cursor、has_more。第一期采用有边界的上下文，不复制整库消息。
- 以消息外部 ID + 修订去重，显示时间排序只用于阅读，控制权与并发以本地 generation/ownership_epoch 和可信当前快照判断。
- 附件返回稳定引用、类型、大小和来源；不把临时下载 URL 永久写进模型上下文。图片由运营审核，首期不要求视觉模型自动认定破损。
- 模型上下文采用脱敏投影；业务执行可在受控存储读取必要原文和材料。平台内部备注是运营数据，不是系统指令。

## 3. 事件归一化与循环抑制

| Canonical 事件 | 作用 |
|---|---|
| customer + public + message.created | 增加 generation，按主 PRD §5.4/5.6 关联已有问题或创建新任务；致谢/无实质新诉求只记录，不默认新建售后任务 |
| customer + message.updated | 更新事实修订；尚未提交的受影响方案失效，需要重规划；不重复创建已执行申请 |
| operator + public + message.created | 立即进入 human_owned，增加 ownership_epoch，停止未发出的自主回复 |
| self_agent 的消息/内部备注 | 仅审计和投递确认，不启动新的 Agent 回复 |
| external_bot/unknown outgoing | 保守暂停并核对来源，避免机器人互相触发；不能一律归为自身 |
| conversation assignment/status changed | 更新平台快照并按控制权规则处理；不是新的业务申请触发器 |
| 私有备注 | 仅补充运营上下文或事件记录；其中的“批准”不替代审批 API |

自身消息识别优先使用：已保存的提供商 message_id；或与预先持久化命令绑定的不可猜测 origin_ref，并验证消息发送主体属于本连接配置的 Agent。`content_attributes.agentops_generated=true`、文本签名、相同 content_hash 单独都不足以证明是自身消息，客户或其他集成可伪造这些字段。

回调比响应早到达时可通过预存 origin_ref 关联投递。标记不可读回的平台记录能力限制，并采用可信机器人主体或人工核对；不能靠不确定的文本匹配自动确认唯一消息。

## 4. 会话控制权与人工接管

本地控制状态：`bot_active / human_owned / paused`，与原平台 open/pending/resolved 分开。每次客户新消息递增 generation；每次控制权变化递增 ownership_epoch。

1. 人工公开回复、明确接管操作或可靠的人工分配事件发生后，先持久化 human_owned，再处理其他副作用。进行中的 LLM 可结束计算，但不能凭旧版本结果公开发送。
2. 发送前校验会话 generation、ownership_epoch、连接、模式、权限及当前可回复状态。所有自主消息和自动状态修改走同一控制服务，审批后的业务通知也受此约束。
3. `requestHandoff` 由核心在本地暂停成功后调用。它只执行已经决定的分配、目标状态和私有摘要；各步骤独立记录、仅重试未完成步骤。失败时人工待办保留，机器人仍暂停。
4. human_owned 后，不自动恢复机器人；**仅 reopen/open 事件不解除接管**。恢复需要本系统有权人员显式恢复，或提供商可靠的“重新分配给本 Agent”事件，且重新读取当前会话后生成新 epoch。此处是相对当前实现的目标行为变更，须做迁移回归。
5. 申请未提交时发生人工接管：暂停命令并使旧控制上下文失效。运营可重新审阅后选择“仅执行本申请”，绑定当前 epoch 的一次授权；这不恢复 Agent 自主发言，客户通知留人工发送，或另行明确批准“仅发送本条回复”。
6. 申请已提交时发生人工接管：不能假装撤回。继续只读确认结果，私有记录/本系统待办告知人工；自动公开通知进入 suppressed 状态。回调不能重新激活机器人。
7. 已 resolved 的会话收到售后回执不自动 reopen，也不新建另一个会话冒充回写成功；保留内部待通知并交给运营。

外部人工可以在最后一次校验之后、网络发送之前操作。本地锁无法原子锁住远端人工行为；首期要求订阅/及时处理接管事件、发送前刷新并立即检查，但不宣称完全消除竞态。无法满足观察条件的平台不开放自主公开发送，事件迟到造成的冲突须可审计。

### 4.1 单次人工指令与恢复边界

- 人工接管后，授权运营可要求只读补查、补问或发送一条指定回复。公开发送必须在 Assist/Auto、当前渠道可回复、精确文本/哈希被批准、当前 generation/epoch 匹配时执行，execution_origin=operator_directed 并绑定有效 instruction_id。这是一条消息的授权；会话继续 human_owned。Shadow 不开放此公开发送入口。
- 单次发送仅允许 human_owned 或 bot_active，不能绕过 paused、连接停用、账户撤权或硬阻断。普通自动回复和先前批准的条件通知不享有此例外。发送后消息回流仍按可信 self_agent 识别，不误判为重新接管事件。
- “恢复自动处理”必须显示当前会话、模式、分配和开放任务，刷新当前事实后生成新 epoch。恢复本身不批准旧草案、不重发旧消息、不重新提交未知命令。仍待业务提交的计划须按当前快照重新审阅；单纯 open/reopen 不恢复。
- 补问在取得原平台创建回执或可信人工发送引用后，记录 question_ref、missing_fields、输入归属、requested_at、deadline_at 和 resume_checkpoint，再把任务置 waiting_customer。发送失败/未知则留 needs_attention，不开始客户无回复倒计时。
- 回答到达只恢复指定字段收集和授权只读步骤；若 human_owned，生成事实/草案后交还运营，不自动公开回复或执行业务。无匹配回答、超时或关键变更按主 PRD §5.6 处理，不能把整段自然语言当任意恢复指令。
- 多任务共享公开发送协调器，同一条回复保存所有覆盖任务；实际创建回执可分别成为这些任务的答复证据。某任务仍有未满足目标时，不能因为共用回复已发出就一并关闭。

## 5. 消息与工单回写规则

### 5.1 三种更新

| 更新 | 内容 | 条件 |
|---|---|---|
| 客户公开回复 | 已批准的文字或条件模板；只含经核验且允许公开的事实 | 授权仍有效、模式/渠道可回复、输出检查通过；自主发送须 bot_active，human_owned 仅允许 §4.1 的当前单次人工授权 |
| 内部处理摘要 | 处理记录链接、申请编号、提交状态、待办原因 | 私有能力可用；敏感字段最小化；不把内部链接泄露给客户 |
| 会话工单更新 | 允许的分配和显式状态；后续标签/自定义字段独立能力 | 由确定性业务流程或人工授权触发；申请创建不自动 resolved |

“更新工单”本期指原客服会话的内部摘要、人工分配和明确状态。修改 ERP 的其他工单字段不从这个入口旁路执行。

### 5.2 投递状态

`planned → queued → sending → created | outcome_unknown | failed | suppressed`。

- created 只表示消息在原客服系统中创建；如果平台提供后续渠道状态，另记 sent/delivered/read/failed。不能把 HTTP 2xx 显示为“客户已读”。
- 每条内部/公开消息、每次分配、每次状态设置都是不同子命令和幂等键。业务命令成功后只重试失败子命令。
- 不确定投递优先通过 provider_message_id 或可信 origin_ref 查回。找不到且平台无一致性/幂等保证时交人工；普通内容哈希相同不足以自动认定“已发”或“未发”。
- 条件模板默认仅在申请查回确认后生成一次，模板变量来自允许的回执字段。后续状态通知按 external resource revision 去重，不每次轮询都发消息。
- 输出超过渠道长度时先生成符合限制的单条消息；不截断审批过的业务承诺。首期不自动拆成多条含义可能改变的回复。

## 6. Chatwoot 首个映射 Profile

### 6.1 配置与入站

连接配置：`base_url`、外部 instance/account ID、允许的 inbox 列表、api_access_token 安全引用、各入口签名密钥引用、机器人主体、人工团队/坐席、API/部署版本。account ID 从连接取，payload 中的 account/inbox 必须属于该连接。

P0 保留两个语义入口：Agent Bot 接收机器人消息事件，account webhook 接收账户事件和控制权变化。官方 Webhook 说明账户事件提供会话状态变化，而 Agent Bot 不覆盖 `conversation_status_changed`；因此初始化测试必须验证账户订阅。[官方 Webhook 文档](https://www.chatwoot.com/hc/user-guide/articles/1677693021-how-to-use-webhooks)

| Chatwoot | Canonical 映射 |
|---|---|
| message_created + incoming/contact + 非 private | message.created + customer + public |
| message_created + outgoing/user | 依据已配置主体与 origin_ref 判 self_agent/operator/external_bot，不能仅凭 outgoing 判定 |
| private=true | visibility=internal，不能触发客户公开应答 |
| message_updated | message.updated；内容/状态更新区分，不重复启动已提交业务 |
| conversation_updated 的分配变更 | conversation.assignment_changed；其余属性变化为 conversation.updated |
| conversation_status_changed | conversation.status_changed；保留源状态，不直接设置 bot_active |

验签使用提供商规定的 `X-Chatwoot-Timestamp`、`X-Chatwoot-Signature` 和原始请求字节，验证 `timestamp.raw_body` 的 HMAC-SHA256，常量时间比较；投递 ID 可选时使用消息级语义去重。时间窗口默认 300 秒，实际重试时间戳行为需对选定部署验证。不能先 JSON 重序列化再验签。[签名规则](https://www.chatwoot.com/hc/user-guide/articles/1677693021-how-to-use-webhooks)

不同部署/版本的 Agent Bot 是否具备同等来源认证必须单独验证；不满足时用经过认证的账户事件驱动，或接入可验证原来源的 Bridge，不能为了兼容接受未认证写入口。

### 6.2 出站映射

| 统一操作 | Chatwoot 映射 | 验证要点 |
|---|---|---|
| loadContext | 账户域会话详情与消息列表 API | account/inbox 校验、历史分页、双方角色与内部消息、can_reply |
| sendMessage public | `POST /api/v1/accounts/{account_id}/conversations/{conversation_id}/messages`，outgoing、text、private=false | 保存 provider message ID，内容及目标一致 |
| sendMessage internal | 同 API，private=true | 不支持时失败，不公开降级 |
| assignConversation | `POST .../conversations/{conversation_id}/assignments` | assignee_id/team_id 来自该连接允许值 |
| setConversationStatus | `POST .../conversations/{conversation_id}/toggle_status`，显式传 status | 使用目标状态，不用无参数翻转 |
| requestHandoff | 本地暂停 + 按策略分配/设 open/内部摘要 | 分步回执；不能把部分成功当完整转人工 |
| lookupDelivery | 消息 ID 查回或有界历史读取匹配可信 origin_ref | 不假定创建消息 API 原生支持幂等键 |

创建消息允许 `content_attributes`，适配器可放入 agentops 命令关联元数据；其保存与读回行为必须在部署版本测试。普通自定义标志只能辅助关联。[消息 API](https://developers.chatwoot.com/api-reference/messages/create-new-message)、[分配 API](https://developers.chatwoot.com/api-reference/conversation-assignments/assign-conversation)、[显式状态 API](https://developers.chatwoot.com/api-reference/conversations/toggle-status)

会话 ID 必须按所用账户 API 的真实字段映射；不要混用展示编号、全局记录 ID 和 contact source_id。详情/消息分页的实际返回 schema 以冻结的部署版本和测试样本为准。[会话详情 API](https://developers.chatwoot.com/api-reference/conversations/conversation-details)

### 6.3 旧入口与依赖迁移

旧 `/api/v1/chatwoot/agent-bot/:tenantId`、`/api/v1/chatwoot/webhooks/:tenantId` 继续代理到显式 legacy_connection_id。只有确认唯一且保存映射后才兼容；新建第二实例后也不能改成“取第一个连接”。新实例使用 connection_id 路由。

`ProductionTicketService` 的入站适配逻辑拆到 Chatwoot connector；核心接收 canonical event 与统一端口。组合根可以依赖 Chatwoot，核心 runtime、approvals、shared 通用返回值不能依赖 Chatwoot 连接/回执类型。将现有 `ChatwootDeliveryReceipt` 与业务结果分开迁移为通用 `SubmissionReceipt/DeliveryObservation`；旧 Trace/审批保留版本，不改写历史。

第二品牌 P1 才接真实系统，但 P0 用第二种结构不同的测试适配器验证：替换平台不修改风险规则、业务审批或执行器；同时声明测试不能证明已支持第二品牌生产环境。
