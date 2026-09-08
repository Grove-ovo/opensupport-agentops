-- 0018: runtime_mode_decisions.reasons_chk 遗漏了代码契约中的
-- risk_handoff_required(风险评估建议转人工时由 decideRuntimeMode 产生)。
-- 缺失导致所有风险建议 handoff 的决策在落库时炸掉整个执行
-- (pipeline_failed,trace 已写但决策/交付丢失)。放宽约束与
-- RuntimeModeReasonCode 类型对齐。
BEGIN;

ALTER TABLE runtime_mode_decisions
  DROP CONSTRAINT IF EXISTS runtime_mode_decisions_reasons_chk;
ALTER TABLE runtime_mode_decisions
  ADD CONSTRAINT runtime_mode_decisions_reasons_chk CHECK (
    cardinality(reason_codes) > 0 AND
    reason_codes <@ ARRAY[
      'shadow_required',
      'assist_required',
      'auto_allowed',
      'risk_blocking',
      'risk_handoff_required',
      'risk_above_auto_threshold',
      'intent_not_auto_allowed',
      'grounding_missing',
      'proposal_unavailable',
      'ticket_budget_exceeded',
      'daily_budget_exceeded',
      'latency_exceeded'
    ]::text[] AND
    text_array_values_unique(reason_codes)
  );

INSERT INTO agentops_schema_migrations (version, migration_name)
VALUES (18, '0018_mode_decision_reason_risk_handoff.sql')
ON CONFLICT (version) DO NOTHING;

COMMIT;
