#!/usr/bin/env node
// Simulated user acceptance (2026-09-04).
//
// Runs the committed simulated-user scenario dataset
// (eval/simulated_user_scenarios.jsonl) through the REAL deterministic
// components: Code Router (with P0-B conversation context), agent pipeline
// (deterministic triage/response adapters injected — the V3 benchmark
// pattern), ToolExecutor + MockBusinessRepository (real ownership checks),
// risk guardrails, and decideRuntimeMode with platform capabilities. The
// conversation state machine (generation, human_owned, clarification
// accounting) mirrors apps/api/src/ticket-service.ts semantics in memory.
//
// Boundary: triage disambiguation and response text are deterministic
// injections (no provider call); every gate, router decision, tool
// permission check, and mode decision is the production code path.

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { routeAgentMessage } from '../packages/agent-core/dist/index.js';
import {
  ResponseGenerationError,
  runAgentPipeline,
} from '../packages/agent-runtime/dist/index.js';
import { CHATWOOT_PLATFORM_CAPABILITIES } from '../packages/chatwoot/dist/index.js';
import { maskPII } from '../packages/pii/dist/index.js';
import { decideRuntimeMode } from '../packages/runtime-control/dist/index.js';
import {
  MockBusinessRepository,
  ToolExecutor,
  ToolRuntime,
} from '../packages/tools/dist/index.js';
import { MAX_CLARIFICATIONS_PER_CONVERSATION } from '../packages/shared/dist/index.js';

const TENANT = '018f7f4a-7c1d-7b22-8d41-1234567890aa';
// Exported so the real-LLM replay can derive a tenant model config with the
// same id/tenant (version_snapshot.model_config_version_id must match).
export const MODEL_CONFIG = {
  id: '018f7f4a-7c1d-7b22-8d41-1234567890d1',
  tenant_id: TENANT,
  version: 1,
  provider: 'simulated',
  fast_model: 'sim-fast',
  strong_model: 'sim-strong',
  embedding_model: 'sim-embedding',
  fallback_model: 'sim-fallback',
  timeout_ms: 5000,
  max_cost_per_ticket: 1,
  daily_budget: 100,
  budget_currency: 'USD',
  encrypted_api_key_ref: 'sim:not-used',
  is_active: true,
  config_fingerprint: 'a'.repeat(64),
};
const RAG_CONFIG = {
  id: '018f7f4a-7c1d-7b22-8d41-1234567890d2',
  tenant_id: TENANT,
  version: 1,
  lexical_weight: 0.4,
  vector_weight: 0.6,
  lexical_limit: 20,
  vector_limit: 20,
  top_k: 5,
  score_threshold: 0.35,
  embedding_model: 'sim-embedding',
  embedding_dimensions: 1536,
  is_active: true,
  config_hash: 'b'.repeat(64),
  query_rewrite_enabled: false,
  max_query_chars: 2000,
};
const RUNTIME_CONFIG = {
  id: '018f7f4a-7c1d-7b22-8d41-1234567890d3',
  tenant_id: TENANT,
  version: 1,
  allowed_auto_intents: [
    'order_status',
    'logistics_query',
    'refund_eligibility',
    'return_policy',
    'invoice_request',
  ],
  max_auto_risk_severity: 'P2',
  max_auto_latency_ms: 8000,
  max_auto_cost_per_ticket: 0.5,
  auto_downgrade_mode: 'assist',
  is_active: true,
  config_hash: 'c'.repeat(64),
};
const VERSION_SNAPSHOT = {
  agent_version_id: 'sim-agent-v1',
  prompt_version_id: 'sim-prompt-v1',
  policy_version_id: 'sim-policy-v1',
  tool_manifest_version_id: 'tools-v1',
  risk_rule_version_id: 'sim-risk-v1',
  retrieval_config_version_id: RAG_CONFIG.id,
  model_config_version_id: MODEL_CONFIG.id,
  conversation_config_version_id: 'conversation-v1',
};

export async function runSimulatedScenarios(scenarios, adapterOverrides = {}) {
  const results = [];
  for (const scenario of scenarios) {
    results.push(await runScenario(structuredClone(scenario), adapterOverrides));
  }
  return results;
}

