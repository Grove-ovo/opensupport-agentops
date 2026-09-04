# Production HTTP Load Report

**Generated:** 2026-07-24T18:51:18.228Z
**Status:** blocked
**Public origin:** http://127.0.0.1:8088
**Tenant ref:** a5c7b22e83ef

## Scenario

- Warmup iterations: 25
- Measured iterations: 500
- Concurrency: 25
- Request timeout: 10000 ms
- Iteration delay: 0 ms
- Operator read probe: enabled

## Metrics

| Metric | Value |
|---|---:|
| Success | 23 |
| Errors | 477 |
| Timeouts | 0 |
| Error rate | 95.40% |
| Throughput/s | 1319.971 |
| p50 latency ms | 2.489 |
| p95 latency ms | 131.469 |
| p99 latency ms | 170.672 |
| Max observed concurrency | 25 |

## Delivery

- Expected completed Chatwoot ingress messages: 87
- Observed mock Chatwoot messages: 87

## Checks

| Check | Status | Reason |
|---|---|---|
| mock_reset | ready | mock_state_reset |
| api_readiness | ready | api_ready |
| worker_readiness | ready | worker_ready |
| tenant_seed | ready | tenant_fixture_seeded |
| operator_auth | ready | operator_authenticated |
| policy_publish | ready | policy_version_published |
| warmup | ready | warmup_succeeded |
| error_count | blocked | error_count_exceeded |
| timeout_count | ready | timeout_count_within_threshold |
| error_rate | blocked | error_rate_exceeded |
| p95_latency | ready | p95_latency_within_threshold |
| throughput | ready | throughput_within_threshold |
| chatwoot_delivery | ready | delivery_count_confirmed |

## Interpretation Boundary

- Measures the local production-style HTTP path through Compose and deterministic mocks.
- Does not measure public internet capacity, live provider latency, live Chatwoot SaaS latency, or SaaS control-plane readiness.
- Reports are secret-safe and intentionally exclude cookies, tokens, provider payloads, customer text, and database URLs.
