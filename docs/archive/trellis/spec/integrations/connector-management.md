> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Connector management foundation (M1-A)

## Scope

`apps/api/src/connection-{service,routes,probe}.ts`, shared connector vocabulary,
`0019_connector_foundation.sql`. This is an additive management plane. The legacy
Chatwoot ingress/delivery pipeline does not yet read these connections. An active
connection is not a claim that the new workflow is processing production traffic.

## Auth and identity

- Operator session + `admin` or `connections.manage`, with tenant membership.
- `tenant_id` query selects an allowed session scope, never authenticates it.
- Mutations require CSRF and `Idempotency-Key`; actor comes only from the session.
- Reject extra fields before Fastify can strip them; opaque IDs must arrive as
  JSON strings, including inside arrays. Never coerce a large ID through Number.
- Secret references are deployment-provisioned env names under
  `AGENTOPS_CONNECTOR_<UPPERCASE_TENANT_UUID_WITHOUT_DASHES>_`.
  Reject other tenant or application env names. Do not return references/secrets.
- New connections require the configured Chatwoot host allowlist to be nonempty;
  it currently governs all connector origins. HTTPS is additionally governed by
  the existing require-HTTPS setting. Only origins are allowed, no userinfo,
  paths, queries or fragments. Probes never follow redirects.

## Storage and lifecycle

- Identity tuple and base origin are immutable; changing external subjects needs
  a new connection. A revoked connection is terminal.
- Short per-tenant advisory lock transactions serialize management mutations.
  Every success is atomically audited, with actor/action/request hash and safe
  response. Same key+same request replays; changed request/actor conflicts.
- Config versions use CAS. Probe I/O runs outside a DB transaction and finalizes
  with CAS, so a late successful response cannot undo a suspension or edit.
- Create/patch/credential rotation close write capabilities. Validation never
  enables writes. Activation requires successful current validation, an owner,
  and draft routes covering every configured conversation inbox (business
  connections need a referencing route). It does not activate the routes.
- Only implemented, verified read operations become effective profiles. Current
  Chatwoot probe only certifies `conversation.inbox.read`; REST Bridge is
  `contract_only` and validation reports `capability_unsupported`.
- No enabling endpoint for real business writes exists in this batch.

## Route and customer guards

Composite foreign keys enforce tenant scope. One active source inbox/operation
has one target/store; do not choose a first match. Source and target have matching
environments and categories. Active routing requires active connections,
configured inbox, and enabled target operation; business create also requires
explicit write capability, currently disabled.

Identity bindings require an active authorized route, operator/trusted mapping
evidence, operator identity and expiry (max 30 days). Resolution rechecks active
connections, route and expiry. Contact/customer IDs being equal never establishes
identity. Revoke the previous binding before replacement; an expired binding is
not automatically overwritten. External evidence references are opaque record
identifiers, not URLs to fetch or model instructions.

## Tests and limits

### Shopify live-contract checks

Native Shopify setup has three distinct gates: app installation/token exchange,
actual granted scopes, and protected-customer-data access. A successful Shop
probe does not prove that Orders are readable; HTTP 200 can contain GraphQL
`ACCESS_DENIED`. Keep the remote workflow unverified until a real order read
passes. See [Shopify setup](../../../../integrations/shopify-v1.md).

The native read probe requires `read_orders`, `read_customers`, and `read_returns`.
The adapter's ownership query `order { customer { id } }` requires
`read_customers`, even when no email/name is requested. Missing any required read
scope returns `{ healthy: false, code: 'permission_denied', operations: [] }`.
Tests must remove each read scope independently while retaining write scopes to
prove an unusable connection is never certified. A partial GraphQL response with
an errored/null customer is not proof of a guest order or verified ownership.

For damage requests, validate the profile-selected reason's exact ID, non-deleted
state and exact handle. Accept `damaged` from the documented example and
`damaged-or-defective` observed on the live 2026-07 endpoint. Do not infer handles
or IDs from display labels or use prefix matching. Regression tests must accept
both handles and prove unrelated/lookalike reasons send no mutation or dispatch
claim. Local fixtures must include live taxonomy evidence, not just examples.

`npm run typecheck`, `npm test`, `npm run lint`; real PostgreSQL suite:
`AGENTOPS_RUN_INTEGRATION=1 node --test apps/api/dist/connection.integration.test.js`.
Run in a disposable DB because management audit rows are append-only. Reapply
both migration entry points; both must include version 19.

Current list endpoint allows at most 100 entries and explicitly reports
`list_limit_exceeded` beyond that bound. It never silently hides later records.
Workflow in-flight cancellation/reconciliation and online multi-instance ingress
belong to M1-C/M3/M4, not this management surface.
