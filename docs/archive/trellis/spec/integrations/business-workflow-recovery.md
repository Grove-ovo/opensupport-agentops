> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Business planning, callbacks and operator recovery

## 1. Scope / Trigger

Applies to the platform-independent business runtime, authenticated Merchant Bridge ingress and Business tasks console. Native Shopify uses polling; the Bridge signature must not be applied to Shopify webhooks. These contracts do not certify merchant write semantics or complete the parent PRD.

## 2. Signatures

- `WorkflowPlanner.processEvent(tenant, eventId): Promise<void>` runs inside the existing durable `event` job after classification. Links in `business_work_events` let a retry resume planning.
- `POST /api/v1/integrations/:connectionId/events`: authenticated callback, no operator session. Production registers an encapsulated raw JSON parser.
- `GET /api/v1/work-items/:id/evidence/:evidence?tenant_id=...`: authenticated bytes for this tenant/task only.
- `POST /api/v1/work-items/:id/instructions?tenant_id=...`: `retry_notification` now requires `parameters.command_id` and `parameters.expected_text_hash` for replacement. Unknown outcomes only reconcile.
- `POST /api/v1/work-items/:id/tracking?tenant_id=...`: `{tracking_id, expected_version_hash, action: "continue"|"stop", reason}`. Uses session-derived actor, CSRF and `Idempotency-Key`; `work_items.manage` is required.

## 3. Contracts

### Planning

Only `collecting/review_input` work linked to the same event generation and `bot_active` conversation may progress. Network reads never hold the database transaction. After reads, lock and compare task revision, conversation generation, ownership epoch, mode and control; discard stale results. A pending/waiting customer instruction owns its bounded resume checkpoint and suppresses the autonomous planner.

Order/fulfillment/return queries use `inspectOrder` and the verified customer binding. Incomplete paging and ambiguous return candidates fail closed. Missing required facts produce `facts.reply_draft` and `missing_fields`; they do not start a customer-response timer. `Shadow` saves observations and closes `shadow_recorded` without a grant or command. Assist and current Auto both create pending review plans; low-risk automatic delivery remains a tracked gap. Policy replies require a scoped `answerPolicy` implementation with nonempty sources and a version; production does not yet supply this port.

Readonly reply snapshots retain business connection/config version, identity binding, customer and order in `readonly_context`. Execution revalidates access and rechecks the current route/connection/binding under the send fence. Model output and callbacks cannot grant authority.

### Bridge callbacks

Headers: `X-AgentOps-Key-Id=<connection UUID>:<config_version>`, `X-AgentOps-Timestamp=<Unix seconds>`, `X-AgentOps-Delivery-Id=<1..128 characters [A-Za-z0-9._:-]>`, `X-AgentOps-Signature=sha256=<lowercase HMAC hex>`.

Signature input is exactly `${timestamp}.${deliveryId}.${rawBody}` using the connection's `webhook_secret_ref`. The reference must use `env:AGENTOPS_CONNECTOR_<TENANT_UUID_WITHOUT_HYPHENS_UPPERCASE>_<NAME>`. Accept timestamps within 300 seconds. Rotating config invalidates the old key ID immediately; no overlap window is implemented.

Envelope: `{schema_version:"1.0",source_event_id,event_type,occurred_at,source_revision?,subject:{resource_type,external_id},data}`. IDs/revisions are strings. Supported events are `business.operation.updated` and `aftersales.request.updated`; unknown authenticated types are durably ignored. See the Bridge integration guide for type-specific fields.

Return `202 {callback_id,decision}` only after encrypted callback, semantic hash, delivery audit and job are committed together. Delivery ID + raw hash dedupe transport retries; source event + canonical hash dedupe semantic events. A semantic conflict quarantines the event. Callbacks only schedule readback of a sent command scoped to the same tenant/connection. They never assert business success, refund completion or resume automation. Unmatched signals retry and quarantine after the job retry limit. Polling remains available if a callback is lost. Tracking observations use source state/revision and deadline CAS; provider-specific monotonic revision comparison remains a gap.

### Material, notifications and tracking

