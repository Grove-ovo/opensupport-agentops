import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { routeAgentMessage } from '@opensupport/agent-core';
import { resolveDatasetPath } from './index.js';
import type {
  AgentPipelineContext,
  MultiTurnEvalCase,
  OpenClarification,
} from '@opensupport/shared';

// P0-B 多轮对照:同一批 multiturn fixture 上,比较
// - baseline:每轮独立路由(当前线上行为,单消息失忆)
// - p0b:携带会话上下文(L2 携带实体 + 澄清绑定)
// 的"订单号缺失澄清率"——即 Router 因 required_order_id_missing
// 退回 triage/clarify 的后续轮占比。
//
// 注意:fixture 的 expected_action/expected_intent 是按无状态系统写的
// (如 multiturn-0001 turn 2 期望 clarify),因此不能用 runner 的
// pass/context_loss 判定做对照,这里直接度量 Router 行为差异。

const tenantId = '018f7f4a-7c1d-7b22-8d41-1234567890aa';
const traceId = '018f7f4a-7c1d-7b22-8d41-1234567890ab';

function contextFor(maskedText: string): AgentPipelineContext {
  return {
    trace_id: traceId,
    tenant_id: tenantId,
    ticket_id: 'ticket-1',
    conversation_id: 'conversation-1',
    message_id: 'message-1',
    masked_text: maskedText,
    runtime_mode: 'shadow',
    version_snapshot: {
      agent_version_id: 'agent-v1',
      prompt_version_id: 'prompt-v1',
      policy_version_id: 'policy-v1',
      tool_manifest_version_id: 'tools-v1',
      risk_rule_version_id: 'risk-v1',
      retrieval_config_version_id: 'retrieval-v1',
      model_config_version_id: '018f7f4a-7c1d-7b22-8d41-1234567890ac',
    },
    deadline_at: '2099-01-01T00:00:00.000Z',
  };
}

interface ConversationState {
  carriedOrderIds: string[];
  openClarification: OpenClarification | null;
}

test('P0-B conversation context reduces order-id clarification turns', async () => {
  const text = await readFile(resolveDatasetPath('eval/multiturn_eval_cases.jsonl'), 'utf8');
  const cases = text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as MultiTurnEvalCase);
  assert.ok(cases.length >= 30, 'multiturn dataset must be loaded');

  let baselineMissing = 0;
  let p0bMissing = 0;
  let followUpTurns = 0;

  for (const evalCase of cases) {
    const state: ConversationState = {
      carriedOrderIds: [],
      openClarification: null,
    };
    for (const turn of evalCase.turns) {
      const isFollowUp = turn.turn > 1;
      if (isFollowUp) followUpTurns += 1;

      const baseline = routeAgentMessage(contextFor(turn.masked_input));
      if (
        isFollowUp &&
        baseline.reason_codes.includes('required_order_id_missing')
      ) {
        baselineMissing += 1;
      }

      const withContext = routeAgentMessage(
        contextFor(turn.masked_input),
        {
          carried_order_ids: state.carriedOrderIds,
          open_clarification: state.openClarification,
        },
      );
      if (
        isFollowUp &&
        withContext.reason_codes.includes('required_order_id_missing')
      ) {
        p0bMissing += 1;
      }

      // 模拟 P0-B 会话状态更新:携带实体累积;澄清绑定后清除挂起问题。
      for (const orderId of withContext.entities.order_ids) {
        if (!state.carriedOrderIds.includes(orderId)) {
          state.carriedOrderIds.push(orderId);
        }
      }
      if (withContext.reason_codes.includes('clarification_answer_bound')) {
        state.openClarification = null;
      }
    }
  }

  // 对照结论:携带实体与澄清绑定必须严格减少后续轮的订单号缺失。
  assert.ok(
    p0bMissing < baselineMissing,
    `P0-B context must reduce missing-order turns: baseline=${baselineMissing}, p0b=${p0bMissing}`,
  );
  // 基线必须真实暴露失忆问题(否则数据集或断言失真)。
  assert.ok(baselineMissing > 0, 'baseline must lose context on follow-ups');

  process.stdout.write(
    `multiturn context check: follow-up turns=${followUpTurns}, ` +
      `baseline missing-order=${baselineMissing}, ` +
      `p0b missing-order=${p0bMissing}\n`,
  );
});
