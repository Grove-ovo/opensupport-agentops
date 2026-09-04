# Recovery Drill Report

**Drill ID:** drill-d632dc93
**Generated:** 2026-07-24T18:57:00.294Z
**Status:** ready
**Source database:** postgresql://agentops:***@127.0.0.1:55432/agentops
**Restore database:** agentops_drill_drill_d632dc93
**Backup file:** ./tmp/drill-d632dc93.dump
**Migration version:** 16
**Failure reason:** none

## PostgreSQL Tools

- Status: compatible
- Server major: 16
- pg_dump major: 16
- pg_restore major: 16

## Rollback Compatibility

- Decision: **compatible**
- Reason: same_version_no_schema_change
- Current version: 16
- Target version: 16

## Checks

| Check | Status | Reason |
|------|--------|--------|
| postgres_tool_compatibility | ready | postgres_tool_majors_match |
| backup_created | ready | backup_created |
| restore_completed | ready | restore_completed |
| migration_version | ready | migration_version_confirmed |
| record_integrity | ready | records_match |
| secret_absence | ready | no_secrets_in_report |
| rollback_compatibility | ready | rollback_compatible |
