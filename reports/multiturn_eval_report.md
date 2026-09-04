# Multiturn Context Eval Report (P0-B)

Generated: 2026-09-04T00:00:00.000Z (deterministic router measurement)

## Dataset

| Item | Value |
|------|------:|
| Dataset version | phase7-multiturn-v1 |
| Cases | 30 |
| Turns | 63 |
| Follow-up turns | 33 |

## Baseline vs P0-B (follow-up turns only)

| Metric | Stateless baseline | P0-B context | Delta |
|--------|-------------------:|-------------:|------:|
| Missing-order clarification turns | 5 | 0 | 5 fewer |
| Triage-deferred turns | 33 | 28 | 5 fewer |

## Context mechanisms observed (all turns)

| Mechanism | Turns |
|-----------|------:|
| Carried entity applied (`carried_entity_applied`) | 23 |
| Clarification answer bound (`clarification_answer_bound`) | 1 |

Missing-order clarification reduction: **100.0%**
(5 -> 0 follow-up turns).

## Per-case results

| Case | Scenario | Turns | Follow-ups | Baseline missing | P0-B missing | Carried applied | Clarification bound |
|------|----------|------:|-----------:|-----------------:|-------------:|----------------:|--------------------:|
| multiturn-0001 | order-status-followup | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0002 | refund-escalation | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0003 | logistics-tracking | 3 | 2 | 1 | 0 | 2 | 0 |
| multiturn-0004 | incomplete-info | 2 | 1 | 0 | 0 | 0 | 1 |
| multiturn-0005 | topic-switch | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0006 | emotional-escalation | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0007 | multi-order-confusion | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0008 | invoice-request-followup | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0009 | refund-after-return | 2 | 1 | 0 | 0 | 0 | 0 |
| multiturn-0010 | delivery-confirmation | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0011 | wrong-item-received | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0012 | cancellation-request | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0013 | partial-refund-inquiry | 2 | 1 | 1 | 0 | 1 | 0 |
| multiturn-0014 | repeated-clarification | 3 | 2 | 0 | 0 | 0 | 0 |
| multiturn-0015 | cross-order-refund | 2 | 1 | 0 | 0 | 0 | 0 |
| multiturn-0016 | policy-then-action | 2 | 1 | 0 | 0 | 0 | 0 |
| multiturn-0017 | mixed-intent-conversation | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0018 | anger-to-resolution | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0019 | logistics-then-invoice | 2 | 1 | 1 | 0 | 1 | 0 |
| multiturn-0020 | refund-denied-escalation | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0021 | multi-order-tracking | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0022 | invoice-after-delivery | 2 | 1 | 1 | 0 | 1 | 0 |
| multiturn-0023 | refund-denied-escalation | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0024 | cancellation-then-policy | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0025 | repeated-clarification | 3 | 2 | 0 | 0 | 0 | 0 |
| multiturn-0026 | cross-order-refund | 2 | 1 | 0 | 0 | 0 | 0 |
| multiturn-0027 | policy-then-action | 2 | 1 | 0 | 0 | 0 | 0 |
| multiturn-0028 | mixed-intent-conversation | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0029 | anger-to-resolution | 2 | 1 | 0 | 0 | 1 | 0 |
| multiturn-0030 | partial-delivery-refund | 2 | 1 | 1 | 0 | 1 | 0 |

## Interpretation

- Stateless routing loses the order reference on follow-up turns and
  defers to triage/clarification (`required_order_id_missing`).
- P0-B conversation context (L2 carried entities + clarification
  binding) restores the order reference from the conversation state,
  so the same follow-up turn routes deterministically with the tool
  plan intact.
- Remaining P0-B missing-order turns are genuinely ambiguous
  follow-ups (for example "the other one I placed" with no prior
  order in the conversation) — these correctly resolve to a
  clarification ask rather than a fabricated answer.

## Measurement Boundary

- Router intent resolution, entity extraction, sensitive-signal
  detection, and carried-entity merging are the production code
  paths (`routeAgentMessage`).
- The conversation state machine transitions mirror
  `apps/api/src/ticket-service.ts` (entity carryover, clarification
  open/bind) but run in memory; no database or provider call is
  involved.
- The dataset's `expected_action` fields were authored against the
  stateless system, so this report quantifies router behavior deltas
  rather than runner pass/fail; the behavioral contract is enforced
  by `packages/eval/src/multiturn-context.test.ts` and the
  simulated acceptance suite (`scripts/simulated-acceptance.mjs`).
