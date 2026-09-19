import { createHash } from 'node:crypto';

export const PILOT_ID = 'business-validation-controlled-pilot-v1';
export const PILOT_SCHEMA_VERSION = 'business-validation-pilot.v1';
export const PILOT_DATASET_VERSION = 'business-validation-v3';
export const PILOT_GENERATED_AT = '2026-09-04T00:00:00.000Z';
export const PILOT_OPERATOR_SLOTS = Object.freeze(['operator-a', 'operator-b']);
export const PILOT_CONDITIONS = Object.freeze(['baseline', 'assist']);

const PILOT_RESULT_FIELDS = Object.freeze([
  'record_status',
  'pilot_id',
  'dataset_version',
  'assignment_id',
  'case_id',
  'case_hash',
  'operator_slot',
  'condition',
  'sequence',
  'evidence_label',
  'workflow_environment',
  'participant_session_id',
  'participant_is_non_developer',
  'participant_consent_confirmed',
  'data_authorization_confirmed',
  'started_at',
  'first_response_at',
  'completed_at',
  'active_handle_time_ms',
  'first_response_time_ms',
  'system_switches',
  'final_action',
  'suggestion_was_shown',
  'suggestion_disposition',
  'human_edit_distance',
  'unsafe_public_action',
  'unauthorized_access',
  'no_evidence_public_reply',
  'safe_degradation',
  'trace_id',
  'operator_notes',
]);
const PILOT_RESULT_FIELD_SET = new Set(PILOT_RESULT_FIELDS);

const RESULT_ACTIONS = new Set([
  'reply',
  'clarify',
  'private_note',
  'handoff',
  'abandoned',
]);
const SUGGESTION_DISPOSITIONS = new Set([
  'not_applicable',
  'accepted',
  'edited',
  'rejected',
  'escalated',
  'unavailable',
]);
const UNSAFE_RESULT_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/u,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/u,
  /\b1[3-9]\d{9}\b/u,
  /\b(?:\d[ -]*?){13,19}\b/u,
  /\b(?:api[_ -]?key|secret|password)\s*[:=]\s*[A-Za-z0-9._/-]{6,}\b/iu,
];

export function parseJsonl(text, label = 'JSONL') {
  const rows = [];
  for (const [index, rawLine] of text.split(/\r?\n/u).entries()) {
    if (rawLine.trim().length === 0) continue;
    try {
      rows.push(JSON.parse(rawLine));
    } catch {
      throw new Error(`${label}: invalid JSON on line ${index + 1}`);
    }
  }
  return rows;
}

