#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';

/**
 * 试点数据集引用化构建脚本：
 * 读取现有 pilot 生成结果与 mapping 表，
 * 提取抽样规则与纯粹的 canonical case 引用，生成 eval/pilot/ 下的文件：
 * - eval/pilot/sampling_rules.json
 * - eval/pilot/assignments.jsonl
 * - eval/pilot/scoring_key.jsonl
 * - eval/pilot/results.template.jsonl
 * - eval/pilot/results.jsonl
 */

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function readJsonl(filePath) {
  return readFileSync(filePath, 'utf8')
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

async function main() {
  console.log('=== Building Reference-Only Pilot Pack (eval/pilot/) ===');

  const mapping = readJson('reports/dataset_migration_mapping.json');
  const mappingByLegacyId = new Map(mapping.entries.map((e) => [e.legacy_id, e]));

  const pilotPlan = readJson('eval/business_validation_pilot_plan.json');
  const pilotCases = readJsonl('eval/business_validation_pilot_cases.jsonl');
  const assignments = readJsonl('eval/business_validation_pilot_assignments.jsonl');
  const scoringKey = readJsonl('eval/business_validation_pilot_scoring_key.jsonl');
  const resultsTemplate = readJsonl('eval/business_validation_pilot_results.template.jsonl');

  await mkdir('eval/pilot', { recursive: true });

  // 1. sampling_rules.json
  const samplingRules = {
    plan_name: 'business_validation_controlled_pilot',
    sampling_rules_version: '1.0.0',
    cohort_size: pilotCases.length,
    quotas: {
      single_turn: pilotPlan.cohort.single_turn,
      multi_turn: pilotPlan.cohort.multi_turn,
      security: pilotPlan.cohort.security,
    },
    split_distribution: pilotPlan.cohort.split_counts,
    scenario_family_distribution: pilotPlan.cohort.scenario_family_counts,
    design: {
      type: 'two_participant_crossover',
      operator_count: pilotPlan.design?.operator_slots?.length || 2,
      operator_slots: pilotPlan.design?.operator_slots || ['operator-a', 'operator-b'],
      conditions: ['baseline', 'assist'],
      blinding: 'blinded_conditions',
    },
    sampled_canonical_cases: pilotCases.map((c) => {
      const entry = mappingByLegacyId.get(c.case_id);
      return {
        canonical_id: entry?.canonical_id || c.case_id,
        legacy_id: c.case_id,
        scenario_family: c.scenario_family,
        split: c.split,
        case_kind: c.case_kind,
      };
    }),
  };

  await writeFile(
    'eval/pilot/sampling_rules.json',
    JSON.stringify(samplingRules, null, 2),
    'utf8',
  );
  console.log('  [OK] Written eval/pilot/sampling_rules.json');

  // 2. assignments.jsonl (reference canonical_id & legacy_id)
  const referencedAssignments = assignments.map((a) => {
    const entry = mappingByLegacyId.get(a.case_id);
    return {
      assignment_id: a.assignment_id,
      canonical_id: entry?.canonical_id || a.case_id,
      legacy_case_id: a.case_id,
      operator_id: a.operator_id,
      condition: a.condition,
      session_id: a.session_id,
    };
  });
  await writeFile(
    'eval/pilot/assignments.jsonl',
    referencedAssignments.map((a) => JSON.stringify(a)).join('\n') + '\n',
    'utf8',
  );
  console.log(`  [OK] Written eval/pilot/assignments.jsonl: ${referencedAssignments.length} rows`);

  // 3. scoring_key.jsonl
  const referencedScoringKey = scoringKey.map((sk) => {
    const entry = mappingByLegacyId.get(sk.case_id);
    return {
      ...sk,
      canonical_id: entry?.canonical_id || sk.case_id,
      case_id: entry?.canonical_id || sk.case_id,
      legacy_case_id: sk.case_id,
    };
  });
  await writeFile(
    'eval/pilot/scoring_key.jsonl',
    referencedScoringKey.map((sk) => JSON.stringify(sk)).join('\n') + '\n',
    'utf8',
  );
  console.log(`  [OK] Written eval/pilot/scoring_key.jsonl: ${referencedScoringKey.length} rows`);

  // 4. results.template.jsonl
  const referencedTemplate = resultsTemplate.map((t) => {
    const entry = mappingByLegacyId.get(t.case_id);
    return {
      ...t,
      canonical_id: entry?.canonical_id || t.case_id,
      case_id: entry?.canonical_id || t.case_id,
      legacy_case_id: t.case_id,
    };
  });
  await writeFile(
    'eval/pilot/results.template.jsonl',
    referencedTemplate.map((t) => JSON.stringify(t)).join('\n') + '\n',
    'utf8',
  );
  console.log(`  [OK] Written eval/pilot/results.template.jsonl: ${referencedTemplate.length} rows`);

  // 5. results.jsonl (simulated / baseline copy)
  await writeFile(
    'eval/pilot/results.jsonl',
    referencedTemplate.map((t) => JSON.stringify(t)).join('\n') + '\n',
    'utf8',
  );
  console.log(`  [OK] Written eval/pilot/results.jsonl`);

  // 6. cases.jsonl (pilot cases with canonical IDs)
  const referencedCases = pilotCases.map((c) => {
    const entry = mappingByLegacyId.get(c.case_id);
    return {
      ...c,
      case_id: entry?.canonical_id || c.case_id,
      canonical_id: entry?.canonical_id || c.case_id,
      legacy_case_id: c.case_id,
    };
  });
  await writeFile(
    'eval/pilot/cases.jsonl',
    referencedCases.map((c) => JSON.stringify(c)).join('\n') + '\n',
    'utf8',
  );
  console.log(`  [OK] Written eval/pilot/cases.jsonl: ${referencedCases.length} rows`);

  console.log('=== eval/pilot/ generated successfully ===');
}

main().catch((err) => {
  console.error('Failed to generate pilot references:', err);
  process.exit(1);
});
