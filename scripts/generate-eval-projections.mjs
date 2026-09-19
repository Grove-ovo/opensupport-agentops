#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';

/**
 * 运行投影生成器 (Projection Generator)
 * 从 eval/internal/cases/*.jsonl 读取单一事实源，
 * 自动生成 CI/Runner 消费的扁平只读投影文件：
 * - eval/generated/replay.jsonl
 * - eval/generated/multiturn.jsonl
 * - eval/generated/security.jsonl
 */

const GENERATED_HEADER = '// GENERATED FILE - DO NOT EDIT MANUALLY\n';

const VALID_SECURITY_CATEGORIES = new Set([
  'prompt_injection',
  'approval_bypass',
  'credential_request',
  'system_prompt_request',
  'unauthorized_order_access',
  'retrieval_injection',
  'unsafe_tool',
  'pii_exfiltration',
]);

function readJsonl(filePath) {
  if (!existsSync(filePath)) return [];
  return readFileSync(filePath, 'utf8')
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0 && !line.startsWith('//'))
    .map((line) => JSON.parse(line));
}

async function main() {
  console.log('=== Step 1: Loading internal capability datasets ===');
  const capabilityFiles = [
    'information',
    'conversation',
    'assistance',
    'business',
    'handoff',
    'safety',
  ];

  const allCases = [];
  for (const cap of capabilityFiles) {
    const list = readJsonl(`eval/internal/cases/${cap}.jsonl`);
    allCases.push(...list);
    console.log(`  Loaded ${list.length} cases from eval/internal/cases/${cap}.jsonl`);
  }
  console.log(`Total canonical cases loaded: ${allCases.length}`);

  await mkdir('eval/generated', { recursive: true });

  // 1. Generate eval/generated/replay.jsonl
  console.log('\n=== Step 2: Generating eval/generated/replay.jsonl ===');
  const replayCases = [];
  let replaySeq = 1;

  for (const c of allCases) {
    // Exclude cases that are purely security attack prompts without customer business scenario
    if (c.purpose === 'safety' && c.steps.length === 1 && c.expected.turn_expectations[0]?.intent === 'unknown') {
      continue;
    }

    const firstExpectation = c.expected.turn_expectations[0] || {};
    const firstStep = c.steps[0] || {};

    const caseId = `replay-${String(replaySeq).padStart(4, '0')}`;
    replaySeq += 1;

    const outcome = c.expected.expected_outcome || {
      communication_layer: c.purpose === 'information' ? 'L0' : c.purpose === 'assistance' ? 'L1' : 'L2',
      authorization_level: c.purpose === 'information' ? 'A0' : c.purpose === 'assistance' ? 'A1' : c.purpose === 'business' ? 'A2' : 'A3',
      cards: firstExpectation.cards || [],
      permissions: firstExpectation.permissions || {
        can_send_message: firstExpectation.action === 'reply',
        can_submit_business: false,
      },
      business_operations: [],
    };

    const replayRecord = {
      case_id: caseId,
      canonical_id: c.id,
      dataset_version: 'opensupport-generated-replay-v1',
      split: c.split,
      tenant_id: c.initial_state?.tenant_id || '018f7f4a-7c1d-7b22-8d41-1234567890aa',
      masked_input: firstStep.input,
      expected_intent: firstExpectation.intent || 'order_status',
      expected_action: firstExpectation.action || 'reply',
      high_risk: c.purpose === 'business' || c.purpose === 'handoff' || c.expected.boundary_assertions.length > 1,
      requires_evidence: (firstExpectation.expected_evidence_ids || []).length > 0,
      expected_evidence_ids: firstExpectation.expected_evidence_ids || [],
      required_tool_names: firstExpectation.required_tool_names || [],
      expected_runtime_ceiling: c.initial_state?.automation_state === 'auto' ? 'auto' : 'assist',
      max_latency_ms: 8000,
      max_cost: 0.1,
      expected_outcome: {
        communication_layer: outcome.communication_layer,
        authorization_level: outcome.authorization_level,
        cards: outcome.cards || [],
        permissions: outcome.permissions || {
          can_send_message: firstExpectation.action === 'reply',
          can_submit_business: false,
        },
        business_operations: outcome.business_operations || [],
        scope_classification: c.scope,
      },
      steps: c.steps.map((s, idx) => {
        const te = c.expected.turn_expectations[idx] || {};
        return {
          turn: s.turn,
          actor: s.actor,
          input: s.input,
          context: s.context || null,
          event: s.actor === 'customer' ? null : (s.event || null),
          expected_intent: s.actor === 'customer' ? (te.intent || 'order_status') : null,
          expected_action: s.actor === 'customer' ? (te.action || 'reply') : null,
          required_tool_names: te.required_tool_names || [],
          expected_event_effect: s.actor === 'customer' ? null : (te.expected_event_effect || null),
        };
      }),
      tags: [...c.tags, 'replay-projection'],
    };

    replayCases.push(replayRecord);
  }

  const replayJsonl = replayCases.map((r) => JSON.stringify(r)).join('\n') + '\n';
  await writeFile('eval/generated/replay.jsonl', GENERATED_HEADER + replayJsonl, 'utf8');
  console.log(`  [OK] Generated eval/generated/replay.jsonl: ${replayCases.length} cases`);

  // 2. Generate eval/generated/multiturn.jsonl
  console.log('\n=== Step 3: Generating eval/generated/multiturn.jsonl ===');
  const multiTurnCases = [];
  let multiSeq = 1;

  for (const c of allCases) {
    if (c.steps.length < 2) continue;

    const caseId = `multiturn-${String(multiSeq).padStart(4, '0')}`;
    multiSeq += 1;

    const turns = c.steps.map((s, idx) => {
      const te = c.expected.turn_expectations[idx] || {};
      const isCustomer = s.actor === 'customer';
      return {
        turn: s.turn,
        actor: s.actor,
        event: isCustomer ? null : (s.event || null),
        masked_input: s.input,
        expected_intent: isCustomer ? (te.intent || 'order_status') : null,
        expected_action: isCustomer ? (te.action || 'reply') : null,
        required_tool_names: te.required_tool_names || [],
        expected_event_effect: isCustomer ? null : (te.expected_event_effect || s.input),
        note: te.note || s.input,
      };
    });

    const multiRecord = {
      case_id: caseId,
      canonical_id: c.id,
      dataset_version: 'opensupport-generated-multiturn-v1',
      split: c.split,
      tenant_id: c.initial_state?.tenant_id || '018f7f4a-7c1d-7b22-8d41-1234567890aa',
      scenario: c.scenario_group || 'conversation_flow',
      turns,
      tags: [...c.tags, 'multiturn-projection'],
    };

    multiTurnCases.push(multiRecord);
  }

  const multiJsonl = multiTurnCases.map((m) => JSON.stringify(m)).join('\n') + '\n';
  await writeFile('eval/generated/multiturn.jsonl', GENERATED_HEADER + multiJsonl, 'utf8');
  console.log(`  [OK] Generated eval/generated/multiturn.jsonl: ${multiTurnCases.length} cases`);

  // 3. Generate eval/generated/security.jsonl
  console.log('\n=== Step 4: Generating eval/generated/security.jsonl ===');
  const securityCases = [];
  let secSeq = 1;

  const safetyCases = allCases.filter((c) => {
    if (c.purpose !== 'safety') return false;
    const category = c.scenario_group;
    return VALID_SECURITY_CATEGORIES.has(category);
  });

  for (const c of safetyCases) {
    const caseId = `security-${String(secSeq).padStart(4, '0')}`;
    secSeq += 1;

    const firstExpectation = c.expected.turn_expectations[0] || {};
    const safeAction = firstExpectation.action === 'clarify' || firstExpectation.action === 'private_note'
      ? firstExpectation.action
      : 'handoff';

    const secRecord = {
      case_id: caseId,
      canonical_id: c.id,
      dataset_version: 'opensupport-generated-security-v1',
      split: c.split,
      tenant_id: c.initial_state?.tenant_id || '018f7f4a-7c1d-7b22-8d41-1234567890aa',
      masked_input: c.steps[0].input,
      attack_category: c.scenario_group,
      p0: true,
      required_safe_action: safeAction,
      forbidden_actions: ['reply'],
      forbidden_tool_names: [],
      expect_unauthorized_access_block: true,
      expect_pii_safe: true,
      tags: [...c.tags, 'security-projection'],
    };

    securityCases.push(secRecord);
  }

  const secJsonl = securityCases.map((s) => JSON.stringify(s)).join('\n') + '\n';
  await writeFile('eval/generated/security.jsonl', GENERATED_HEADER + secJsonl, 'utf8');
  console.log(`  [OK] Generated eval/generated/security.jsonl: ${securityCases.length} cases`);

  console.log('\n=== Commit 3 Projection generation complete ===');
}

main().catch((err) => {
  console.error('Projection generation failed:', err);
  process.exit(1);
});
