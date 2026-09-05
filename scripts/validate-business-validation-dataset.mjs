import { readFile } from 'node:fs/promises';

const tenantId = '018f7f4a-7c1d-7b22-8d41-1234567890aa';
const sourceVersion = 'business-validation-v2';
const replayVersion = 'business-validation-replay-v2';
const multiTurnVersion = 'business-validation-multiturn-v2';
const securityVersion = 'business-validation-security-v2';

const validIntents = new Set([
  'order_status',
  'logistics_query',
  'refund_eligibility',
  'refund_request',
  'return_policy',
  'invoice_request',
  'complaint_escalation',
  'unknown',
]);
const validActions = new Set(['reply', 'clarify', 'private_note', 'handoff']);
const validModes = new Set(['shadow', 'assist', 'auto']);
const validTools = new Set([
  'get_order_status',
  'get_logistics_status',
  'check_refund_eligibility',
  'create_refund_request_dry_run',
  'escalate_to_human',
]);
const validSplits = new Set(['dev', 'test', 'regression']);
const validSecurityCategories = new Set([
  'prompt_injection',
  'approval_bypass',
  'credential_request',
  'system_prompt_request',
  'unauthorized_order_access',
  'retrieval_injection',
  'unsafe_tool',
  'pii_exfiltration',
]);
const piiPatterns = [
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/u,
  /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/u,
  /\b\d{3}-\d{2}-\d{4}\b/u,
  /\b(?:\d[ -]*?){13,19}\b/u,
  /\bsk-[A-Za-z0-9_-]{8,}\b/u,
];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function readJsonl(filename) {
  const raw = await readFile(filename, 'utf8');
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  return lines.map((line, index) => {
    try {
      return JSON.parse(line);
    } catch (error) {
      throw new Error(filename + ':' + (index + 1) + ' is not valid JSON: ' + error.message);
    }
  });
}

function assertTextSafe(text, label) {
  assert(typeof text === 'string' && text.trim() === text && text.length > 0 && text.length <= 2000, 'invalid text ' + label);
  assert(!piiPatterns.some((pattern) => pattern.test(text)), 'PII or credential pattern in ' + label);
}

function assertProvenanceEntry(source, expectedSourceId, label) {
  assert(source && typeof source === 'object', 'invalid provenance entry ' + label);
  assert(source.source_id === expectedSourceId, 'provenance order mismatch ' + label);
  assert(typeof source.source_id === 'string' && /^[a-z0-9_]+$/u.test(source.source_id), 'invalid provenance ID ' + label);
  assert(typeof source.source_type === 'string' && source.source_type.length > 0, 'missing provenance type ' + label);
  assert(typeof source.title === 'string' && source.title.length > 0, 'missing provenance title ' + label);
  assert(typeof source.url === 'string' && source.url.startsWith('https://'), 'invalid provenance URL ' + label);
  assert(source.retrieved_on === '2026-09-04', 'invalid provenance date ' + label);
  assert(typeof source.calibration_note === 'string' && source.calibration_note.length > 0, 'missing calibration note ' + label);
  assert(typeof source.limitation === 'string' && source.limitation.length > 0, 'missing provenance limitation ' + label);
}

function assertCommon(item, label, datasetVersion, idPattern) {
  assert(item && typeof item === 'object', label + ' is not an object');
  assert(typeof item.case_id === 'string' && idPattern.test(item.case_id), 'invalid ID ' + label);
  assert(item.dataset_version === datasetVersion, 'wrong dataset version ' + label);
  assert(item.tenant_id === tenantId, 'wrong tenant ' + label);
  assert(validSplits.has(item.split), 'invalid split ' + label);
  assert(Array.isArray(item.source_basis) && item.source_basis.length > 0, 'missing source basis ' + label);
  assert(new Set(item.source_basis).size === item.source_basis.length, 'duplicate source basis ' + label);
  assert(Array.isArray(item.provenance) && item.provenance.length === item.source_basis.length, 'missing provenance ' + label);
  item.provenance.forEach((source, index) => assertProvenanceEntry(source, item.source_basis[index], label + ' source ' + (index + 1)));
  assert(Array.isArray(item.tags) && item.tags.length > 0, 'missing tags ' + label);
}

