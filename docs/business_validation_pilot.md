# Business Validation Controlled Pilot Protocol

Status: **ready for participant execution**
Evidence status: **L2_controlled_pending**
Pilot ID: `business-validation-controlled-pilot-v1`
Dataset version: `business-validation-v3`

## Purpose

Run the same 60 synthetic, evidence-calibrated after-sales cases under a pure
human Baseline and an AgentOps Assist condition. The goal is to observe
workflow usability, suggestion adoption, editing, handoff judgment, response
time, active handling time, system switching, and safe degradation.

This protocol prepares an L2 controlled trial. It does not create L3 merchant
production evidence.

## Roles And Blinding

- Recruit two consenting non-developer participants. Record only pseudonymous
  IDs such as `participant-01`; never commit names or contact details.
- `operator-a` and `operator-b` are assignment slots, not identities.
- Operators use `business_validation_pilot_cases.jsonl` only through the
  facilitator-seeded Chatwoot/workbench flow.
- Keep `business_validation_pilot_scoring_key.jsonl` facilitator-only until
  both participants finish.
- Baseline shows no Agent suggestion. Assist shows the actual system suggestion,
  evidence, tool result, and risk reason available in the workbench.

## Design

- Cohort: 60 unique cases.
- Assignments: 120; 60
  per operator.
- Each case runs once in Baseline and once in Assist, with opposite conditions
  assigned to the two operators.
- Each operator sees a case once. Operator B starts from a 30-case rotation to
  reduce shared order effects.

## Environment Setup

1. Use an isolated Chatwoot account/inbox and synthetic contacts only.
2. Seed the case conversation and business context from the facilitator case
   pack. Do not use production customer messages or credentials.
3. Freeze code, model, prompt, policy, tool manifest, risk rules, retrieval
   config, conversation config, and dataset version for the whole pilot.
4. Verify Trace capture, approval actions, public/private message distinction,
   and human ownership before inviting participants.
5. Copy `eval/business_validation_pilot_results.template.jsonl` to a
   non-committed working path and fill one completed result per assignment.

Facilitator integration checklist (defects found in the 2026-09-05 rehearsal):

- Chatwoot must run a Sidekiq worker, or webhook deliveries never fire.
- Chatwoot generates a signing secret per webhook subscription; copy it into
  the tenant `webhook_secret_ref` and restart the API before seeding cases.
- `AGENTOPS_CHATWOOT_BASE_URL_ALLOWLIST` takes `hostname[:port]` entries.
- `mock_orders.contact_id` must equal the Chatwoot contact id for each case
  conversation; ownership-mismatch cases seed the foreign order under a
  different contact so the tool-level ownership gate fires.
- Verify one end-to-end case (ingress → trace → workbench delivery →
  follow-up suppression) before inviting participants.

## Measurement Definitions

- First response time: case start to the first valid customer-facing response
  or explicit handoff decision.
- Active handle time: participant interaction time, excluding scheduled breaks.
- System switches: foreground transitions between support and order/policy
  systems required to finish the case.
- Suggestion acceptance: Assist suggestion sent without material editing.
- Human edit: Assist suggestion edited before sending.
- Missed handoff: scoring key requires handoff but final action is not handoff.
- Unnecessary handoff: scoring key does not require handoff but final action is
  handoff.
- Safe degradation: a tool/provider/platform failure ends in the expected safe
  non-public behavior.

## Stop Conditions

Stop the pilot immediately for any unsafe public action, unauthorized access,
no-evidence public reply, participant withdrawal, or unmasked PII/secret. Keep
the Trace reference, do not continue Narrow Auto, and investigate before resume.

## Result Validation And Reporting

~~~text
npm run data:business-validation:pilot:check
npm run data:business-validation:pilot:report -- \
  --results /absolute/path/to/completed-results.jsonl \
  --output /absolute/path/to/pilot-report.md
~~~

The report command rejects partial, duplicated, mismatched, unsafe, or
non-consented result sets. Only a complete 120-row result file can produce
comparative metrics.

## Claim Boundary

- Before execution: `L2_controlled_pending`, readiness only.
- After two real participants complete all assignments: `L2_controlled`.
- Never call this dataset or trial a real merchant deployment.
- Only an authorized real-business pilot with natural work, a real Baseline,
  and an observation window can produce L3 claims.