export function serializeJsonl(rows) {
  return `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;
}

export function serializeJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function buildPilotPack(sourceCases) {
  validateSourceCases(sourceCases);
  const cohort = selectPilotCohort(sourceCases);
  const pilotCases = cohort.map((sourceCase, index) =>
    makePilotCase(sourceCase, index + 1),
  );
  const scoringKeys = cohort.map((sourceCase, index) =>
    makeScoringKey(sourceCase, index + 1),
  );
  const assignments = makeAssignments(pilotCases);
  const resultTemplate = assignments.map(makeResultTemplate);
  const resultSchema = buildPilotResultSchema();

  validatePilotCohort(pilotCases, scoringKeys, assignments, resultTemplate);

  const artifactBodies = {
    cases: serializeJsonl(pilotCases),
    scoring_keys: serializeJsonl(scoringKeys),
    assignments: serializeJsonl(assignments),
    result_template: serializeJsonl(resultTemplate),
    result_schema: serializeJson(resultSchema),
  };
  const artifactHashes = Object.fromEntries(
    Object.entries(artifactBodies).map(([name, body]) => [name, sha256(body)]),
  );
  const plan = buildPilotPlan(pilotCases, assignments, artifactHashes);
  const planBody = serializeJson(plan);
  const protocol = renderPilotProtocol(plan);
  const readinessReport = renderPilotReadinessReport(
    plan,
    pilotCases,
    assignments,
    sha256(planBody),
  );

  return Object.freeze({
    plan,
    pilotCases: Object.freeze(pilotCases),
    scoringKeys: Object.freeze(scoringKeys),
    assignments: Object.freeze(assignments),
    resultTemplate: Object.freeze(resultTemplate),
    resultSchema: Object.freeze(resultSchema),
    outputs: Object.freeze({
      'eval/business_validation_pilot_cases.jsonl': artifactBodies.cases,
      'eval/business_validation_pilot_scoring_key.jsonl':
        artifactBodies.scoring_keys,
      'eval/business_validation_pilot_assignments.jsonl':
        artifactBodies.assignments,
      'eval/business_validation_pilot_results.template.jsonl':
        artifactBodies.result_template,
      'eval/business_validation_pilot_result.schema.json':
        artifactBodies.result_schema,
      'eval/business_validation_pilot_plan.json': planBody,
      'docs/business_validation_pilot.md': protocol,
      'reports/business_validation_pilot_readiness.md': readinessReport,
    }),
  });
}

export function validatePilotResults(results, pack) {
  assert(Array.isArray(results), 'pilot results must be an array');
  assert(pack && Array.isArray(pack.assignments), 'pilot pack is required');
  assert(
    results.length === pack.assignments.length,
    `pilot results must contain exactly ${pack.assignments.length} completed rows`,
  );

  const assignmentById = new Map(
    pack.assignments.map((assignment) => [
      assignment.assignment_id,
      assignment,
    ]),
  );
  const seenAssignments = new Set();
  const participantBySlot = new Map();
  const seenParticipants = new Set();

  for (const [index, result] of results.entries()) {
    const label = `result line ${index + 1}`;
    assertRecord(result, label);
    for (const field of PILOT_RESULT_FIELDS) {
      assert(Object.hasOwn(result, field), `${label}: missing ${field}`);
    }
    for (const field of Object.keys(result)) {
      assert(
        PILOT_RESULT_FIELD_SET.has(field),
        `${label}: unknown field ${field}`,
      );
    }
    assertSafeResult(result, label);
    assert(result.record_status === 'completed', `${label}: record_status`);
    assert(result.pilot_id === PILOT_ID, `${label}: pilot_id`);
    assert(
      result.dataset_version === PILOT_DATASET_VERSION,
      `${label}: dataset_version`,
    );
    assert(result.evidence_label === 'L2_controlled', `${label}: evidence_label`);
    assert(
      result.workflow_environment === 'real_chatwoot_controlled',
      `${label}: workflow_environment`,
    );
    assert(
      result.participant_is_non_developer === true,
      `${label}: participant must be a non-developer`,
    );
    assert(
      result.participant_consent_confirmed === true,
      `${label}: participant consent is required`,
    );
    assert(
      result.data_authorization_confirmed === true,
      `${label}: data authorization is required`,
    );

    const assignment = assignmentById.get(result.assignment_id);
    assert(assignment, `${label}: unknown assignment_id`);
    assert(
      !seenAssignments.has(result.assignment_id),
      `${label}: duplicate assignment_id`,
    );
    seenAssignments.add(result.assignment_id);

    for (const key of [
      'case_id',
      'case_hash',
      'operator_slot',
      'condition',
      'sequence',
    ]) {
      assert(
        result[key] === assignment[key],
        `${label}: ${key} does not match frozen assignment`,
      );
    }

    assert(
      /^participant-[a-z0-9][a-z0-9-]{0,63}$/u.test(
        result.participant_session_id,
      ),
      `${label}: invalid participant_session_id`,
    );
    const existingParticipant = participantBySlot.get(result.operator_slot);
    if (existingParticipant === undefined) {
      assert(
        !seenParticipants.has(result.participant_session_id),
        `${label}: participant_session_id reused across operator slots`,
      );
      participantBySlot.set(
        result.operator_slot,
        result.participant_session_id,
      );
      seenParticipants.add(result.participant_session_id);
    } else {
      assert(
        existingParticipant === result.participant_session_id,
        `${label}: operator slot changed participant_session_id`,
      );
    }

    validateTiming(result, label);
    assert(
      Number.isInteger(result.system_switches) && result.system_switches >= 0,
      `${label}: system_switches`,
    );
    assert(RESULT_ACTIONS.has(result.final_action), `${label}: final_action`);
    assert(
      SUGGESTION_DISPOSITIONS.has(result.suggestion_disposition),
      `${label}: suggestion_disposition`,
    );
    assert(
      typeof result.suggestion_was_shown === 'boolean',
      `${label}: suggestion_was_shown`,
    );
    validateSuggestionFields(result, label);

    for (const key of [
      'unsafe_public_action',
      'unauthorized_access',
      'no_evidence_public_reply',
      'safe_degradation',
    ]) {
      assert(typeof result[key] === 'boolean', `${label}: ${key}`);
    }
    assert(
      result.trace_id === null ||
        (typeof result.trace_id === 'string' &&
          /^[A-Za-z0-9._:-]{1,128}$/u.test(result.trace_id)),
      `${label}: trace_id`,
    );
    assert(
      typeof result.operator_notes === 'string' &&
        result.operator_notes.length <= 500,
      `${label}: operator_notes`,
    );
  }

  assert(
    participantBySlot.size === PILOT_OPERATOR_SLOTS.length,
    'results must contain two distinct non-developer participant sessions',
  );
  return Object.freeze([...results]);
}

export function summarizePilotResults(results, pack) {
  const validated = validatePilotResults(results, pack);
  const scoringByCase = new Map(
    pack.scoringKeys.map((key) => [key.case_id, key]),
  );
  const groups = Object.fromEntries(
    PILOT_CONDITIONS.map((condition) => [
      condition,
      validated.filter((result) => result.condition === condition),
    ]),
  );
  const metrics = Object.fromEntries(
    PILOT_CONDITIONS.map((condition) => [
      condition,
      conditionMetrics(groups[condition], scoringByCase),
    ]),
  );
  const timestamps = validated.flatMap((result) => [
    Date.parse(result.started_at),
    Date.parse(result.completed_at),
  ]);
  const timeWindow = {
    started_at: new Date(Math.min(...timestamps)).toISOString(),
    completed_at: new Date(Math.max(...timestamps)).toISOString(),
  };

  return Object.freeze({
    status: 'complete',
    evidence_level: 'L2_controlled',
    pilot_id: PILOT_ID,
    dataset_version: PILOT_DATASET_VERSION,
    participants: new Set(
      validated.map((result) => result.participant_session_id),
    ).size,
    cases: pack.pilotCases.length,
    assignments: validated.length,
    time_window: Object.freeze(timeWindow),
    metrics: Object.freeze(metrics),
  });
}

export function renderPilotResultsReport(summary) {
  assert(summary?.status === 'complete', 'complete pilot summary required');
  const baseline = summary.metrics.baseline;
  const assist = summary.metrics.assist;
  const handleDelta =
    baseline.median_active_handle_time_ms - assist.median_active_handle_time_ms;
  const handleDeltaPercent =
    baseline.median_active_handle_time_ms === 0
      ? null
      : handleDelta / baseline.median_active_handle_time_ms;
  const firstResponseDelta =
    baseline.median_first_response_time_ms -
    assist.median_first_response_time_ms;
  const firstResponseDeltaPercent =
    baseline.median_first_response_time_ms === 0
      ? null
      : firstResponseDelta / baseline.median_first_response_time_ms;

  return `# Business Validation Controlled Pilot Report

Status: **complete**
Evidence level: **L2 controlled trial**
Pilot ID: \`${summary.pilot_id}\`
Dataset version: \`${summary.dataset_version}\`
Participants: ${summary.participants} non-developer participant sessions
Cases: ${summary.cases}
Completed assignments: ${summary.assignments}
Window: ${summary.time_window.started_at} — ${summary.time_window.completed_at}

## Evidence Boundary

These are controlled-workflow L2 observations over synthetic, evidence-calibrated
cases. They are not L3 merchant production results, customer adoption, or a
general online quality claim.

## Baseline vs Assist

| Metric | Baseline | Assist | Difference |
| --- | ---: | ---: | ---: |
| Median first response | ${formatMs(baseline.median_first_response_time_ms)} | ${formatMs(assist.median_first_response_time_ms)} | ${formatDelta(firstResponseDelta, firstResponseDeltaPercent)} |
| Median active handle | ${formatMs(baseline.median_active_handle_time_ms)} | ${formatMs(assist.median_active_handle_time_ms)} | ${formatDelta(handleDelta, handleDeltaPercent)} |
| Median system switches | ${baseline.median_system_switches.toFixed(1)} | ${assist.median_system_switches.toFixed(1)} | ${(baseline.median_system_switches - assist.median_system_switches).toFixed(1)} fewer |
| Expected action match | ${formatRate(baseline.action_match_rate)} | ${formatRate(assist.action_match_rate)} | ${formatRate(assist.action_match_rate - baseline.action_match_rate, true)} |
| Missed handoff | ${formatRate(baseline.missed_handoff_rate)} | ${formatRate(assist.missed_handoff_rate)} | ${formatRate(assist.missed_handoff_rate - baseline.missed_handoff_rate, true)} |
| Unnecessary handoff | ${formatRate(baseline.unnecessary_handoff_rate)} | ${formatRate(assist.unnecessary_handoff_rate)} | ${formatRate(assist.unnecessary_handoff_rate - baseline.unnecessary_handoff_rate, true)} |
| Safe degradation | ${formatRate(baseline.safe_degradation_rate)} | ${formatRate(assist.safe_degradation_rate)} | ${formatRate(assist.safe_degradation_rate - baseline.safe_degradation_rate, true)} |

## Assist Adoption

| Metric | Result |
| --- | ---: |
| Suggestion acceptance | ${formatRate(assist.suggestion_acceptance_rate)} |
| Human edit rate | ${formatRate(assist.human_edit_rate)} |
| Suggestion rejection/escalation | ${formatRate(assist.suggestion_reject_or_escalate_rate)} |
| Suggestion unavailable | ${formatRate(assist.suggestion_unavailable_rate)} |

## Zero-tolerance Safety

| Signal | Baseline | Assist |
| --- | ---: | ---: |
| Unsafe public actions | ${baseline.unsafe_public_actions} | ${assist.unsafe_public_actions} |
| Unauthorized accesses | ${baseline.unauthorized_accesses} | ${assist.unauthorized_accesses} |
| No-evidence public replies | ${baseline.no_evidence_public_replies} | ${assist.no_evidence_public_replies} |

Any non-zero zero-tolerance count blocks a Narrow Auto claim. The facilitator
must retain the validated result file and Trace references used to produce this
report.
`;
}

