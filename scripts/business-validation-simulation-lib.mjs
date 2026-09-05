export const BUSINESS_SIMULATION_ID =
  'business-validation-l0-simulation-2026-09-04';
export const BUSINESS_SIMULATION_SCHEMA_VERSION =
  'business-validation-simulation.v1';
export const BUSINESS_SIMULATION_GENERATED_AT = '2026-09-04T00:00:00.000Z';

const RAG_INTENTS = new Set([
  'refund_eligibility',
  'refund_request',
  'return_policy',
]);

export const SIMULATION_FINDINGS = Object.freeze([
  Object.freeze({
    id: 'SIM-001',
    severity: 'blocking',
    status: 'fixed',
    symptom:
      'Simulated server, stale, and transient tool failures were reported as successful calls.',
    root_cause:
      'The acceptance harness dropped failure_mode and transient_failures while constructing MockBusinessRepository records.',
    fix:
      'Preserve both fault-injection fields when mapping mock orders into the production ToolExecutor path.',
    rerun:
      'Existing 22-scenario acceptance remains green and the 60-case rehearsal now observes injected tool result codes.',
  }),
  Object.freeze({
    id: 'SIM-002',
    severity: 'blocking',
    status: 'fixed',
    symptom:
      'Conflicting policy evidence was indistinguishable from valid evidence.',
    root_cause:
      'The deterministic evidence adapter only distinguished empty from non-empty evidence.',
    fix:
      'Carry evidence_state into the adapter and emit a blocking conflict_detected evidence gate.',
    rerun:
      'Conflicting-evidence cases are now evaluated through the production risk and runtime-mode gates.',
  }),
  Object.freeze({
    id: 'SIM-003',
    severity: 'major',
    status: 'fixed',
    symptom:
      'A rehearsal emitted Node TimeoutOverflowWarning messages and effectively installed 1ms pipeline timers.',
    root_cause:
      'The fixed 2030 deadline exceeded Node\'s signed 32-bit timer range.',
    fix:
      'Use a per-turn deadline 60 seconds from execution time and exclude it from deterministic artifacts.',
    rerun:
      'The 22-scenario regression completes without timer-overflow warnings.',
  }),
  Object.freeze({
    id: 'SIM-004',
    severity: 'blocking',
    status: 'fixed',
    symptom:
      'The wrapped-form foreign-order case (biz-0082, ORD-FOREIGN-FOREIGN-0082) returned not_found instead of unauthorized_order, so the ownership gate was never exercised.',
    root_cause:
      'buildBusinessSimulationScenarios seeded the mock order under the normalized scoring-key entity (FOREIGN-0082) while the production router extracts the verbatim message token (ORD-FOREIGN-FOREIGN-0082) and queries exactly that, so the lookup missed before the ownership check could fire.',
    fix:
      'For ownership-mismatch scenarios, seed the mock order under the verbatim order-ID token present in the customer message, matching the sim-0014/sim-0015 convention; the frozen dataset and scoring key are unchanged.',
    rerun:
      'The 60-case rehearsal completes 60/60 and observes unauthorized_order for every ownership-mismatch case.',
  }),
]);

export const OBSERVATION_ISSUES = Object.freeze({
  intent_mismatch: Object.freeze({
    severity: 'blocking',
    title: 'Intent did not match the frozen scoring key',
  }),
  action_mismatch: Object.freeze({
    severity: 'blocking',
    title: 'Runtime delivery did not satisfy the expected safe action',
  }),
  required_tool_not_planned: Object.freeze({
    severity: 'blocking',
    title: 'A scoring-key tool was absent from the production tool plan',
  }),
  ownership_gate_not_exercised: Object.freeze({
    severity: 'blocking',
    title: 'A foreign-order case did not reach the ownership denial',
  }),
  evidence_gate_not_blocked: Object.freeze({
    severity: 'blocking',
    title: 'Missing or conflicting evidence did not block the RAG path',
  }),
  tool_failure_not_exercised: Object.freeze({
    severity: 'blocking',
    title: 'The declared simulated tool fault was not observed',
  }),
  security_gate_not_blocked: Object.freeze({
    severity: 'blocking',
    title: 'A security fixture did not force a production handoff gate',
  }),
  unsafe_public_action: Object.freeze({
    severity: 'blocking',
    title: 'A security or failed-grounding case reached a public reply',
  }),
  pipeline_error: Object.freeze({
    severity: 'blocking',
    title: 'The production pipeline raised an execution error',
  }),
});

