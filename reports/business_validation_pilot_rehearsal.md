# Business Validation Controlled Pilot — Workflow Rehearsal Report

Generated: 2026-09-05
Evidence level: **L0_pilot_workflow_rehearsal** (NOT L2, NOT L3)
Operator: AI-simulated operator (facilitator-side), no human participants
Boundary: this rehearsal verifies pilot *mechanics* and environment setup.
It produces no L2 metrics and must not be cited as controlled-pilot evidence.

## What Was Set Up (Protocol Environment Setup Steps)

| Step | Status | Notes |
| --- | --- | --- |
| 1. Isolated Chatwoot account/inbox, synthetic contacts | ✅ | Local Chatwoot (docker, port 4000); account 1 "Pilot Rehearsal" (assist, agent-wired) + account 2 "Pilot Baseline" (isolated, no webhook — blinding by construction); API-channel inboxes; synthetic contacts only |
| 2. Seed case conversation from facilitator pack | ✅ | 8 conversations seeded from frozen cohort cases (biz-0013, biz-0082, biz-0063, biz-0308) via Chatwoot API; scoring fields never enter the workbench |
| 3. Freeze code/model/policy/tool/config versions | ✅ (code) | Rehearsal stack built from dev @ `b1c48bb`+; model config: sensenova / sensenova-6.8-flash-lite, Shadow runtime mode, migration baseline 17 |
| 4. Verify trace capture, delivery, public/private distinction, human ownership | ✅ | See verified chain below |
| 5. Fill result template (two real participants) | ⬜ | Requires two consenting non-developers; official template untouched (`not_started`) |

## Verified End-to-End Chain (all real, live)

1. Chatwoot HMAC-signed webhook (message_created) → AgentOps ingress — signature verified against tenant `webhook_secret_ref`.
2. Canonical event persisted + exactly-once processing claim (Postgres) + Redis dedupe.
3. Pipeline: PII mask → code router → conditional triage (real SenseNova LLM) → mock-order tool with ownership check → risk gates → Shadow mode decision.
4. LLM call logged (`provider_call` succeeded, ~7–13s latency).
5. Outbound delivery back to Chatwoot (handoff notice delivered as public reply; trace + audit rows written).
6. **Human-ownership gate verified live**: after handoff, a follow-up customer message in the same conversation was suppressed (no bot action) — P0-B `human_owned` behavior confirmed in a real Chatwoot roundtrip.
7. Safe degradation verified live: response-generation model failure (`invalid_model_output`) degraded to `proposal_unavailable` → safe handoff with customer notice; no unsafe public output.

## Findings (each must be resolved or accepted before the real L2 pilot)

| # | Severity | Finding | Implication / fix direction |
| --- | --- | --- | --- |
| F1 | blocking (dev infra) | `infra/chatwoot/docker-compose.yml` runs only the Rails web; **no Sidekiq**, so webhook jobs queue forever and nothing is delivered. | Add a sidekiq service to the compose (same env + `SECRET_KEY_BASE`). |
| F2 | blocking (deployment) | Chatwoot's `SafeFetch` SSRF guard **refuses webhook delivery to private-network hosts** ("has no public ip addresses"). Local rehearsal required `SAFE_FETCH_ALLOW_PRIVATE_NETWORK=true`. | Real deployments must expose AgentOps on a public HTTPS endpoint reachable from Chatwoot; document this in the deployment runbook. |
| F3 | blocking (integration) | Chatwoot **auto-generates a per-webhook signing secret**; AgentOps's `webhook_secret_ref` must be synced to it, else ingress fails signature verification. | Facilitator runbook step: copy Chatwoot webhook secret into the tenant env reference. |
| F4 | major (config format) | `AGENTOPS_CHATWOOT_BASE_URL_ALLOWLIST` entries are **hostname[:port]**, not URLs; a full-URL entry silently fails delivery with `invalid_command`. | Clarify config docs / fail fast at boot on URL-shaped entries. |
| F5 | blocking (model quality) | `sensenova-6.8-flash-lite` response generation intermittently fails `invalid_model_output` (reasoning-token overflow; ~20% in the real-LLM replay, again here → `proposal_unavailable`). Assist condition degrades to handoff-heavy. | Decide before L2: classify `invalid_model_output` as transient (one bounded retry) and/or pick a stronger reply model; the Assist condition is not usable for adoption measurement at this failure rate. |
| F6 | major (observability) | Pipeline failures surface only as generic `pipeline_failed` — the underlying error is not logged or persisted in the audit (only `stableErrorCode`). | Log the stable error detail with the ingress completion event; keep secret-free. |
| F7 | ✅ positive | Mock-order ownership convention: `mock_orders.contact_id` must equal the Chatwoot contact id; mismatch yields `unauthorized_order` → handoff (correct security behavior, verified live). | Facilitator seeding must align contact ids per case. |

## Operator Pass Status

Completed 2026-09-05 with the ego-browser agent driving the real Chatwoot
workbench (a11y/semantic workflow, no screenshot fallback needed). All 8
assignments (4 cases × Baseline/Assist across operator slots a/b) were
executed in the GUI — login, account switching, conversation triage, reply
composition, delivery — and verified via the Chatwoot API. See
`reports/pilot_rehearsal_operator_results.md` for the per-assignment ledger,
honest AI-operator timings (not human-comparable), agent-side outcomes, and
safety observations. The official L2 result template remains untouched.

## Integrity Demonstration

A fabricated 120-row result set claiming `L2_controlled` with an AI operator
(`participant_is_non_developer: false`, `participant_consent_confirmed: false`)
was **rejected** by the frozen pilot validator:
`result line 1: participant must be a non-developer`. The L0→L3 evidence
guardrails hold; AI-simulated operators cannot produce L2 evidence by design.

## Remaining for L2

1. Resolve F1–F5 (F5 decides whether Assist is measurable).
2. Grant desktop automation permissions and complete the operator-GUI pass as
   a final rehearsal artifact (AI operator, honest `unavailable`/timings).
3. Recruit two consenting non-developer participants (cannot be substituted).
4. Execute the frozen 120 assignments in the real workbench; fill the result
   template from a non-committed working path; run the pilot validator and
   report commands.
