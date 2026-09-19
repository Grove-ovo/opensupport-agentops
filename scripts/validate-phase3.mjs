import { existsSync } from 'node:fs';

const requiredArtifacts = [
  'docs/runtime_modes.md',
  'docs/approval_flow.md',
  'packages/runtime-control/src/transition.ts',
  'packages/runtime-control/src/mode-decision.ts',
  'packages/chatwoot/src/delivery.ts',
  'packages/approvals/src/snapshot.ts',
  'packages/approvals/src/actions.ts',
  'packages/runtime-orchestrator/src/orchestrator.ts',
  'infra/migrations/0006_ticket_execution_state_machine.sql',
  'infra/migrations/0007_runtime_mode_decisions.sql',
  'infra/migrations/0008_approval_snapshots.sql',
  'infra/migrations/0009_approval_actions.sql',
];
const failures = [];
for (const path of requiredArtifacts) {
  if (!existsSync(path)) failures.push(`missing Phase 3 artifact: ${path}`);
}

if (failures.length) {
  console.error('Phase 3 integration validation failed:');
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exit(1);
}
console.log('Phase 3 integration validation passed');

