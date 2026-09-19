> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Fix Review Findings And Integrate Into Dev

## Goal

Close the actionable security and quality gaps found in the `dev...HEAD`
review, preserve the repository's approved approval-locking architecture, and
integrate the verified committed result into the local `dev` branch without
including unrelated working-tree changes.

## Requirements

* Treat URL validation as a production boundary, not only an admin write-path
  check:
  * reject bracketed IPv6 loopback, unspecified, unique-local, link-local, and
    IPv4-mapped addresses;
  * require a non-empty Chatwoot hostname allowlist when `NODE_ENV=production`;
  * apply the configured URL policy again before persistent message delivery
    and conversation handoff so pre-existing/directly inserted rows cannot
    bypass the policy.
* Preserve local/development compatibility: non-production deployments may
  explicitly use an empty allowlist and plaintext HTTP.
* Keep stable project-owned delivery failures and ensure rejected URLs never
  reach credential resolution or network transport.
* Make coverage evidence a blocking CI gate over all production API, Worker,
  and package modules; missing coverage artifacts must fail upload.
* Correct the approval ADR, code comment, and risk ledger: Chatwoot does not
  provide a documented idempotency key on this API and a database COMMIT
  failure after provider success can make any retry ambiguous.
* Update the operations entry point so commands for the supported Caddy host
  include `compose.caddy-loopback.yml`.
* Merge only committed task changes into local `dev`; do not push or discard
  the pre-existing dirty working tree.

## Acceptance Criteria

* [ ] `evaluateChatwootBaseUrl` rejects `https://[::1]`, ULA, link-local, and
      IPv4-mapped private targets.
* [ ] Production API config fails closed when the Chatwoot allowlist is empty.
* [ ] Persistent delivery and handoff reject off-allowlist/private/insecure
      stored URLs before provider I/O.
* [ ] SSRF policy behavior has focused unit coverage at shared, API, and
      persistent delivery boundaries.
* [ ] CI coverage uses `all: true`, enforces the documented thresholds, has no
      `continue-on-error`, and errors when artifacts are absent.
* [ ] Approval documentation no longer claims provider-side idempotency and
      accurately records the ambiguous-commit residual.
* [ ] Caddy-host operational commands include the loopback override.
* [ ] Relevant unit/integration tests, typecheck, lint, and Trellis validation
      pass.
* [ ] The final task commit is present on local `dev`, while unrelated original
      working-tree changes remain recoverable and uncommitted.

## Definition of Done

* Tests added or updated for every changed security boundary.
* TypeScript build/typecheck, lint, targeted tests, and appropriate integration
  tests pass.
* Trellis specs and operational documentation reflect current behavior.
* Changes are committed and merged into local `dev` without pushing.

## Technical Approach

Centralize hostname normalization in `packages/shared`, inject one
`ChatwootUrlPolicy` through both operations and production delivery/handoff
services, and fail production configuration when the allowlist is empty. Keep
the current PostgreSQL row-lock approval design, but remove the unsupported
claim that Chatwoot de-duplicates the application idempotency key. Adopt the
already-prepared blocking c8 settings and align CI/runbook evidence contracts.

## Decision (ADR-lite)

**Context:** Exactly-once external delivery cannot be guaranteed by the current
Chatwoot message API because it exposes no documented idempotency-key request
contract. The repository currently chooses synchronous delivery while holding
an approval row lock.

**Decision:** Preserve the row-lock implementation for this hardening merge and
describe its post-provider/pre-COMMIT ambiguity honestly. Do not add an outbox
or provider-message reconciliation protocol in this task.

**Consequences:** Concurrent approvals remain serialized, but a process or
database failure after Chatwoot accepts a message can require operator
reconciliation before retry. A future outbox/reconciliation task is needed to
change that guarantee.

## Out of Scope

* A new approval-delivery outbox schema, worker job, or Chatwoot message
  reconciliation protocol.
* Refactoring unrelated provider, UI, load-test, recovery-drill, or Docker work
  already present in the dirty working tree.
* Pushing `dev` to a remote.

## Technical Notes

* Original comparison: `dev` at `3a4b09c`, reviewed branch HEAD `acd6ae4`.
* Relevant specs: Phase 3C Chatwoot delivery, Phase 3E approval actions, Phase
  6E production operations, Phase 7D CI security/supply chain, and the
  cross-layer thinking guide.
* Research: `research/chatwoot-delivery-idempotency.md`.

