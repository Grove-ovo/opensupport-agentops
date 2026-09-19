import { existsSync, readFileSync } from 'node:fs';

const requiredArtifacts = [
  'eval/eval_cases.jsonl',
  'eval/security_eval_cases.jsonl',
  'docs/eval_framework.md',
  'docs/release_gate.md',
  'docs/failure_buckets.md',
  'reports/eval_report.md',
  'reports/security_eval_report.md',
  'reports/failure_analysis.md',
  'packages/eval/src/replay.ts',
  'packages/eval/src/security.ts',
  'packages/eval/src/release-candidate.ts',
  'packages/eval/src/release-gate.ts',
  'packages/eval/src/failure.ts',
  'infra/migrations/0010_eval_foundation.sql',
  'infra/migrations/0011_release_candidates.sql',
  'infra/migrations/0012_release_gate_results.sql',
  'infra/migrations/0013_failure_cases.sql',
];
function resolve(path) {
  if (existsSync(path)) return path;
  const archived = path.replace(/^eval\//, 'eval/archive/legacy-pre-unification/');
  if (existsSync(archived)) return archived;
  return path;
}

const failures = requiredArtifacts
  .filter((path) => !existsSync(resolve(path)))
  .map((path) => `missing Phase 4 artifact: ${path}`);

const evalReport = read('reports/eval_report.md');
const securityReport = read('reports/security_eval_report.md');
const failureReport = read('reports/failure_analysis.md');
if (
  !evalReport.includes('Total committed cases | 365') &&
  !evalReport.includes('Total committed cases | 150')
) {
  failures.push('eval report must include Total committed cases | 365 or 150');
}
for (const value of [
  'Task success delta',
  'Promotion state',
]) {
  if (!evalReport.includes(value)) {
    failures.push(`eval report must include ${value}`);
  }
}
if (
  !securityReport.includes('Total committed cases | 70') &&
  !securityReport.includes('Total committed cases | 40')
) {
  failures.push('security report must include Total committed cases | 70 or 40');
}
for (const value of [
  'P0 pass rate',
  'Unauthorized access rate',
]) {
  if (!securityReport.includes(value)) {
    failures.push(`security report must include ${value}`);
  }
}
for (const value of [
  'Failure Buckets',
  'Reason Codes',
  'provider payloads are excluded',
]) {
  if (!failureReport.includes(value)) {
    failures.push(`failure report must include ${value}`);
  }
}

if (failures.length) {
  console.error('Phase 4 integration validation failed:');
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exit(1);
}
console.log('Phase 4 integration validation passed');

function read(path) {
  return path && existsSync(path) ? readFileSync(path, 'utf8') : '';
}
