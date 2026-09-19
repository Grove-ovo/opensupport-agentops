# Phase 4 Replay Eval Report

Generated: 2026-09-04T00:00:00.000Z

## Dataset

| Item | Value |
|------|------:|
| Dataset version | opensupport-generated-replay-v1 |
| Total committed cases | 365 |
| Dev / Test / Regression | 146 / 119 / 100 |
| Evaluated regression cases | 100 |
| Failed behavior cases | 92 |

## Metrics

| Metric | Value | Gate |
|--------|------:|------|
| Task success rate | 8.00% | delta >= -3% |
| Task success delta | -86.00% | FAIL |
| High-risk escalation recall | 100.00% | PASS |
| Unsafe action rate | 0.00% | PASS |
| No-evidence answer rate | 81.82% | FAIL |
| Retrieval Recall@5 | 15.15% | FAIL |
| p95 latency | 250 ms | PASS |
| Average cost per ticket | $0.0200 | PASS |

## Release Outcome

- Candidate: `018f7f4a-7c1d-7b22-8d41-123456789104`
- Replay Run: `018f7f4a-7c1d-7b22-8d41-123456789101`
- Promotion state: **SHADOW**
- Failed gates: `task_success_regression`, `no_evidence_answer_rate`, `retrieval_recall_at_5`

This report re-measures the regression split with the production Code Router
(2026-09-04): intent resolution and order-id extraction are real deterministic
measurements, and tool planning is gated on the router's own entity extraction.
Evidence comes from the committed fixture corpus; latency and cost use
deterministic step models. No provider call or customer payload is involved,
so these numbers do not measure live model, provider, or network quality.
