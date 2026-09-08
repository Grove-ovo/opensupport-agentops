BEGIN;

-- Freeze the legacy account choice. The runtime never selects the newest active
-- account once a tenant has a binding. New workflow routing is explicitly enabled.
CREATE TABLE IF NOT EXISTS legacy_connection_bindings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  legacy_connection_id uuid NOT NULL REFERENCES chatwoot_connections(id) ON DELETE CASCADE,
  connection_id uuid REFERENCES integration_connections(id),
  handler text NOT NULL DEFAULT 'legacy' CHECK(handler IN ('legacy','business')),
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO legacy_connection_bindings(tenant_id,legacy_connection_id)
SELECT tenant_id,(array_agg(id ORDER BY id))[1] FROM chatwoot_connections
WHERE is_active GROUP BY tenant_id HAVING count(*)=1 ON CONFLICT(tenant_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS business_connection_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,connection_id uuid NOT NULL,
  config_version integer NOT NULL,profile jsonb NOT NULL,profile_hash text NOT NULL,actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,connection_id,config_version),
  FOREIGN KEY(tenant_id,connection_id) REFERENCES integration_connections(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS business_conversations (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  connection_id uuid NOT NULL,
  conversation_id text NOT NULL,
  inbox_id text NOT NULL,
  contact_id text,
  store_scope_id text,
  mode text NOT NULL DEFAULT 'shadow' CHECK(mode IN ('shadow','assist','auto')),
  control text NOT NULL DEFAULT 'bot_active' CHECK(control IN ('bot_active','human_owned','paused')),
  generation bigint NOT NULL DEFAULT 0 CHECK(generation>=0),
  ownership_epoch bigint NOT NULL DEFAULT 0 CHECK(ownership_epoch>=0),
  revision bigint NOT NULL DEFAULT 1,
  source_revision text,
  source_observed_at timestamptz,
  snapshot_hash text,
  last_input_at timestamptz,
  owner_queue text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,connection_id,conversation_id),
  FOREIGN KEY(tenant_id,connection_id) REFERENCES integration_connections(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS business_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, connection_id uuid NOT NULL,
  conversation_id text NOT NULL, external_message_id text NOT NULL, event_kind text NOT NULL,
  generation bigint NOT NULL DEFAULT 0, semantic_key text NOT NULL, source_revision text NOT NULL, source_timestamp timestamptz,
  content_hash text NOT NULL CHECK(content_hash ~ '^[a-f0-9]{64}$'), payload_ciphertext text NOT NULL,
  delivery_refs jsonb NOT NULL DEFAULT '[]',
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','processed','quarantined','stale')),
  reason_code text, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,connection_id,semantic_key), UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,connection_id,conversation_id) REFERENCES business_conversations(tenant_id,connection_id,conversation_id)
);
CREATE TABLE IF NOT EXISTS business_work_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, connection_id uuid NOT NULL,
  conversation_id text NOT NULL, contact_id text, store_scope_id text,
  kind text NOT NULL CHECK(kind IN ('policy_answer','order_lookup','logistics_lookup','damage_request','aftersales_followup','unknown','unsupported')),
  issue_key text NOT NULL, revision integer NOT NULL DEFAULT 1, generation bigint NOT NULL,
  state text NOT NULL DEFAULT 'collecting' CHECK(state IN ('collecting','waiting_customer','waiting_approval','executing','waiting_external','needs_attention','closed')),
  pending_action_kind text CHECK(pending_action_kind IN ('reply','aftersales_create')),
  facts_ciphertext text NOT NULL, parent_id uuid, merged_into uuid,
  reason_code text, resolution_code text, result_refs jsonb NOT NULL DEFAULT '[]',
  owner_queue text NOT NULL, owner_user text, next_action text NOT NULL, due_at timestamptz NOT NULL,
  closed_at timestamptz, closed_by text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,connection_id,conversation_id) REFERENCES business_conversations(tenant_id,connection_id,conversation_id),
  FOREIGN KEY(tenant_id,parent_id) REFERENCES business_work_items(tenant_id,id),
  FOREIGN KEY(tenant_id,merged_into) REFERENCES business_work_items(tenant_id,id),
  CHECK ((state='closed')=(closed_at IS NOT NULL AND resolution_code IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS business_one_open_issue ON business_work_items(tenant_id,connection_id,conversation_id,issue_key) WHERE state<>'closed';
CREATE TABLE IF NOT EXISTS business_work_events (
  tenant_id uuid NOT NULL, work_item_id uuid NOT NULL, event_id uuid NOT NULL,
  PRIMARY KEY(work_item_id,event_id),
  FOREIGN KEY(tenant_id,work_item_id) REFERENCES business_work_items(tenant_id,id),
  FOREIGN KEY(tenant_id,event_id) REFERENCES business_events(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS business_authorities (
  tenant_id uuid NOT NULL REFERENCES tenants(id), actor_id text NOT NULL,
  roles jsonb NOT NULL, revision integer NOT NULL DEFAULT 1, active boolean NOT NULL DEFAULT true,
  expires_at timestamptz NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,actor_id)
);
CREATE TABLE IF NOT EXISTS business_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, work_item_id uuid NOT NULL,
  version integer NOT NULL, kind text NOT NULL CHECK(kind IN ('public_reply','business_action_plan')),
  snapshot_hash text NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'), snapshot_ciphertext text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected','expired','superseded')),
  creator_id text NOT NULL, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,id), UNIQUE(work_item_id,version),
  FOREIGN KEY(tenant_id,work_item_id) REFERENCES business_work_items(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS business_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, plan_id uuid NOT NULL UNIQUE,
  actor_id text NOT NULL, authority_revision integer NOT NULL, role text NOT NULL,
  snapshot_hash text NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,plan_id) REFERENCES business_plans(tenant_id,id),
  FOREIGN KEY(tenant_id,actor_id) REFERENCES business_authorities(tenant_id,actor_id)
);
CREATE TABLE IF NOT EXISTS business_instructions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, work_item_id uuid NOT NULL,
  action text NOT NULL, actor_id text NOT NULL, authority_revision integer NOT NULL,
  revision integer NOT NULL DEFAULT 1, expected_work_revision integer NOT NULL,
  payload_ciphertext text NOT NULL, state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','waiting_customer','completed','cancelled','failed','expired')),
  checkpoint text NOT NULL DEFAULT 'start', expires_at timestamptz NOT NULL, reason_code text,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,work_item_id) REFERENCES business_work_items(tenant_id,id),
  FOREIGN KEY(tenant_id,actor_id) REFERENCES business_authorities(tenant_id,actor_id)
);
CREATE TABLE IF NOT EXISTS business_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, work_item_id uuid NOT NULL,
  connection_id uuid NOT NULL, operation text NOT NULL,
  plan_id uuid, grant_id uuid, instruction_id uuid, parent_command_id uuid,
  logical_key text NOT NULL, input_hash text NOT NULL CHECK(input_hash ~ '^[a-f0-9]{64}$'), payload_ciphertext text NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','prechecking','blocked','cancelled_before_send','sending','awaiting_external','confirming','succeeded','failed','outcome_unknown','suppressed')),
  lease_token uuid, lease_until timestamptz, fence bigint NOT NULL DEFAULT 0,
  attempt_count integer NOT NULL DEFAULT 0, source_revision text, receipt jsonb,
  reason_code text, sent_at timestamptz, confirmed_at timestamptz, reconcile_deadline timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,connection_id,operation,logical_key), UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,work_item_id) REFERENCES business_work_items(tenant_id,id),
  FOREIGN KEY(tenant_id,connection_id) REFERENCES integration_connections(tenant_id,id),
  FOREIGN KEY(tenant_id,plan_id) REFERENCES business_plans(tenant_id,id),
  FOREIGN KEY(tenant_id,grant_id) REFERENCES business_grants(tenant_id,id),
  FOREIGN KEY(tenant_id,instruction_id) REFERENCES business_instructions(tenant_id,id),
  FOREIGN KEY(tenant_id,parent_command_id) REFERENCES business_commands(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS business_line_claims (
  tenant_id uuid NOT NULL, store_scope_id text NOT NULL, connection_id uuid NOT NULL,
  order_id text NOT NULL, line_id text NOT NULL, command_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY(command_id), FOREIGN KEY(tenant_id,command_id) REFERENCES business_commands(tenant_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS business_one_line_submission ON business_line_claims(tenant_id,store_scope_id,connection_id,order_id,line_id) WHERE active;
CREATE TABLE IF NOT EXISTS business_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, command_id uuid NOT NULL,
  fence bigint NOT NULL, kind text NOT NULL CHECK(kind IN ('submit','query','reconcile','notification')),
  receipt jsonb, started_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
  FOREIGN KEY(tenant_id,command_id) REFERENCES business_commands(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS business_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,work_item_id uuid NOT NULL,
  instruction_id uuid NOT NULL,command_id uuid NOT NULL, message_ref jsonb,
  missing_fields jsonb NOT NULL,checkpoint text NOT NULL,state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','waiting','answered','expired','cancelled')),
  requested_at timestamptz,deadline_at timestamptz,answer_event_id uuid,
  UNIQUE(command_id),FOREIGN KEY(tenant_id,work_item_id) REFERENCES business_work_items(tenant_id,id),
  FOREIGN KEY(tenant_id,instruction_id) REFERENCES business_instructions(tenant_id,id),
  FOREIGN KEY(tenant_id,command_id) REFERENCES business_commands(tenant_id,id),
  CHECK(state<>'waiting' OR (message_ref IS NOT NULL AND requested_at IS NOT NULL AND deadline_at IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS business_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,work_item_id uuid NOT NULL,
  mime text NOT NULL CHECK(mime IN ('image/jpeg','image/png')),size_bytes integer NOT NULL CHECK(size_bytes>0 AND size_bytes<=10485760),
  sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),ciphertext text NOT NULL,
  creator_id text NOT NULL,expires_at timestamptz NOT NULL,revoked_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,id),FOREIGN KEY(tenant_id,work_item_id) REFERENCES business_work_items(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS business_callbacks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,connection_id uuid NOT NULL,
  external_event_id text NOT NULL,request_key text NOT NULL,source_revision text NOT NULL,
  payload_ciphertext text NOT NULL,content_hash text NOT NULL,state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','processed','quarantined')),
  created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,connection_id,external_event_id),
  FOREIGN KEY(tenant_id,connection_id) REFERENCES integration_connections(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS business_tracking (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,command_id uuid NOT NULL UNIQUE,
  resource_ref jsonb NOT NULL,source_revision text,source_status text NOT NULL,
  state text NOT NULL DEFAULT 'tracking' CHECK(state IN ('tracking','needs_attention','stopped')),
  owner_queue text NOT NULL,due_at timestamptz NOT NULL,next_poll_at timestamptz NOT NULL,
  FOREIGN KEY(tenant_id,command_id) REFERENCES business_commands(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS business_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK(kind IN ('event','command','instruction','reconcile','callback','tracking','notification')),
  resource_id uuid NOT NULL,dedupe_key text NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','completed','needs_attention')),
  available_at timestamptz NOT NULL DEFAULT now(),lease_token uuid,lease_until timestamptz,fence bigint NOT NULL DEFAULT 0,
  attempts integer NOT NULL DEFAULT 0,error_code text,created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,dedupe_key)
);
CREATE INDEX IF NOT EXISTS business_jobs_ready ON business_jobs(available_at,created_at) WHERE state IN ('queued','running');
CREATE TABLE IF NOT EXISTS business_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES tenants(id),
  actor_id text NOT NULL,action text NOT NULL,resource_id uuid NOT NULL,
  idempotency_key text NOT NULL,input_hash text NOT NULL,response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,idempotency_key)
);
DROP TRIGGER IF EXISTS business_audits_append_only ON business_audits;
CREATE TRIGGER business_audits_append_only BEFORE UPDATE OR DELETE ON business_audits
FOR EACH ROW EXECUTE FUNCTION protect_integration_management_audit();

-- Approval material is append-only; only lifecycle state can change.
CREATE OR REPLACE FUNCTION protect_business_plan_snapshot() RETURNS trigger AS $$
BEGIN
 IF (NEW.id,NEW.tenant_id,NEW.work_item_id,NEW.version,NEW.kind,NEW.snapshot_hash,NEW.snapshot_ciphertext,NEW.creator_id,NEW.expires_at,NEW.created_at)
 IS DISTINCT FROM (OLD.id,OLD.tenant_id,OLD.work_item_id,OLD.version,OLD.kind,OLD.snapshot_hash,OLD.snapshot_ciphertext,OLD.creator_id,OLD.expires_at,OLD.created_at)
 THEN RAISE EXCEPTION 'approved material is immutable' USING ERRCODE='check_violation'; END IF;
 RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS business_plan_snapshot_immutable ON business_plans;
CREATE TRIGGER business_plan_snapshot_immutable BEFORE UPDATE ON business_plans
FOR EACH ROW EXECUTE FUNCTION protect_business_plan_snapshot();
DROP TRIGGER IF EXISTS business_profile_immutable ON business_connection_profiles;
CREATE TRIGGER business_profile_immutable BEFORE UPDATE OR DELETE ON business_connection_profiles
FOR EACH ROW EXECUTE FUNCTION protect_integration_management_audit();

INSERT INTO agentops_schema_migrations(version,migration_name)
VALUES(20,'0020_business_workflow_runtime.sql') ON CONFLICT(version) DO NOTHING;
COMMIT;
