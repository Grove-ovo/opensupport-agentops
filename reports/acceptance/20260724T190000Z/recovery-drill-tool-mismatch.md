# Recovery Drill Report

**Drill ID:** drill-de42337c
**Generated:** 2026-07-24T18:56:43.933Z
**Status:** blocked
**Source database:** postgresql://agentops:***@127.0.0.1:55432/agentops
**Restore database:** agentops_drill_drill_de42337c
**Backup file:** ./tmp/drill-de42337c.dump
**Migration version:** 0
**Failure reason:** postgres_tool_major_mismatch

## PostgreSQL Tools

- Status: blocked
- Server major: 16
- pg_dump major: 18
- pg_restore major: 18

## Rollback Compatibility

- Decision: **incompatible**
- Reason: target_version_higher_than_current
- Current version: 0
- Target version: 16

## Checks

| Check | Status | Reason |
|------|--------|--------|
| postgres_tool_compatibility | blocked | postgres_tool_major_mismatch |
| backup_created | blocked | backup_failed |
| restore_completed | blocked | restore_failed |
| migration_version | blocked | migration_version_mismatch |
| record_integrity | warning | no_representative_records |
| secret_absence | ready | no_secrets_in_report |
| rollback_compatibility | blocked | rollback_incompatible |