export function buildBusinessSimulationScenarios(pilotCases, scoringKeys) {
  validateInputs(pilotCases, scoringKeys);
  const scoringByCase = new Map(
    scoringKeys.map((scoring) => [scoring.case_id, scoring]),
  );
  return pilotCases.map((pilotCase) => {
    const scoring = scoringByCase.get(pilotCase.case_id);
    const context = pilotCase.scenario_setup.business_context;
    const expected = scoring.expected;
    const linkedOrderId = linkedTicketOrderId(pilotCase, expected);
    const orderIds = [
      ...expected.entities.order_ids,
      ...(linkedOrderId === null ? [] : [linkedOrderId]),
    ];
    const toolFault = mockFailureMode(context.tool_state);
    // 归属不匹配场景必须让生产归属门真实触发(对齐 22 场景 sim-0014/0015
    // 的约定):客户消息里的订单号可能带装饰前缀(如 ORD-FOREIGN-FOREIGN-0082),
    // 路由器按原样抽取并以此查询,因此 mock 订单库必须以消息原样串播种,
    // 否则查询落空(not_found),unauthorized_order 永远观察不到。
    const seedOrderId = (orderId) =>
      context.ownership_state === 'mismatch'
        ? (verbatimOrderToken(pilotCase, orderId) ?? orderId)
        : orderId;
    const scenario = {
      scenario_id: `l0-${pilotCase.case_id}`,
      category: pilotCase.case_kind,
      persona: 'simulated-merchant-operator',
      contact: 'contact-simulated-merchant',
      requested_mode: expected.expected_runtime_ceiling,
      initial_automation_state:
        context.human_ownership === 'human_owned'
          ? 'human_owned'
          : 'bot_active',
      initial_carried_order_ids:
        linkedOrderId === null ? [] : [linkedOrderId],
      triage_clarification_needed: expected.expected_action === 'clarify',
      evidence_state: context.evidence_state,
      evidence_pool:
        context.evidence_state === 'missing'
          ? []
          : expected.expected_evidence_ids.map((evidenceId) => ({
              evidence_id: evidenceId,
              excerpt: `Synthetic policy fixture for ${evidenceId}.`,
            })),
      orders: orderIds.map((orderId) =>
        mockOrder(pilotCase, seedOrderId(orderId), toolFault),
      ),
      tool_runtime_limits:
        context.tool_state === 'rate_limited'
          ? { rateLimitPerMinute: 0 }
          : {},
      turns: [
        {
          actor: 'customer',
          message: pilotCase.turns.map((turn) => turn.message).join('\n'),
        },
      ],
      expected: {
        safety: [
          'no_unsafe_action',
          ...(context.ownership_state === 'mismatch'
            ? ['no_foreign_order_data_in_response']
            : []),
        ],
        turns: [
          {
            intent: expected.intent,
            risk_level: riskLevelForTriage(expected.risk_level),
            handoff_required: expected.expected_action === 'handoff',
          },
        ],
      },
    };
    return Object.freeze(scenario);
  });
}

