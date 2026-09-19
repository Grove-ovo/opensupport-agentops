> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Verification and continuation ledger

## Scope and state

The PRD remains **in progress**. The durable core, native adapters, scoped ingress, classifier and operator route plugin are now composed in the production API; its business queue consumer runs alongside the API. The existing Redis monitor worker remains separate. Fixture verification does not certify a merchant sandbox or the PRD's real-business acceptance gate. Dated entries below preserve earlier progress and gaps; the newest entry supersedes historical wiring status.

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

## Native ingress and production composition (2026-09-09)

- Production API now supplies business management routes, scoped signed Chatwoot ingress and a lifecycle-managed PostgreSQL business queue consumer. Dedicated standalone business-worker deployment is still pending; no deployment was performed.
- Classifier uses tenant BYOK, PII masking, explicit pricing, budgets and persistent trace/log transitions; outputs cannot assert verified identities or create commands. Legacy model invocations do not share its budget lock. Missing configuration fails closed.
- Native callback contract requires bounded fresh signatures, tenant/connection/account/inbox scope and explicit message visibility. Canonical dedupe spans Agent Bot/account deliveries. Own-message recognition consults persistent command receipts, not customer-controlled markers.
- Legacy account lookup now freezes a unique account rather than selecting the latest one. Native ingress rejects an overlapping active legacy account until explicitly switched. Full drained switching UX and migration authority remain pending.
- New production lifecycle test uses a dedicated throwaway database and local OIDC fixture; actual queue consumption is verified without stealing other tests' jobs. No live Chatwoot/Shopify calls.
- Remaining: automatic read/query/plan progression; mode configuration and full operator UI; callback endpoint security/evidence retrieval; assignment/status takeover details; handoff and notification recovery UX; drained legacy switching; live merchant acceptance. New conversations still default to Shadow. Do not mark the PRD complete.

- Final verification for this batch: full `npm test`, `npm run typecheck` and `npm run lint` passed. Separate PostgreSQL/Redis API + worker + business-runtime integration run: **96 passed, 0 failed, 0 skipped**.

## Business task console and guarded mode control (2026-09-09)

- Added localized Business tasks navigation, state-filtered list, task detail, queried facts, immutable plan review, confirmations, facts/proposal/control actions, command/question/instruction states and unknown-result reconciliation. CSRF and server roles remain authoritative; same confirmed action retries preserve the idempotency key and reviewed plan hash/version. Stale records block mutations; tenant changes remount the view.
- Added configuration-manager-only conversation mode endpoint with task/conversation CAS. Mode changes invalidate old approvals, preserve human ownership and require active runtime policy for Auto. Closed observations do not reopen implicitly.
- UI does not yet include complete connector onboarding, image upload/review, question composition, lifecycle/merge or notification recovery. Native ingress guide now links the console while retaining those gaps. Automatic read/plan progression is still pending.
- Final checks: full `npm test`, TypeScript, Vite production build, locale parity and lint passed. Vitest **11 passed**; full desktop/mobile Playwright **12 passed**; separate PostgreSQL/Redis API + worker + business-runtime integration **97 passed, 0 failed, 0 skipped**. Screenshots are under ignored `apps/web/test-results/`.


## 2026-09-10 — live Shopify preflight and damage taxonomy correction

- Live development-store authentication now succeeds. The Shop probe confirms a development store and granted `read_orders`, `write_orders`, `read_returns`, `write_returns`. Credentials and token responses remain in ignored, mode-0600 local files.
- Protected customer-data configuration now allows order lines and returnability fields to be read. The customer ownership field still returns `ACCESS_DENIED` because `read_customers` has not been granted. No order/customer/fulfillment/return mutation or email was sent. Order selection, trusted identity binding, approval and real return readback remain unverified.
- Live `returnReasonDefinitions` returned `damaged-or-defective`, unlike the documentation example `damaged`. A second query using the exact observed reason ID returned one non-deleted result with `hasNextPage=false`; IDs are still merchant-profile configuration, never hard-coded in the adapter.
- The adapter now accepts either exact damage handle while preserving ID/deletion checks. Positive fixtures use the live taxonomy; tests retain the documented alias and reject unrelated/lookalike handles before dispatch claims or mutations.
- Regression demonstrated before the fix: 4 of 14 Shopify tests failed with the live handle. After the fix: 14 passed, 0 skipped. Final typecheck and lint passed. Full `npm test` passed; its usual environment-gated integrations were skipped, so this is not new PostgreSQL or remote workflow acceptance evidence.
- Updated the integration guide and connector spec with the separate installation, granted-scope and protected-data gates. AgentMail is designated as the simulated customer; local scenario material remains explicitly unexecuted until real order access is available.

## 2026-09-11 — readonly planning, Bridge callbacks and operator recovery

