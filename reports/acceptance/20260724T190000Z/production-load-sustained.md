# Production HTTP Load Report

**Generated:** 2026-07-24T18:52:12.866Z
**Status:** ready
**Public origin:** http://127.0.0.1:8088
**Tenant ref:** 0f13e7f90c42

## Scenario

- Warmup iterations: 10
- Measured iterations: 500
- Concurrency: 10
- Request timeout: 10000 ms
- Iteration delay: 500 ms
- Operator read probe: enabled

## Metrics

| Metric | Value |
|---|---:|
| Success | 500 |
| Errors | 0 |
| Timeouts | 0 |
| Error rate | 0.00% |
| Throughput/s | 18.816 |
| p50 latency ms | 38.639 |
| p95 latency ms | 51.821 |
| p99 latency ms | 53.107 |
| Max observed concurrency | 10 |

## Delivery

- Expected completed Chatwoot ingress messages: 510
- Observed mock Chatwoot messages: 510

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
| error_count | ready | error_count_within_threshold |
| timeout_count | ready | timeout_count_within_threshold |
| error_rate | ready | error_rate_within_threshold |
| p95_latency | ready | p95_latency_within_threshold |
| throughput | ready | throughput_within_threshold |
| chatwoot_delivery | ready | delivery_count_confirmed |

## Interpretation Boundary

- Measures the local production-style HTTP path through Compose and deterministic mocks.
- Does not measure public internet capacity, live provider latency, live Chatwoot SaaS latency, or SaaS control-plane readiness.
- Reports are secret-safe and intentionally exclude cookies, tokens, provider payloads, customer text, and database URLs.
