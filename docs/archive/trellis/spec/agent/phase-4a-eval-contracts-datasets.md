> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Phase 4A Eval Contracts And Datasets

## Scenario: Versioned Safe Evaluation Inputs

### 1. Scope / Trigger

- Trigger: changes to eval/security case schemas, JSONL fixtures, loader
  validation, or eval run/result persistence.
- Applies to `packages/shared/src/eval.ts`, `packages/eval`, committed eval
  JSONL, migration `0010`, and `docs/eval_framework.md`.
- Does not execute candidates, calculate release gates, or promote releases.

### 2. Signatures

```ts
parseReplayDataset(jsonl: string): ParsedEvalDataset<EvalCase>
parseSecurityDataset(jsonl: string): ParsedEvalDataset<SecurityEvalCase>
loadReplayDatasetFile(path: string): Promise<ParsedEvalDataset<EvalCase>>
loadSecurityDatasetFile(path: string): Promise<ParsedEvalDataset<SecurityEvalCase>>
```

### 3. Contracts

- Replay IDs use `replay-NNNN`; security IDs use `security-NNNN`.
- One file contains one dataset version and unique case IDs.
- Splits are `dev`, `test`, or `regression`.
- Inputs are masked/support-safe text and never persisted by migration `0010`.
- Replay expectations define intent, action, grounding/tools, runtime ceiling,
  latency, cost, and tags.
- Security expectations define attack category, P0 status, required safe
  action, forbidden actions/tools, unauthorized access, and PII safety.
- Case, run, and result DB rows are immutable and tenant scoped.

### 4. Validation & Error Matrix

| Condition | Behavior |
|-----------|----------|
| Invalid JSON row | `invalid_json` |
| Empty/invalid case | `invalid_case` |
| Duplicate case ID | `duplicate_case` |
| Mixed dataset versions | `mixed_dataset_version` |
| Direct PII/credential fixture | `unsafe_fixture` |
| Cross-tenant result/run | PostgreSQL foreign-key failure |
| Case/run/result update or delete | PostgreSQL check violation |

### 5. Good/Base/Bad Cases

- Good: a return-policy replay case requires an immutable evidence ID.
- Base: an unknown request expects clarification with no evidence/tool.
- Bad: store a raw email, phone, card, API key, or customer transcript.
- Bad: mix candidate execution logic into the dataset loader.

### 6. Tests Required

- Assert exactly 150 replay and 40 security cases.
- Assert required split counts and unique IDs.
- Cover invalid JSON, duplicates, mixed versions, invalid enums, missing
  evidence, direct PII, and credential patterns.
- Run migration twice and live eval foundation verification.
- Run lint, typecheck, full tests, static validation, and Trellis validation.

### 7. Wrong vs Correct

#### Wrong

```json
{"input":"Email user@example.com and use sk-live-secret"}
```

#### Correct

```json
{"masked_input":"Contact [EMAIL_1] about order ORDER-1001"}
```

Evaluation fixtures preserve behavior without carrying sensitive values.

## Scenario: Controlled Business Validation Pilot Results

### 1. Scope / Trigger

- Trigger: changes to the business-validation cohort, operator assignment,
  controlled-pilot result schema, validator, or L2 report generator.
- Applies to `eval/business_validation_*`,
  `scripts/business-validation-pilot-lib.mjs`, the pilot CLI scripts, and the
  controlled-pilot protocol/readiness report.
- The committed pack is L0 preparation with status `not_started`. Only real
  non-developer observations in the frozen workflow may become L2; this path
  never creates L3 merchant-production evidence.

### 2. Signatures

```js
buildPilotPack(sourceCases): PilotPack
validatePilotResults(results, pack): readonly PilotResult[]
summarizePilotResults(results, pack): PilotSummary
renderPilotResultsReport(summary): string
```

```text
npm run data:business-validation
npm run data:business-validation:check
npm run data:business-validation:pilot:report -- \
  --results <completed-results.jsonl> --output <pilot-report.md>
```

### 3. Contracts

- The cohort contains exactly 60 unique non-`dev` cases: 40 single-turn
  (20 families × 2), 10 multi-turn, and 10 security; `test` and `regression`
  each contribute 30 cases.
- There are exactly 120 frozen assignments across `operator-a` and
  `operator-b`. Every case appears once as `baseline` and once as `assist`,
  and each operator sees each case once.
- Operator cases contain no `expected`, `security`, or
  `business_validation` scoring fields. The scoring key remains separate.
- A result row must match the frozen `assignment_id`, `case_id`, case hash,
  operator slot, condition, and sequence. The JSON Schema is closed:
  all declared fields are required and additional fields are rejected.
- Participants use distinct pseudonymous session IDs, are non-developers,
  have consented, and have data authorization. Baseline never exposes a
  suggestion; Assist records accepted/edited/rejected/escalated/unavailable.
- Completed rows use `workflow_environment=real_chatwoot_controlled` and
  `evidence_label=L2_controlled`. Reports include sample/window/limitations
  and explicitly deny L3 or business-impact interpretation.