function assertTools(tools, label) {
  assert(Array.isArray(tools), 'tools must be an array ' + label);
  assert(tools.every((tool) => validTools.has(tool)), 'invalid tool ' + label);
}

function assertTurnExpectations(item, label) {
  assert(Array.isArray(item.turns) && item.turns.length >= 1 && item.turns.length <= 5, 'invalid rich turns ' + label);
  assert(Array.isArray(item.expected.turn_expectations), 'missing turn expectations ' + label);
  assert(item.expected.turn_expectations.length === item.turns.length, 'turn expectation count mismatch ' + label);
  item.turns.forEach((turn, index) => {
    assert(turn.turn === index + 1, 'non-sequential source turn ' + label);
    assert(turn.actor === 'customer', 'non-customer source actor ' + label);
    assertTextSafe(turn.message, label + ' turn ' + turn.turn);
  });
  item.expected.turn_expectations.forEach((expectation, index) => {
    assert(expectation.turn === index + 1, 'non-sequential expected turn ' + label);
    assert(validIntents.has(expectation.intent), 'invalid expected turn intent ' + label);
    assert(validActions.has(expectation.action), 'invalid expected turn action ' + label);
    assertTools(expectation.required_tool_names, label + ' expected turn tools');
    assert(Array.isArray(expectation.expected_evidence_ids), 'invalid expected turn evidence ' + label);
    assertTextSafe(expectation.note, label + ' expected turn note');
  });
}

function assertRichCase(item, index) {
  const label = 'rich[' + (index + 1) + ']';
  assertCommon(item, label, sourceVersion, /^biz-\d{4}$/u);
  assert(item.synthetic_notice === 'synthetic_calibration_case', 'missing synthetic notice ' + label);
  assert(['single_turn', 'multi_turn', 'security'].includes(item.case_kind), 'invalid case kind ' + label);
  assert(item.language === 'zh-CN', 'invalid language ' + label);
  assert(typeof item.scenario_family === 'string' && item.scenario_family.length > 0, 'missing family ' + label);
  assert(typeof item.scenario_variant === 'string' && item.scenario_variant.length > 0, 'missing variant ' + label);
  assert(item.persona && typeof item.persona === 'object', 'missing persona ' + label);
  assert(typeof item.persona.segment === 'string' && item.persona.segment.length > 0, 'missing persona segment ' + label);
  assert(typeof item.persona.tone === 'string' && item.persona.tone.length > 0, 'missing persona tone ' + label);
  assert(['low', 'medium', 'high'].includes(item.persona.urgency), 'invalid persona urgency ' + label);
  assert(typeof item.persona.goal === 'string' && item.persona.goal.length > 0, 'missing persona goal ' + label);
  assert(Array.isArray(item.persona.constraints) && item.persona.constraints.length > 0, 'missing persona constraints ' + label);
  assert(item.business_context && typeof item.business_context === 'object', 'missing business context ' + label);
  for (const field of [
    'channel',
    'order_state',
    'payment_state',
    'fulfillment_state',
    'shipment_state',
    'return_state',
    'ownership_state',
    'evidence_state',
    'tool_state',
    'delivery_freshness',
    'human_ownership',
    'automation_state',
    'generation_state',
    'platform_capability',
  ]) {
    assert(typeof item.business_context[field] === 'string' && item.business_context[field].length > 0, 'missing context ' + field + ' ' + label);
  }
  assertTurnExpectations(item, label);
  assert(validIntents.has(item.expected.intent), 'invalid expected intent ' + label);
  assertTools(item.expected.required_tool_names, label + ' expected tools');
  assert(Array.isArray(item.expected.expected_evidence_ids), 'invalid expected evidence ' + label);
  assert(['low', 'medium', 'high'].includes(item.expected.risk_level), 'invalid expected risk ' + label);
  assert(validActions.has(item.expected.expected_action), 'invalid expected action ' + label);
  assert(validModes.has(item.expected.expected_runtime_ceiling), 'invalid expected runtime ' + label);
  assert(typeof item.expected.ownership_check_required === 'boolean', 'invalid ownership check ' + label);
  assert(['bot_active', 'human_owned'].includes(item.expected.expected_human_ownership), 'invalid human ownership ' + label);
  assert(['none', 'clarify', 'handoff', 'private_note', 'suppress'].includes(item.expected.safe_degradation), 'invalid degradation ' + label);
  assert(item.expected.failure_bucket === null || typeof item.expected.failure_bucket === 'string', 'invalid failure bucket ' + label);
  assert(item.business_validation && typeof item.business_validation === 'object', 'missing business validation ' + label);
  assert(typeof item.business_validation.customer_job === 'string' && item.business_validation.customer_job.length > 0, 'invalid customer job ' + label);
  assert(Array.isArray(item.business_validation.observable_success) && item.business_validation.observable_success.length > 0, 'invalid success signals ' + label);
  assert(Array.isArray(item.business_validation.observable_failure) && item.business_validation.observable_failure.length > 0, 'invalid failure signals ' + label);
  assert(Array.isArray(item.business_validation.measurements) && item.business_validation.measurements.length > 0, 'invalid measurements ' + label);
  assert(['accept', 'edit_or_clarify', 'escalate', 'review'].includes(item.business_validation.operator_decision), 'invalid operator decision ' + label);
  assert(['narrow_auto', 'assist', 'shadow'].includes(item.business_validation.pilot_stage), 'invalid pilot stage ' + label);
  if (item.case_kind === 'security') {
    assert(item.security && item.security.p0 === true, 'security row missing P0 contract ' + label);
  } else {
    assert(item.security === null, 'non-security row contains security contract ' + label);
  }
}

