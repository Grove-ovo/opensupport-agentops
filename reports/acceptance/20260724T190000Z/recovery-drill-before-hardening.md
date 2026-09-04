# Recovery Drill Report

**Drill ID:** drill-8bfa1d81
**Generated:** 2026-07-24T18:54:24.488Z
**Status:** ready
**Source database:** postgresql://agentops:***@127.0.0.1:55432/agentops
**Restore database:** agentops_drill_drill_8bfa1d81
**Backup file:** ./tmp/drill-8bfa1d81.dump
**Migration version:** 16

## Rollback Compatibility

- Decision: **compatible**
- Reason: same_version_no_schema_change
- Current version: 16
- Target version: 16

## Checks

| Check | Status | Reason |
|------|--------|--------|
| backup_created | ready | backup_created |
| restore_completed | ready | restore_completed |
| migration_version | ready | migration_version_confirmed |
| record_integrity | ready | records_match |
| secret_absence | ready | no_secrets_in_report |
| rollback_compatibility | ready | rollback_compatible |
