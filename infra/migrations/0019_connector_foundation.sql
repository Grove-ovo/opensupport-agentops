-- Connection management is additive; legacy ingress stays on its existing path
-- until the explicit legacy binding and data migration are deployed together.
BEGIN;

CREATE TABLE IF NOT EXISTS integration_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  connector_key text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  external_instance_id text NOT NULL,
  external_account_id text NOT NULL,
  scope_namespace text NOT NULL,
  display_name text NOT NULL,
  base_url text NOT NULL,
  credential_ref text NOT NULL CHECK (credential_ref ~ '^env:[A-Z][A-Z0-9_]{0,127}$'),
  webhook_secret_ref text CHECK (webhook_secret_ref ~ '^env:[A-Z][A-Z0-9_]{0,127}$'),
  config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  config_version integer NOT NULL DEFAULT 1 CHECK (config_version > 0),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','validating','active','error','suspended','revoked')),
  health text NOT NULL DEFAULT 'unknown'
    CHECK (health IN ('unknown','healthy','degraded','unavailable')),
  write_enabled boolean NOT NULL DEFAULT false,
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(capabilities) = 'array'),
  validated_version integer,
  validated_at timestamptz,
  validation_code text,
  owner_queue text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, connector_key, environment, external_instance_id, external_account_id, scope_namespace)
);

CREATE OR REPLACE FUNCTION protect_integration_connection_identity()
RETURNS trigger AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.connector_key, NEW.environment,
      NEW.external_instance_id, NEW.external_account_id, NEW.scope_namespace, NEW.base_url)
    IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.connector_key, OLD.environment,
      OLD.external_instance_id, OLD.external_account_id, OLD.scope_namespace, OLD.base_url)
  THEN RAISE EXCEPTION 'connection identity is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'revoked' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'revoked connection is terminal' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS integration_connection_identity ON integration_connections;
CREATE TRIGGER integration_connection_identity BEFORE UPDATE ON integration_connections
FOR EACH ROW EXECUTE FUNCTION protect_integration_connection_identity();

CREATE TABLE IF NOT EXISTS integration_route_bindings (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  conversation_connection_id uuid NOT NULL,
  inbox_id text NOT NULL CHECK (length(inbox_id) BETWEEN 1 AND 512),
  store_scope_id text NOT NULL CHECK (length(store_scope_id) BETWEEN 1 AND 256),
  operation text NOT NULL CHECK (operation IN ('order.read','shipment.read','aftersales.read','aftersales.request.create')),
  business_connection_id uuid NOT NULL,
  owner_queue text NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, conversation_connection_id) REFERENCES integration_connections(tenant_id,id),
  FOREIGN KEY (tenant_id, business_connection_id) REFERENCES integration_connections(tenant_id,id),
  UNIQUE (tenant_id,id)
);
-- One entry inbox resolves to one store/target per operation; even a different
-- store_scope_id must not create a second indistinguishable ingress match.
CREATE UNIQUE INDEX IF NOT EXISTS integration_route_one_target
ON integration_route_bindings(tenant_id,conversation_connection_id,inbox_id,operation)
WHERE active;

CREATE TABLE IF NOT EXISTS integration_identity_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  conversation_connection_id uuid NOT NULL,
  contact_id text NOT NULL CHECK (length(contact_id) BETWEEN 1 AND 512),
  business_connection_id uuid NOT NULL,
  customer_id text NOT NULL CHECK (length(customer_id) BETWEEN 1 AND 512),
  store_scope_id text NOT NULL,
  verification_method text NOT NULL,
  evidence_ref text NOT NULL,
  verified_by text NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  FOREIGN KEY (tenant_id, conversation_connection_id) REFERENCES integration_connections(tenant_id,id),
  FOREIGN KEY (tenant_id, business_connection_id) REFERENCES integration_connections(tenant_id,id),
  CHECK (expires_at > verified_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS integration_identity_one_customer
ON integration_identity_bindings(tenant_id,conversation_connection_id,contact_id,business_connection_id,store_scope_id)
WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS integration_management_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  action text NOT NULL,
  resource_id uuid NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,idempotency_key)
);
CREATE OR REPLACE FUNCTION protect_integration_management_audit()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'integration management audit is append-only' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS integration_management_append_only ON integration_management_audits;
CREATE TRIGGER integration_management_append_only BEFORE UPDATE OR DELETE ON integration_management_audits
FOR EACH ROW EXECUTE FUNCTION protect_integration_management_audit();

INSERT INTO agentops_schema_migrations(version,migration_name)
VALUES (19,'0019_connector_foundation.sql') ON CONFLICT (version) DO NOTHING;
COMMIT;