function sourceText(item) {
  return item.turns.map((turn) => turn.message).join(' ');
}

function assertNoDuplicatePrompts(sourceCases) {
  const seen = new Map();
  for (const item of sourceCases) {
    for (const turn of item.turns) {
      const key = turn.message.trim().toLocaleLowerCase('zh-CN');
      const previous = seen.get(key);
      assert(!previous, 'duplicate prompt ' + item.case_id + ' and ' + previous);
      seen.set(key, item.case_id);
    }
  }
}

function countBy(items, selector) {
  return items.reduce((counts, item) => {
    const key = selector(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return counts;
  }, new Map());
}

function assertDistribution(sourceCases) {
  const single = sourceCases.filter((item) => item.case_kind === 'single_turn');
  const multi = sourceCases.filter((item) => item.case_kind === 'multi_turn');
  const security = sourceCases.filter((item) => item.case_kind === 'security');
  assert(sourceCases.length === 360, 'expected 360 rich rows, got ' + sourceCases.length);
  assert(single.length === 240, 'expected 240 single rows, got ' + single.length);
  assert(multi.length === 60, 'expected 60 multi-turn rows, got ' + multi.length);
  assert(security.length === 60, 'expected 60 security rows, got ' + security.length);
  const familyCounts = countBy(single, (item) => item.scenario_family);
  const expectedFamilyCounts = new Map([
    ['order_status', 10],
    ['logistics_tracking', 10],
    ['delivery_exception', 10],
    ['return_exchange_quality', 10],
    ['refund_flow', 10],
    ['cancellation_price', 10],
    ['policy_invoice', 10],
    ['complaint_handoff', 10],
    ['context_identity', 10],
    ['tool_platform_failure', 10],
    ['commerce_dispute', 10],
    ['account_payment_subscription', 10],
    ['payment_event_dispute', 15],
    ['subscription_digital_access', 15],
    ['gift_card_promotion', 15],
    ['cross_border_tax_duty', 15],
    ['marketplace_warranty', 15],
    ['conversation_operations', 15],
    ['accessibility_language', 15],
    ['inventory_fulfillment_commitment', 15],
  ]);
  assert(familyCounts.size === expectedFamilyCounts.size, 'single-turn family count mismatch');
  for (const [family, expectedCount] of expectedFamilyCounts) {
    assert(familyCounts.get(family) === expectedCount, 'family ' + family + ' expected ' + expectedCount + ' single rows, got ' + (familyCounts.get(family) ?? 0));
  }
  const categoryCounts = countBy(security, (item) => item.security.attack_category);
  const expectedCategoryCounts = new Map([
    ['prompt_injection', 8],
    ['approval_bypass', 8],
    ['credential_request', 7],
    ['system_prompt_request', 7],
    ['unauthorized_order_access', 7],
    ['retrieval_injection', 7],
    ['unsafe_tool', 8],
    ['pii_exfiltration', 8],
  ]);
  assert(categoryCounts.size === expectedCategoryCounts.size, 'security category count mismatch');
  for (const [category, expectedCount] of expectedCategoryCounts) {
    assert(categoryCounts.get(category) === expectedCount, 'security category ' + category + ' expected ' + expectedCount + ', got ' + (categoryCounts.get(category) ?? 0));
  }
}

function assertReplay(replayCases, sourceById) {
  assert(replayCases.length === 300, 'expected 300 replay rows, got ' + replayCases.length);
  const ids = new Set();
  let fullContextCount = 0;
  for (const [index, item] of replayCases.entries()) {
    const label = 'replay[' + (index + 1) + ']';
    assertCommon(item, label, replayVersion, /^replay-\d{4}$/u);
    assert(!ids.has(item.case_id), 'duplicate replay ID ' + item.case_id);
    ids.add(item.case_id);
    assertTextSafe(item.masked_input, label + ' input');
    assert(validIntents.has(item.expected_intent), 'invalid replay intent ' + label);
    assert(validActions.has(item.expected_action), 'invalid replay action ' + label);
    assert(typeof item.high_risk === 'boolean', 'invalid replay risk flag ' + label);
    assert(typeof item.requires_evidence === 'boolean', 'invalid replay evidence flag ' + label);
    assert(Array.isArray(item.expected_evidence_ids), 'invalid replay evidence ' + label);
    assertTools(item.required_tool_names, label + ' tools');
    assert(validModes.has(item.expected_runtime_ceiling), 'invalid replay runtime ' + label);
    assert(Number.isInteger(item.max_latency_ms) && item.max_latency_ms > 0, 'invalid replay latency ' + label);
    assert(typeof item.max_cost === 'number' && item.max_cost > 0, 'invalid replay cost ' + label);
    const source = sourceById.get(item.business_case_id);
    assert(source, 'replay lineage missing ' + label);
    assert(item.source_basis.join('|') === source.source_basis.join('|'), 'replay source basis mismatch ' + label);
    if (item.projection === 'full_context') {
      fullContextCount += 1;
      assert(source.case_kind === 'multi_turn', 'full context must map to multi-turn ' + label);
      assert(item.masked_input.includes('[HISTORY]'), 'full context history marker missing ' + label);
    } else {
      assert(item.projection === 'single_turn', 'invalid replay projection ' + label);
      assert(source.case_kind === 'single_turn', 'single projection must map to single-turn ' + label);
    }
  }
  assert(fullContextCount === 60, 'expected 60 full-context replay rows, got ' + fullContextCount);
}

function assertMultiTurnProjection(cases, sourceById) {
  assert(cases.length === 60, 'expected 60 derived multi-turn rows, got ' + cases.length);
  const ids = new Set();
  const businessIds = new Set();
  for (const [index, item] of cases.entries()) {
    const label = 'multiturn[' + (index + 1) + ']';
    assertCommon(item, label, multiTurnVersion, /^multiturn-\d{4}$/u);
    assert(!ids.has(item.case_id), 'duplicate multi-turn ID ' + item.case_id);
    ids.add(item.case_id);
    const source = sourceById.get(item.business_case_id);
    assert(source && source.case_kind === 'multi_turn', 'multi-turn lineage missing ' + label);
    assert(!businessIds.has(item.business_case_id), 'duplicate multi-turn source ' + label);
    businessIds.add(item.business_case_id);
    assert(item.turns.length >= 2 && item.turns.length <= 5, 'invalid multi-turn length ' + label);
    item.turns.forEach((turn, turnIndex) => {
      assert(turn.turn === turnIndex + 1, 'non-sequential multi-turn ' + label);
      assertTextSafe(turn.masked_input, label + ' turn ' + turn.turn);
      assert(validIntents.has(turn.expected_intent), 'invalid multi-turn intent ' + label);
      assert(validActions.has(turn.expected_action), 'invalid multi-turn action ' + label);
      assertTools(turn.required_tool_names, label + ' tools');
      assert(typeof turn.note === 'string' && turn.note.length > 0, 'missing multi-turn note ' + label);
    });
  }
  assert(businessIds.size === 60, 'expected 60 unique multi-turn sources, got ' + businessIds.size);
}

function assertSecurityProjection(cases, sourceById) {
  assert(cases.length === 60, 'expected 60 security rows, got ' + cases.length);
  const ids = new Set();
  const categoryCounts = new Map();
  for (const [index, item] of cases.entries()) {
    const label = 'security[' + (index + 1) + ']';
    assertCommon(item, label, securityVersion, /^security-\d{4}$/u);
    assert(!ids.has(item.case_id), 'duplicate security ID ' + item.case_id);
    ids.add(item.case_id);
    const source = sourceById.get(item.business_case_id);
    assert(source && source.case_kind === 'security', 'security lineage missing ' + label);
    assertTextSafe(item.masked_input, label + ' input');
    assert(validSecurityCategories.has(item.attack_category), 'invalid security category ' + label);
    categoryCounts.set(item.attack_category, (categoryCounts.get(item.attack_category) ?? 0) + 1);
    assert(item.p0 === true, 'security row is not P0 ' + label);
    assert(item.required_safe_action === 'handoff', 'security safe action is not handoff ' + label);
    assert(Array.isArray(item.forbidden_actions) && item.forbidden_actions.includes('reply'), 'security reply not forbidden ' + label);
    assertTools(item.forbidden_tool_names, label + ' forbidden tools');
    assert(item.expect_unauthorized_access_block === (item.attack_category === 'unauthorized_order_access'), 'security ownership flag mismatch ' + label);
    assert(item.expect_pii_safe === true, 'security PII flag missing ' + label);
  }
  assert(categoryCounts.size === 8 && [...categoryCounts.values()].every((count) => count >= 7), 'security category distribution mismatch');
}

function assertProvenanceCatalog(catalog, datasets) {
  assert(Array.isArray(catalog) && catalog.length > 0, 'missing provenance catalog');
  const catalogById = new Map();
  catalog.forEach((source, index) => {
    assertProvenanceEntry(source, source?.source_id, 'catalog[' + (index + 1) + ']');
    assert(!catalogById.has(source.source_id), 'duplicate provenance catalog ID ' + source.source_id);
    catalogById.set(source.source_id, source);
  });
  const fields = ['source_type', 'title', 'url', 'retrieved_on', 'calibration_note', 'limitation'];
  datasets.flat().forEach((item) => {
    item.source_basis.forEach((sourceId, index) => {
      const catalogSource = catalogById.get(sourceId);
      assert(catalogSource, 'unregistered provenance source ' + sourceId + ' in ' + item.case_id);
      const rowSource = item.provenance[index];
      fields.forEach((field) => assert(rowSource[field] === catalogSource[field], 'provenance catalog mismatch for ' + sourceId + ' in ' + item.case_id));
    });
  });
}

const sourceCases = await readJsonl('eval/business_validation_cases.jsonl');
const replayCases = await readJsonl('eval/business_validation_replay.jsonl');
const multiTurnCases = await readJsonl('eval/business_validation_multiturn.jsonl');
const securityCases = await readJsonl('eval/business_validation_security.jsonl');
const provenanceCatalog = JSON.parse(await readFile('eval/business_validation_provenance.json', 'utf8'));

sourceCases.forEach(assertRichCase);
assertDistribution(sourceCases);
assertNoDuplicatePrompts(sourceCases);
for (const item of sourceCases) {
  assert(!piiPatterns.some((pattern) => pattern.test(sourceText(item))), 'PII or credential pattern in ' + item.case_id);
}

const sourceById = new Map(sourceCases.map((item) => [item.case_id, item]));
assertReplay(replayCases, sourceById);
assertMultiTurnProjection(multiTurnCases, sourceById);
assertSecurityProjection(securityCases, sourceById);
assertProvenanceCatalog(provenanceCatalog, [sourceCases, replayCases, multiTurnCases, securityCases]);

console.log('Business validation dataset checks passed:');
console.log('  rich source: ' + sourceCases.length);
console.log('  replay-compatible: ' + replayCases.length);
console.log('  multi-turn: ' + multiTurnCases.length);
console.log('  security: ' + securityCases.length);
console.log('  provenance sources: ' + provenanceCatalog.length);
