# Direct Provider Load Report

- Status: **ready**
- Generated: 2026-07-24T19:06:34.717Z
- Model: deepseek-v4-flash-free
- Stop reason: none

## Aggregate

| Requests | Success | Errors | Timeouts | Error rate | Throughput (req/s) | p50 (ms) | p95 (ms) | p99 (ms) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 3 | 3 | 0 | 0 | 0% | 1.296 | 677.175 | 997.224 | 997.224 |

## Tokens

- Usage reported: 3/3
- Prompt: 33
- Completion: 60
- Reasoning: 0
- Total: 93

## Stages

| Stage | Configured requests | Concurrency | Executed | Error rate | p95 (ms) | Throughput (req/s) |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 3 | 1 | 3 | 0% | 997.224 | 1.2964 |

## Requests

| Request | Stage | Status | Stable error | HTTP | Latency (ms) | Prompt tokens | Completion tokens | Reasoning tokens | Total tokens |
|---|---:|---|---|---:|---:|---:|---:|---:|---:|
| s1-r1 | 1 | success | - | 200 | 677.175 | 11 | 18 | - | 29 |
| s1-r2 | 1 | success | - | 200 | 997.224 | 11 | 19 | - | 30 |
| s1-r3 | 1 | success | - | 200 | 638.683 | 11 | 23 | - | 34 |

## Interpretation Boundary

This bounded direct-provider probe measures one caller path and does not establish application, regional, or provider-wide capacity.
