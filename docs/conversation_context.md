# Conversation Context And Human Ownership(P0-B)

> 状态:已实现(2026-09-04)。对应规划:
> `docs/archive/trellis/tasks/09-01-agent-runtime-business-productization/prd.md` P0-B。
> 验收行为由 `apps/api/src/e2e.test.ts` 的 P0-B 集成测试与
> `packages/eval/src/multiturn-context.test.ts` 的多轮对照测试背书。

## 问题

此前 pipeline 对每条消息无状态:客户先说"查订单 ORDER-2001",再追问
"那物流呢"时,系统抽不到订单号,只能反问——失忆式追问。更严重的是
没有会话级所有权:人工接管后 Bot 仍可能继续对客户发言。

多轮数据核查(`eval/multiturn_eval_cases.jsonl`,30 case / 33 个后续轮):
70% 后续轮依赖上文,0 跨会话。记忆需求收敛为三层本地组装,
**不引入外部记忆系统**。

## 分层模型

| 层 | 内容 | 数据源 | 消费方 |
| --- | --- | --- | --- |
| L1 对话层 | 最近 N 轮客户消息(已脱敏) | Chatwoot 会话消息 API(真值) | Triage 提示词(`recent_customer_messages`) |
| L2 派生层 | 本会话已抽取实体(order_ids) | 自有 `agent_traces.entities`(带审计) | Code Router(`carried_order_ids`,纯代码零 LLM) |
| L3 会话状态层 | automation_state / generation / 澄清 | `conversation_automation_states` 表(migration 0017) | 模式决策、提交守卫 |

配置常量(`packages/shared/src/conversation.ts`):
`CONVERSATION_RECENT_TURNS = 5`、`MAX_CLARIFICATIONS_PER_CONVERSATION = 2`。
配置整体版本化为 `CONVERSATION_CONFIG_VERSION_ID`(conversation-v1),
进入 `TraceVersionSnapshot.conversation_config_version_id`——
**参数变更递增版本,触发 Release Gate,与 prompt 变更同级**。

## 会话状态机

```text
bot_active --人工客服消息(agent-bot/webhook 非 outgoing-self)--> human_owned
human_owned --conversation_status_changed: open(reopen)--> bot_active
bot_active --agent handoff 成功--> human_owned(原因 agent_handoff)
```

- **human_owned**:Bot 对该会话静默——不公开回复、不私有备注、不建审批;
  新客户消息 outcome = `suppressed`(零 LLM 调用、零投递、零 trace)。
  审批动作(approve/edit)在人工接管后返回 409 `conversation_human_owned`。
- **generation**:每条客户消息原子递增(`claimConversationTurn`);
  公开回复/审批创建前重读状态,generation 漂移 → 降级私有备注,
  reason `event_superseded`。旧执行永远无法在新消息之后提交公开回复。
- **reopen**:状态事件报告 `open` 时恢复自动化并重置澄清计数。

## Router 上下文行为(`packages/agent-core/src/router.ts`)

- **实体携带**:当前消息抽不到订单号时,合并 `carried_order_ids`,
  记 reason `carried_entity_applied`——"那另一个呢"不再退回
  `required_order_id_missing`。
- **澄清绑定**:挂着 `open_clarification` 时,本轮抽到的订单号即
  澄清应答(reason `clarification_answer_bound`);成功绑定后挂起问题清除。
- **裸前缀识别**:`ORDER-2020` / `E2E-100` 自带前缀 + 数字,
  无需 "order id" 标签即可安全识别("order soon" 等名词短语不含数字,
  不会误报)。
- **本消息抽取优先**:自己抽到的实体排在携带实体之前。
- **安全不变式**:携带实体只是候选——每次实际工具调用仍走完整的
  订单归属校验。攻击者无法通过"turn 1 植入他人订单号、turn 3 引用"
  绕过校验。

## 澄清治理

- clarify 结果递增 `clarification_count` 并挂起 `open_clarification`
  (问题、实体类型、时间);
- 同一会话澄清超过 2 次仍无订单号 → 强制 handoff,
  reason `clarification_limit_exceeded`(防资源耗尽攻击);
- 非 clarify 结果清除挂起问题。

## 多轮效果(实测)

30 条 multiturn fixture 上的对照(baseline = 无状态单轮路由):
**后续轮订单号缺失 5 → 0**(`packages/eval/src/multiturn-context.test.ts`)。
注:fixture 的 expected 按无状态系统编写(部分期望 clarify),
因此对照度量的是 Router 行为差异,不是 fixture 通过率。

## 失败归因(Failure Leaf Reasons)

上下文相关叶子原因进入 taxonomy(`packages/shared/src/failure.ts`):
`context_loss` / `stale_entity` / `entity_mismatch` / `event_superseded` /
`human_takeover` / `clarification_limit_exceeded`。
`human_takeover` 与 `event_superseded` 是治理动作,不是故障——
根因与降级动作分开记录。

## 明确不做(边界)

- 跨会话记忆(L4):0 证据需求,冻结至试点触发;届时经 MemoryPort
  接入外部记忆系统,受五条治理硬约束(BYOK 计费、脱敏写入、
  trace 可溯、版本快照、记忆投毒 eval)。
- 持久摘要/压缩管道:会话 2-4 轮,recent-N 原文够用。
- 工具结果 TTL 缓存:只读工具每轮重查。
- 安全锁外放:human_owned / generation 只存在于自有 PostgreSQL,
  与模式决策同事务边界,永不架在最终一致性上。

## 参考

- [Runtime modes](./runtime_modes.md)
- [Platform port](./platform_port.md)
- [Trace schema](./trace_schema.md)
