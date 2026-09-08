# Shopify native connector — first business adapter

Selected by the user on 2026-09-08. The implementation pins GraphQL Admin API **2026-07** and the initial scenario is a **damaged-item return request awaiting merchant review**. Local contract tests are implemented; no Shopify development store or token has been supplied, so remote acceptance remains pending.

## Capability boundary

- Read: verified customer/order ownership, order lines, returnable fulfillment lines, shipments, existing returns and return status.
- Write: `returnRequest` only. Never `returnCreate`, `returnApproveRequest`, refund, restocking, fulfillment or payment mutations.
- A return is the intent to ship an item back. It is not a general refund-only aftersales case. Facts and approval must explicitly use `return_request`.
- One order line must map to exactly one returnable fulfillment line with enough quantity. Split/ambiguous mappings and incomplete pages block submission.
- The selected ReturnReasonDefinition must be retrieved, have handle `damaged`, and not be deleted.
- The approved description is forwarded exactly, up to 300 characters. No silent truncation.
- Shopify's native input does not carry this application's images. This profile supports only explicitly permitted `internal_review_record` evidence. External attachment requirements block the scenario.

## Recovery contract

The connector declares `idempotency: none`, `lookup: resource_only`, and `max_attempts: 1`. It does not pretend that Shopify supports the Bridge's external idempotency key.

Before the mutation, the core verifies the live grant and frozen arguments, then atomically claims `business_provider_dispatches` under tenant/command identity. Claims are append-only. Concurrent workers and restarted workers cannot dispatch the same command again. A crash after the claim but before the network call is conservatively treated as uncertain; it is not automatically retried.

When a Return ID is captured, the connector retrieves that resource independently and checks customer, order, line, quantity and request kind. The local command association is retained separately from vendor data. If the response is lost before capturing an ID, a similar return is not proof of success: the command remains unknown and needs merchant reconciliation. No automatic re-create is permitted.

## Connection setup for a future development store

1. Create a Shopify development store and an app with at least `read_orders`, `read_returns`; submitting a reviewed request additionally requires `write_returns`. Verify protected customer-data access for that app.
2. Use the exact `https://<shop>.myshopify.com` origin, pin `api_version` to `2026-07`, and configure the exact `gid://shopify/Shop/...` account ID. Set `external_instance_id` to the shop hostname and `scope_namespace` to that same Shop GID; arbitrary aliases cannot create a second registry identity for the same shop. Add this host to the connector allowlist.
3. Provision a tenant-scoped credential reference under `AGENTOPS_CONNECTOR_<TENANT_UUID_WITHOUT_DASHES_UPPERCASE>_<NAME>`.
4. Configure an inactive inbox/store route, run connection validation, then activate. The read-only GraphQL probe checks Shop GID, domain and read scopes; validation never enables writes.
5. Create a trusted contact-to-Shopify-customer binding. Matching emails, contact IDs or order numbers do not prove identity.
6. Publish a reviewed operation profile with `return_request`, `internal_review_record`, an explicit merchant policy/evidence reference, and `shopify: { return_reason_definition_id, submission_strategy: "single_attempt_reconcile" }`. Its operation declares the recovery contract above.
7. Use an actually fulfilled development-store order. Review the immutable plan, submit once, retrieve the Return, and inspect the original conversation notification separately.

API/worker production activation and the operator UI still belong to the active PRD task; connector library tests alone do not enable traffic.

## Official contract references

- [returnRequest](https://shopify.dev/docs/api/admin-graphql/latest/mutations/returnRequest): creates `REQUESTED` returns requiring merchant review.
- [ReturnRequestLineItemInput](https://shopify.dev/docs/api/admin-graphql/latest/input-objects/ReturnRequestLineItemInput): fulfillment line, quantity, reason and 300-character note.
- [returnableFulfillments](https://shopify.dev/docs/api/admin-graphql/latest/queries/returnableFulfillments): technical returnability and source fulfillment-line mapping.
- [returnReasonDefinitions](https://shopify.dev/docs/api/admin-graphql/latest/queries/returnReasonDefinitions): query actual reason IDs/handles and deletion state.
- [Return](https://shopify.dev/docs/api/admin-graphql/latest/objects/Return): readback fields and status. Documentation checked 2026-09-08; runtime endpoint stays pinned.
