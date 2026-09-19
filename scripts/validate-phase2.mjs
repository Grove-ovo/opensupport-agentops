import { existsSync } from 'node:fs';

const requiredArtifacts = [
  'docs/agent_pipeline.md',
  'docs/llm_runtime.md',
  'docs/policy_retrieval.md',
  'docs/rag_pipeline.md',
  'docs/tool_contract.md',
  'docs/risk_guardrail.md',
  'docs/agent_runtime.md',
  'reports/rag_eval_baseline.md',
];
const failures = [];
for (const path of requiredArtifacts) {
  if (!existsSync(path)) failures.push(`missing Phase 2 artifact: ${path}`);
}
if (failures.length) {
  console.error('Phase 2 integration validation failed:');
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exit(1);
}
console.log('Phase 2 integration validation passed');

