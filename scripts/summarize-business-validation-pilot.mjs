#!/usr/bin/env node

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  buildPilotPack,
  parseJsonl,
  renderPilotResultsReport,
  summarizePilotResults,
} from './business-validation-pilot-lib.mjs';

const resultsPath = optionValue('--results');
const outputPath = optionValue('--output');

if (resultsPath === null || outputPath === null) {
  console.error(
    'usage: node scripts/summarize-business-validation-pilot.mjs ' +
      '--results <completed-results.jsonl> --output <pilot-report.md>',
  );
  process.exit(2);
}

const sourceCases = parseJsonl(
  await readFile('eval/business_validation_cases.jsonl', 'utf8'),
  'business validation source',
);
const pack = buildPilotPack(sourceCases);
const results = parseJsonl(
  await readFile(resultsPath, 'utf8'),
  'controlled pilot results',
);
const summary = summarizePilotResults(results, pack);
const report = renderPilotResultsReport(summary);
const resolvedOutput = resolve(outputPath);

await mkdir(dirname(resolvedOutput), { recursive: true });
await writeFile(resolvedOutput, report, 'utf8');
console.log(`validated ${results.length} completed pilot results`);
console.log(`generated ${resolvedOutput}`);
console.log('evidence level: L2_controlled (not L3 business results)');

function optionValue(name) {
  const index = process.argv.indexOf(name);
  if (index === -1 || index + 1 >= process.argv.length) return null;
  const value = process.argv[index + 1];
  return value.startsWith('--') ? null : value;
}
