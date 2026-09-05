# Production Deployment Runbook

## Prerequisites

- Docker Engine with Compose v2.
- A host with persistent storage and inbound access to the configured public
  port.
- Real Chatwoot and LLM provider credentials.
- TLS termination in front of the public Compose port for internet exposure.
- **Public ingress for Chatwoot webhooks (hard requirement).** Chatwoot's
  `SafeFetch` SSRF guard refuses webhook delivery to private-network
  addresses ("has no public ip addresses"), and AgentOps's own URL policy
  rejects private hosts for outbound delivery. AgentOps must therefore be
  reachable from Chatwoot at a resolvable public HTTPS hostname; loopback or
  container-internal names cannot carry production webhook traffic.
- **Chatwoot Sidekiq must be running.** Chatwoot delivers webhooks through
  Sidekiq jobs; a Chatwoot deployment without a Sidekiq worker queues every
  `message_created` delivery forever (dev compose must include the sidekiq
  service).
- **Webhook signing secret sync.** Chatwoot auto-generates a signing secret
  per webhook subscription; it must be copied into the tenant's
  `webhook_secret_ref` (e.g. `env:CHATWOOT_WEBHOOK_SECRET`), otherwise
  ingress fails signature verification with `missing/mismatch`.
- **Allowlist format.** `AGENTOPS_CHATWOOT_BASE_URL_ALLOWLIST` entries are
  `hostname[:port]` — never full URLs; a URL-shaped entry silently breaks
  outbound delivery with `invalid_command`.

## Prepare Configuration

```sh
cp .env.production.example .env.production
mkdir -p secrets
node -e "console.log('base64url:' + require('crypto').randomBytes(32).toString('base64url'))" \
  > secrets/agentops_master_key
openssl rand -out secrets/agentops_operator_session_key 32
openssl rand -base64 -out secrets/agentops_oidc_client_secret 48
openssl rand -base64 -out secrets/grafana_admin_password 32
chmod 600 .env.production secrets/*
```

Replace every placeholder password and configure provider origins, prices,
Chatwoot secrets, OIDC issuer/client/callback values, and build version. Never
commit `.env.production` or `secrets/`.

Before starting Compose, prepare secret-file ownership for the non-root
containers. The API image runs as UID/GID `999:999`; Grafana runs as
`472:472`. Docker Compose local file-backed secrets do not reliably remap
ownership or mode from the Compose file, so this must happen on the host after
preflight has validated the files:

```sh
AGENTOPS_ENV_FILE=.env.production npm run deploy:preflight
ENV_FILE=.env.production sh scripts/ops/prepare-compose-secrets.sh
```

See [Operator Authentication](../operator_authentication.md) for identity
claims, cookie requirements, and session-key rotation.
See [Edge And Transport Security](../edge_transport_security.md) for public
scheme, HSTS, request limits, and trusted proxy behavior.

## Validate And Build

```sh
AGENTOPS_ENV_FILE=.env.production npm run deploy:preflight

docker compose --env-file .env.production \
  -f infra/docker/compose.production.yml build
```

For a constrained single-node staging host with only 1 vCPU, include the
resource override so Docker does not reject services whose production CPU limit
is higher than the host CPU count:

```sh
docker compose --env-file .env.production \
  -f infra/docker/compose.production.yml \
  -f infra/docker/compose.single-node.yml build
```

Use the same override at rollout on that host class:

```sh
docker compose --env-file .env.production \
  -f infra/docker/compose.production.yml \
  -f infra/docker/compose.single-node.yml up -d
```

## Rollout

```sh
npm run ops:backup:dry-run
sh scripts/ops/backup.sh

AGENTOPS_ENV_FILE=.env.production npm run deploy:up

docker compose --env-file .env.production \
  -f infra/docker/compose.production.yml ps

curl -fsS http://127.0.0.1:8088/health/ready
curl -fsS http://127.0.0.1:8088/worker/health/ready
```

The one-shot `migrate` service must exit successfully before API and worker
start. Do not bypass migration health ordering.

The committed example environment is intentionally blocked. Replace every
placeholder and review both reports before rollout. See
[Production Preflight](./deploy-preflight.md).

Cloudflare temporary preview is not part of this rollout path. It can expose a
short-lived shell/proxy for demonstration, but the real deployment target is a
cloud server or equivalent self-hosted runtime running the Node API,
PostgreSQL/pgvector, Redis, Chatwoot connectivity, worker, and observability
services.

## Smoke

For the local production smoke, set the provider origin before starting the
stack:

```sh
AGENTOPS_PROVIDER_BASE_URLS_JSON='{"openai":"http://host.docker.internal:18090"}'
AGENTOPS_MODEL_PRICING_JSON='{"smoke-model":{"inputCostPerMillion":0.5,"outputCostPerMillion":1.5}}'
export AGENTOPS_PROVIDER_BASE_URLS_JSON AGENTOPS_MODEL_PRICING_JSON

npm run smoke:production
```

The smoke creates an archived test tenant, sends a signed Chatwoot event,
verifies a public mock Chatwoot delivery, waits for worker aggregation, and
loads the dashboard through Nginx.

## Production HTTP Load Gate

After smoke passes, run the bounded HTTP load gate against the same production
style stack:

```sh
npm run perf:production
```

The default profile runs a small CI-safe workload: warmup requests, 20 measured
signed Chatwoot ingress requests, bounded concurrency, authenticated operator
read probes, and threshold checks for errors, timeouts, p95 latency,
throughput, and mock Chatwoot delivery count. The reports are written to:

```text
tmp/production-load.json
tmp/production-load.md
```

For a heavier local stress run, tune the CLI flags instead of editing code:

```sh
npm run perf:production -- \
  --warmup 5 \
  --iterations 100 \
  --concurrency 10 \
  --iteration-delay-ms 400 \
  --max-p95-ms 5000 \
  --max-error-rate 0 \
  --min-throughput 1
```

The report is secret-safe and excludes cookies, tokens, database URLs,
customer-like text, and provider payloads. It records whether Chatwoot ingress
completed before a later read-probe failure and requires the observed delivery
count to match completed ingress exactly. Treat it as staging/local evidence
for the self-hosted Compose topology, not as a public internet capacity claim.
Use `--iteration-delay-ms 0` for a deliberate burst test; HTTP `429` results
then indicate the configured Nginx rate limits are protecting the edge.

## Rollback

1. Stop new ingress at the upstream load balancer or TLS proxy.
2. Capture logs and run a backup.
3. Set `AGENTOPS_BUILD_VERSION` to the previous immutable image tag.
4. Run `docker compose ... up -d api worker web`.
5. Verify API/worker readiness and Dashboard.

Database migrations are forward-only. If the previous application cannot read
the migrated schema, stop API/worker and restore the pre-rollout backup using
the backup runbook. Never run ad hoc down-migrations.
