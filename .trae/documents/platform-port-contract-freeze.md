# 契约冻结:ConversationPlatformPort + PlatformCapabilities

## Context

PRD(09-01 任务,2026-09-04 修订)实施顺序第 2 步——唯一标注"立即执行"的项。目标:把 Chatwoot 语义渗透止住,让"Chatwoot 是第一个 Adapter"成为代码事实,并让运行模式上限由平台能力声明表自动推导(仅 webhook 平台最多 Shadow)。

**不做**完整解耦(P2-A,等第二个平台):不重命名 shared 里的 `ChatwootDelivery*` 类型、不移除 runtime-orchestrator/approvals 对 `@opensupport/chatwoot` 的既有引用、不实现 `loadContext`(P0-B 记忆任务)、不接第二个平台。

## 现状地图(探索结论)

| 关注点 | 现状 |
|---|---|
| canonical 事件 | `packages/shared/src/chatwoot.ts` 已定义平台无关的 `CanonicalInboundEvent`,但文件名与归属带 Chatwoot 标签 |
| 出站命令 | `packages/shared/src/chatwoot-delivery.ts` 的 `ChatwootDeliveryCommand/Receipt/Audit`(被 orchestrator/approvals/ticket-service 消费) |
| 出站实现 | `packages/chatwoot/src/delivery.ts` 的 `ChatwootDeliveryService`(幂等投递)+ `apps/api/src/chatwoot-delivery.ts` 的 `PersistentChatwootDeliveryService`(生产)与 `ChatwootConversationService`(handoff = assignments + toggle_status) |
| 模式决策 | `packages/runtime-control/src/mode-decision.ts` `decideRuntimeMode(input)`,唯一调用点 `apps/api/src/ticket-service.ts:437`;输入无平台能力概念 |
| Ingress 契约 | `ChatwootIngressHandler` 定义于 `apps/api/src/contracts.ts`(宿主侧,合理) |

## 设计

### 1. 新增 `packages/shared/src/platform.ts`(冻结的契约)

```ts
// 从 chatwoot.ts 移入(原文件 re-export 保持兼容)
export type CanonicalInboundEventSource = 'agent_bot' | 'account_webhook';
export interface CanonicalInboundEvent { ...原字段不动... }

// 平台能力声明表
export interface PlatformCapabilities {
  can_message: boolean;          // 写公开回复
  can_private_note: boolean;     // 写私有备注
  can_assign: boolean;           // 分配人工
  can_set_status: boolean;       // 会话状态切换
  can_fetch_conversation: boolean; // 拉取会话(P0-B 后置,当前 false)
}

// 平台动作词汇表(契约层;adapter 按能力声明支持范围)
export type PlatformActionKind =
  | 'public_reply' | 'private_note' | 'assign' | 'set_status' | 'handoff';

// 端口接口(P2-A 完整形态含 loadContext,P0-B 时补)
export interface ConversationPlatformPort {
  readonly platform: string;
  capabilities(): PlatformCapabilities;
}
```

`packages/shared/src/chatwoot.ts` 改为从 `platform.js` re-export 这两个类型,注释标注"已冻结于 platform.ts,新代码从 platform 导入"。

### 2. `packages/chatwoot` 声明能力

导出常量(诚实声明:只声明已实现面,fetch_conversation=false——与项目"主张诚实"纪律一致):

```ts
export const CHATWOOT_PLATFORM_CAPABILITIES: PlatformCapabilities = {
  can_message: true, can_private_note: true,
  can_assign: true, can_set_status: true,
  can_fetch_conversation: false,
};
```

### 3. runtime-control:能力 → 模式上限推导

- `shared/src/runtime-mode.ts` 的 reason code 联合类型新增 `'platform_capability_ceiling'`
- `RuntimeModeDecisionInput` 新增**可选**字段 `platform_capabilities?: PlatformCapabilities`(非破坏性,唯一调用点不受影响)
- `mode-decision.ts` 新增导出 `deriveModeCeiling(caps): RuntimeMode`:`can_message === false → 'shadow'`,否则 `'auto'`(对应 PRD 映射表:无写回 API 的平台最多 Shadow;Assist 无私有备注时降级但可用,不构成硬上限)
- `decideRuntimeMode` 在产出 effective_mode 前做 clamp:超过上限时降至上限并记录 `platform_capability_ceiling`

### 4. ticket-service 接线

`apps/api/src/ticket-service.ts:437` 调用 `decideRuntimeMode` 时传入 `platform_capabilities: CHATWOOT_PLATFORM_CAPABILITIES`(宿主知道 Adapter,层级合法)。

### 5. 文档

新增 `docs/platform_port.md`:冻结契约说明、能力声明表、能力-模式上限映射表(照搬 PRD 修订版表格)、明确 out-of-scope(P2-A 全量解耦/loadContext/第二平台)。README 文档列表加一行链接。

## 文件清单

| 动作 | 文件 |
|---|---|
| 新增 | `packages/shared/src/platform.ts`、`docs/platform_port.md` |
| 修改 | `packages/shared/src/chatwoot.ts`(re-export)、`packages/shared/src/index.ts`(导出 platform)、`packages/shared/src/runtime-mode.ts`(reason code) |
| 修改 | `packages/runtime-control/src/mode-decision.ts`(deriveModeCeiling + clamp)、`packages/chatwoot/src/index.ts`(导出能力常量) |
| 修改 | `apps/api/src/ticket-service.ts`(传入能力) |
| 测试 | `packages/runtime-control/src/mode-decision.test.ts`(新 case:can_message=false 请求 auto → clamp 至 shadow + reason code)、`packages/chatwoot` 能力常量断言 |

## 验证

1. `npm run typecheck`
2. 定向测试:`npm test --workspace @opensupport/shared`、`--workspace @opensupport/runtime-control`、`--workspace @opensupport/chatwoot`、`--workspace @opensupport/api`(全量 `npm test` 亦可)
3. 人工核验新单测:请求 auto + 无 can_message → effective_mode='shadow'、reason 含 platform_capability_ceiling

## Out of Scope(本任务不做,写入 docs/platform_port.md)

- shared `ChatwootDelivery*` 类型重命名(影响 10+ 文件,P2-A)
- runtime-orchestrator/approvals 移除 `@opensupport/chatwoot` 导入(P2-A 反转投递接缝)
- `loadContext` / fetch_conversation 实现(P0-B)
- 第二平台 Adapter(P2-A 触发条件)
- `pause_automation` 平台动作(human_owned 按记忆决策留在自有 DB,非平台能力)
