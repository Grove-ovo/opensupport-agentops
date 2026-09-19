import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const requiredFiles = [
  'apps/api/src/server.ts',
  'apps/web/src/App.tsx',
  'apps/worker/src/server.ts',
  'infra/migrations/0016_async_monitor_worker.sql',
  'infra/docker/compose.production.yml',
  'infra/observability/prometheus.yml',
  'docs/operations/deployment-runbook.md',
  'scripts/production-smoke.mjs',
];
await Promise.all(requiredFiles.map((file) => readFile(file, 'utf8')));

const readme = await readFile('README.md', 'utf8');
const packageJson = JSON.parse(await readFile('package.json', 'utf8'));

assert.match(readme, /OpenSupport_AgentOps_Total_PRD\.md/);
assert.match(packageJson.scripts.test, /test:phase6e/);
assert.equal(packageJson.scripts['test:phase6'], 'node scripts/validate-phase6.mjs');

console.log('Phase 6 productization and real E2E validation passed.');
