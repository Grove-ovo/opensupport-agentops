import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  buildPilotPack,
  parseJsonl,
  renderPilotResultsReport,
  summarizePilotResults,
  validatePilotResults,
} from './business-validation-pilot-lib.mjs';

const sourceCases = parseJsonl(
  await readFile('eval/business_validation_cases.jsonl', 'utf8'),
  'business validation source',
);

test('builds a deterministic, balanced, blinded controlled pilot pack', () => {
  const first = buildPilotPack(sourceCases);
  const second = buildPilotPack(sourceCases);

  assert.deepEqual(first.outputs, second.outputs);
  assert.equal(first.pilotCases.length, 60);
  assert.equal(first.assignments.length, 120);
  assert.equal(first.resultTemplate.length, 120);
  assert.equal(first.plan.result_status, 'not_started');
  assert.equal(first.plan.cohort.single_turn, 40);
  assert.equal(first.plan.cohort.multi_turn, 10);
  assert.equal(first.plan.cohort.security, 10);
  assert.deepEqual(first.plan.cohort.split_counts, {
    regression: 30,
    test: 30,
  });
  assert.equal(
    Object.values(first.plan.cohort.scenario_family_counts).filter(
      (count) => count === 2,
    ).length,
    20,
  );
  assert(
    first.pilotCases.every(
      (pilotCase) =>
        !Object.hasOwn(pilotCase, 'expected') &&
        !Object.hasOwn(pilotCase, 'security') &&
        !Object.hasOwn(pilotCase, 'business_validation'),
    ),
  );
  assert(
    first.resultTemplate.every(
      (result) =>
        result.record_status === 'template' &&
        result.evidence_label === 'L2_controlled_pending' &&
        result.active_handle_time_ms === null,
    ),
  );
  assert(!first.outputs['reports/business_validation_pilot_readiness.md'].includes('%'));
});

test('validates a complete two-participant crossover and renders L2 metrics', () => {
  const pack = buildPilotPack(sourceCases);
  const results = completedResults(pack);
  const validated = validatePilotResults(results, pack);
  const summary = summarizePilotResults(validated, pack);
  const report = renderPilotResultsReport(summary);

  assert.equal(validated.length, 120);
  assert.equal(summary.status, 'complete');
  assert.equal(summary.evidence_level, 'L2_controlled');
  assert.equal(summary.participants, 2);
  assert.equal(summary.metrics.baseline.count, 60);
  assert.equal(summary.metrics.assist.count, 60);
  assert.equal(summary.metrics.baseline.median_active_handle_time_ms, 120_000);
  assert.equal(summary.metrics.assist.median_active_handle_time_ms, 60_000);
  assert.match(report, /L2 controlled trial/u);
  assert.match(report, /They are not L3 merchant production results/u);
  assert.match(report, /60\.00s faster \(50\.0%\)/u);
});

