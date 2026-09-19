# Platform Port(平台契约冻结)

> 状态:契约已冻结(2026-09-04)。本文定义平台无关层与平台 Adapter 的边界。
> 对应规划:`docs/archive/trellis/tasks/09-01-agent-runtime-business-productization/prd.md` P2-A。

## 目的

核心 Runtime 不引用具体平台(如 Chatwoot)的类型。Chatwoot 是第一个平台
Adapter,不是系统边界;接第二个平台时,新增的只是 Adapter 包,内核不动。

本契约解决两件事:

1. **冻结 canonical 事件契约**——平台语义的翻译必须关在 Adapter 内部,停止向数据表与 eval 数据集渗透;
2. **模式上限由平台能力推导**——运行模式上限不由人为决定,由 Adapter 的能力声明表自动计算。

## 冻结的契约(`packages/shared/src/platform.ts`)

```ts
export interface CanonicalInboundEvent {
  tenant_id: string;
  source: 'agent_bot' | 'account_webhook';
  conversation_id: string;
  message_id: string;
  event_type: string;
  dedupe_key: string;
  payload_hash: string;
  is_customer_message: boolean;
  is_self_outgoing: boolean;
}

export interface PlatformCapabilities {
  can_message: boolean;
  can_private_note: boolean;
  can_assign: boolean;
  can_set_status: boolean;
  can_fetch_conversation: boolean;
}

export type PlatformActionKind =
  | 'public_reply'
  | 'private_note'
  | 'assign'
  | 'set_status'
  | 'handoff';

export interface ConversationPlatformPort {
  readonly platform: string;
  capabilities(): PlatformCapabilities;
}
```

`packages/shared/src/chatwoot.ts` 对 `CanonicalInboundEvent` 保持 re-export
以兼容既有导入路径;新代码一律从 `platform` 模块导入。

## 能力声明规则

- Adapter **只声明已实现并经测试验证的能力面**;未实现的能力上报 `true` 属于违规声明;

- 能力声明是安全声明:模式决策器据此推导上限,虚报能力等于虚报安全边界;

- Chatwoot 当前声明见 `packages/chatwoot/src/platform.ts`
  (`can_fetch_conversation: false`,待 P0-B 会话上下文实现后置 true)。

## 能力 → 运行模式上限映射

`deriveModeCeiling(capabilities)`(`packages/runtime-control/src/mode-decision.ts`):

| 平台能力                               | Shadow                   | Assist                      | Auto        |
| ---------------------------------- | ------------------------ | --------------------------- | ----------- |
| 仅 webhook 入站(`can_message: false`) | 上限(降级:建议只能进自有 Dashboard) | 不可用                         | 不可用         |
| webhook + 写消息 API                  | 完整                       | 降级可用(草稿存自有 Dashboard,批准后代发) | 完整(转人工为软转接) |
| webhook + 完整写回(消息含私有备注/分配/状态)      | 完整                       | 完整                          | 完整          |

行为细节:

- `decideRuntimeMode` 在产出 `effective_mode` 前做 clamp:超过上限时降至上限,并在 `reason_codes` 记录 `platform_capability_ceiling`;`requested_mode` 保留原值以供审计;

- `platform_capabilities` 为可选输入,缺省视为无约束(向后兼容);

- 仅支持事后 webhook 的平台最多运行 Shadow,不得宣称具备发送前阻断能力。

## Out of Scope(本契约冻结不做)

以下属于 P2-A(接第二个真实平台时倒逼成型),明确后置:

- `ChatwootDelivery*` 等既有 shared 类型重命名(影响 orchestrator/approvals 等 10+ 文件);

- `runtime-orchestrator` / `approvals` 移除对 `@opensupport/chatwoot` 的导入(投递接缝反转);

- `ConversationPlatformPort.loadContext` 与 `can_fetch_conversation` 的实现(P0-B 会话上下文任务);

- 第二平台 Adapter、独立 gateway 进程(触发条件见 PRD:适配逻辑互相干扰 / ingress 独立扩缩 / 凭证进程级隔离);

- `pause_automation` 平台动作——human\_owned 接管锁按记忆决策留在自有 PostgreSQL,不是平台能力。

## 参考

- [System architecture](./architecture.md)

- [Runtime modes](./runtime_modes.md)

- [Chatwoot connector](./chatwoot_connector.md)