- Existing event jobs now resume readonly planning after classification. Verified order/shipment/request observations create a pending review plan, or explicit missing-field draft. Queries never authorize a business write. Generation/epoch/revision checks discard results that arrive after new customer input or takeover. Shadow saves observations without executable plans. A regression also approves the generated damage plan and confirms exactly one fixture request after readback.
- Public readonly reply snapshots retain current business identity/route/config constraints and revalidate them before sending. Production policy-answer retrieval and low-risk Auto delivery remain unimplemented; current Auto queries still require review.
- Production registers the signed Merchant Bridge callback endpoint. It verifies raw-body HMAC/current key/freshness, durably deduplicates delivery and semantic events, quarantines conflicting content and schedules readback only. This is not a native Shopify webhook implementation. Provider-specific monotonic revision ordering and full early-callback association failure scenarios still need coverage.
- Task console now exposes prepared replies, confirmed bounded questions/single replies, protected evidence upload/view, task claim/handoff acknowledgement, exact-text notification replacement and separate tracking decisions. Material changes invalidate prior approval. Full image decoding, secure ingestion from remote attachment references, external assignment/status handoff and general merge/reopen UI remain gaps.
- Fixed premature closure after a public notification: both public reply and private summary must be confirmed, with no unsettled sibling. Failed unsent messages can be replaced only after exact-preview confirmation; unknown/sent messages reconcile rather than clone. Missing customer-visible application numbers never fall back to private external IDs in public text.
- Seven-day external tracking now exposes state/source status/queue/deadline, expiry audit, and permission/idempotency/version-guarded continue/stop actions. These change polling only, preserve original task and request states, and perform no vendor writes. Stopped tracking cannot be resumed through this endpoint. Scheduled 24-hour work-queue reminders remain pending.
- Verification: full `npm test` exit 0 (environment-gated PG tests skip in this default run); a separate API + worker + business-runtime run against isolated PostgreSQL/Redis completed **116 passed, 0 failed, 0 skipped**. Vitest **14 passed** and locale parity **331 keys**; desktop/mobile Playwright **12 passed**, including exact plan and independent tracking confirmations. TypeScript, Vite build, lint and Trellis context validation passed. Migrations 1–21 were reapplied successfully through both Node and psql; no new migration in this batch.
- Local raw test output: `/tmp/agentops-prd-full-final.log`, `/tmp/agentops-prd-integration-final.log`, `/tmp/agentops-prd-web.log`, `/tmp/agentops-prd-browser.log`, and migration logs. Browser artifacts remain ignored under `apps/web/test-results/`. Reports contain no credentials or raw material.
- Real sandbox preparation: development-store order #1002 is test/paid/fulfilled with the intended physical SKU and one returnable unit. `read_customers` is now granted and owner ID works; email remains protected. No return or refund was created in this batch. Merchant choice on internal-only photo review versus external photo transmission is still pending. **Genuine end-to-end successful cases: 0/10.**
- The complete 88-row [test checklist](test-checklist.md) now distinguishes local coverage, partial coverage and missing cases. Do not mark this Trellis task complete: outstanding P0 items include production scoped policy retrieval, Auto policy delivery, shared replies for multi-task messages, full task association/lifecycle and cancellation UX, connector write certification/drained route switching, external handoff, payload immutability guards, full image validation and live/performance acceptance.

## 2026-09-13 — 真实端到端闭环与六组异常验收

- 首次真实全链路闭环：Chatwoot 会话 69 → 签名 ingress → deepseek-v4-flash 分类 → Shopify 只读查询 → 人工审批 → returnRequest 创建 → 查回 → 公共回复/内部备注回写 → 任务自动关闭。同一测试订单完整闭环 8 次（#1002-R1–R8，逐轮 decline 释放数量），未计入 10 组独立订单门槛。
- 六组异常验收全部执行并记录外部申请数与终态：重投/双击幂等、响应丢失围栏与恢复缺口、改数量拦截、人工接管零外发、通道故障仅补消息、进程重启恢复。详见 test-checklist.md 真实运行记录。
- 修复并提交两个仅真实环境暴露的缺陷：Chatwoot account webhook sender 无 type 判定（7aa3739）、probe 未授予 conversation.context.read（7aa3739）；deepseek 隐藏推理预算（59e8c49）。API 测试 50 通过 0 失败。
- 新确认 P0 缺口（真实实证）：Chatwoot 写能力无生产路径且 validate 会清除；响应丢失无运营外部编号关联闭环；blocked 未发送命令无恢复；分类失败静默降级无告警。
- 环境备注：Chatwoot 写能力以测试手段授予；Shopify token client-credentials 刷新；SenseNova 账号 TPM 限流为持续摩擦。政策检索工作区改动未随本轮验收提交。
