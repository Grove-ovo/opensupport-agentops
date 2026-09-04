import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import {
  assessPostgresToolCompatibility,
  buildDrillReport,
  checkRollbackCompatibility,
  redactDatabaseUrl,
  renderDrillMarkdown,
  scanForSecrets,
  writeDrillReports,
  REQUIRED_MIGRATION_VERSION,
} from './recovery-drill-lib.mjs';

const baseInput = {
  drillId: 'drill-test1234',
  now: new Date('2026-06-23T12:00:00.000Z'),
  sourceDatabase: 'postgresql://agentops:***@localhost:5432/agentops',
  restoreDatabase: 'agentops_drill_test1234',
  backupFile: './tmp/drill-test1234.dump',
  backupCreated: true,
  restoreCompleted: true,
  postgresTools: assessPostgresToolCompatibility({
    serverMajor: 16,
    pgDumpMajor: 16,
    pgRestoreMajor: 16,
  }),
  migrationVersion: REQUIRED_MIGRATION_VERSION,
  recordCountsBefore: {
    tenants: 3,
    agent_traces: 12,
    audit_logs: 24,
    approval_requests: 2,
    release_candidates: 1,
    async_job_outbox: 5,
  },
  recordCountsAfter: {
    tenants: 3,
    agent_traces: 12,
    audit_logs: 24,
    approval_requests: 2,
    release_candidates: 1,
    async_job_outbox: 5,
  },
  targetRollbackVersion: REQUIRED_MIGRATION_VERSION,
  reportContent: '',
};

test('drill report is ready when all checks pass', () => {
  const report = buildDrillReport(baseInput);
  assert.equal(report.status, 'ready');
  assert.equal(report.summary.blocked, 0);
  assert.equal(report.rollback_decision.decision, 'compatible');
  assert.equal(report.migration_version, REQUIRED_MIGRATION_VERSION);
  assert.equal(report.schema_version, 2);
  assert.equal(report.postgres_tools.status, 'compatible');
});

test('PostgreSQL tool compatibility blocks missing and mismatched majors', () => {
  assert.equal(
    assessPostgresToolCompatibility({
      serverMajor: 16,
      pgDumpMajor: 18,
      pgRestoreMajor: 18,
    }).reason,
    'postgres_tool_major_mismatch',
  );
  assert.equal(
    assessPostgresToolCompatibility({
      serverMajor: 16,
      pgDumpMajor: null,
      pgRestoreMajor: 16,
    }).reason,
    'postgres_tool_version_unavailable',
  );
});

test('drill report blocks incompatible PostgreSQL client tools', () => {
  const report = buildDrillReport({
    ...baseInput,
    postgresTools: assessPostgresToolCompatibility({
      serverMajor: 16,
      pgDumpMajor: 18,
      pgRestoreMajor: 18,
    }),
  });
  assert.equal(report.status, 'blocked');
  assert.ok(
    report.checks.some(
      (check) =>
        check.id === 'postgres_tool_compatibility' &&
        check.reason_code === 'postgres_tool_major_mismatch',
    ),
  );
});

test('drill report is blocked when backup creation fails', () => {
  const report = buildDrillReport({
    ...baseInput,
    backupCreated: false,
  });
  assert.equal(report.status, 'blocked');
  assert.ok(
    report.checks.some(
      (check) => check.id === 'backup_created' && check.status === 'blocked',
    ),
  );
});

test('drill report is blocked when migration version mismatches', () => {
  const report = buildDrillReport({
    ...baseInput,
    migrationVersion: 14,
  });
  assert.equal(report.status, 'blocked');
  assert.ok(
    report.checks.some(
      (check) =>
        check.id === 'migration_version' &&
        check.reason_code === 'migration_version_mismatch',
    ),
  );
});

test('drill report is blocked when record counts mismatch', () => {
  const report = buildDrillReport({
    ...baseInput,
    recordCountsAfter: {
      ...baseInput.recordCountsBefore,
      tenants: 2,
    },
  });
  assert.equal(report.status, 'blocked');
  assert.ok(
    report.checks.some(
      (check) =>
        check.id === 'record_integrity' &&
        check.reason_code === 'records_mismatch',
    ),
  );
});

test('rollback compatibility rejects forward-only schema downgrades', () => {
  const decision = checkRollbackCompatibility(16, 14);
  assert.equal(decision.decision, 'incompatible');
  assert.equal(decision.reason, 'forward_only_schema_no_rollback_path');
});

