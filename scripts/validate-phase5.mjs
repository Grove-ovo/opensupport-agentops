import { existsSync, readFileSync } from 'node:fs';

const failures = [];
for (const path of [
  'reports/benchmark_report.md',
  'reports/load_test_report.md',
  'reports/cost_report.md',
]) {
  if (!existsSync(path)) failures.push(`missing Phase 5 report: ${path}`);
}

const packageJson = read('package.json');
for (const command of [
  'test:phase5a',
  'test:phase5b',
  'test:phase5c',
  'test:phase5d',
  'test:phase5e',
  'test:phase5f',
]) {
  if (!packageJson.includes(command)) {
    failures.push(`missing independently executable command ${command}`);
  }
}

if (failures.length > 0) {
  console.error('Phase 5 integration validation failed:');
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exit(1);
}
console.log('Phase 5 integration validation passed');

function read(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