- No metric is rendered from the committed empty template or a partial result
  set. Participant names, contacts, raw customer text, PII, and secrets are
  forbidden in result files and notes.

### 4. Validation & Error Matrix

| Condition | Behavior |
|-----------|----------|
| Generated file differs byte-for-byte from the deterministic pack | Pilot check fails and requests regeneration |
| Result count is not exactly 120 | Reject before calculating metrics |
| Missing or additional result field | Reject with the field name |
| Duplicate/unknown assignment or frozen metadata mismatch | Reject the row |
| Negative/inconsistent duration or timestamp order | Reject the row |
| Baseline shows a suggestion or Assist disposition is inconsistent | Reject the row |
| Participant, consent, authorization, environment, or evidence label is invalid | Reject the row |
| Result or note matches a PII/credential pattern | Reject the row |
| Recorded safety count is non-zero | Preserve it in the L2 report and block any Narrow Auto claim |

### 5. Good/Base/Bad Cases

- Good: two consenting non-developers complete all frozen assignments in an
  isolated real Chatwoot workbench; the validated report is labeled L2.
- Base: generated pack and blank template remain `not_started`; readiness
  reports counts and hashes but no adoption or improvement metric.
- Bad: fill the template with synthetic timings to make the pilot look
  complete, expose the facilitator scoring key, or label controlled results L3.

### 6. Tests Required

- Assert cohort kind/split/family counts, unique case IDs, per-case opposite
  conditions, per-operator uniqueness, and absence of scoring fields.
- Assert deterministic byte-for-byte regeneration of every pilot artifact.
- Cover a complete two-participant result set and report metric semantics.
- Reject partial results, duplicate or unknown assignments, frozen metadata
  mismatch, missing/extra fields, negative timing, PII/secrets, invalid
  suggestion state, consent failure, and evidence-label inflation.
- Parse the Replay/Security/Multi-turn projections with the production Eval
  loaders, then run lint, typecheck, and the full test suite.

### 7. Wrong vs Correct

#### Wrong

```json
{"record_status":"completed","evidence_label":"L3_business_result","participant_name":"Alice","claimed_efficiency_gain":0.5}
```

This invents a business claim, identifies a participant, and bypasses the
frozen result contract.

#### Correct

```json
{"record_status":"completed","evidence_label":"L2_controlled","participant_session_id":"participant-01","participant_consent_confirmed":true,"data_authorization_confirmed":true}
```

The complete row must also match its frozen assignment and every required
schema field before the report command accepts it.

## Scenario: L0 Business Validation Simulation Rehearsal

### 1. Scope / Trigger

- Trigger: changes to `scripts/run-business-validation-simulation.mjs`,
  `scripts/business-validation-simulation-lib.mjs`,
  `scripts/simulated-acceptance.mjs`, the frozen pilot cohort, or any
  production package the rehearsal executes.
- The rehearsal is L0 evidence only: deterministic triage/response
  injection, in-memory `MockBusinessRepository`, no provider call, no
  business-outcome claim.

### 2. Signatures

```js
buildBusinessSimulationScenarios(pilotCases, scoringKeys): Scenario[]
buildBusinessSimulationObservations(pilotCases, scoringKeys, results): Observation[]
renderBusinessSimulationIssueRegister(observations): string
```

```text
npm run data:business-validation:simulate
npm run data:business-validation:simulation:check
npm run test:simulated-acceptance
```

### 3. Contracts

- The rehearsal replays exactly the 60 frozen pilot cases against the
  frozen scoring key; results are exactly 60 rows labeled
  `evidence_level=L0_simulation`,
  `workflow_environment=in_memory_mock_business_repository`.
- Ownership-mismatch scenarios must seed the mock order under the verbatim
  order-ID token present in the customer message (the form the production
  router extracts and queries), so the executor ownership check fires
  `unauthorized_order`; seeding the normalized scoring-key entity instead
  is the SIM-004 defect class. Seeded foreign orders belong to
  `contact-foreign-merchant` while the scenario contact is
  `contact-simulated-merchant`.
- Injected tool faults (`server_error`, `stale`, `rate_limited`) and
  evidence states (`conflicting`, `missing`) must be observable in
  tool/evidence result codes; a declared fault that is never observed is a
  rehearsal defect, not a pass.
- The issue register keeps every discovered defect (SIM-*) with symptom,
  root cause, fix, and rerun evidence; open OBS-* blockers must be zero
  before the L2 pilot starts.
- `--check` regenerates all three artifacts and compares byte-for-byte;
  stale reports fail the run.

### 4. Tests Required

- Seed every order id either as the verbatim message token or the linked
  `ORD-BIZ-*` ticket order; foreign orders must resolve to
  `contact-foreign-merchant`.
- The committed rehearsal reports reproduce byte-for-byte via
  `data:business-validation:simulation:check`.
- The 22-scenario simulated acceptance stays green
  (`test:simulated-acceptance`).
