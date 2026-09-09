# Native business-workflow ingress

Implemented boundary as of 2026-09-09. This is a production code path with local integration verification, not a merchant sandbox certification.

## Entry point

`POST /api/v1/ingress/chatwoot/{tenant_id}/{connection_id}` accepts the native account webhook or Agent Bot message envelope. Bind the URL to one registered Chatwoot connection, provision its tenant-prefixed webhook secret, validate its inbox scope and activate it. The account API documents the webhook's signing secret and headers: [Chatwoot add webhook](https://developers.chatwoot.com/api-reference/webhooks/add-a-webhook).

The request uses the exact raw JSON bytes and:

- `X-Chatwoot-Timestamp`: Unix seconds, within five minutes of this server.
- `X-Chatwoot-Signature`: `sha256=` followed by HMAC-SHA256 of `{timestamp}.{raw_body}` with the registered secret.
- `X-Chatwoot-Delivery`: optional delivery identity. Retries must have a fresh signature timestamp; the source message timestamp stays unchanged.

The path's tenant and connection select the secret before parsing the body. Account, inbox, conversation and safe string identifiers are checked afterward. Body size is bounded at 1 MB. A callback acknowledgment means the encrypted canonical event and durable job have committed; it does not mean AI processing or business execution succeeded.

Supported envelopes are message_created, message_updated, conversation_status_changed and conversation_updated. Other events return `202 ignored_event`. `sender.type` must identify a contact for a public incoming message to be classified as customer input. Public/private visibility must be explicit. Attachment URLs are discarded and only scoped attachment IDs are retained. Status/assignment events are audit inputs; reopening never restores automation. Full assignment-change control rules and evidence downloads remain acceptance gaps.

Both entry channels share the same canonical conversation/message/kind/revision identity. Delivery identifiers merge on retry; semantic conflict is quarantined by the core. A configured bot ID or `agentops_generated` marker is insufficient to prove self-origin. The persistent coordinator must recognize the scoped message receipt, or a command-bound origin from a trusted configured bot. Unproven public outgoing messages preserve the human/other-bot takeover behavior.

## Runtime and model behavior

The API now mounts authenticated work-item, plan, instruction and business-profile routes, and consumes the durable business queue after startup. Each API instance may consume jobs using PostgreSQL leases and the separate effect fences. The existing Redis monitor worker remains a different queue consumer; a dedicated business-worker process has not been split out. Shutdown stops polling, waits for the current iteration and then closes dependencies.

New conversations default to **Shadow**. The [task console](./business-console.md) provides guarded mode configuration and plan review; autonomous plan generation and the remaining operator flows are still in progress. The current path can classify and retain task records; exposing APIs does not mean all P0 actions have a finished user flow.

Classification reads the tenant's active encrypted BYOK config, masks customer text, checks configured pricing/budgets and writes trace transitions and LLM call logs. Missing model config, prices or provider output fail closed. The classifier can propose only a task category and explicit customer facts; it cannot supply verified order/customer IDs, evidence IDs, approvals or execution commands. It has no ERP tools. Tenant budget checks and call logs are serialized among these classifiers; the legacy LLM pipeline does not participate in that lock, so this is not a shared system-wide budget reservation mechanism.

## Legacy compatibility

The legacy tenant-only URLs keep using the legacy pipeline. Account selection is frozen in `legacy_connection_bindings`; a tenant with exactly one active legacy account can bind it once, while an ambiguous tenant fails closed. Adding a newer account never changes an existing binding, and deactivating its account never falls back to another one.

The new native URL rejects `409 legacy_switch_required` when the same physical account is still active in the legacy pipeline without an explicit business binding. A finished, drained, audited switching workflow is still pending. Do not register both URLs for the same account to work around this guard.

## Verification

`AGENTOPS_RUN_INTEGRATION=1` API tests cover signature rejection/expiry, tenant scoping, canonical dedupe, model masking/logging, proof-based self-origin, preserved human control, immutable legacy selection and production API/queue lifecycle. The runtime lifecycle test creates its own database so its real queue consumer cannot steal another test's jobs. No external Chatwoot or Shopify writes occur in these tests.