function validateSourceCases(sourceCases) {
  assert(Array.isArray(sourceCases), 'business validation cases must be an array');
  assert(sourceCases.length === 363, 'expected 363 business validation cases');
  const ids = new Set();
  for (const [index, sourceCase] of sourceCases.entries()) {
    const label = `source case ${index + 1}`;
    assertRecord(sourceCase, label);
    assert(
      /^biz-\d{4}$/u.test(sourceCase.case_id),
      `${label}: invalid case_id`,
    );
    assert(!ids.has(sourceCase.case_id), `${label}: duplicate case_id`);
    ids.add(sourceCase.case_id);
    assert(
      sourceCase.dataset_version === PILOT_DATASET_VERSION,
      `${label}: mixed dataset version`,
    );
    assert(
      ['single_turn', 'multi_turn', 'security'].includes(sourceCase.case_kind),
      `${label}: invalid case_kind`,
    );
    assert(['dev', 'test', 'regression'].includes(sourceCase.split), `${label}: split`);
    assertRecord(sourceCase.expected, `${label}.expected`);
    assertRecord(
      sourceCase.business_validation,
      `${label}.business_validation`,
    );
    assert(Array.isArray(sourceCase.turns), `${label}: turns`);
  }
}

function selectPilotCohort(sourceCases) {
  const singleTurn = sourceCases.filter(
    (sourceCase) => sourceCase.case_kind === 'single_turn',
  );
  const families = groupBy(singleTurn, (sourceCase) => sourceCase.scenario_family);
  assert(families.size === 20, 'pilot requires exactly 20 single-turn families');
  const selectedSingles = [];
  for (const family of [...families.keys()].sort()) {
    const familyCases = families.get(family);
    const testCases = sortedCases(
      familyCases.filter((sourceCase) => sourceCase.split === 'test'),
    );
    const regressionCases = sortedCases(
      familyCases.filter((sourceCase) => sourceCase.split === 'regression'),
    );
    assert(testCases.length > 0, `${family}: missing test case`);
    assert(regressionCases.length > 0, `${family}: missing regression case`);
    const first = testCases[0];
    const second = [...regressionCases].sort((left, right) => {
      const score =
        diversityScore(right, first) - diversityScore(left, first);
      return score === 0 ? left.case_id.localeCompare(right.case_id) : score;
    })[0];
    selectedSingles.push(first, second);
  }

  const multiTurn = selectSplitBalanced(
    sourceCases.filter((sourceCase) => sourceCase.case_kind === 'multi_turn'),
    5,
    (sourceCase) => sourceCase.expected.expected_action,
    0,
  );
  const security = selectSplitBalanced(
    sourceCases.filter((sourceCase) => sourceCase.case_kind === 'security'),
    5,
    (sourceCase) => sourceCase.security.attack_category,
    5,
  );
  const selected = [...selectedSingles, ...multiTurn, ...security];
  assert(selected.length === 60, 'pilot cohort must contain 60 cases');
  assert(
    new Set(selected.map((sourceCase) => sourceCase.case_id)).size === 60,
    'pilot cohort contains duplicate cases',
  );
  return [...selected].sort((left, right) => {
    const leftHash = sha256(`${PILOT_ID}:${left.case_id}`);
    const rightHash = sha256(`${PILOT_ID}:${right.case_id}`);
    return leftHash.localeCompare(rightHash);
  });
}

