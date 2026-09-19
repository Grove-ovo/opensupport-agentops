# OpenSupport project guidance

- Product scope and behavior are defined in `OpenSupport_AgentOps_Total_PRD.md`.
  Update the relevant section when an agreed requirement changes; avoid parallel PRDs.
- Work directly on the requested change. No task registration, phase ceremony,
  JSONL context files, journal entries or mandatory subagent workflow is required.
- Read relevant code and technical documentation as needed. Historical material in
  `docs/archive/` is reference only and does not impose rules on current development.
- Preserve unrelated and uncommitted work. Keep changes scoped and reviewable.
- Run checks appropriate to the change; distinguish requirements, implemented
  behavior and verified results. Do not claim live integrations passed from mocks.
- Keep credentials out of source and logs. Preserve object-level access controls,
  approval boundaries, idempotency and external-result verification.
- Use small coherent Git changes; use `codex/` for new assistant-created branches
  unless the user specifies another name. Do not commit or push unrelated work.
