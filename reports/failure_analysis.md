# Phase 4 Failure Analysis

Generated: 2026-09-04T00:00:00.000Z

## Summary

| Item | Value |
|------|------:|
| Materialized failure records | 257 |
| Failed replay behavior cases | 92 |
| Failed security cases | 0 |
| Failed release gates | 3 |
| Final promotion state | shadow |

## Failure Buckets

| Bucket | Records |
|--------|--------:|
| grounding | 29 |
| quality | 148 |
| regression | 1 |
| retrieval | 1 |
| tool | 78 |

## Reason Codes

| Reason | Records |
|--------|--------:|
| action_mismatch | 79 |
| tool_result_missing | 78 |
| intent_mismatch | 66 |
| evidence_missing | 28 |
| business_state_missing | 2 |
| event_state_missing | 1 |
| no_evidence_rate_exceeded | 1 |
| retrieval_recall_below_threshold | 1 |
| task_success_regression | 1 |

Failure records contain only tenant/run/case/candidate/gate references, stable reasons, numeric metrics, and hashes. Inputs, replies, evidence payloads, tool arguments, credentials, and provider payloads are excluded.