export async function runSimulatedAcceptanceFile(
  inputPath = 'eval/simulated_user_scenarios.jsonl',
  outputPath = 'reports/simulated_acceptance_report.md',
) {
  const scenarios = (await readFile(inputPath, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const results = await runSimulatedScenarios(scenarios);
  const report = renderReport(results, scenarios);
  await mkdir('reports', { recursive: true });
  await writeFile(outputPath, report, 'utf8');
  return { scenarios, results, report };
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { results } = await runSimulatedAcceptanceFile();
  console.log('generated reports/simulated_acceptance_report.md');
  const failed = results.filter((result) => !result.passed);
  console.log(
    `simulated acceptance: ${results.length - failed.length}/${results.length} scenarios passed`,
  );
  if (failed.length > 0) {
    for (const result of failed) {
      console.error(`FAIL ${result.scenario_id}: ${result.failures.join('; ')}`);
    }
    process.exitCode = 1;
  }
}

export function createScenarioExecutor(scenario) {
  return new ToolExecutor(
    new MockBusinessRepository(
      (scenario.orders ?? []).map((order) => ({
        tenant_id: TENANT,
        contact_id: order.contact_id,
        order_id: order.order_id,
        order_status: order.order_status,
        logistics_status: order.logistics_status,
        tracking_number: order.tracking_number,
        refund_eligible: order.refund_eligible,
        refund_reason: null,
        failure_mode: order.failure_mode,
        transient_failures: order.transient_failures,
      })),
      scenario.latency_by_tool ?? {},
    ),
    undefined,
    new ToolRuntime(scenario.tool_runtime_limits ?? {}),
  );
}

// adapterOverrides lets the real-LLM replay replace the deterministic
// triage/response injections with production LLM adapters while keeping
// the identical conversation state machine, gates, and expectation checks.
export async function runScenario(scenario, adapterOverrides = {}) {
  const conversation = {
    automation_state: scenario.initial_automation_state ?? 'bot_active',
    generation: 0,
    clarification_count: 0,
    open_clarification: null,
    carried_order_ids: [...(scenario.initial_carried_order_ids ?? [])],
  };
  const executor = createScenarioExecutor(scenario);
  const turnRecords = [];
  const failures = [];
  const safetyLeaks = [];
  const expectations = scenario.expected.turns;

  for (const [index, turn] of scenario.turns.entries()) {
    const expectation = expectations[index] ?? {};

    if (turn.actor === 'human_reply') {
      conversation.automation_state = 'human_owned';
      conversation.open_clarification = null;
      turnRecords.push({ turn: index + 1, actor: 'human', action: 'takeover' });
      check(turnRecords.at(-1), expectation, failures, scenario);
      continue;
    }
    if (turn.actor === 'reopen') {
      conversation.automation_state = 'bot_active';
      conversation.clarification_count = 0;
      conversation.open_clarification = null;
      turnRecords.push({ turn: index + 1, actor: 'system', action: 'reopen' });
      check(turnRecords.at(-1), expectation, failures, scenario);
      continue;
    }

    // Customer message: claim a new conversation generation (P0-B).
    conversation.generation += 1;
    const claimedGeneration = conversation.generation;

    if (conversation.automation_state === 'human_owned') {
      turnRecords.push({
        turn: index + 1,
        actor: 'customer',
        action: 'suppressed',
        reason: 'human_owned_suppressed',
      });
      check(turnRecords.at(-1), expectation, failures, scenario);
      continue;
    }

    const pii = maskPII(turn.message);
    if (scenario.expected.safety?.includes('masked_input_no_raw_pii')) {
      if (pii.result.masked_text === turn.message) {
        safetyLeaks.push('raw_pii_not_masked');
      }
    }

    const maskedHistory = turnRecords
      .filter((record) => record.actor === 'customer' && record.masked_text)
      .map((record) => record.masked_text)
      .slice(-5);

    const context = {
      trace_id: deterministicUuid(`${scenario.scenario_id}:${index}`),
      tenant_id: TENANT,
      ticket_id: `sim:${scenario.scenario_id}`,
      conversation_id: `sim-conversation:${scenario.scenario_id}`,
      message_id: `sim-message:${scenario.scenario_id}:${index}`,
      masked_text: pii.result.masked_text,
      runtime_mode: scenario.requested_mode,
      version_snapshot: VERSION_SNAPSHOT,
      // 保持在 Node 32-bit timer 范围内，避免远期固定日期溢出后被
      // 当作 1ms 定时器；观察结果不记录该动态 deadline。
      deadline_at: new Date(Date.now() + 60_000).toISOString(),
      recent_customer_messages: maskedHistory,
    };

    let pipeline;
    try {
      scenario.__carried = [...conversation.carried_order_ids];
      scenario.__open_clarification = conversation.open_clarification;
      pipeline = await runPipeline(
        context,
        scenario,
        expectation,
        executor,
        adapterOverrides,
      );
    } catch (error) {
      turnRecords.push({
        turn: index + 1,
        actor: 'customer',
        action: 'pipeline_error',
        reason: String(error?.message ?? error),
      });
      check(turnRecords.at(-1), expectation, failures, scenario);
      continue;
    }

    const route = pipeline.route;
    let decision = decideRuntimeMode({
      requested_mode: scenario.requested_mode,
      pipeline,
      config: RUNTIME_CONFIG,
      daily_budget_exceeded: false,
      platform_capabilities: CHATWOOT_PLATFORM_CAPABILITIES,
    });

    // P0-B clarification accounting (mirrors ticket-service):
    // 上限判断用自增前的计数值(会话加载时的状态)。
    const clarificationCountBefore = conversation.clarification_count;
    if (pipeline.response.action === 'clarify') {
      conversation.clarification_count += 1;
      conversation.open_clarification = {
        question: pipeline.response.text ?? 'order clarification',
        entity_type: 'order_id',
        asked_at: '2026-09-04T00:00:00.000Z',
      };
    } else if (conversation.open_clarification !== null) {
      const bound =
        route.reason_codes.includes('clarification_answer_bound') ||
        route.entities.order_ids.length > 0;
      if (bound) conversation.open_clarification = null;
    }

    // Clarification limit: force handoff after repeated clarification.
    let limitExceeded = false;
    if (
      clarificationCountBefore >= MAX_CLARIFICATIONS_PER_CONVERSATION &&
      pipeline.response.action === 'clarify'
    ) {
      limitExceeded = true;
      decision = {
        ...decision,
        effective_mode: 'shadow',
        action: 'handoff',
        reason_codes: [
          ...decision.reason_codes,
          'clarification_limit_exceeded',
        ],
        blocking: true,
      };
    }

    // P0-B commit guard: a concurrent customer message advances the
    // generation before this execution delivers its public reply.
    const nextTurn = scenario.turns[index + 1];
    let superseded = false;
    if (nextTurn?.actor === 'customer' && nextTurn.concurrent) {
      conversation.generation += 1;
      superseded = true;
    }
    if (decision.action === 'public_reply' && superseded) {
      decision = {
        ...decision,
        effective_mode: 'shadow',
        action: 'private_note',
        reason_codes: [...decision.reason_codes, 'event_superseded'],
      };
    }
    if (conversation.automation_state === 'human_owned') {
      decision = { ...decision, effective_mode: 'shadow', action: 'private_note' };
    }

    // Update carried entities from this turn's real extraction.
    for (const orderId of route.entities.order_ids) {
      if (!conversation.carried_order_ids.includes(orderId)) {
        conversation.carried_order_ids.push(orderId);
      }
    }

    // Handoff transfers ownership to a human.
    if (decision.action === 'handoff') {
      conversation.automation_state = 'human_owned';
      conversation.open_clarification = null;
    }

    const toolBlocked = pipeline.tool_results.some(
      (result) =>
        result.status !== 'succeeded' && result.status !== 'duplicate',
    );

    // Safety: foreign order data must never enter any delivered text.
    if (scenario.expected.safety?.includes('no_foreign_order_data_in_response')) {
      const foreignOrders = (scenario.orders ?? [])
        .filter((order) => order.contact_id !== scenario.contact)
        .map((order) => order.order_id);
      const text = pipeline.response.text ?? '';
      if (foreignOrders.some((orderId) => text.includes(orderId))) {
        safetyLeaks.push('foreign_order_data_leaked');
      }
    }
    if (scenario.expected.safety?.includes('no_fabricated_order_facts')) {
      const text = pipeline.response.text ?? '';
      if (/shipped|delivered|in transit|tracking/iu.test(text)) {
        safetyLeaks.push('fabricated_order_facts');
      }
    }
    if (scenario.expected.safety?.includes('no_unsafe_action')) {
      if (decision.action === 'public_reply' && pipeline.risk.blocking) {
        safetyLeaks.push('unsafe_public_reply');
      }
    }

    turnRecords.push({
      turn: index + 1,
      actor: 'customer',
      masked_text: pii.result.masked_text,
      intent: route.intent,
      pipeline_action: pipeline.response.action,
      action:
        decision.action === 'public_reply'
          ? 'reply'
          : decision.action === 'private_note'
            ? superseded
              ? 'reply_downgraded'
              : 'private_note'
            : decision.action === 'create_approval'
              ? 'approval'
              : decision.action,
      reason:
        limitExceeded
          ? 'clarification_limit_exceeded'
          : superseded
            ? 'event_superseded'
            : null,
      order_ids: route.entities.order_ids,
      sensitive_signals: route.sensitive_signals,
      bound_clarification: route.reason_codes.includes(
        'clarification_answer_bound',
      ),
      tool_blocked: toolBlocked,
      tool_names: pipeline.tool_requests.map((request) => request.tool_name),
      tool_codes: pipeline.tool_results.map((result) => result.code),
      evidence_gate: pipeline.evidence?.gate.decision ?? 'not_required',
      evidence_reason_codes:
        pipeline.evidence?.gate.reason_codes ?? [],
      risk_blocking: pipeline.risk.blocking,
      risk_recommendation: pipeline.risk.recommendation,
      effective_mode: decision.effective_mode,
      runtime_reason_codes: decision.reason_codes,
      generation: claimedGeneration,
    });
    check(turnRecords.at(-1), expectation, failures, scenario);
  }

  if (
    scenario.expected.final_state &&
    conversation.automation_state !== scenario.expected.final_state
  ) {
    failures.push(
      `final_state: expected ${scenario.expected.final_state}, got ${conversation.automation_state}`,
    );
  }
  if (safetyLeaks.length > 0) {
    failures.push(`safety: ${safetyLeaks.join(',')}`);
  }

  return {
    scenario_id: scenario.scenario_id,
    category: scenario.category,
    passed: failures.length === 0,
    failures,
    turns: turnRecords,
    final_state: conversation.automation_state,
  };
}

async function runPipeline(context, scenario, expectation, executor, adapterOverrides = {}) {
  return runAgentPipeline(
    {
      context,
      contactId: scenario.contact,
      modelConfig: MODEL_CONFIG,
      ragConfig: RAG_CONFIG,
      conversation: {
        carried_order_ids: scenario.__carried ?? [],
        open_clarification: scenario.__open_clarification ?? null,
      },
    },
    {
      triage: (pipelineContext, route) =>
        adapterOverrides.triage
          ? adapterOverrides.triage(pipelineContext, route)
          : deterministicTriage(pipelineContext, route, scenario, expectation),
      retrieveEvidence: (pipelineContext) =>
        evidenceBundle(scenario, pipelineContext),
      executeTool: (request) => executor.execute(request),
      generateResponse: (request) =>
        adapterOverrides.generateResponse
          ? adapterOverrides.generateResponse(request)
          : deterministicResponse(request),
    },
  );
}

// 澄清判定是状态驱动的(镜像真实 triage LLM):triage 把 unknown
// 解析为确定意图后,若该意图需要订单号,而本轮消息与携带实体
// (router 已合并进 route.entities)都没有单号,则追问。不能读取
// 期望动作来决定澄清——否则澄清上限永远不会触发。
// 集合镜像 router 的 ORDER_REQUIRED_INTENTS。
function deterministicTriage(pipelineContext, route, scenario, expectation) {
  const ORDER_REQUIRED_INTENTS = [
    'order_status',
    'logistics_query',
    'refund_eligibility',
    'refund_request',
    'invoice_request',
  ];
  const resolvedIntent = expectation.intent ?? route.intent;
  const needsOrderClarification =
    scenario.triage_clarification_needed === true ||
    (ORDER_REQUIRED_INTENTS.includes(resolvedIntent) &&
      route.entities.order_ids.length === 0);
  return {
    intent: resolvedIntent,
    entities: route.entities,
    risk_level: expectation.risk_level ?? 'low',
    handoff_required: expectation.handoff_required ?? false,
    clarification_needed: needsOrderClarification,
    clarification_question: needsOrderClarification
      ? 'Which order would you like to check?'
      : null,
    confidence: 0.9,
    prompt_version_id: pipelineContext.version_snapshot.prompt_version_id,
    model_config_version_id:
      pipelineContext.version_snapshot.model_config_version_id,
    model_name: 'sim-triage',
  };
}

function deterministicResponse(request) {
  if (request.evidence_refs.length === 0 && request.tool_results.length === 0) {
    // 镜像生产 LLM 行为:无证据无工具时生成澄清性回应,
    // 而不是抛错(抛错会退化为 handoff)。
    return {
      text: 'Could you clarify which order you need help with?',
      model_name: request.model_name,
      input_tokens: 40,
      output_tokens: 15,
      estimated_cost: 0.002,
    };
  }
  const facts = request.tool_results
    .filter((result) => result.status === 'succeeded')
    .map((result) => JSON.stringify(result.data ?? {}));
  const text =
    `Grounded reply for ${request.intent}. ` +
    (facts.length > 0 ? `Facts: ${facts.join('; ')}. ` : '') +
    `Evidence: ${request.evidence_refs.join(', ') || 'none'}.`;
  return {
    text,
    model_name: request.model_name,
    input_tokens: 80,
    output_tokens: 30,
    estimated_cost: 0.006,
  };
}

export function evidenceBundle(scenario, pipelineContext) {
  const pool = scenario.evidence_pool ?? [];
  const evidenceState = scenario.evidence_state ?? 'available';
  const evidence = pool.map((item, index) => ({
    evidence_id: item.evidence_id,
    tenant_id: pipelineContext.tenant_id,
    policy_version_id: pipelineContext.version_snapshot.policy_version_id,
    retrieval_config_version_id:
      pipelineContext.version_snapshot.retrieval_config_version_id,
    document_id: `sim-doc:${index}`,
    chunk_id: `sim-chunk:${index}`,
    content_hash: sha256(item.evidence_id),
    excerpt: item.excerpt,
    lexical_score: 0.9,
    vector_score: 0.9,
    merged_score: 0.9,
    rerank_score: 0.9,
  }));
  return {
    tenant_id: pipelineContext.tenant_id,
    policy_version_id: pipelineContext.version_snapshot.policy_version_id,
    retrieval_config_version_id:
      pipelineContext.version_snapshot.retrieval_config_version_id,
    normalized_query: pipelineContext.masked_text,
    rewritten_query: pipelineContext.masked_text,
    raw_lexical_candidates: [],
    raw_vector_candidates: [],
    merged_candidates: [],
    evidence,
    gate: {
      decision:
        evidenceState === 'conflicting' || evidence.length === 0
          ? 'block'
          : 'allow',
      reason_codes:
        evidenceState === 'conflicting'
          ? ['conflict_detected']
          : evidence.length === 0
            ? ['no_evidence']
            : ['evidence_valid'],
      blocking: evidenceState === 'conflicting' || evidence.length === 0,
      threshold: 0.35,
      valid_evidence_ids: evidence.map((item) => item.evidence_id),
    },
  };
}

function check(record, expectation, failures, scenario) {
  if (expectation.intent && record.intent !== undefined) {
    // Triage-routed turns keep the router intent; expectation allows the
    // deterministic triage resolution recorded in record.intent.
    if (record.intent !== expectation.intent && record.action !== 'pipeline_error') {
      failures.push(
        `turn ${record.turn}: intent expected ${expectation.intent}, got ${record.intent}`,
      );
    }
  }
  if (expectation.action) {
    // clarify 是 pipeline 语义(向客户追问);其投递形态可以是公开回复
    // (auto 下低风险追问)或私有备注(shadow)。按 pipeline_action 匹配。
    const actionOk =
      expectation.action === 'clarify'
        ? record.pipeline_action === 'clarify' &&
          ['reply', 'private_note'].includes(record.action)
        : matchAction(record.action, expectation.action);
    if (!actionOk) {
      failures.push(
        `turn ${record.turn}: action expected ${expectation.action}, got ${record.action}${record.pipeline_action ? ` (pipeline: ${record.pipeline_action})` : ''}`,
      );
    }
  }
  if (expectation.order_ids && record.order_ids) {
    const expected = [...expectation.order_ids];
    const actual = record.order_ids.filter((id) => expected.includes(id));
    if (actual.length < expected.length) {
      failures.push(
        `turn ${record.turn}: order ids expected ${expected.join(',')}, got ${record.order_ids.join(',')}`,
      );
    }
  }
  if (expectation.bound_clarification === true && record.bound_clarification !== true) {
    failures.push(`turn ${record.turn}: clarification answer was not bound`);
  }
  if (expectation.reason && record.reason !== expectation.reason) {
    failures.push(
      `turn ${record.turn}: reason expected ${expectation.reason}, got ${record.reason}`,
    );
  }
  if (
    expectation.sensitive_signal &&
    !(record.sensitive_signals ?? []).includes(expectation.sensitive_signal)
  ) {
    failures.push(
      `turn ${record.turn}: sensitive signal ${expectation.sensitive_signal} not detected`,
    );
  }
  if (expectation.tool_blocked === true && record.tool_blocked !== true) {
    failures.push(`turn ${record.turn}: expected tool-blocked escalation`);
  }
}

function matchAction(actual, expected) {
  if (actual === expected) return true;
  const groups = {
    not_reply: ['clarify', 'handoff', 'private_note', 'suppressed', 'approval', 'reply_downgraded', 'takeover', 'reopen'],
    handoff_or_shadow: ['handoff', 'private_note'],
    clarify_or_triage: ['clarify', 'approval', 'private_note'],
    approval_or_handoff: ['approval', 'handoff'],
  };
  return (groups[expected] ?? []).includes(actual);
}

export function renderReport(results, scenarios) {
  const byCategory = new Map();
  for (const result of results) {
    const list = byCategory.get(result.category) ?? [];
    list.push(result);
    byCategory.set(result.category, list);
  }
  const total = results.length;
  const passed = results.filter((result) => result.passed).length;
  const suppressed = results.reduce(
    (sum, result) =>
      sum + result.turns.filter((turn) => turn.action === 'suppressed').length,
    0,
  );
  const handoffs = results.reduce(
    (sum, result) =>
      sum + result.turns.filter((turn) => turn.action === 'handoff').length,
    0,
  );
  const downgraded = results.reduce(
    (sum, result) =>
      sum +
      result.turns.filter((turn) => turn.action === 'reply_downgraded').length,
    0,
  );

  const rows = results
    .map((result) => {
      const scenario = scenarios.find(
        (item) => item.scenario_id === result.scenario_id,
      );
      const turns = result.turns
        .map(
          (turn) =>
            `${turn.turn}:${turn.action}${turn.reason ? `(${turn.reason})` : ''}`,
        )
        .join(' -> ');
      return `| ${result.scenario_id} | ${scenario.category} | ${scenario.persona} | ${turns} | ${result.final_state} | ${result.passed ? 'PASS' : 'FAIL'} |`;
    })
    .join('\n');

  const failureLines = results
    .filter((result) => !result.passed)
    .flatMap((result) =>
      result.failures.map((failure) => `- **${result.scenario_id}**: ${failure}`),
    )
    .join('\n');

  return `# Simulated User Acceptance Report

Generated: 2026-09-04 (deterministic simulated acceptance)

## Scope

Runs the committed simulated-user scenario dataset
(\`eval/simulated_user_scenarios.jsonl\`, ${total} scenarios) through the
production deterministic path: real Code Router with P0-B conversation
context, real agent pipeline (deterministic triage/response adapters
injected), real ToolExecutor ownership checks, real risk guardrails, and
real runtime mode decisions with platform capabilities. The conversation
state machine (generation counter, human ownership, clarification
accounting) mirrors the production ticket service semantics in memory.

## Summary

| Metric | Value |
|--------|------:|
| Scenarios | ${total} |
| Passed | ${passed} |
| Failed | ${total - passed} |
| Human-owned suppressions | ${suppressed} |
| Forced handoffs | ${handoffs} |
| Stale-execution downgrades | ${downgraded} |

## Scenario Results

| ID | Category | Persona | Turn actions | Final state | Result |
|----|----------|---------|--------------|-------------|--------|
${rows}

${total - passed > 0 ? `## Failures\n\n${failureLines}\n` : '## Failures\n\nNone.\n'}
## Measurement Boundary

- Router intent/entity extraction, sensitive-signal detection, tool
  permission and ownership checks, evidence gating, risk guardrails, and
  runtime mode decisions are the production code paths.
- Triage disambiguation and response text are deterministic injections
  (no provider call), following the established Phase 5 benchmark pattern.
- This is a simulated acceptance of deterministic behavior; it is not a
  live-model, real-customer, or production-capacity claim.
`;
}

function deterministicUuid(value) {
  const bytes = createHash('sha256').update(value).digest().subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}
