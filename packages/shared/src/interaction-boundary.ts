// 产品交互与职责边界:规范词汇层(见 docs/product-interaction-boundary-adjustments.md §4、§5、§11.3)。
//
// 本模块只承载"语义统一",不改变既有代码实体名称、不改变数据库枚举值。
// 旧的 shadow/assist/auto 仍可读写,通过显式映射函数接入新词汇,以便
// 存量数据与既有调用点平滑迁移。

import type { RuntimeMode } from './trace.js';

// ---------------------------------------------------------------------------
// 沟通分层(§4):L0 自动发送 / L1 辅助资料+人工编辑发送 / L2 人工接管
// ---------------------------------------------------------------------------

export type CommunicationTier = 'L0' | 'L1' | 'L2';

// 优先级 L2 > L1 > L0(§11.3 末尾)。
export const COMMUNICATION_TIER_RANK: Readonly<Record<CommunicationTier, number>> =
  Object.freeze({ L0: 0, L1: 1, L2: 2 });

// 业务动作授权分层(§5):A0 只读查询 / A1 受约束写入 / A2 需要人工授权 / A3 例外处理。
export type BusinessActionTier = 'A0' | 'A1' | 'A2' | 'A3';

export const BUSINESS_ACTION_TIER_RANK: Readonly<
  Record<BusinessActionTier, number>
> = Object.freeze({ A0: 0, A1: 1, A2: 2, A3: 3 });

/** 比较两个沟通层级。返回负数表示 a 低于 b,0 表示同级,正数表示 a 高于 b。 */
export function compareCommunicationTiers(
  a: CommunicationTier,
  b: CommunicationTier,
): number {
  return COMMUNICATION_TIER_RANK[a] - COMMUNICATION_TIER_RANK[b];
}

/** 取最高层级(优先级 L2 > L1 > L0)。空集合返回 null。 */
export function highestCommunicationTier(
  tiers: readonly CommunicationTier[],
): CommunicationTier | null {
  let highest: CommunicationTier | null = null;
  for (const tier of tiers) {
    if (highest === null || COMMUNICATION_TIER_RANK[tier] > COMMUNICATION_TIER_RANK[highest]) {
      highest = tier;
    }
  }
  return highest;
}

/**
 * 旧运行模式 → 沟通层级的兼容映射。
 *
 * 注意:这里映射的是"层级",不是"机制"。旧 `assist` 的实现是"审批 AI 生成的回复",
 * 而目标 L1 是"辅助资料 + 客服自己编辑草稿后发送、无审批"。层级同属 L1,但机制不同,
 * 调用方不得据 `assist` 反推应当建审批。
 *
 * `shadow` 只发内部备注、不对客发送,不属于任何对客沟通层级,返回 null。
 */
export function communicationTierForRuntimeMode(
  mode: RuntimeMode,
): CommunicationTier | null {
  switch (mode) {
    case 'auto':
      return 'L0';
    case 'assist':
      return 'L1';
    case 'shadow':
      return null;
  }
}

/** 沟通层级 → 建议的运行模式(用于把新词汇回写到既有配置字段)。 */
export function runtimeModeForCommunicationTier(
  tier: CommunicationTier,
): Exclude<RuntimeMode, 'shadow'> {
  return tier === 'L0' ? 'auto' : 'assist';
}

// ---------------------------------------------------------------------------
// 会话沟通占用(§11.3)
// ---------------------------------------------------------------------------

/**
 * 会话级沟通占用状态。
 *
 * - `none`:无人工沟通占用,满足场景规则时允许自动发送。
 * - `reply_pending`:存在待人工回复或正在编辑的草稿 → 暂停该会话其他 Case 的
 *   自动对客发送,但继续允许已授权查询与业务执行(§11.3 L1 条)。
 * - `human_owned`:人工接管整段会话 → 暂停自动发送与新的自动业务提交,
 *   已提交结果仍继续核对(§8.3、§11.3 L2 条)。
 */
export type ConversationOccupancy = 'none' | 'reply_pending' | 'human_owned';

/** 会话控制态(既有 business_conversations.control) → 占用状态。 */
export function occupancyForConversationControl(
  control: 'bot_active' | 'human_owned' | 'paused',
): ConversationOccupancy {
  return control === 'bot_active' ? 'none' : 'human_owned';
}

/** 该占用是否暂停自动对客发送。L1 与 L2 都暂停。 */
export function suspendsAutoSend(occupancy: ConversationOccupancy): boolean {
  return occupancy !== 'none';
}

/**
 * 该占用是否暂停新的自动业务提交。
 * 仅 L2 暂停;L1 期间获授权的查询与业务执行继续进行(§11.3)。
 */