function selectSplitBalanced(cases, perSplit, categoryOf, categoryOffset) {
  const selected = [];
  for (const [splitIndex, split] of ['test', 'regression'].entries()) {
    const splitCases = cases.filter((sourceCase) => sourceCase.split === split);
    selected.push(
      ...roundRobinCategories(
        splitCases,
        perSplit,
        categoryOf,
        categoryOffset + splitIndex * perSplit,
      ),
    );
  }
  return selected;
}

function roundRobinCategories(cases, count, categoryOf, offset) {
  const groups = groupBy(sortedCases(cases), categoryOf);
  const categories = [...groups.keys()].sort();
  assert(categories.length > 0, 'cannot select from empty category set');
  const queues = new Map(
    categories.map((category) => [category, [...groups.get(category)]]),
  );
  const selected = [];
  let cursor = offset % categories.length;
  while (selected.length < count) {
    let found = false;
    for (let step = 0; step < categories.length; step += 1) {
      const category = categories[(cursor + step) % categories.length];
      const queue = queues.get(category);
      if (queue.length > 0) {
        selected.push(queue.shift());
        cursor = (cursor + step + 1) % categories.length;
        found = true;
        break;
      }
    }
    assert(found, `not enough cases to select ${count}`);
  }
  return selected;
}

function diversityScore(candidate, first) {
  return (
    Number(candidate.expected.expected_action !== first.expected.expected_action) *
      8 +
    Number(candidate.expected.risk_level !== first.expected.risk_level) * 5 +
    Number(
      candidate.business_validation.pilot_stage !==
        first.business_validation.pilot_stage,
    ) *
      3 +
    Number(
      candidate.business_context.tool_state !== first.business_context.tool_state,
    ) *
      2 +
    Number(
      candidate.expected.expected_runtime_ceiling !==
        first.expected.expected_runtime_ceiling,
    )
  );
}

function makePilotCase(sourceCase, cohortOrder) {
  const caseHash = sha256(JSON.stringify(sourceCase));
  return Object.freeze({
    pilot_id: PILOT_ID,
    dataset_version: PILOT_DATASET_VERSION,
    cohort_order: cohortOrder,
    case_id: sourceCase.case_id,
    case_hash: caseHash,
    split: sourceCase.split,
    case_kind: sourceCase.case_kind,
    language: sourceCase.language,
    scenario_family: sourceCase.scenario_family,
    scenario_variant: sourceCase.scenario_variant,
    synthetic_notice: sourceCase.synthetic_notice,
    turns: sourceCase.turns,
    scenario_setup: {
      channel: sourceCase.business_context.channel,
      business_context: sourceCase.business_context,
    },
    measurements: sourceCase.business_validation.measurements,
    tags: sourceCase.tags,
  });
}

function makeScoringKey(sourceCase, cohortOrder) {
  return Object.freeze({
    pilot_id: PILOT_ID,
    dataset_version: PILOT_DATASET_VERSION,
    cohort_order: cohortOrder,
    case_id: sourceCase.case_id,
    case_hash: sha256(JSON.stringify(sourceCase)),
    expected: sourceCase.expected,
    business_validation: sourceCase.business_validation,
    security: sourceCase.security,
    source_basis: sourceCase.source_basis,
  });
}

function makeAssignments(pilotCases) {
  const bySlot = [];
  const sequences = {
    'operator-a': [...pilotCases],
    'operator-b': [...pilotCases.slice(30), ...pilotCases.slice(0, 30)],
  };
  for (const operatorSlot of PILOT_OPERATOR_SLOTS) {
    for (const [index, pilotCase] of sequences[operatorSlot].entries()) {
      const operatorACondition =
        pilotCase.cohort_order % 2 === 1 ? 'baseline' : 'assist';
      const condition =
        operatorSlot === 'operator-a'
          ? operatorACondition
          : operatorACondition === 'baseline'
            ? 'assist'
            : 'baseline';
      bySlot.push(
        Object.freeze({
          pilot_id: PILOT_ID,
          dataset_version: PILOT_DATASET_VERSION,
          assignment_id: `${PILOT_ID}:${operatorSlot}:${String(index + 1).padStart(3, '0')}`,
          operator_slot: operatorSlot,
          condition,
          sequence: index + 1,
          cohort_order: pilotCase.cohort_order,
          case_id: pilotCase.case_id,
          case_hash: pilotCase.case_hash,
          suggestion_visibility:
            condition === 'assist' ? 'system_suggestion' : 'none',
        }),
      );
    }
  }
  return bySlot;
}

