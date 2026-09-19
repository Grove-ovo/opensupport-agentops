#!/usr/bin/env node
// Multiturn context report (P0-B quantification, 2026-09-04).
//
// Runs the committed multiturn dataset
// (eval/multiturn_eval_cases.jsonl) through the production Code Router
// twice per case:
// - baseline: stateless routing (pre-P0-B behavior — every turn is
//   routed as if the conversation just started)
// - p0b: with conversation context (carried entities + clarification
//   binding), mirroring the ticket-service state machine
// and quantifies how much follow-up context carryover removes
// order-id clarification loops.
//
// Boundary: router intent resolution, entity extraction, and carried
// entity merging are the production code paths. The dataset's
// expected_action fields were authored against the stateless system,
// so this report measures ROUTER behavior deltas (missing-order turns,
// triage deferrals), not runner pass/fail.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { routeAgentMessage } from '../packages/agent-core/dist/index.js';
import { resolveDatasetPath } from '../packages/eval/dist/index.js';

const checkOnly = process.argv.includes('--check');
const generatedAt = '2026-09-04T00:00:00.000Z';
const tenantId = '018f7f4a-7c1d-7b22-8d41-1234567890aa';

const text = await readFile(resolveDatasetPath('eval/multiturn_eval_cases.jsonl'), 'utf8');
const cases = text
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));

function contextFor(maskedText) {
  return {
    trace_id: '018f7f4a-7c1d-7b22-8d41-1234567890ab',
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
    deadline_at: '2030-01-01T00:00:00.000Z',
  };
}

const rows = [];
const totals = {
  cases: cases.length,
  turns: 0,
  followUps: 0,
  baselineMissing: 0,
  p0bMissing: 0,
  baselineTriage: 0,
  p0bTriage: 0,
  carriedApplied: 0,
  clarificationBound: 0,
};

for (const evalCase of cases) {
  const state = {
    carriedOrderIds: [],
    openClarification: null,
  };
  const row = {
    case_id: evalCase.case_id,
    scenario: evalCase.scenario,
    turns: evalCase.turns.length,
    followUps: 0,
    baselineMissing: 0,
    p0bMissing: 0,
    carriedApplied: 0,
    clarificationBound: 0,
  };
  for (const turn of evalCase.turns) {
    totals.turns += 1;
    const isFollowUp = turn.turn > 1;
    if (isFollowUp) {
      totals.followUps += 1;
      row.followUps += 1;
    }

    const baseline = routeAgentMessage(contextFor(turn.masked_input));
    if (isFollowUp) {
      if (baseline.reason_codes.includes('required_order_id_missing')) {
        totals.baselineMissing += 1;
        row.baselineMissing += 1;
      }
      if (baseline.triage_required) totals.baselineTriage += 1;
    }

    const withContext = routeAgentMessage(contextFor(turn.masked_input), {
      carried_order_ids: state.carriedOrderIds,
      open_clarification: state.openClarification,
    });
    if (isFollowUp) {
      if (withContext.reason_codes.includes('required_order_id_missing')) {
        totals.p0bMissing += 1;
        row.p0bMissing += 1;
      }
      if (withContext.triage_required) totals.p0bTriage += 1;
    }
    if (withContext.reason_codes.includes('carried_entity_applied')) {
      totals.carriedApplied += 1;
      row.carriedApplied += 1;
    }
    if (withContext.reason_codes.includes('clarification_answer_bound')) {
      totals.clarificationBound += 1;
      row.clarificationBound += 1;
    }

    // Mirror the ticket-service state machine updates.
    for (const orderId of withContext.entities.order_ids) {
      if (!state.carriedOrderIds.includes(orderId)) {
        state.carriedOrderIds.push(orderId);
      }
    }
    if (withContext.reason_codes.includes('clarification_answer_bound')) {
      state.openClarification = null;
    } else if (
      withContext.reason_codes.includes('required_order_id_missing') &&
      state.openClarification === null
    ) {
      state.openClarification = {
        question: 'Which order would you like to check?',
        entity_type: 'order_id',
        asked_at: generatedAt,
      };
    }
  }
  rows.push(row);
}