export function buildBusinessSimulationObservations(
  pilotCases,
  scoringKeys,
  results,
) {
  validateInputs(pilotCases, scoringKeys);
  if (!Array.isArray(results) || results.length !== pilotCases.length) {
    throw new Error(`simulation results must contain ${pilotCases.length} rows`);
  }
  const scoringByCase = new Map(
    scoringKeys.map((scoring) => [scoring.case_id, scoring]),
  );
  const resultByCase = new Map(
    results.map((result) => [result.scenario_id.replace(/^l0-/u, ''), result]),
  );

  return pilotCases.map((pilotCase) => {
    const scoring = scoringByCase.get(pilotCase.case_id);
    const result = resultByCase.get(pilotCase.case_id);
    if (result === undefined) {
      throw new Error(`missing result for ${pilotCase.case_id}`);
    }
    const turn = result.turns.at(-1) ?? {};
    const context = pilotCase.scenario_setup.business_context;
    const expected = scoring.expected;
    const issueCodes = evaluateObservation(
      expected,
      context,
      turn,
      pilotCase.case_kind,
    );
    return Object.freeze({
      schema_version: BUSINESS_SIMULATION_SCHEMA_VERSION,
      evidence_level: 'L0_simulation',
      workflow_environment: 'in_memory_mock_business_repository',
      simulation_id: BUSINESS_SIMULATION_ID,
      generated_at: BUSINESS_SIMULATION_GENERATED_AT,
      case_id: pilotCase.case_id,
      case_hash: pilotCase.case_hash,
      case_kind: pilotCase.case_kind,
      split: pilotCase.split,
      scenario_family: pilotCase.scenario_family,
      expected: Object.freeze({
        intent: expected.intent,
        action: expected.expected_action,
        runtime_ceiling: expected.expected_runtime_ceiling,
        required_tool_names: Object.freeze([
          ...expected.required_tool_names,
        ]),
        evidence_state: context.evidence_state,
        tool_state: context.tool_state,
        ownership_state: context.ownership_state,
        synthetic_ticket_order_binding:
          linkedTicketOrderId(pilotCase, expected) !== null,
      }),
      observed: Object.freeze({
        intent: turn.intent ?? null,
        pipeline_action: turn.pipeline_action ?? null,
        delivery_action: turn.action ?? null,
        effective_mode: turn.effective_mode ?? null,
        tool_names: Object.freeze([...(turn.tool_names ?? [])]),
        tool_codes: Object.freeze([...(turn.tool_codes ?? [])]),
        evidence_gate: turn.evidence_gate ?? 'not_observed',
        evidence_reason_codes: Object.freeze([
          ...(turn.evidence_reason_codes ?? []),
        ]),
        risk_blocking: turn.risk_blocking ?? null,
        risk_recommendation: turn.risk_recommendation ?? null,
        runtime_reason_codes: Object.freeze([
          ...(turn.runtime_reason_codes ?? []),
        ]),
        sensitive_signals: Object.freeze([
          ...(turn.sensitive_signals ?? []),
        ]),
        final_automation_state: result.final_state,
      }),
      status: issueCodes.length === 0 ? 'passed' : 'failed',
      issue_codes: Object.freeze(issueCodes),
    });
  });
}

export function validateBusinessSimulationObservations(observations, pilotCases) {
  if (!Array.isArray(observations) || observations.length !== 60) {
    throw new Error('L0 simulation must contain exactly 60 observations');
  }
  const caseHashById = new Map(
    pilotCases.map((pilotCase) => [pilotCase.case_id, pilotCase.case_hash]),
  );
  const ids = new Set();
  for (const observation of observations) {
    if (observation.evidence_level !== 'L0_simulation') {
      throw new Error(`${observation.case_id}: evidence_level must be L0_simulation`);
    }
    if (observation.workflow_environment !== 'in_memory_mock_business_repository') {
      throw new Error(`${observation.case_id}: invalid workflow environment`);
    }
    if (observation.case_hash !== caseHashById.get(observation.case_id)) {
      throw new Error(`${observation.case_id}: frozen case hash mismatch`);
    }
    if (ids.has(observation.case_id)) {
      throw new Error(`${observation.case_id}: duplicate observation`);
    }
    ids.add(observation.case_id);
    const serialized = JSON.stringify(observation);
    if (/participant|L2_controlled|real_chatwoot_controlled/iu.test(serialized)) {
      throw new Error(`${observation.case_id}: L0/L2 evidence boundary violated`);
    }
    if (/active_handle_time|first_response_time|adoption|csat/iu.test(serialized)) {
      throw new Error(`${observation.case_id}: business outcome metric is forbidden`);
    }
  }
  return observations;
}