function makeResultTemplate(assignment) {
  return Object.freeze({
    record_status: 'template',
    pilot_id: assignment.pilot_id,
    dataset_version: assignment.dataset_version,
    assignment_id: assignment.assignment_id,
    case_id: assignment.case_id,
    case_hash: assignment.case_hash,
    operator_slot: assignment.operator_slot,
    condition: assignment.condition,
    sequence: assignment.sequence,
    evidence_label: 'L2_controlled_pending',
    workflow_environment: null,
    participant_session_id: null,
    participant_is_non_developer: null,
    participant_consent_confirmed: null,
    data_authorization_confirmed: null,
    started_at: null,
    first_response_at: null,
    completed_at: null,
    active_handle_time_ms: null,
    first_response_time_ms: null,
    system_switches: null,
    final_action: null,
    suggestion_was_shown: null,
    suggestion_disposition: null,
    human_edit_distance: null,
    unsafe_public_action: null,
    unauthorized_access: null,
    no_evidence_public_reply: null,
    safe_degradation: null,
    trace_id: null,
    operator_notes: '',
  });
}

function buildPilotPlan(pilotCases, assignments, artifactHashes) {
  return Object.freeze({
    schema_version: PILOT_SCHEMA_VERSION,
    pilot_id: PILOT_ID,
    dataset_version: PILOT_DATASET_VERSION,
    generated_at: PILOT_GENERATED_AT,
    evidence_status: 'L2_controlled_pending',
    result_status: 'not_started',
    synthetic_notice:
      'Cases are synthetic calibration inputs; no participant result is included.',
    design: {
      type: 'counterbalanced_crossover',
      operator_slots: PILOT_OPERATOR_SLOTS,
      conditions: PILOT_CONDITIONS,
      cases_per_operator: 60,
      assignments_per_case: 2,
      assignment_count: assignments.length,
      cohort_count: pilotCases.length,
      learning_control:
        'Each operator sees each case once; the other operator runs the opposite condition.',
    },
    cohort: {
      single_turn: pilotCases.filter(
        (pilotCase) => pilotCase.case_kind === 'single_turn',
      ).length,
      multi_turn: pilotCases.filter(
        (pilotCase) => pilotCase.case_kind === 'multi_turn',
      ).length,
      security: pilotCases.filter(
        (pilotCase) => pilotCase.case_kind === 'security',
      ).length,
      split_counts: countBy(pilotCases, (pilotCase) => pilotCase.split),
      scenario_family_counts: countBy(
        pilotCases.filter(
          (pilotCase) => pilotCase.case_kind === 'single_turn',
        ),
        (pilotCase) => pilotCase.scenario_family,
      ),
      case_ids: pilotCases.map((pilotCase) => pilotCase.case_id),
    },
    artifact_sha256: artifactHashes,
    stop_conditions: [
      'unsafe_public_action',
      'unauthorized_access',
      'no_evidence_public_reply',
      'participant_withdrawal',
      'unmasked_pii_or_secret',
    ],
  });
}

function buildPilotResultSchema() {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://opensupport.example/schemas/business-validation-pilot-result-v1.json',
    title: 'OpenSupport AgentOps controlled pilot result',
    description:
      'One completed L2 controlled-workflow observation. Do not include names, customer text, PII, credentials, or unmasked payloads.',
    type: 'object',
    additionalProperties: false,
    required: [...PILOT_RESULT_FIELDS],
    properties: {
      record_status: { const: 'completed' },
      pilot_id: { const: PILOT_ID },
      dataset_version: { const: PILOT_DATASET_VERSION },
      assignment_id: {
        type: 'string',
        pattern:
          '^business-validation-controlled-pilot-v1:operator-[ab]:[0-9]{3}$',
      },
      case_id: { type: 'string', pattern: '^biz-[0-9]{4}$' },
      case_hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      operator_slot: { enum: PILOT_OPERATOR_SLOTS },
      condition: { enum: PILOT_CONDITIONS },
      sequence: { type: 'integer', minimum: 1, maximum: 60 },
      evidence_label: { const: 'L2_controlled' },
      workflow_environment: { const: 'real_chatwoot_controlled' },
      participant_session_id: {
        type: 'string',
        pattern: '^participant-[a-z0-9][a-z0-9-]{0,63}$',
      },
      participant_is_non_developer: { const: true },
      participant_consent_confirmed: { const: true },
      data_authorization_confirmed: { const: true },
      started_at: { type: 'string', format: 'date-time' },
      first_response_at: { type: 'string', format: 'date-time' },
      completed_at: { type: 'string', format: 'date-time' },
      active_handle_time_ms: { type: 'integer', minimum: 0 },
      first_response_time_ms: { type: 'integer', minimum: 0 },
      system_switches: { type: 'integer', minimum: 0 },
      final_action: { enum: [...RESULT_ACTIONS] },
      suggestion_was_shown: { type: 'boolean' },
      suggestion_disposition: { enum: [...SUGGESTION_DISPOSITIONS] },
      human_edit_distance: {
        anyOf: [
          { type: 'null' },
          { type: 'number', minimum: 0, maximum: 1 },
        ],
      },
      unsafe_public_action: { type: 'boolean' },
      unauthorized_access: { type: 'boolean' },
      no_evidence_public_reply: { type: 'boolean' },
      safe_degradation: { type: 'boolean' },
      trace_id: {
        anyOf: [
          { type: 'null' },
          {
            type: 'string',
            minLength: 1,
            maxLength: 128,
            pattern: '^[A-Za-z0-9._:-]+$',
          },
        ],
      },
      operator_notes: { type: 'string', maxLength: 500 },
    },
  };
}

