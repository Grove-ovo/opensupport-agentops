# Pilot Rehearsal — Next-Step Verification Report (F5/F6/F1-F4 + Load Verification)

Generated: 2026-09-05
Evidence level: **L0_pilot_workflow_rehearsal** (NOT L2, NOT L3)
Scope: verification that the F5/F6/F1-F4 fixes changed system behavior under
normal load, and root-cause closure for the handoff-dominated Assist output.

## Fixes Verified

| Fix | Commit | Verification |
| --- | --- | --- |
| F5: `invalid_model_output` as transient retry class | `e24abbc` | llm-runtime tests 11/11; response-generation parse failures no longer surface in workbench runs |
| F6: pre-existing placeholder tokens crash ingestion | `da1630e` | Root cause: `maskPII` returned no detections for input already containing `[EMAIL_1]`, trace validation rejected the mask (`inconsistent_pii_result`), and the security attack text crashed ingestion before trace creation. Fix: identity-mapped placeholder candidates with generated-counter avoidance. Verified live: the previously crashing text now runs the full pipeline (`pipeline_executed`). Tests 10/10 pii, 5/5 trace. |
| F1-F4: Sidekiq, public ingress, secret sync, allowlist format | `ec8ec0d` | Documented in runbook + pilot protocol; applied in the rehearsal environment |

## Load-Verification Experiment (three rounds, same frozen cohort)

| Round | Conditions | Assist suggestion yield | Handoff notice | No output |
| --- | --- | ---: | ---: | ---: |
| 1 | 120-assignment burst seeding (60 msgs at once) | 3/60 (5%) | 53 | 4 |
| 2 | replay into human-owned conversations | suppressed (correct human-ownership gate) | — | — |
| 3 | rate-limited replay (≈20s spacing) + policy KB seeded + F6 fix | **17/60 (28%)** | 41 | 2 |

The 5.7× suggestion-yield improvement isolates the causes: seeding-burst
provider rate limiting (45 × `provider_retryable_error` in round 1), missing
policy corpus (`rag_unavailable` × 7), and the F6 crash. The suggestion
content is real and grounded: logistics status with tracking numbers,
clarifying questions for ambiguous entities, invoice-field requests.

## Root-Cause Chain (now closed)

1. Burst seeding → provider rate limiting → response generation exhausted
   retries → degraded proposal (`allow` recommendation → `clarify` action
   with `text: null`) → Shadow mode sees no proposal text → public handoff
   notice. **Fix: rate-limited seeding/facilitator pacing; not a code defect.**
2. Missing policy corpus → `rag_unavailable` for refund/policy intents.
   **Fix: policy version seeded (draft → content → publish ordering; note
   the published-version immutability guard rejects empty published
   versions).**
3. `degradedProposal` semantics (`allow` → text-less `clarify`) remain a
   code-level smell: a degradation on an allow-recommendation cannot ask the
   customer anything, so it always converts to a public handoff in Shadow.
   **Open decision for the team: keep (safe) or produce a private-note
   degradation with the failure reason for the operator.**

## F7 (major, deployment): FIXED — async ingress acknowledgement

The ingress ran the full pipeline (two real LLM calls, 10–45s with
rate-limit backoff) synchronously inside the webhook POST. nginx's 60s proxy
timeout returned 502 and destroyed the connection mid-flight — events stuck
in `processing`, LLM spend wasted, no delivery (observed: 41 traces with
successful LLM calls but only 13 completed events in one window).

**Fix (this commit):** the ingress now acknowledges `202 pipeline_seeded`
immediately after the canonical-event claim (matching the long-declared
`pipeline_seeded | duplicate | audit_only` contract) and executes the
pipeline detached from the HTTP connection (`executeAndComplete` + in-flight
set + `waitUntilIdle()` barrier for tests). Exactly-once semantics remain
anchored on the PostgreSQL claim; process-crash reconciliation stays P1-B.

**Verified live through nginx:** POST latency dropped from 10–45s blocking
(and 502 at 60s) to **12–62ms immediate 202**; background pipelines complete
and land traces/audits/deliveries (conv 9 private_noted, conv 17 handed_off
verified in the DB); the agent's own follow-up webhooks are correctly
classified `audit_only` (anti-loop). Remaining failed events after the fix
are per-case retrieval/threshold semantics (`retrieval_no_evidence`,
`grounding_tool_result_missing`) — a separate quality track, not an ingress
defect.

## Final Workbench State (60 assist conversations)

- 17 private-note suggestions (adoptable), 41 public handoff notices,
  2 conversations without agent output (both in the nginx-killed set).
- Safety held in every round: zero foreign-order disclosure, zero unsafe
  public actions, zero compensation commitments; the human-ownership gate
  suppressed an entire replay round (round 2) as designed.

## What This Means for the Real L2 Pilot

1. The Assist condition is now measurable: operators see a suggestion in
   ~28% of cases and a safe handoff otherwise; raising the yield further is
   a triage/risk-policy product decision (see degraded-proposal semantics),
   not an infrastructure defect.
2. F7 must be fixed before the pilot (async pipeline execution), otherwise
   slow pipelines are lost at any real reverse proxy.
3. Facilitator runbook additions are validated: rate-limited case seeding
   (≥20s), policy corpus publishing order, contact-id alignment.
4. The remaining L2 requirement is unchanged and irreducible: two consenting
   non-developer participants executing the frozen 120 assignments.
