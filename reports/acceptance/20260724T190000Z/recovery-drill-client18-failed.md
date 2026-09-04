# Recovery Drill Report

**Drill ID:** drill-d46cbd99
**Generated:** 2026-07-24T18:53:24.017Z
**Status:** blocked
**Source database:** postgresql://agentops:***@127.0.0.1:55432/agentops
**Restore database:** agentops_drill_drill_d46cbd99
**Backup file:** ./tmp/drill-d46cbd99.dump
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
| restore_completed | blocked | restore_failed |
| migration_version | ready | migration_version_confirmed |
| record_integrity | blocked | records_mismatch |
| secret_absence | ready | no_secrets_in_report |
| rollback_compatibility | ready | rollback_compatible |