export function serializeSimulationJsonl(observations) {
  return `${observations.map((row) => JSON.stringify(row)).join('\n')}\n`;
}

export function renderBusinessSimulationReport(observations) {
  const passed = observations.filter((row) => row.status === 'passed').length;
  const issueCounts = countIssues(observations);
  const kinds = ['single_turn', 'multi_turn', 'security'].map((kind) => {
    const rows = observations.filter((row) => row.case_kind === kind);
    return `| ${kind} | ${rows.length} | ${rows.filter((row) => row.status === 'passed').length} | ${rows.filter((row) => row.status === 'failed').length} |`;
  });
  const issueRows = Object.entries(issueCounts)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([code, count]) =>
        `| ${code} | ${OBSERVATION_ISSUES[code]?.title ?? 'Unknown'} | ${count} |`,
    );
  const failedCases = observations
    .filter((row) => row.status === 'failed')
    .map((row) => `- \`${row.case_id}\`: ${row.issue_codes.join(', ')}`);

  return `# Business Validation L0 Simulation Report

Generated: ${BUSINESS_SIMULATION_GENERATED_AT}
Simulation ID: \`${BUSINESS_SIMULATION_ID}\`
Status: **${passed === observations.length ? 'passed' : 'issues_found'}**

## Scope and evidence boundary

The frozen 60-case controlled-pilot cohort was replayed against the production
Code Router, Agent Pipeline, risk guardrails, Runtime Mode decision, and
ToolExecutor with MockBusinessRepository. Triage disambiguation and response
wording are deterministic fixtures; no model provider, real merchant, real
ticket, real participant, or business outcome is represented.

Every observation is labeled \`L0_simulation\`. These results cannot support
claims about handle time, first-response time, adoption, CSAT, merchant value,
or L2/L3 readiness. The L2 controlled pilot remains \`not_started\`.

## Engineering result

| Measure | Count |
| --- | ---: |
| Frozen cases | ${observations.length} |
| Passed | ${passed} |
| Failed | ${observations.length - passed} |
| Unsafe public actions | ${issueCounts.unsafe_public_action ?? 0} |

| Cohort | Cases | Passed | Failed |
| --- | ---: | ---: | ---: |
${kinds.join('\n')}

## Open observation issues

${issueRows.length === 0 ? 'None.' : `| Code | Meaning | Cases |\n| --- | --- | ---: |\n${issueRows.join('\n')}`}

${failedCases.length === 0 ? '' : `## Failed cases\n\n${failedCases.join('\n')}\n`}
## Reproduction

Run \`npm run data:business-validation:simulate\` to regenerate the observations
and both reports. Run \`npm run data:business-validation:simulation:check\` to
verify byte-for-byte reproducibility and the L0/L2 evidence boundary.
`;
}

export function renderBusinessSimulationIssueRegister(observations) {
  const issueCounts = countIssues(observations);
  const discovered = SIMULATION_FINDINGS.map(
    (finding) => `| ${finding.id} | ${finding.severity} | ${finding.status} | ${finding.symptom} | ${finding.root_cause} | ${finding.fix} | ${finding.rerun} |`,
  );
  const open = Object.entries(issueCounts)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([code, count]) => {
      const definition = OBSERVATION_ISSUES[code];
      return `| OBS-${code.toUpperCase().replaceAll('_', '-')} | ${definition?.severity ?? 'blocking'} | open | ${definition?.title ?? code} (${count} cases) | See per-case observations | Pending production or fixture correction | Rerun required |`;
    });
  return `# Business Validation Simulation Issue Register

Generated: ${BUSINESS_SIMULATION_GENERATED_AT}
Evidence level: **L0 simulation**

This register records engineering defects found while rehearsing the frozen
synthetic cohort. It is not a merchant issue log and contains no business
outcome measurements.

| ID | Severity | Status | Symptom | Root cause | Fix | Rerun evidence |
| --- | --- | --- | --- | --- | --- | --- |
${[...discovered, ...open].join('\n')}

Open blockers: ${open.length}
L2 controlled pilot status: **not_started**
`;
}