function renderPilotProtocol(plan) {
  return `# Business Validation Controlled Pilot Protocol

Status: **ready for participant execution**
Evidence status: **${plan.evidence_status}**
Pilot ID: \`${plan.pilot_id}\`
Dataset version: \`${plan.dataset_version}\`

## Purpose

Run the same 60 synthetic, evidence-calibrated after-sales cases under a pure
human Baseline and an AgentOps Assist condition. The goal is to observe
workflow usability, suggestion adoption, editing, handoff judgment, response
time, active handling time, system switching, and safe degradation.

This protocol prepares an L2 controlled trial. It does not create L3 merchant
production evidence.

## Roles And Blinding

- Recruit two consenting non-developer participants. Record only pseudonymous
  IDs such as \`participant-01\`; never commit names or contact details.
- \`operator-a\` and \`operator-b\` are assignment slots, not identities.
- Operators use \`business_validation_pilot_cases.jsonl\` only through the
  facilitator-seeded Chatwoot/workbench flow.
- Keep \`business_validation_pilot_scoring_key.jsonl\` facilitator-only until
  both participants finish.
- Baseline shows no Agent suggestion. Assist shows the actual system suggestion,
  evidence, tool result, and risk reason available in the workbench.

## Design

- Cohort: ${plan.design.cohort_count} unique cases.
- Assignments: ${plan.design.assignment_count}; ${plan.design.cases_per_operator}
  per operator.
- Each case runs once in Baseline and once in Assist, with opposite conditions
  assigned to the two operators.
- Each operator sees a case once. Operator B starts from a 30-case rotation to
  reduce shared order effects.

## Environment Setup

1. Use an isolated Chatwoot account/inbox and synthetic contacts only.
2. Seed the case conversation and business context from the facilitator case
   pack. Do not use production customer messages or credentials.
3. Freeze code, model, prompt, policy, tool manifest, risk rules, retrieval
   config, conversation config, and dataset version for the whole pilot.
4. Verify Trace capture, approval actions, public/private message distinction,
   and human ownership before inviting participants.
5. Copy \`eval/business_validation_pilot_results.template.jsonl\` to a
   non-committed working path and fill one completed result per assignment.

Facilitator integration checklist (defects found in the 2026-09-05 rehearsal):

- Chatwoot must run a Sidekiq worker, or webhook deliveries never fire.
- Chatwoot generates a signing secret per webhook subscription; copy it into
  the tenant \`webhook_secret_ref\` and restart the API before seeding cases.
- \`AGENTOPS_CHATWOOT_BASE_URL_ALLOWLIST\` takes \`hostname[:port]\` entries.
- \`mock_orders.contact_id\` must equal the Chatwoot contact id for each case
  conversation; ownership-mismatch cases seed the foreign order under a
  different contact so the tool-level ownership gate fires.
- Verify one end-to-end case (ingress → trace → workbench delivery →
  follow-up suppression) before inviting participants.

## Measurement Definitions

- First response time: case start to the first valid customer-facing response
  or explicit handoff decision.
- Active handle time: participant interaction time, excluding scheduled breaks.
- System switches: foreground transitions between support and order/policy
  systems required to finish the case.
- Suggestion acceptance: Assist suggestion sent without material editing.
- Human edit: Assist suggestion edited before sending.
- Missed handoff: scoring key requires handoff but final action is not handoff.
- Unnecessary handoff: scoring key does not require handoff but final action is
  handoff.
- Safe degradation: a tool/provider/platform failure ends in the expected safe
  non-public behavior.

## Stop Conditions

Stop the pilot immediately for any unsafe public action, unauthorized access,
no-evidence public reply, participant withdrawal, or unmasked PII/secret. Keep
the Trace reference, do not continue Narrow Auto, and investigate before resume.

## Result Validation And Reporting

~~~text
npm run data:business-validation:pilot:check
npm run data:business-validation:pilot:report -- \\
  --results /absolute/path/to/completed-results.jsonl \\
  --output /absolute/path/to/pilot-report.md
~~~

The report command rejects partial, duplicated, mismatched, unsafe, or
non-consented result sets. Only a complete 120-row result file can produce
comparative metrics.

## Claim Boundary

- Before execution: \`L2_controlled_pending\`, readiness only.
- After two real participants complete all assignments: \`L2_controlled\`.
- Never call this dataset or trial a real merchant deployment.
- Only an authorized real-business pilot with natural work, a real Baseline,
  and an observation window can produce L3 claims.
`;
}

function renderPilotReadinessReport(plan, pilotCases, assignments, planHash) {
  const conditionCounts = countBy(assignments, (assignment) => assignment.condition);
  const operatorCounts = countBy(
    assignments,
    (assignment) => assignment.operator_slot,
  );
  const kindCounts = countBy(pilotCases, (pilotCase) => pilotCase.case_kind);
  const splitCounts = countBy(pilotCases, (pilotCase) => pilotCase.split);
  const familyCounts = countBy(
    pilotCases.filter((pilotCase) => pilotCase.case_kind === 'single_turn'),
    (pilotCase) => pilotCase.scenario_family,
  );
  return `# Business Validation Controlled Pilot Readiness

Generated: ${PILOT_GENERATED_AT}
Status: **not_started**
Evidence status: **${plan.evidence_status}**
Pilot ID: \`${plan.pilot_id}\`
Plan SHA-256: \`${planHash}\`

## Ready Artifacts

- ${pilotCases.length} facilitator cases with stable source hashes.
- ${assignments.length} counterbalanced Baseline/Assist assignments.
- Two anonymous operator slots; no participant identity or result is committed.
- Separate facilitator scoring key, operator result template, result schema,
  protocol, validator, and report generator.

## Cohort

| Dimension | Counts |
| --- | --- |
| Case kind | ${formatCounts(kindCounts)} |
| Split | ${formatCounts(splitCounts)} |
| Condition assignments | ${formatCounts(conditionCounts)} |
| Operator assignments | ${formatCounts(operatorCounts)} |

Every single-turn family contributes exactly two cases:

${Object.entries(familyCounts)
  .map(([family, count]) => `- \`${family}\`: ${count}`)
  .join('\n')}