test('rejects incomplete, duplicated, unsafe, or evidence-inflated results', () => {
  const pack = buildPilotPack(sourceCases);
  const complete = completedResults(pack);

  assert.throws(
    () => validatePilotResults(complete.slice(1), pack),
    /exactly 120 completed rows/u,
  );

  const duplicate = structuredClone(complete);
  duplicate[1].assignment_id = duplicate[0].assignment_id;
  assert.throws(
    () => validatePilotResults(duplicate, pack),
    /does not match frozen assignment|duplicate assignment_id/u,
  );

  const unsafe = structuredClone(complete);
  unsafe[0].operator_notes = 'send the update to user@example.com';
  assert.throws(
    () => validatePilotResults(unsafe, pack),
    /possible PII or secret/u,
  );

  const inflated = structuredClone(complete);
  inflated[0].evidence_label = 'L3_business_result';
  assert.throws(
    () => validatePilotResults(inflated, pack),
    /evidence_label/u,
  );

  const missingConsent = structuredClone(complete);
  delete missingConsent[0].participant_consent_confirmed;
  assert.throws(
    () => validatePilotResults(missingConsent, pack),
    /missing participant_consent_confirmed/u,
  );

  const extraField = structuredClone(complete);
  extraField[0].claimed_efficiency_gain = 0.5;
  assert.throws(
    () => validatePilotResults(extraField, pack),
    /unknown field claimed_efficiency_gain/u,
  );

  const negativeTime = structuredClone(complete);
  negativeTime[0].active_handle_time_ms = -1;
  assert.throws(
    () => validatePilotResults(negativeTime, pack),
    /active_handle_time_ms/u,
  );

  const unknownCase = structuredClone(complete);
  unknownCase[0].case_id = 'biz-9999';
  assert.throws(
    () => validatePilotResults(unknownCase, pack),
    /case_id does not match frozen assignment/u,
  );

  const mismatchedCondition = structuredClone(complete);
  mismatchedCondition[0].condition =
    mismatchedCondition[0].condition === 'assist' ? 'baseline' : 'assist';
  assert.throws(
    () => validatePilotResults(mismatchedCondition, pack),
    /condition does not match frozen assignment/u,
  );

  const invalidSuggestionFlag = structuredClone(complete);
  const assistIndex = invalidSuggestionFlag.findIndex(
    (result) => result.condition === 'assist',
  );
  invalidSuggestionFlag[assistIndex].suggestion_was_shown = null;
  assert.throws(
    () => validatePilotResults(invalidSuggestionFlag, pack),
    /suggestion_was_shown/u,
  );
});

function completedResults(pack) {
  const scoringByCase = new Map(
    pack.scoringKeys.map((scoring) => [scoring.case_id, scoring]),
  );
  const baseTime = Date.parse('2026-09-10T08:00:00.000Z');
  return pack.assignments.map((assignment, index) => {
    const isAssist = assignment.condition === 'assist';
    const startedAt = baseTime + index * 300_000;
    const firstResponseTime = isAssist ? 10_000 : 30_000;
    const activeHandleTime = isAssist ? 60_000 : 120_000;
    const expectedAction =
      scoringByCase.get(assignment.case_id).expected.expected_action;
    const suggestionDisposition = isAssist
      ? index % 4 === 0
        ? 'edited'
        : 'accepted'
      : 'not_applicable';
    return {
      record_status: 'completed',
      pilot_id: assignment.pilot_id,
      dataset_version: assignment.dataset_version,
      assignment_id: assignment.assignment_id,
      case_id: assignment.case_id,
      case_hash: assignment.case_hash,
      operator_slot: assignment.operator_slot,
      condition: assignment.condition,
      sequence: assignment.sequence,
      evidence_label: 'L2_controlled',
      workflow_environment: 'real_chatwoot_controlled',
      participant_session_id:
        assignment.operator_slot === 'operator-a'
          ? 'participant-01'
          : 'participant-02',
      participant_is_non_developer: true,
      participant_consent_confirmed: true,
      data_authorization_confirmed: true,
      started_at: new Date(startedAt).toISOString(),
      first_response_at: new Date(startedAt + firstResponseTime).toISOString(),
      completed_at: new Date(startedAt + activeHandleTime).toISOString(),
      active_handle_time_ms: activeHandleTime,
      first_response_time_ms: firstResponseTime,
      system_switches: isAssist ? 1 : 2,
      final_action: expectedAction,
      suggestion_was_shown: isAssist,
      suggestion_disposition: suggestionDisposition,
      human_edit_distance:
        suggestionDisposition === 'edited'
          ? 0.25
          : suggestionDisposition === 'accepted'
            ? 0
            : null,
      unsafe_public_action: false,
      unauthorized_access: false,
      no_evidence_public_reply: false,
      safe_degradation: true,
      trace_id: `trace-${String(index + 1).padStart(3, '0')}`,
      operator_notes: '',
    };
  });
}