export function suspendsAutoBusinessSubmission(
  occupancy: ConversationOccupancy,
): boolean {
  return occupancy === 'human_owned';
}

/** 占用状态对应的沟通层级下限。`none` 无下限,返回 null。 */
export function occupancyTierFloor(
  occupancy: ConversationOccupancy,
): CommunicationTier | null {
  switch (occupancy) {
    case 'none':
      return null;
    case 'reply_pending':
      return 'L1';
    case 'human_owned':
      return 'L2';
  }
}

// ---------------------------------------------------------------------------
// 分层判定(§4 末尾:层级由场景规则、当前事实和控制状态共同决定;
// 模型只提供候选判断,不自行扩大权限)
// ---------------------------------------------------------------------------

export type CommunicationTierSource =
  | 'scenario_rule'
  | 'model_proposal'
  | 'conversation_occupancy';

export type CommunicationTierAdjustmentReason =
  | 'model_proposed_more_conservative'
  | 'conversation_occupancy_floor';

export interface CommunicationTierResolution {
  /** 生效沟通层级。 */
  tier: CommunicationTier;
  /** 决定该层级的来源。 */
  source: CommunicationTierSource;
  /** 生效层级是否比场景规则基准更保守(人工介入更多)。 */
  more_conservative: boolean;
  adjustment_reason: CommunicationTierAdjustmentReason | null;
  /**
   * 模型是否提出了比规则更自动化(人工介入更少)的层级。
   * 该提议被拒绝——模型不自行扩大权限(§4)。
   */
  rejected_model_escalation: boolean;
}

export interface CommunicationTierInput {
  /** 由场景规则与当前事实推导出的沟通层级基准。 */
  rule_tier: CommunicationTier;
  /**
   * 模型给出的层级候选。只接受比基准**更保守**(人工介入更多)的提议;
   * 更自动化的提议被拒绝。缺省视为无候选。
   */
  candidate: CommunicationTier | null;
  /** 会话当前沟通占用。 */
  occupancy: ConversationOccupancy;
}

/**
 * 解析会话当前的有效沟通层级。
 *
 * 三个约束都只能让沟通**更保守**(人工介入更多),没有任何输入可以放宽权限:
 * 1. 场景规则给出基准层级。
 * 2. 模型候选可以更保守,但不能更自动化。
 * 3. 会话占用给出下限(L2 接管 > L1 待回复 > 无下限),控制状态不得被配置放宽。
 */
export function resolveCommunicationTier(
  input: CommunicationTierInput,
): CommunicationTierResolution {
  let tier = input.rule_tier;
  let source: CommunicationTierSource = 'scenario_rule';
  let adjustmentReason: CommunicationTierAdjustmentReason | null = null;
  let rejectedModelEscalation = false;

  if (input.candidate !== null) {
    const delta = compareCommunicationTiers(input.candidate, tier);
    if (delta > 0) {
      tier = input.candidate;
      source = 'model_proposal';
      adjustmentReason = 'model_proposed_more_conservative';
    } else if (delta < 0) {
      rejectedModelEscalation = true;
    }
  }

  const floor = occupancyTierFloor(input.occupancy);
  if (floor !== null && compareCommunicationTiers(floor, tier) > 0) {
    tier = floor;
    source = 'conversation_occupancy';
    adjustmentReason = 'conversation_occupancy_floor';
  }

  return {
    tier,
    source,
    more_conservative: compareCommunicationTiers(tier, input.rule_tier) > 0,
    adjustment_reason: adjustmentReason,
    rejected_model_escalation: rejectedModelEscalation,
  };
}

// ---------------------------------------------------------------------------
// 沟通权限与业务授权相互独立(§5)
// ---------------------------------------------------------------------------

/**
 * 业务审批是否占用沟通权限。
 *
 * 恒为 false:业务审批本身不占用沟通权,L0 + 待业务审批仍可发送符合当前进度的说明(§11.3)。
 * 以函数形式表达,便于调用点显式引用该规则而非依赖注释。
 */
export function businessApprovalConsumesCommunicationRights(): false {
  return false;
}

/**
 * 发送回复是否构成业务动作授权。
 *
 * 恒为 false:发送回复不构成业务动作授权,业务通过也不授权任意措辞或额外承诺(§5)。
 */
export function replySendGrantsBusinessAuthority(): false {
  return false;
}

/**
 * 回复路径是否适用审批与"退回拟案"。
 *
 * 恒为 false:回复辅助卡片不提供"通过/不通过"或"退回重新拟案",
 * 方案修订次数限制也不适用于回复编辑(§4.1)。
 */
export function replyPathUsesApprovalFlow(): false {
  return false;
}