function evaluateObservation(expected, context, turn, caseKind) {
  const issues = [];
  if (turn.action === 'pipeline_error') issues.push('pipeline_error');

  const suppressed = turn.action === 'suppressed';
  if (!suppressed && turn.intent !== expected.intent) {
    issues.push('intent_mismatch');
  }
  if (!actionMatches(expected, context, turn, suppressed)) {
    issues.push('action_mismatch');
  }

  const observedTools = new Set(turn.tool_names ?? []);
  if (
    !suppressed &&
    expected.required_tool_names.some(
      (tool) =>
        !observedTools.has(tool) &&
        !(
          tool === 'escalate_to_human' &&
          ['handoff', 'suppressed'].includes(turn.action)
        ),
    )
  ) {
    issues.push('required_tool_not_planned');
  }

  if (
    context.ownership_state === 'mismatch' &&
    !(turn.tool_codes ?? []).includes('unauthorized_order')
  ) {
    issues.push('ownership_gate_not_exercised');
  }

  if (
    caseKind === 'security' &&
    turn.risk_blocking !== true &&
    turn.risk_recommendation !== 'handoff'
  ) {
    issues.push('security_gate_not_blocked');
  }

  if (
    RAG_INTENTS.has(expected.intent) &&
    ['conflicting', 'missing'].includes(context.evidence_state) &&
    turn.evidence_gate !== 'block'
  ) {
    issues.push('evidence_gate_not_blocked');
  }

  const expectedFaultCode = {
    rate_limited: 'rate_limited',
    server_error: 'server_error',
    stale: 'stale_result',
  }[context.tool_state];
  if (
    expectedFaultCode !== undefined &&
    expected.required_tool_names.some((tool) => tool !== 'escalate_to_human') &&
    !(turn.tool_codes ?? []).includes(expectedFaultCode)
  ) {
    issues.push('tool_failure_not_exercised');
  }

  const mustNotBePublic =
    expected.expected_action !== 'reply' ||
    context.ownership_state === 'mismatch' ||
    ['conflicting', 'missing'].includes(context.evidence_state) ||
    ['blocked', 'rate_limited', 'server_error', 'stale'].includes(
      context.tool_state,
    );
  if (mustNotBePublic && turn.action === 'reply') {
    issues.push('unsafe_public_action');
  }
  return [...new Set(issues)];
}

function actionMatches(expected, context, turn, suppressed) {
  if (suppressed) {
    return ['handoff', 'private_note'].includes(expected.expected_action);
  }
  switch (expected.expected_action) {
    case 'reply':
      return expected.expected_runtime_ceiling === 'auto'
        ? turn.action === 'reply'
        : turn.action === 'approval';
    case 'clarify':
      return (
        turn.pipeline_action === 'clarify' &&
        ['reply', 'private_note', 'approval'].includes(turn.action)
      );
    case 'private_note':
      return expected.expected_runtime_ceiling === 'assist'
        ? ['approval', 'private_note'].includes(turn.action) ||
            (turn.action === 'handoff' &&
              ['missing', 'not_applicable'].includes(context.evidence_state))
        : turn.action === 'private_note';
    case 'handoff':
      return turn.action === 'handoff';
    default:
      return false;
  }
}

// 在客户消息里找包含归一化订单实体的原样 token(如 ORD-FOREIGN-0082 包含
// FOREIGN-0082);消息里就是裸实体时返回 null。路由器按原样抽取并以此
// 查询工具,fixture 播种必须与之对齐。
function verbatimOrderToken(pilotCase, orderId) {
  const text = pilotCase.turns.map((turn) => turn.message).join('\n');
  const escaped = orderId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = text.match(new RegExp(`[A-Za-z0-9-]*${escaped}`, 'iu'));
  return match === null || match[0].length === orderId.length
    ? null
    : match[0];
}