Evidence reads require an active session and a business read role. The encrypted object must match tenant/task, be unexpired/unrevoked and match stored length/SHA-256. Return PNG/JPEG bytes with `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff` and a fixed inline filename. Upload has a 10 MiB limit and MIME/magic checks; full image decoding and remote attachment ingestion are not implemented.

Task detail returns decrypted conversation-command `preview_text` and SHA-256 `preview_hash`, never ciphertext. Unsent suppressed/blocked/failed notifications may be replaced only with the same reviewed text and current explicit instruction authority. Preserve parent business command, private/public visibility and readonly scope. Cancel the old unsent command atomically. A command with `sent_at` or an uncertain result is never cloned. A notification task closes only after public and private children are confirmed created and every sibling is succeeded/cancelled-before-send. Never substitute a private external resource ID for a missing customer-visible application number.

Tracking has its own `version_hash`, derived from state, source revision/status, owner queue and ISO deadline. Scheduler-only next-poll changes do not invalidate the operator view. A seven-day expiry becomes `needs_attention` with its existing owner queue and one transition audit. `continue` only accepts needs_attention and renews the deadline seven days; `stop` stops local polling. Both preserve the external status, closed task, submission and conversation ownership. Stopped records cannot be resumed through this endpoint. No vendor call occurs in this operation.

## 4. Validation & Error Matrix

| Condition | Result |
|---|---|
| Invalid HMAC, delivery, key ID or stale timestamp | 401 `invalid_signature`; no Agent/job/write |
| Wrong connector / revoked connection / changed config | 404 / 403 / 409 |
| Extra trusted fields, invalid type envelope | 400 |
| Callback body over 1 MB / wrong media type | 413 / 415 |
| Delivery ID reused with different raw content | 409 `delivery_conflict` |
| Same semantic event with different canonical body | 202 `event_conflict`, quarantined |
| DB/secret failure | 503; no successful ACK |
| Evidence wrong scope, expired or revoked | 422 `evidence_unavailable` |
| Evidence bytes/hash mismatch | 422 `evidence_hash_mismatch` |
| Notification preview changed | `notification_preview_changed`; no new command |
| Notification already sent with known failure | `notification_not_safe_to_retry`; operator reconciliation required |
| Tracking changed since review | 409 `version_conflict` |
| Tracking belongs to another task/tenant | 404 `tracking_not_found` |
| Reader attempts tracking mutation | 403 `forbidden` |

## 5. Good / Base / Bad Cases

- Good: classify a complete damage request, query actual adapter, create one pending plan; only a subsequent operator approval creates a command.
- Base: customer omits quantity; retain a draft and missing field, then send only after a confirmed bounded question instruction.
- Bad: old order query returns after takeover; discard it. Callback claims applied for an unknown key; persist/quarantine the signal without a business write.

## 6. Tests Required

- `workflow.test.ts`: concurrent planning/restart; stale query cancellation; revoked binding; Shadow zero writes; incomplete/ambiguous queries; question has no premature timer; notification sibling completion, replacement hash and unknown no-retry; evidence scope/expiry/tamper; tracking permission/CAS/idempotency and zero added vendor writes.
- `business-callbacks.test.ts`: raw-body HMAC mutations, freshness/key rotation, durable dedupe, strict envelope, body bounds and quarantined conflict with no inline vendor calls.
- `business-routes.test.ts`: tenant/session/role evidence guards, protected headers and bytes; tracking schema rejects actor/state injection.
- Web Vitest and desktop/mobile Playwright: explicit confirmation, fixed reviewed version/key, policy-only observations, notification/question actions and independent tracking decisions.
- Default suite may skip PostgreSQL tests. Run API/worker/business-runtime again with `AGENTOPS_RUN_INTEGRATION=1` against isolated migrated PostgreSQL/Redis, and record zero skips separately from remote sandbox evidence.

## 7. Wrong vs Correct

Wrong: public notification succeeded → close task; retry the entire workflow if the private note failed.

Correct: retain succeeded business submission, keep task in attention until both notification roles are created; explicitly review and replace only an unsent failed message. Unknown writes are reconciled using the original command, never recreated.
