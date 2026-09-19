# REST Bridge v1 implementation contract

This is the wire contract implemented by `RestBusinessBridge`. It is a merchant-owned adapter API, not the native API of Shopify or a particular ERP. A merchant adapter translates these operations to its own vendor APIs. No production vendor adapter or merchant sandbox is certified by the local tests.

## Transport and scope

- Configure an HTTPS origin in the deployment allowlist. Redirects are rejected.
- Credential references must use `env:AGENTOPS_CONNECTOR_<TENANT_UUID_WITHOUT_HYPHENS_UPPERCASE>_<NAME>`; secrets are resolved server-side.
- Every call uses `Authorization: Bearer ...`, `X-Store-Scope-Id`, `X-Request-Id`. The merchant must enforce the credential's account/store scope; these headers alone are not authorization.
- All external IDs are opaque JSON strings, including decimal IDs. Numeric IDs are rejected.
- Queries have a five-second transport bound and a two-MiB response limit. Handshake responses have a one-MiB limit. Pagination pages contain at most 20 items, plus `has_more` and `next_cursor`.
- Successful HTTP status with an `error` or `errors` envelope is a failure. POST outcomes with uncertain effect are reconciled, never blindly retried.

## Read-only connection handshake

`GET /v1/capabilities` returns:

```json
{
  "schema_version": "1.0",
  "api_version": "merchant-api-v1",
  "instance_id": "merchant-instance",
  "account_id": "merchant-account",
  "scope_namespace": "store-group",
  "order_access_verification": true,
  "operations": ["order.read", "shipment.read", "aftersales.read"]
}
```

The configured instance/account/namespace/API version must all match. Validation records only recognized read operations. Advertised create/refund capabilities cannot enable writes. A separately reviewed immutable operation profile is required for `aftersales.request.create`.

## Query endpoints

| Endpoint | Contract |
| --- | --- |
| `POST /v1/order-access/verify` | Input: identity binding ID, customer ID, order locator. Only an authorized customer/order pair may return a short-lived proof. Denied/unverified responses return no order detail. |
| `GET /v1/orders` | Customer-bound list, cursor and limit. Requires identity binding. |
| `GET /v1/orders/{id}` | Requires `X-Order-Access-Proof` and `X-Customer-Id`; returns the same order/customer pair. |
| `GET /v1/orders/{id}/shipments` | Same proof, order-bound shipment list. |
| `GET /v1/orders/{id}/aftersales-eligibility?line_id=...&quantity=...` | Same proof; status, available quantity, reason codes, missing fields, rule version. |
| `GET /v1/orders/{id}/aftersales-requests` | Same proof; existing applications for the authorized customer/order. |
| `POST /v1/aftersales-requests/validate` | Read-only draft validation. Must not reserve inventory, refund, create a case or otherwise execute business changes. |
| `GET /v1/aftersales-requests/{id}` | `customer_id` query parameter; returns only the authorized customer's matching request. |
| `GET /v1/operations?request_key=...` or `GET /v1/operations/{id}` | Lookup by the original external request key and optional operation ID. Not-found alone does not authorize a retry. |

Use the exported `OrderSnapshot`, `ShipmentSnapshot`, `EligibilitySnapshot`, `AftersalesSnapshot` and `SubmissionObservation` types for canonical output expectations. Wire source records contain `source_updated_at` and `source_version`; locally generated observation IDs/timestamps are never treated as vendor versions.

## Create a request for merchant review

`POST /v1/aftersales-requests` uses the original immutable draft plus:

- `schema_version: "1.0"`
- `command_id`
- `external_request_key`, repeated in the `Idempotency-Key` header

The draft specifies exactly one order line, positive quantity, `product_damaged`, evidence hashes and a resolution **preference**. It cannot contain refund amounts, approval flags, execution URLs or vendor tool names. The merchant must implement only the profile's `submit_for_review` effect, preserve the key for at least seven days, reject the same key with different arguments and support unique readback.

A response must echo schema version, command ID and request key:

```json
{
  "schema_version": "1.0",
  "command_id": "same-command-id",
  "external_request_key": "same-key",
  "submission_status": "accepted",
  "operation_id": "opaque-operation-id"
}
```

An `applied` receipt instead includes `resource: { "id": "opaque-request-id" }`. Both responses still require readback. Confirmation checks account/connection, customer, order, line, quantity, request kind and original request key. Only then does the core mark the business command succeeded and durably queue conversation notifications.

## Authenticated callback delivery

Send JSON to `POST /api/v1/integrations/{connection_id}/events` on this system. This endpoint is for Merchant Bridge; native Shopify uses polling.

- `X-AgentOps-Key-Id`: the connection UUID followed by `:` and its current config version.
- `X-AgentOps-Timestamp`: Unix seconds, within 300 seconds of server time.
- `X-AgentOps-Delivery-Id`: unique delivery ID, 1–128 characters from `[A-Za-z0-9._:-]`.
- `X-AgentOps-Signature`: `sha256=` plus lowercase HMAC-SHA256 hex, signing `timestamp.delivery_id.raw_body` using the configured webhook secret.

```json
{
  "schema_version": "1.0",
  "source_event_id": "operation-17-revision-2",
  "event_type": "business.operation.updated",
  "occurred_at": "2026-09-11T00:00:00Z",
  "source_revision": "2",
  "subject": { "resource_type": "operation", "external_id": "operation-17" },
  "data": {
    "external_request_key": "original-request-key",
    "submission_status": "applied",
    "resource_id": "request-19"
  }
}
```

Operation statuses are `accepted`, `applied`, `rejected`, `outcome_unknown`. Applied requires a resource ID; rejected requires `error` and `not_applied_evidence_ref`. For `aftersales.request.updated`, use subject type `aftersales_request` and data `{ "source_status": "merchant-state" }`. Do not send tenant/actor/approved fields.

Successful durable acceptance returns `202 {callback_id,decision}`. Retry the same event identity/body after network uncertainty; exact transport retries may reuse delivery ID. Semantic duplicates create no second job. A conflicting semantic event is quarantined; a delivery ID with different raw content returns 409. Unknown authenticated event types are durably ignored. Key ID rotation takes effect immediately, with no old-key overlap.

Callbacks schedule readback only. A resource claim cannot create an approval, establish a successful application or change conversation ownership. Authenticated signals that cannot be associated with an already sent command are retained for retry, then quarantined. Polling continues independently. See [executable recovery contract](../../docs/archive/trellis/spec/integrations/business-workflow-recovery.md).
