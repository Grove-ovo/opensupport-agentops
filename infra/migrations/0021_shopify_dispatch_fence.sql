BEGIN;
CREATE TABLE IF NOT EXISTS business_provider_dispatches (
 tenant_id uuid NOT NULL,command_id uuid NOT NULL,attempt_id uuid NOT NULL REFERENCES business_attempts(id),
 input_hash text NOT NULL CHECK(input_hash ~ '^[a-f0-9]{64}$'),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,command_id),FOREIGN KEY(tenant_id,command_id) REFERENCES business_commands(tenant_id,id)
);
DROP TRIGGER IF EXISTS business_provider_dispatch_append_only ON business_provider_dispatches;
CREATE TRIGGER business_provider_dispatch_append_only BEFORE UPDATE OR DELETE ON business_provider_dispatches
FOR EACH ROW EXECUTE FUNCTION protect_integration_management_audit();
INSERT INTO agentops_schema_migrations(version,migration_name) VALUES(21,'0021_shopify_dispatch_fence.sql') ON CONFLICT(version) DO NOTHING;
COMMIT;
