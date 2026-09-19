import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BUSINESS_ACTION_TIER_RANK,
  businessApprovalConsumesCommunicationRights,
  communicationTierForRuntimeMode,
  compareCommunicationTiers,
  highestCommunicationTier,
  occupancyForConversationControl,
  occupancyTierFloor,
  replyPathUsesApprovalFlow,
  replySendGrantsBusinessAuthority,
  resolveCommunicationTier,
  runtimeModeForCommunicationTier,
  suspendsAutoBusinessSubmission,
  suspendsAutoSend,
  type CommunicationTier,
} from './interaction-boundary.js';

test('communication tier priority is L2 > L1 > L0', () => {
  const tiers: CommunicationTier[] = ['L0', 'L1', 'L2'];
  assert.deepEqual([...tiers].sort(compareCommunicationTiers), ['L0', 'L1', 'L2']);
  assert.equal(compareCommunicationTiers('L2', 'L0'), 2);
  assert.equal(compareCommunicationTiers('L0', 'L2'), -2);
  assert.equal(compareCommunicationTiers('L1', 'L1'), 0);
  assert.equal(highestCommunicationTier([]), null);
  assert.equal(highestCommunicationTier(['L1', 'L2', 'L0']), 'L2');
  assert.equal(highestCommunicationTier(['L0', 'L0']), 'L0');
});

test('legacy runtime modes map to tiers without importing the old approval mechanism', () => {
  // 层级相同,但 assist 的旧机制(审批 AI 回复)不是 L1 的目标机制。
  assert.equal(communicationTierForRuntimeMode('auto'), 'L0');
  assert.equal(communicationTierForRuntimeMode('assist'), 'L1');
  // shadow 只发内部备注,不对客发送,不属于任何对客沟通层级。
  assert.equal(communicationTierForRuntimeMode('shadow'), null);
  assert.equal(runtimeModeForCommunicationTier('L0'), 'auto');
  assert.equal(runtimeModeForCommunicationTier('L1'), 'assist');
  assert.equal(runtimeModeForCommunicationTier('L2'), 'assist');
});

test('conversation occupancy separates send suspension from submission suspension', () => {
  assert.equal(occupancyForConversationControl('bot_active'), 'none');
  assert.equal(occupancyForConversationControl('human_owned'), 'human_owned');
  assert.equal(occupancyForConversationControl('paused'), 'human_owned');

  assert.equal(suspendsAutoSend('none'), false);
  assert.equal(suspendsAutoSend('reply_pending'), true);
  assert.equal(suspendsAutoSend('human_owned'), true);

  // L1 只暂停自动对客发送;L2 才暂停新的自动业务提交。
  assert.equal(suspendsAutoBusinessSubmission('none'), false);
  assert.equal(suspendsAutoBusinessSubmission('reply_pending'), false);
  assert.equal(suspendsAutoBusinessSubmission('human_owned'), true);

  assert.equal(occupancyTierFloor('none'), null);
  assert.equal(occupancyTierFloor('reply_pending'), 'L1');
  assert.equal(occupancyTierFloor('human_owned'), 'L2');
});

test('model tier proposals can only become more conservative, never more automated', () => {
  // 模型提出比基准更自动化(L0 比 L1 自动化)→ 拒绝,保留基准。
  const rejected = resolveCommunicationTier({
    rule_tier: 'L1',
    candidate: 'L0',
    occupancy: 'none',
  });
  assert.equal(rejected.tier, 'L1');
  assert.equal(rejected.source, 'scenario_rule');
  assert.equal(rejected.rejected_model_escalation, true);
  assert.equal(rejected.more_conservative, false);
  assert.equal(rejected.adjustment_reason, null);

  // 模型提出更保守(L2 比 L1 更保守)→ 采纳。
  const accepted = resolveCommunicationTier({
    rule_tier: 'L1',
    candidate: 'L2',
    occupancy: 'none',
  });
  assert.equal(accepted.tier, 'L2');
  assert.equal(accepted.source, 'model_proposal');
  assert.equal(accepted.more_conservative, true);
  assert.equal(accepted.adjustment_reason, 'model_proposed_more_conservative');
  assert.equal(accepted.rejected_model_escalation, false);

  // 无候选 → 取基准。
  const noCandidate = resolveCommunicationTier({
    rule_tier: 'L1',
    candidate: null,
    occupancy: 'none',
  });
  assert.equal(noCandidate.tier, 'L1');
  assert.equal(noCandidate.more_conservative, false);
  assert.equal(noCandidate.adjustment_reason, null);
  assert.equal(noCandidate.rejected_model_escalation, false);
});

test('conversation occupancy raises the tier and cannot be configured away', () => {
  // 配置基准为 L0,但会话已被人工接管 → L2 优先。
  const takenOver = resolveCommunicationTier({
    rule_tier: 'L0',
    candidate: null,
    occupancy: 'human_owned',
  });
  assert.equal(takenOver.tier, 'L2');
  assert.equal(takenOver.source, 'conversation_occupancy');
  assert.equal(takenOver.adjustment_reason, 'conversation_occupancy_floor');
  assert.equal(takenOver.more_conservative, true);

  // 待人工回复 → 至少 L1,即使配置想自动发送。
  const pendingReply = resolveCommunicationTier({
    rule_tier: 'L0',
    candidate: null,
    occupancy: 'reply_pending',
  });
  assert.equal(pendingReply.tier, 'L1');
  assert.equal(pendingReply.source, 'conversation_occupancy');
  assert.equal(pendingReply.more_conservative, true);
  assert.equal(pendingReply.rejected_model_escalation, false);

  // 模型试图更自动化 + 会话占用同时存在:两者都被正确处理。
  const rejectedAndFloored = resolveCommunicationTier({
    rule_tier: 'L2',
    candidate: 'L0',
    occupancy: 'reply_pending',
  });
  assert.equal(rejectedAndFloored.tier, 'L2');
  assert.equal(rejectedAndFloored.source, 'scenario_rule');
  assert.equal(rejectedAndFloored.rejected_model_escalation, true);

  // 占用下限已被基准覆盖时不额外调整。
  const alreadyConservative = resolveCommunicationTier({
    rule_tier: 'L2',
    candidate: null,
    occupancy: 'reply_pending',
  });
  assert.equal(alreadyConservative.tier, 'L2');
  assert.equal(alreadyConservative.source, 'scenario_rule');
  assert.equal(alreadyConservative.adjustment_reason, null);
  assert.equal(alreadyConservative.more_conservative, false);
});

test('communication rights and business authority are independent', () => {
  assert.equal(businessApprovalConsumesCommunicationRights(), false);
  assert.equal(replySendGrantsBusinessAuthority(), false);
  assert.equal(replyPathUsesApprovalFlow(), false);
});

test('business action tier ranking is ordered A0 < A1 < A2 < A3', () => {
  assert.ok(BUSINESS_ACTION_TIER_RANK.A0 < BUSINESS_ACTION_TIER_RANK.A1);
  assert.ok(BUSINESS_ACTION_TIER_RANK.A1 < BUSINESS_ACTION_TIER_RANK.A2);
  assert.ok(BUSINESS_ACTION_TIER_RANK.A2 < BUSINESS_ACTION_TIER_RANK.A3);
});
