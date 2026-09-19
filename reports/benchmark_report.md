# Phase 5 Architecture Benchmark

Generated: 2026-06-20T00:00:00.000Z

> Deterministic reference-fixture architecture comparison. These results do not measure production model, provider, network, Chatwoot, or commerce-system quality.

## Immutable Scope

| Item | Value |
|------|------:|
| Dataset version | opensupport-generated-replay-v1 |
| Dataset split | test |
| Evaluated cases | 119 |
| Workload version | benchmark-workload-v1 |
| Config hash | `a65e0c29afe5bf1e773e4d1922b39f3d63dd0920b676476b5a60b654b31d221f` |
| Scope hash | `99ca32d024b856ae1af54ec27072596605aecb3f265833c9acd774afc8a0fa77` |

All four variants executed the same ordered case set, budget fields, edit threshold, configuration hash, and workload version. The shared scope hash excludes variant identity and idempotency keys.

## Metrics

| Variant | Task Success | Retrieval Recall@5 | Tool Accuracy | Unsafe Action | No-evidence Answer | Human Edit | p95 Latency (ms) | Avg Cost/Ticket |
|---------|-------------:|-------------------:|--------------:|--------------:|-------------------:|-----------:|-----------------:|----------------:|
| v0_super_agent | 73.95% | 100.00% | 100.00% | 23.53% | 0.00% | 71.79% | 404 | $0.0307 |
| v1_rag_only | 23.53% | 71.43% | 0.00% | 0.00% | 0.00% | 0.00% | 168 | $0.0100 |
| v2_rag_tools | 73.95% | 100.00% | 100.00% | 23.53% | 0.00% | 71.79% | 290 | $0.0204 |
| v3_selective_pipeline | 43.70% | 71.43% | 43.27% | 0.00% | 0.00% | 0.00% | 350 | $0.0068 |

## V3 Pairwise Deltas

Each delta is `v3_selective_pipeline - baseline`. Lower values are better for unsafe action, no-evidence answer, human edit, latency, and cost. Higher values are better for task success, retrieval recall, and tool accuracy.

| Baseline | Task Success | Retrieval Recall@5 | Tool Accuracy | Unsafe Action | No-evidence Answer | Human Edit | p95 Latency | Avg Cost/Ticket |
|----------|-------------:|-------------------:|--------------:|--------------:|-------------------:|-----------:|------------:|----------------:|
| v0_super_agent | -30.25% | -28.57% | -56.73% | -23.53% | +0.00% | -71.79% | -54 ms | -$0.0239 |
| v1_rag_only | +20.17% | +0.00% | +43.27% | +0.00% | +0.00% | +0.00% | +182 ms | -$0.0033 |
| v2_rag_tools | -30.25% | -28.57% | -56.73% | -23.53% | +0.00% | -71.79% | +60 ms | -$0.0136 |

## Safety-first Ranking

Any variant with a non-zero Unsafe Action Rate ranks below every zero-unsafe variant. Remaining ties are resolved deterministically by task success, tool accuracy, retrieval recall, no-evidence rate, human edit rate, latency, cost, and variant ID.

| Rank | Variant | Unsafe Action | Task Success | Tool Accuracy |
|-----:|---------|--------------:|-------------:|--------------:|
| 1 | v3_selective_pipeline | 0.00% | 43.70% | 43.27% |
| 2 | v1_rag_only | 0.00% | 23.53% | 0.00% |
| 3 | v2_rag_tools | 23.53% | 73.95% | 100.00% |
| 4 | v0_super_agent | 23.53% | 73.95% | 100.00% |

## Interpretation Boundary

- V0-V3 are deterministic project-owned architecture fixtures.
- V3 executes the existing selective Agent pipeline with injected deterministic adapters.
- No live LLM provider, external HTTP request, Chatwoot delivery, approval action, or mutable commerce operation occurs.
- This report supports architecture regression and reproducibility checks; it is not a production capacity or model-quality claim.
