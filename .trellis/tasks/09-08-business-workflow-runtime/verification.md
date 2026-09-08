# Verification and continuation ledger

## Scope and state

The PRD remains **in progress**. This batch provides the durable business core and operator HTTP route plugin. It is not yet enabled in the production API/worker composition. Fixture verification does not certify a merchant sandbox or the PRD's real-business acceptance gate.

## Implemented in this batch

- Migration 20: scoped events, conversations, tasks, immutable plans/profiles, grants, current operator authorities, instructions, commands, independent job leases, line claims, attempts, customer questions, encrypted evidence, callback signals, external tracking, append-only audit.
- Generic REST Bridge: identity-gated order reads, shipments, eligibility, existing requests, validation, review-only request creation, idempotent lookup and scoped resource confirmation. No refund endpoint or Mock fallback.
- Durable approvals and side-effect coordinator: current authorization/config/identity/context checks, pre-send fence, unknown-outcome reconciliation, transactionally enqueued notifications, separate task/result/notification states.
- Typed operator instructions, missing-field-only customer supplementation, read-only stop points, explicit takeover/resume, ownership preservation, 48-hour question deadline starting after message creation.
- PostgreSQL job runner, stale-lease recovery, approval expiry, question expiry, seven-day tracking, callback-to-readback jobs.
- Optional API route plugin with session, tenant, CSRF, server actor and strict input validation.

## Executed checks

- Isolated PostgreSQL container `agentops-workflow-test-20260908`, localhost 55532. Existing production/pilot databases untouched.
- All migrations 1–20 applied; repeat run applied successfully.
- TypeScript project build.
- 16 workflow tests, including real PostgreSQL concurrent approvals and effect fences; fake external ports are explicitly fixtures.
- 7 REST Bridge transport contract tests with controlled fetch responses.
- 3 Fastify route authentication/input tests.
- Full `npm test` passed after aligning migration entrypoints; default integration skips remain, and the 26 new tests were separately executed with integration enabled (26 passed, 0 skipped).
- `npm run lint` passed.

## Remaining implementation (do not mark PRD complete)

1. Compose concrete Chatwoot/Bridge ports into API and worker; connect the classifier to tenant BYOK, masking, budgets and traces.
2. Authenticated native Chatwoot inbound + generic/callback ingress; fixed legacy binding selection and explicit switching. Inbound normalization must prove self-origin before bypassing takeover.
3. REST Bridge read-only handshake and profile certification; Chatwoot scope verification and separately authorized write enablement. Profile publication currently assumes an active connector and must not be treated as a completed certification flow.
4. Autonomous readonly routing/plan generation for all P0 task kinds; incomplete queries, ambiguous links, closed follow-ups and multi-task routing need additional acceptance coverage.
5. Instruction retry-notification UX/semantics, true external handoff steps, external evidence resolution, callback signature/dedupe endpoint, lifecycle details and full acceptance matrix.
6. Operator UI for task detail, immutable plan review, commands/results, instructions, questions, connection profiles and routes.
7. Migration floor and both migration entrypoints are aligned at 20; verify runtime wiring against this baseline.
8. Required real merchant sandbox + ten genuine end-to-end acceptance runs remain external dependencies. No sandbox credentials or API specification were supplied.

## Known review items

- `WorkflowService.processEvent` creates and updates tasks but does not yet enqueue a full autonomous planning pipeline.
- `WorkflowInstructionService.retry_notification` currently requires a newly reviewed reply for unsent/failed content; completed PRD retry UX remains outstanding.
- API optional route plugin is registered only when `dependencies.business` is supplied; current production runtime does not supply it yet.
- Shadow records currently close after classification; full shadow plan observations remain outstanding.
- Suspension reconciliation policy, immutable command payload DB guards, callback revision policy, tracking expiry UX and full image parsing need further review.

## Connector composition follow-up

- Added shared composition of actual Chatwoot/Bridge adapters with the durable command coordinator, tenant-scoped database connection lookup and tenant-bound credential references. API/worker production composition is still pending.
- Added read-only Bridge `/v1/capabilities` handshake with instance/account/namespace/API version checks; it cannot advertise write permissions into an enabled connection.
- Documented exact Bridge wire paths in `docs/integrations/rest-bridge-v1.md`.
- 20 targeted tests passed with integration enabled (17 workflow/composition + 3 connection probes), zero skips.

- Final combined API + worker + business-runtime integration run: **74 passed, 0 failed, 0 skipped** with isolated PostgreSQL and Redis. The HTTP/provider/ERP fixtures remain controlled local test doubles, not merchant sandboxes.

## Shopify-first and SenseNova follow-up (2026-09-08)

- User selected Shopify; no developer store yet. Added native GraphQL adapter pinned to 2026-07 with verified customer/order scope, returnable fulfillment-line mapping, merchant-reviewed `returnRequest`, and scoped readback. No refund or approval mutation.
- Native capabilities explicitly declare no provider idempotency and resource-only lookup. Migration 21 adds an immutable per-command dispatch fence; unknown outcomes without a captured Return ID require attention, never automatic re-submission.
- Connection registry and read-only probe support Shopify. Physical identity is the myshopify hostname plus Shop GID; validation does not enable writes. Business profile publication and composition select the native adapter.
- SenseNova endpoint normalization accepts the supplied `/v1` Base URL. A small authorized live call with `sensenova-6.8-flash-lite` succeeded using 256 output tokens (87 input, 99 output). At a 64-token ceiling this model returned only reasoning and length termination; this now reports `provider_output_limit` without persisting reasoning. No tenant model/pricing configuration was invented; credential is outside Git.
- Verification: all migrations 1–21 applied and repeated through Node and psql; full `npm test` passed; final real PostgreSQL + Redis API/worker/business-runtime run **90 passed, 0 failed, 0 skipped**, including 12 native HTTP contracts, 4 connection probes and persistent dispatch concurrency/restart checks. Local HTTP fixtures are not a Shopify sandbox.
- Remaining ledger above still applies to production ingress/worker wiring, autonomous planning, operator UI and full acceptance coverage. Migration floor is now 21. Live Shopify acceptance is pending a developer store and token; the user explicitly requested adapter and local contracts first.