test('rollback compatibility rejects target higher than current', () => {
  const decision = checkRollbackCompatibility(16, 17);
  assert.equal(decision.decision, 'incompatible');
  assert.equal(decision.reason, 'target_version_higher_than_current');
});

test('rollback compatibility is compatible for same version', () => {
  const decision = checkRollbackCompatibility(16, 16);
  assert.equal(decision.decision, 'compatible');
});

test('secret scanner detects credential patterns in report content', () => {
  const findings = scanForSecrets(
    'AGENTOPS_POSTGRES_PASSWORD=supersecret123\nsome other text',
  );
  assert.ok(findings.length >= 1);
  assert.ok(findings.every((finding) => !finding.sample.includes('supersecret123')));
});

test('secret scanner passes for clean content', () => {
  const findings = scanForSecrets('backup completed successfully');
  assert.equal(findings.length, 0);
});

test('database URL redaction removes credentials and query parameters', () => {
  const redacted = redactDatabaseUrl(
    'postgresql://agentops:super-secret@localhost:5432/agentops?sslmode=disable',
  );
  assert.equal(redacted, 'postgresql://agentops:***@localhost:5432/agentops');
  assert.doesNotMatch(redacted, /super-secret|sslmode/u);
});

test('markdown report contains drill id and rollback decision', () => {
  const report = buildDrillReport(baseInput);
  const markdown = renderDrillMarkdown(report);
  assert.match(markdown, /drill-test1234/);
  assert.match(markdown, /Rollback Compatibility/);
  assert.match(markdown, /compatible/);
  assert.match(markdown, /Checks/);
});

test('writeDrillReports writes JSON and Markdown files with mode 0600', () => {
  const directory = mkdtempSync(join(tmpdir(), 'agentops-drill-'));
  try {
    const report = buildDrillReport(baseInput);
    const jsonPath = join(directory, 'recovery-drill.json');
    const markdownPath = join(directory, 'recovery-drill.md');
    const result = writeDrillReports(report, { jsonPath, markdownPath });
    const json = JSON.parse(readFileSync(result.jsonPath, 'utf8'));
    assert.equal(json.status, 'ready');
    assert.equal(json.drill_id, 'drill-test1234');
    const markdown = readFileSync(result.markdownPath, 'utf8');
    assert.match(markdown, /Recovery Drill Report/);
    for (const path of [result.jsonPath, result.markdownPath]) {
      assert.equal(readFileSync(path, 'utf8').length > 0, true);
      assert.equal(statSync(path).mode & 0o077, 0);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('report writer rejects credential-bearing output', () => {
  const directory = mkdtempSync(join(tmpdir(), 'agentops-drill-secret-'));
  try {
    const report = {
      ...buildDrillReport(baseInput),
      source_database:
        'postgresql://agentops:super-secret@localhost:5432/agentops',
    };
    assert.throws(
      () =>
        writeDrillReports(report, {
          jsonPath: join(directory, 'recovery-drill.json'),
          markdownPath: join(directory, 'recovery-drill.md'),
        }),
      /recovery_report_contains_sensitive_value/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('backup script creates new dumps with mode 0600', () => {
  const directory = mkdtempSync(join(tmpdir(), 'agentops-backup-'));
  const binDirectory = join(directory, 'bin');
  const backupPath = join(directory, 'agentops.dump');
  mkdirSync(binDirectory);

  try {
    writeFileSync(
      join(binDirectory, 'docker'),
      '#!/bin/sh\nfor argument do command=$argument; done\nexec sh -ec "$command"\n',
      { mode: 0o755 },
    );
    writeFileSync(
      join(binDirectory, 'pg_dump'),
      '#!/bin/sh\n: > "$BACKUP_MODE_FILE"\n',
      { mode: 0o755 },
    );

    const result = spawnSync('sh', ['scripts/ops/backup.sh'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        BACKUP_MODE_FILE: backupPath,
        BACKUP_NAME: 'agentops.dump',
        PATH: `${binDirectory}${delimiter}${process.env.PATH ?? ''}`,
        POSTGRES_DB: 'agentops',
        POSTGRES_USER: 'agentops',
      },
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(statSync(backupPath).mode & 0o777, 0o600);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('backup script rejects unsafe backup names before invoking Docker', () => {
  const result = spawnSync('sh', ['scripts/ops/backup.sh', '--dry-run'], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {
      ...process.env,
      BACKUP_NAME: '../agentops.dump',
    },
  });

  assert.equal(result.status, 2);
  assert.match(result.stderr, /BACKUP_NAME must contain only/);
});
