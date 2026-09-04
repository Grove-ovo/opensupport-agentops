# Tool Contract And Mock Services

Status: Phase 2E implemented; P1-A runtime hardening added 2026-09-04

## Boundary

The tool layer is MCP-compatible at the contract level: every tool has a
versioned name, description, JSON input schema, risk, timeout, retry,
permission, idempotency, and dry-run policy. Phase 2 does not expose a network
MCP server and does not call real ecommerce systems.

## Tools

- `get_order_status`
- `get_logistics_status`
- `check_refund_eligibility`
- `create_refund_request_dry_run`
- `escalate_to_human`

Order tools validate both tenant and contact ownership before returning state.
Unknown orders return `not_found`; known orders outside the request scope return
`unauthorized_order`.

## Execution

The executor validates request identity, manifest version, schema, permission,
idempotency, and deadline before calling the mock service. Stable result codes
include:

```text
ok
duplicate_request
invalid_schema
invalid_request
manifest_version_mismatch
permission_denied
unauthorized_order
not_found
timed_out
retryable_error
idempotency_conflict
```

Audit records contain call/trace/tenant/tool identity plus SHA-256 input and
output hashes. They never contain raw tool arguments or business results.
`audit.attempts` records real execution attempts (including retries), making
the manifest `max_retries` vs behavior claim verifiable from audit data.

## P1-A Runtime Hardening (2026-09-04)

Bounded retry (manifest `max_retries`, exponential backoff with deterministic
jitter, idempotent tools only, deadline-budget capped) plus:

### External failure taxonomy

```text
rate_limited       # 429: own limiter rejected the call; no external attempt
server_error       # 5xx: persistent external server error
unavailable        # connection layer down (DNS / refused)
malformed_result   # HTTP 200 but payload violates the output schema
stale_result       # payload as_of timestamp exceeds max allowed lag
circuit_open       # breaker open; fail fast, no external attempt
budget_exceeded    # per-ticket tool call budget exhausted
```

- `retryable=true` marks auto-retry-eligible outcomes (retryable_error,
  server_error, unavailable, malformed_result, stale_result).
- `fallback_reason` records the governance path when the result did not
  execute or a retry was blocked: `circuit_open:<last_failure_code>`,
  `rate_limited`, `budget_exceeded`, `timeout_budget_exhausted`. It is null
  on clean executions.
- Guardrail tool gate maps infrastructure failures (circuit_open,
  server_error, unavailable, malformed_result, stale_result) to P1 handoff —
  asking the customer to clarify while the tool layer is down is a wrong
  experience; `timed_out` stays P1 clarify.

### Shared governance state (`ToolRuntime`)

The ticket service constructs one executor per event (per-contact mock
repository) but injects a single shared `ToolRuntime` so governance state
survives across events:

- **Circuit breaker** (per tenant+tool): 5 consecutive health-class failures
  open the circuit for 30 s (cooldown), then a half-open trial closes it on
  success. Health failures: retryable_error, server_error, unavailable,
  malformed_result, stale_result, timed_out. Business outcomes (not_found,
  unauthorized_order) and governance rejections (rate_limited) do not count.
- **Rate limit** (per tenant+tool): sliding 60 s window, default 600 calls.
  Counted per real external attempt (including retries).
- **Per-ticket budget**: default 20 calls per tenant+ticket (`ticket_id` on
  the request, falling back to `trace_id`); consumed only when an execution
  actually starts.

### Output schema validation and freshness

Every tool has an output schema (required fields + types). A 200 response
that violates it becomes `malformed_result` and never reaches the model.
Payloads carrying `as_of` older than 5 minutes are rejected as
`stale_result`. Idempotent duplicates older than the same threshold are
refetched instead of replaying cached data.

## Refund Safety

`create_refund_request_dry_run` never performs an external side effect. A
successful result reports `external_side_effect=false` and either
`ready_for_approval` or `not_eligible`. Reusing the same tenant/tool/idempotency
key with identical arguments returns the original result ID and data with
`duplicate_request`. Reusing it with different arguments is rejected.