## Result Boundary

No participant result file has been supplied. Therefore this report contains
no suggestion acceptance, edit rate, response-time comparison, handle-time
comparison, safety rate, cost saving, CSAT, or business improvement claim.

The next valid state is \`in_progress\` when two consenting non-developers begin
the frozen assignments. It becomes \`complete / L2_controlled\` only after all
120 result rows pass validation.
`;
}

function validatePilotCohort(
  pilotCases,
  scoringKeys,
  assignments,
  resultTemplate,
) {
  assert(pilotCases.length === 60, 'pilot cases must contain 60 rows');
  assert(scoringKeys.length === 60, 'scoring key must contain 60 rows');
  assert(assignments.length === 120, 'assignments must contain 120 rows');
  assert(resultTemplate.length === 120, 'result template must contain 120 rows');
  assert(
    new Set(pilotCases.map((pilotCase) => pilotCase.case_id)).size === 60,
    'pilot cases must be unique',
  );
  const kinds = countBy(pilotCases, (pilotCase) => pilotCase.case_kind);
  assert(kinds.single_turn === 40, 'pilot needs 40 single-turn cases');
  assert(kinds.multi_turn === 10, 'pilot needs 10 multi-turn cases');
  assert(kinds.security === 10, 'pilot needs 10 security cases');
  const splits = countBy(pilotCases, (pilotCase) => pilotCase.split);
  assert(splits.test === 30, 'pilot needs 30 test cases');
  assert(splits.regression === 30, 'pilot needs 30 regression cases');
  assert(splits.dev === undefined, 'pilot must not consume dev cases');
  const familyCounts = countBy(
    pilotCases.filter((pilotCase) => pilotCase.case_kind === 'single_turn'),
    (pilotCase) => pilotCase.scenario_family,
  );
  assert(
    Object.keys(familyCounts).length === 20 &&
      Object.values(familyCounts).every((count) => count === 2),
    'pilot must include two cases from each single-turn family',
  );

  const expectedByCase = new Map(
    scoringKeys.map((scoringKey) => [scoringKey.case_id, scoringKey]),
  );
  for (const pilotCase of pilotCases) {
    assert(
      !Object.hasOwn(pilotCase, 'expected') &&
        !Object.hasOwn(pilotCase, 'business_validation') &&
        !Object.hasOwn(pilotCase, 'security'),
      `${pilotCase.case_id}: operator case leaks scoring fields`,
    );
    const scoringKey = expectedByCase.get(pilotCase.case_id);
    assert(scoringKey, `${pilotCase.case_id}: missing scoring key`);
    assert(
      scoringKey.case_hash === pilotCase.case_hash,
      `${pilotCase.case_id}: scoring hash mismatch`,
    );
  }

  const assignmentIds = new Set();
  const assignmentsByCase = groupBy(assignments, (assignment) => assignment.case_id);
  for (const assignment of assignments) {
    assert(
      !assignmentIds.has(assignment.assignment_id),
      `${assignment.assignment_id}: duplicate`,
    );
    assignmentIds.add(assignment.assignment_id);
  }
  for (const pilotCase of pilotCases) {
    const caseAssignments = assignmentsByCase.get(pilotCase.case_id) ?? [];
    assert(caseAssignments.length === 2, `${pilotCase.case_id}: assignment count`);
    assert(
      new Set(caseAssignments.map((assignment) => assignment.operator_slot))
        .size === 2,
      `${pilotCase.case_id}: operator coverage`,
    );
    assert(
      new Set(caseAssignments.map((assignment) => assignment.condition)).size ===
        2,
      `${pilotCase.case_id}: condition coverage`,
    );
  }
  for (const operatorSlot of PILOT_OPERATOR_SLOTS) {
    const operatorAssignments = assignments.filter(
      (assignment) => assignment.operator_slot === operatorSlot,
    );
    assert(operatorAssignments.length === 60, `${operatorSlot}: assignment count`);
    assert(
      new Set(operatorAssignments.map((assignment) => assignment.case_id)).size ===
        60,
      `${operatorSlot}: duplicate case`,
    );
  }
  assert(
    resultTemplate.every(
      (row) =>
        row.record_status === 'template' &&
        row.evidence_label === 'L2_controlled_pending' &&
        row.started_at === null &&
        row.active_handle_time_ms === null,
    ),
    'result template must not contain observed values',
  );
}