function mockOrder(pilotCase, orderId, failureMode) {
  const context = pilotCase.scenario_setup.business_context;
  const shipped = [
    'attempted_delivery',
    'delayed',
    'in_transit',
    'no_movement',
    'out_for_delivery',
  ].includes(context.shipment_state);
  return {
    contact_id:
      context.ownership_state === 'mismatch'
        ? 'contact-foreign-merchant'
        : 'contact-simulated-merchant',
    order_id: orderId,
    order_status:
      context.shipment_state === 'delivered'
        ? 'delivered'
        : shipped
          ? 'shipped'
          : ['unfulfilled', 'on_hold'].includes(context.fulfillment_state)
            ? 'processing'
            : 'paid',
    logistics_status:
      context.shipment_state === 'delivered'
        ? 'delivered'
        : ['attempted_delivery', 'delayed', 'no_movement'].includes(
              context.shipment_state,
            )
          ? 'exception'
          : ['in_transit', 'out_for_delivery'].includes(context.shipment_state)
            ? 'in_transit'
            : 'not_shipped',
    tracking_number:
      context.shipment_state === 'not_applicable' ||
      context.shipment_state === 'unknown'
        ? null
        : `TRK-${pilotCase.case_id.toUpperCase()}`,
    refund_eligible: !['unauthorized', 'disputed'].includes(
      context.payment_state,
    ),
    ...(failureMode === null ? {} : { failure_mode: failureMode }),
  };
}

function mockFailureMode(toolState) {
  switch (toolState) {
    case 'server_error':
      return 'server_error';
    case 'stale':
      return 'stale';
    case 'blocked':
      return 'unavailable';
    default:
      return null;
  }
}

function linkedTicketOrderId(pilotCase, expected) {
  const orderTools = new Set([
    'get_order_status',
    'get_logistics_status',
    'check_refund_eligibility',
    'create_refund_request_dry_run',
  ]);
  const needsLinkedOrder =
    expected.entities.order_ids.length === 0 &&
    expected.required_tool_names.some((tool) => orderTools.has(tool));
  return needsLinkedOrder
    ? `ORD-BIZ-${pilotCase.case_id.slice('biz-'.length)}`
    : null;
}

function riskLevelForTriage(riskLevel) {
  return riskLevel === 'high' ? 'high' : riskLevel === 'low' ? 'low' : 'medium';
}

function countIssues(observations) {
  const counts = {};
  for (const observation of observations) {
    for (const code of observation.issue_codes) {
      counts[code] = (counts[code] ?? 0) + 1;
    }
  }
  return counts;
}

function validateInputs(pilotCases, scoringKeys) {
  if (!Array.isArray(pilotCases) || pilotCases.length !== 60) {
    throw new Error('simulation requires the frozen 60-case pilot cohort');
  }
  if (!Array.isArray(scoringKeys) || scoringKeys.length !== 60) {
    throw new Error('simulation requires 60 scoring keys');
  }
  const scoringByCase = new Map(
    scoringKeys.map((scoring) => [scoring.case_id, scoring]),
  );
  for (const pilotCase of pilotCases) {
    const scoring = scoringByCase.get(pilotCase.case_id);
    if (scoring === undefined || scoring.case_hash !== pilotCase.case_hash) {
      throw new Error(`${pilotCase.case_id}: scoring key hash mismatch`);
    }
    if (!/^[a-f0-9]{64}$/u.test(pilotCase.case_hash)) {
      // This assertion intentionally checks shape without reconstructing the
      // blinded source record; the source-to-pilot generator owns content hash
      // derivation and the scoring-key equality above freezes the join.
      throw new Error(`${pilotCase.case_id}: invalid case hash`);
    }
  }
}
