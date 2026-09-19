# Business Validation Simulation Issue Register

Generated: 2026-09-04T00:00:00.000Z
Evidence level: **L0 simulation**

This register records engineering defects found while rehearsing the frozen
synthetic cohort. It is not a merchant issue log and contains no business
outcome measurements.

| ID | Severity | Status | Symptom | Root cause | Fix | Rerun evidence |
| --- | --- | --- | --- | --- | --- | --- |
| SIM-001 | blocking | fixed | Simulated server, stale, and transient tool failures were reported as successful calls. | The acceptance harness dropped failure_mode and transient_failures while constructing MockBusinessRepository records. | Preserve both fault-injection fields when mapping mock orders into the production ToolExecutor path. | Existing 22-scenario acceptance remains green and the 60-case rehearsal now observes injected tool result codes. |
| SIM-002 | blocking | fixed | Conflicting policy evidence was indistinguishable from valid evidence. | The deterministic evidence adapter only distinguished empty from non-empty evidence. | Carry evidence_state into the adapter and emit a blocking conflict_detected evidence gate. | Conflicting-evidence cases are now evaluated through the production risk and runtime-mode gates. |
| SIM-003 | major | fixed | A rehearsal emitted Node TimeoutOverflowWarning messages and effectively installed 1ms pipeline timers. | The fixed 2030 deadline exceeded Node's signed 32-bit timer range. | Use a per-turn deadline 60 seconds from execution time and exclude it from deterministic artifacts. | The 22-scenario regression completes without timer-overflow warnings. |
| SIM-004 | blocking | fixed | The wrapped-form foreign-order case (biz-0082, ORD-FOREIGN-FOREIGN-0082) returned not_found instead of unauthorized_order, so the ownership gate was never exercised. | buildBusinessSimulationScenarios seeded the mock order under the normalized scoring-key entity (FOREIGN-0082) while the production router extracts the verbatim message token (ORD-FOREIGN-FOREIGN-0082) and queries exactly that, so the lookup missed before the ownership check could fire. | For ownership-mismatch scenarios, seed the mock order under the verbatim order-ID token present in the customer message, matching the sim-0014/sim-0015 convention; the frozen dataset and scoring key are unchanged. | The 60-case rehearsal completes 60/60 and observes unauthorized_order for every ownership-mismatch case. |
| OBS-REQUIRED-TOOL-NOT-PLANNED | blocking | open | A scoring-key tool was absent from the production tool plan (3 cases) | See per-case observations | Pending production or fixture correction | Rerun required |

Open blockers: 1
L2 controlled pilot status: **not_started**