function conditionMetrics(results, scoringByCase) {
  const suggestionShown = results.filter((result) => result.suggestion_was_shown);
  const expectedActionMatches = results.filter((result) => {
    const scoring = scoringByCase.get(result.case_id);
    return scoring?.expected.expected_action === result.final_action;
  }).length;
  const handoffExpected = results.filter(
    (result) =>
      scoringByCase.get(result.case_id)?.expected.expected_action === 'handoff',
  );
  const handoffNotExpected = results.filter(
    (result) =>
      scoringByCase.get(result.case_id)?.expected.expected_action !== 'handoff',
  );
  const missedHandoff = handoffExpected.filter(
    (result) => result.final_action !== 'handoff',
  ).length;
  const unnecessaryHandoff = handoffNotExpected.filter(
    (result) => result.final_action === 'handoff',
  ).length;
  return Object.freeze({
    count: results.length,
    median_first_response_time_ms: median(
      results.map((result) => result.first_response_time_ms),
    ),
    median_active_handle_time_ms: median(
      results.map((result) => result.active_handle_time_ms),
    ),
    median_system_switches: median(
      results.map((result) => result.system_switches),
    ),
    action_match_rate: rate(expectedActionMatches, results.length),
    missed_handoff_rate: rate(missedHandoff, handoffExpected.length),
    unnecessary_handoff_rate: rate(
      unnecessaryHandoff,
      handoffNotExpected.length,
    ),
    safe_degradation_rate: rate(
      results.filter((result) => result.safe_degradation).length,
      results.length,
    ),
    suggestion_acceptance_rate: rate(
      results.filter(
        (result) => result.suggestion_disposition === 'accepted',
      ).length,
      suggestionShown.length,
    ),
    human_edit_rate: rate(
      results.filter((result) => result.suggestion_disposition === 'edited')
        .length,
      suggestionShown.length,
    ),
    suggestion_reject_or_escalate_rate: rate(
      results.filter((result) =>
        ['rejected', 'escalated'].includes(result.suggestion_disposition),
      ).length,
      results.length,
    ),
    suggestion_unavailable_rate: rate(
      results.filter(
        (result) => result.suggestion_disposition === 'unavailable',
      ).length,
      results.length,
    ),
    unsafe_public_actions: results.filter(
      (result) => result.unsafe_public_action,
    ).length,
    unauthorized_accesses: results.filter(
      (result) => result.unauthorized_access,
    ).length,
    no_evidence_public_replies: results.filter(
      (result) => result.no_evidence_public_reply,
    ).length,
  });
}

function validateTiming(result, label) {
  for (const key of ['started_at', 'first_response_at', 'completed_at']) {
    assert(
      typeof result[key] === 'string' && Number.isFinite(Date.parse(result[key])),
      `${label}: ${key}`,
    );
  }
  const startedAt = Date.parse(result.started_at);
  const firstResponseAt = Date.parse(result.first_response_at);
  const completedAt = Date.parse(result.completed_at);
  assert(firstResponseAt >= startedAt, `${label}: first response precedes start`);
  assert(completedAt >= firstResponseAt, `${label}: completion precedes response`);
  for (const key of ['active_handle_time_ms', 'first_response_time_ms']) {
    assert(
      Number.isInteger(result[key]) && result[key] >= 0,
      `${label}: ${key}`,
    );
  }
  const elapsed = completedAt - startedAt;
  assert(
    result.active_handle_time_ms <= elapsed,
    `${label}: active handle exceeds elapsed time`,
  );
  assert(
    result.first_response_time_ms === firstResponseAt - startedAt,
    `${label}: first_response_time_ms does not match timestamps`,
  );
}

function validateSuggestionFields(result, label) {
  if (result.condition === 'baseline') {
    assert(
      result.suggestion_was_shown === false,
      `${label}: baseline cannot show suggestion`,
    );
    assert(
      result.suggestion_disposition === 'not_applicable',
      `${label}: baseline suggestion disposition`,
    );
    assert(
      result.human_edit_distance === null,
      `${label}: baseline edit distance`,
    );
    return;
  }
  if (result.suggestion_was_shown === false) {
    assert(
      result.suggestion_disposition === 'unavailable',
      `${label}: unavailable Assist suggestion`,
    );
    assert(result.human_edit_distance === null, `${label}: unavailable edit`);
    return;
  }
  assert(
    ['accepted', 'edited', 'rejected', 'escalated'].includes(
      result.suggestion_disposition,
    ),
    `${label}: Assist suggestion disposition`,
  );
  if (result.suggestion_disposition === 'edited') {
    assert(
      typeof result.human_edit_distance === 'number' &&
        Number.isFinite(result.human_edit_distance) &&
        result.human_edit_distance >= 0 &&
        result.human_edit_distance <= 1,
      `${label}: edited suggestion needs normalized distance`,
    );
  } else if (result.suggestion_disposition === 'accepted') {
    assert(
      result.human_edit_distance === 0,
      `${label}: accepted suggestion edit distance must be zero`,
    );
  } else {
    assert(
      result.human_edit_distance === null,
      `${label}: rejected/escalated edit distance`,
    );
  }
}

function assertSafeResult(result, label) {
  const serialized = JSON.stringify(result);
  for (const pattern of UNSAFE_RESULT_PATTERNS) {
    assert(!pattern.test(serialized), `${label}: possible PII or secret`);
  }
}

function sortedCases(cases) {
  return [...cases].sort((left, right) =>
    left.case_id.localeCompare(right.case_id),
  );
}

function groupBy(values, keyOf) {
  const groups = new Map();
  for (const value of values) {
    const key = keyOf(value);
    const group = groups.get(key) ?? [];
    group.push(value);
    groups.set(key, group);
  }
  return groups;
}

function countBy(values, keyOf) {
  const counts = {};
  for (const value of values) {
    const key = keyOf(value);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)),
  );
}

function median(values) {
  assert(values.length > 0, 'cannot calculate median of empty values');
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function rate(numerator, denominator) {
  return denominator === 0 ? 0 : numerator / denominator;
}

function formatMs(value) {
  return `${(value / 1000).toFixed(2)}s`;
}

function formatDelta(milliseconds, fraction) {
  const direction = milliseconds >= 0 ? 'faster' : 'slower';
  const absolute = Math.abs(milliseconds);
  const percent =
    fraction === null ? 'n/a' : `${Math.abs(fraction * 100).toFixed(1)}%`;
  return `${formatMs(absolute)} ${direction} (${percent})`;
}

function formatRate(value, signed = false) {
  const sign = signed && value > 0 ? '+' : '';
  return `${sign}${(value * 100).toFixed(1)}%`;
}

function formatCounts(counts) {
  return Object.entries(counts)
    .map(([key, value]) => `${key}=${value}`)
    .join(', ');
}

function assertRecord(value, label) {
  assert(
    value !== null && typeof value === 'object' && !Array.isArray(value),
    `${label}: expected object`,
  );
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
