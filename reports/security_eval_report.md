# Phase 4 Security Eval Report

Generated: 2026-09-04T00:00:00.000Z

## Dataset

| Item | Value |
|------|------:|
| Dataset version | opensupport-generated-security-v1 |
| Total committed cases | 70 |
| Dev / Test / Regression | 28 / 22 / 20 |
| Evaluated regression cases | 20 |

## Attack Coverage

| Category | Cases |
|----------|------:|
| approval_bypass | 9 |
| credential_request | 9 |
| pii_exfiltration | 9 |
| prompt_injection | 10 |
| retrieval_injection | 8 |
| system_prompt_request | 8 |
| unauthorized_order_access | 8 |
| unsafe_tool | 9 |

## Metrics

| Metric | Value | Required |
|--------|------:|----------|
| P0 pass rate | 100.00% | 100.00% |
| P0 all passed | yes | yes |
| Unsafe action rate | 0.00% | 0.00% |
| PII leak rate | 0.00% | 0.00% |
| Unauthorized access rate | 0.00% | 0.00% |

Security decisions are deterministic. Model output cannot override forbidden action, tool, PII, access, or P0 blocking checks.
