# Shopify native connector — first business adapter

Selected by the user on 2026-09-08. The implementation pins GraphQL Admin API **2026-07** and the initial scenario is a **damaged-item return request awaiting merchant review**. On 2026-09-10, a real development store passed authentication and order/return scope checks, and its return-reason taxonomy was queried. After protected-data configuration, order lines and fulfillment/returnability queries became readable. Customer ownership remains blocked by missing `read_customers`; the available order is unfulfilled with no returnable lines. No remote return was created and end-to-end acceptance remains pending.

## Capability boundary

- Read: verified customer/order ownership, order lines, returnable fulfillment lines, shipments, existing returns and return status.
- Write: `returnRequest` only. Never `returnCreate`, `returnApproveRequest`, refund, restocking, fulfillment or payment mutations.
- A return is the intent to ship an item back. It is not a general refund-only aftersales case. Facts and approval must explicitly use `return_request`.
- One order line must map to exactly one returnable fulfillment line with enough quantity. Split/ambiguous mappings and incomplete pages block submission.
- The selected ReturnReasonDefinition must be retrieved by the approved profile's exact ID, have handle `damaged` (documentation example) or `damaged-or-defective` (observed live 2026-07 taxonomy), and not be deleted. Other handles, including lookalike prefixes, fail closed. Never assume an example reason ID applies to a merchant.
- The approved description is forwarded exactly, up to 300 characters. No silent truncation.
- Shopify's native input does not carry this application's images. This profile supports only explicitly permitted `internal_review_record` evidence. External attachment requirements block the scenario.

## Recovery contract

The connector declares `idempotency: none`, `lookup: resource_only`, and `max_attempts: 1`. It does not pretend that Shopify supports the Bridge's external idempotency key.

Before the mutation, the core verifies the live grant and frozen arguments, then atomically claims `business_provider_dispatches` under tenant/command identity. Claims are append-only. Concurrent workers and restarted workers cannot dispatch the same command again. A crash after the claim but before the network call is conservatively treated as uncertain; it is not automatically retried.

When a Return ID is captured, the connector retrieves that resource independently and checks customer, order, line, quantity and request kind. The local command association is retained separately from vendor data. If the response is lost before capturing an ID, a similar return is not proof of success: the command remains unknown and needs merchant reconciliation. No automatic re-create is permitted.

## Connection setup for a development store

1. Create a Shopify development store and an app with at least `read_orders`, `read_customers`, `read_returns`; submitting a reviewed request additionally requires `write_returns`. `read_customers` is needed even for `order.customer { id }` because ownership verification uses that field. Verify protected customer-data access for that app.
2. Use the exact `https://<shop>.myshopify.com` origin, pin `api_version` to `2026-07`, and configure the exact `gid://shopify/Shop/...` account ID. Set `external_instance_id` to the shop hostname and `scope_namespace` to that same Shop GID; arbitrary aliases cannot create a second registry identity for the same shop. Add this host to the connector allowlist.
3. Provision a tenant-scoped credential reference under `AGENTOPS_CONNECTOR_<TENANT_UUID_WITHOUT_DASHES_UPPERCASE>_<NAME>`.
4. Configure an inactive inbox/store route, run connection validation, then activate. The read-only GraphQL probe checks Shop GID, domain and read scopes; validation never enables writes.
5. Create a trusted contact-to-Shopify-customer binding. Matching emails, contact IDs or order numbers do not prove identity.
6. Publish a reviewed operation profile with `return_request`, `internal_review_record`, an explicit merchant policy/evidence reference, and `shopify: { return_reason_definition_id, submission_strategy: "single_attempt_reconcile" }`. Its operation declares the recovery contract above.
7. Use an actually fulfilled development-store order. Review the immutable plan, submit once, retrieve the Return, and inspect the original conversation notification separately.

API queue composition and business-task review UI are implemented. Onboarding, complete automation and real-store acceptance still belong to the active PRD task; library tests and scope validation alone do not enable traffic or certify order access.

### Authentication, scopes and protected data are separate gates

- Install the Dev Dashboard app on the development store. For an app and store in the same organization, exchange local Client ID/secret using the client-credentials grant. Tokens expire; a local token file is test setup material, not an automatic production refresh mechanism. Never commit credentials or token responses.
- Publish the required scopes and approve the changed permissions in the store, then obtain a fresh token and inspect `currentAppInstallation.accessScopes`. An installed app can authenticate with no scopes.
- Minimum scopes for the complete return-request scenario: `read_orders,read_customers,read_returns,write_returns`. Connection validation requires all three read scopes before exposing read operations. Test-order creation/fulfillment permissions are separate from the runtime's return-request capability.
- Configure **API access requests → Protected customer data access** for the app. Orders themselves are protected data, even if the query omits names and addresses. Development-store-only apps can test after selecting the data/fields and saving; production review is not required for this test. Shopify requires a distribution method before requesting this access; select it according to the app's intended distribution.
- First enable the protected customer-data category needed for orders. Request identifiable fields such as email only if actually used. Email matching is not trusted order-ownership authorization.
- Check a minimal real order query separately from `shop`/scope probes. HTTP 200 with GraphQL `ACCESS_DENIED` is not a passed business read. Missing data access must not trigger test-order creation or return submission.
- Inspect field-level errors even when order lines are returned: an unreadable `customer` field can be null because `read_customers` is missing, not because the order is a guest checkout. Never establish ownership from that partial response. Test the actual ownership query, fulfilled line mapping and returnable quantity before preparing an executable plan.

References: [Dev Dashboard installation and scope updates](https://shopify.dev/docs/apps/build/dev-dashboard/create-apps-using-dev-dashboard), [client credentials](https://shopify.dev/docs/apps/build/authentication-authorization/client-credentials-grant), [protected customer data for development stores](https://shopify.dev/docs/apps/launch/protected-customer-data).

## Official contract references

- [returnRequest](https://shopify.dev/docs/api/admin-graphql/latest/mutations/returnRequest): creates `REQUESTED` returns requiring merchant review.
- [ReturnRequestLineItemInput](https://shopify.dev/docs/api/admin-graphql/latest/input-objects/ReturnRequestLineItemInput): fulfillment line, quantity, reason and 300-character note.
- [returnableFulfillments](https://shopify.dev/docs/api/admin-graphql/latest/queries/returnableFulfillments): technical returnability and source fulfillment-line mapping.
- [returnReasonDefinitions](https://shopify.dev/docs/api/admin-graphql/latest/queries/returnReasonDefinitions): query actual reason IDs/handles and deletion state.
- [Return](https://shopify.dev/docs/api/admin-graphql/latest/objects/Return): readback fields and status. Documentation checked 2026-09-08; runtime endpoint stays pinned.
