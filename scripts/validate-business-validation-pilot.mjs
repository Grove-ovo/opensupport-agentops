import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import {
  buildPilotPack,
  parseJsonl,
} from './business-validation-pilot-lib.mjs';

function resolveDatasetPath(filePath) {
  if (existsSync(filePath)) return filePath;
  const legacyPath = filePath.replace(/^eval\//, 'eval/archive/legacy-pre-unification/');
  if (existsSync(legacyPath)) return legacyPath;
  return filePath;
}

const sourceCases = parseJsonl(
  await readFile(resolveDatasetPath('eval/business_validation_cases.jsonl'), 'utf8'),
  'business validation source',
);
const pack = buildPilotPack(sourceCases);
let mismatch = false;

for (const [path, expected] of Object.entries(pack.outputs)) {
  const resolved = resolveDatasetPath(path);
  const current = await readFile(resolved, 'utf8').catch(() => '');
  if (current !== expected) {
    console.error(`${path} is not reproducible; regenerate the pilot pack`);
    mismatch = true;
  }
}

if (mismatch) process.exit(1);

console.log('Business validation controlled pilot checks passed:');
console.log(`  cohort cases: ${pack.pilotCases.length}`);
console.log(`  assignments: ${pack.assignments.length}`);
console.log('  operator slots: 2');
console.log('  conditions per case: baseline=1, assist=1');
console.log('  result status: not_started');
