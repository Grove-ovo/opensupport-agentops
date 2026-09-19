# Phase 5 Cost Report

Generated: 2026-06-20T00:00:00.000Z

> Deterministic reference-fixture cost comparison. Estimated execution cost is not provider billing and configured tenant budget is not measured spend.

## Budget Configuration

| Item | Value |
|------|------:|
| Currency | USD |
| Configured per-ticket budget | $0.1000 |
| Configured daily budget | $100.0000 |
| Evaluated tickets per variant | 119 |

## Measured Cost And Budget Headroom

| Variant | Tickets | Estimated Avg/Ticket | Estimated Total | Per-ticket Budget | Per-ticket Headroom | Daily Budget | Daily Headroom | V3 Avg Delta | V3 Relative Delta |
|---------|--------:|---------------------:|----------------:|------------------:|--------------------:|-------------:|---------------:|-------------:|------------------:|
| v0_super_agent | 119 | $0.0307 | $3.6579 | $0.1000 | $0.0693 | $100.0000 | $96.3421 | -$0.0239 | -77.88% |
| v1_rag_only | 119 | $0.0100 | $1.1960 | $0.1000 | $0.0900 | $100.0000 | $98.8041 | -$0.0033 | -32.36% |
| v2_rag_tools | 119 | $0.0204 | $2.4300 | $0.1000 | $0.0796 | $100.0000 | $97.5700 | -$0.0136 | -66.71% |
| v3_selective_pipeline | 119 | $0.0068 | $0.8090 | $0.1000 | $0.0932 | $100.0000 | $99.1910 | +$0.0000 | +0.00% |

## Interpretation

- Estimated average and total costs come from normalized benchmark observations.
- Per-ticket and daily budgets are configured limits shown separately from measured estimates.
- Headroom is configured budget minus estimated cost; positive values remain within the reference budget.
- V3 deltas are `v3_selective_pipeline - variant`; negative cost deltas mean V3 is cheaper in this fixture.
- No live provider request or billing API is used.
