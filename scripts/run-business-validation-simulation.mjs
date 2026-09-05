#!/usr/bin/env node

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  buildBusinessSimulationObservations,
  buildBusinessSimulationScenarios,
  renderBusinessSimulationIssueRegister,
  renderBusinessSimulationReport,
  serializeSimulationJsonl,
  validateBusinessSimulationObservations,
} from './business-validation-simulation-lib.mjs';
import { parseJsonl } from './business-validation-pilot-lib.mjs';
import { runSimulatedScenarios } from './simulated-acceptance.mjs';

const checkOnly = process.argv.includes('--check');
const pilotCases = parseJsonl(
  await readFile('eval/business_validation_pilot_cases.jsonl', 'utf8'),
  'business validation pilot cases',
);
const scoringKeys = parseJsonl(
  await readFile('eval/business_validation_pilot_scoring_key.jsonl', 'utf8'),
  'business validation scoring key',
);
const scenarios = buildBusinessSimulationScenarios(pilotCases, scoringKeys);
const rawResults = await runSimulatedScenarios(scenarios);
const observations = buildBusinessSimulationObservations(
  pilotCases,
  scoringKeys,
  rawResults,
);
validateBusinessSimulationObservations(observations, pilotCases);

const outputs = {
  'reports/business_validation_simulation_results.jsonl':
    serializeSimulationJsonl(observations),
  'reports/business_validation_simulation_report.md':
    renderBusinessSimulationReport(observations),
  'reports/business_validation_simulation_issues.md':
    renderBusinessSimulationIssueRegister(observations),
};

for (const [path, content] of Object.entries(outputs)) {
  if (checkOnly) {
    const committed = await readFile(path, 'utf8').catch(() => null);
    if (committed !== content) {
      throw new Error(`${path} is stale; regenerate the L0 simulation`);
    }
    console.log(`verified ${path}`);
  } else {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, 'utf8');
    console.log(`generated ${path}`);
  }
}

const failed = observations.filter((row) => row.status === 'failed');
console.log(
  `business validation L0 simulation: ${observations.length - failed.length}/${observations.length} cases passed`,
);
if (failed.length > 0) {
  for (const row of failed) {
    console.error(`FAIL ${row.case_id}: ${row.issue_codes.join(', ')}`);
  }
  process.exitCode = 1;
}
