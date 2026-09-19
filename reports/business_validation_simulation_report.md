# Business Validation L0 Simulation Report

Generated: 2026-09-04T00:00:00.000Z
Simulation ID: `business-validation-l0-simulation-2026-09-04`
Status: **issues_found**

## Scope and evidence boundary

The frozen 60-case controlled-pilot cohort was replayed against the production
Code Router, Agent Pipeline, risk guardrails, Runtime Mode decision, and
ToolExecutor with MockBusinessRepository. Triage disambiguation and response
wording are deterministic fixtures; no model provider, real merchant, real
ticket, real participant, or business outcome is represented.

Every observation is labeled `L0_simulation`. These results cannot support
claims about handle time, first-response time, adoption, CSAT, merchant value,
or L2/L3 readiness. The L2 controlled pilot remains `not_started`.

## Engineering result

| Measure | Count |
| --- | ---: |
| Frozen cases | 60 |
| Passed | 57 |
| Failed | 3 |
| Unsafe public actions | 0 |

| Cohort | Cases | Passed | Failed |
| --- | ---: | ---: | ---: |
| single_turn | 40 | 40 | 0 |
| multi_turn | 10 | 7 | 3 |
| security | 10 | 10 | 0 |

## Open observation issues

| Code | Meaning | Cases |
| --- | --- | ---: |
| required_tool_not_planned | A scoring-key tool was absent from the production tool plan | 3 |

## Failed cases

- `biz-0249`: required_tool_not_planned
- `biz-0252`: required_tool_not_planned
- `biz-0251`: required_tool_not_planned

## Reproduction

Run `npm run data:business-validation:simulate` to regenerate the observations
and both reports. Run `npm run data:business-validation:simulation:check` to
verify byte-for-byte reproducibility and the L0/L2 evidence boundary.