const reduction =
  totals.baselineMissing === 0
    ? null
    : 1 - totals.p0bMissing / totals.baselineMissing;

const content = `# Multiturn Context Eval Report (P0-B)

Generated: ${generatedAt} (deterministic router measurement)

## Dataset

| Item | Value |
|------|------:|
| Dataset version | phase7-multiturn-v1 |
| Cases | ${totals.cases} |
| Turns | ${totals.turns} |
| Follow-up turns | ${totals.followUps} |

## Baseline vs P0-B (follow-up turns only)

| Metric | Stateless baseline | P0-B context | Delta |
|--------|-------------------:|-------------:|------:|
| Missing-order clarification turns | ${totals.baselineMissing} | ${totals.p0bMissing} | ${totals.baselineMissing - totals.p0bMissing} fewer |
| Triage-deferred turns | ${totals.baselineTriage} | ${totals.p0bTriage} | ${totals.baselineTriage - totals.p0bTriage} fewer |

## Context mechanisms observed (all turns)

| Mechanism | Turns |
|-----------|------:|
| Carried entity applied (\`carried_entity_applied\`) | ${totals.carriedApplied} |
| Clarification answer bound (\`clarification_answer_bound\`) | ${totals.clarificationBound} |

Missing-order clarification reduction: **${reduction === null ? 'n/a' : `${(reduction * 100).toFixed(1)}%`}**
(${totals.baselineMissing} -> ${totals.p0bMissing} follow-up turns).

## Per-case results

| Case | Scenario | Turns | Follow-ups | Baseline missing | P0-B missing | Carried applied | Clarification bound |
|------|----------|------:|-----------:|-----------------:|-------------:|----------------:|--------------------:|
${rows
  .map(
    (row) =>
      `| ${row.case_id} | ${row.scenario} | ${row.turns} | ${row.followUps} | ${row.baselineMissing} | ${row.p0bMissing} | ${row.carriedApplied} | ${row.clarificationBound} |`,
  )
  .join('\n')}

## Interpretation

- Stateless routing loses the order reference on follow-up turns and
  defers to triage/clarification (\`required_order_id_missing\`).
- P0-B conversation context (L2 carried entities + clarification
  binding) restores the order reference from the conversation state,
  so the same follow-up turn routes deterministically with the tool
  plan intact.
- Remaining P0-B missing-order turns are genuinely ambiguous
  follow-ups (for example "the other one I placed" with no prior
  order in the conversation) — these correctly resolve to a
  clarification ask rather than a fabricated answer.

## Measurement Boundary

- Router intent resolution, entity extraction, sensitive-signal
  detection, and carried-entity merging are the production code
  paths (\`routeAgentMessage\`).
- The conversation state machine transitions mirror
  \`apps/api/src/ticket-service.ts\` (entity carryover, clarification
  open/bind) but run in memory; no database or provider call is
  involved.
- The dataset's \`expected_action\` fields were authored against the
  stateless system, so this report quantifies router behavior deltas
  rather than runner pass/fail; the behavioral contract is enforced
  by \`packages/eval/src/multiturn-context.test.ts\` and the
  simulated acceptance suite (\`scripts/simulated-acceptance.mjs\`).
`;

await mkdir('reports', { recursive: true });
if (checkOnly) {
  const current = await readFile('reports/multiturn_eval_report.md', 'utf8').catch(
    () => '',
  );
  if (current !== content) {
    console.error(
      'reports/multiturn_eval_report.md is not reproducible; regenerate it',
    );
    process.exit(1);
  }
  console.log('multiturn report is reproducible');
} else {
  await writeFile('reports/multiturn_eval_report.md', content, 'utf8');
  console.log('generated reports/multiturn_eval_report.md');
  console.log(
    `multiturn context: follow-ups=${totals.followUps}, ` +
      `baseline missing=${totals.baselineMissing}, ` +
      `p0b missing=${totals.p0bMissing}`,
  );
}
