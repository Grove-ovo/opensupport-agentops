-- P0-B: conversation-level automation ownership and context state.
-- Tracks per-conversation automation state (bot_active | human_owned),
-- a generation counter that increments on every customer message so stale
-- pipeline executions cannot commit public replies, and bounded
-- clarification bookkeeping (open question + attempt count).

BEGIN;

CREATE TABLE IF NOT EXISTS conversation_automation_states (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversation_id text NOT NULL,
  automation_state text NOT NULL DEFAULT 'bot_active',
  generation bigint NOT NULL DEFAULT 0,
  clarification_count integer NOT NULL DEFAULT 0,
  open_clarification jsonb,
  takeover_reason text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, conversation_id),
  CONSTRAINT conversation_automation_state_chk CHECK (
    automation_state IN ('bot_active', 'human_owned')
  ),
  CONSTRAINT conversation_clarification_count_chk CHECK (
    clarification_count >= 0
  ),
  CONSTRAINT conversation_generation_chk CHECK (generation >= 0)
);

CREATE INDEX IF NOT EXISTS conversation_automation_states_tenant_idx
  ON conversation_automation_states (tenant_id);

INSERT INTO agentops_schema_migrations (version, migration_name)
VALUES (17, '0017_conversation_automation_state')
ON CONFLICT (version) DO NOTHING;

COMMENT ON TABLE conversation_automation_states IS
'P0-B conversation-level automation ownership, generation counter, and bounded clarification state.';

COMMIT;
