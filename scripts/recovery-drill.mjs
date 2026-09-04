#!/usr/bin/env node
/**
 * Phase 7E recovery drill CLI. Seeds representative data, creates a real
 * pg_dump custom-format backup, restores into a disposable database, verifies
 * migration version + record integrity, checks rollback compatibility, and
 * writes a timestamped JSON + Markdown report.
 *
 * Requires a running PostgreSQL with pg_dump/pg_restore available on PATH.
 * Usage: DATABASE_URL=... node scripts/recovery-drill.mjs
 */
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import {
  assessPostgresToolCompatibility,
  buildDrillReport,
  redactDatabaseUrl,
  writeDrillReports,
  REQUIRED_MIGRATION_VERSION,
} from './recovery-drill-lib.mjs';

const { Client } = pg;

const sourceDatabaseUrl =
  process.env.DATABASE_URL ??
  'postgresql://agentops:agentops@localhost:5432/agentops';
const reportJson = process.env.RECOVERY_DRILL_JSON ?? 'tmp/recovery-drill.json';
const reportMarkdown =
  process.env.RECOVERY_DRILL_MARKDOWN ?? 'tmp/recovery-drill.md';
const pgDumpBin = process.env.PG_DUMP_BIN ?? 'pg_dump';
const pgRestoreBin = process.env.PG_RESTORE_BIN ?? 'pg_restore';

const drillId = `drill-${randomUUID().slice(0, 8)}`;
const restoreDbName = `agentops_drill_${drillId.replace(/-/g, '_')}`;

const sourceClient = new Client({ connectionString: sourceDatabaseUrl });
const drillUrl = sourceDatabaseUrl.replace(/\/[^/]*$/, `/${restoreDbName}`);
const drillClient = new Client({ connectionString: drillUrl });
const backupFile = resolve(process.cwd(), `tmp/${drillId}.dump`);

let backupCreated = false;
let restoreCompleted = false;
let migrationVersion = 0;
let recordCountsBefore = {};
let recordCountsAfter = {};
let postgresTools = assessPostgresToolCompatibility({});
let failureReason = null;
let exitCode = 0;

try {
  await sourceClient.connect();
  postgresTools = await inspectPostgresTools(sourceClient);
  if (postgresTools.status !== 'compatible') {
    throw new Error(postgresTools.reason);
  }
  const counts = await captureRecordCounts(sourceClient);
  recordCountsBefore = counts;
  migrationVersion = await getMigrationVersion(sourceClient);

  backupCreated = createBackup(sourceDatabaseUrl, backupFile, pgDumpBin);
  if (!backupCreated) throw new Error('backup_failed');

  await sourceClient.query(
    `DROP DATABASE IF EXISTS ${restoreDbName}`,
  );
  await sourceClient.query(`CREATE DATABASE ${restoreDbName}`);
  restoreCompleted = restoreBackup(backupFile, drillUrl, pgRestoreBin);
  if (!restoreCompleted) throw new Error('restore_failed');

  await drillClient.connect();
  recordCountsAfter = await captureRecordCounts(drillClient);
  const restoredVersion = await getMigrationVersion(drillClient);
  if (restoredVersion !== migrationVersion) {
    throw new Error(
      `migration_version_mismatch: source=${migrationVersion} restore=${restoredVersion}`,
    );
  }
} catch (error) {
  failureReason = stableRecoveryFailure(error);
  process.stderr.write(`${failureReason}\n`);
  exitCode = 1;
} finally {
  await sourceClient.end().catch(() => {});
  await drillClient.end().catch(() => {});
  await cleanupRestoreDb(sourceDatabaseUrl, restoreDbName).catch(() => {});
  rmSync(backupFile, { force: true });
}

const report = buildDrillReport({
  drillId,
  now: new Date(),
  sourceDatabase: redactDatabaseUrl(sourceDatabaseUrl),
  restoreDatabase: restoreDbName,
  backupFile: backupFile.replace(process.cwd(), '.'),
  backupCreated,
  restoreCompleted,
  postgresTools,
  failureReason,
  migrationVersion,
  recordCountsBefore,
  recordCountsAfter,
  targetRollbackVersion: REQUIRED_MIGRATION_VERSION,
  reportContent: '',
});

writeDrillReports(report, {
  jsonPath: reportJson,
  markdownPath: reportMarkdown,
});
process.stdout.write(`${JSON.stringify({
  status: report.status,
  drill_id: report.drill_id,
  migration_version: report.migration_version,
  rollback_decision: report.rollback_decision.decision,
})}\n`);
process.exit(exitCode);

async function captureRecordCounts(client) {
  const tables = [
    'tenants',
    'agent_traces',
    'audit_logs',
    'approval_requests',
    'release_candidates',
    'async_job_outbox',
  ];
  const counts = {};
  for (const table of tables) {
    const result = await client.query(
      `SELECT count(*)::integer AS count FROM ${table}`,
    );
    counts[table] = result.rows[0]?.count ?? 0;
  }
  return counts;
}

async function getMigrationVersion(client) {
  const result = await client.query(
    `SELECT COALESCE(max(version), 0)::integer AS version
     FROM agentops_schema_migrations`,
  );
  return result.rows[0]?.version ?? 0;
}

function createBackup(databaseUrl, outputFile, command) {
  const result = spawnSync(
    command,
    ['-Fc', '-d', databaseUrl, '-f', outputFile],
    { encoding: 'utf8' },
  );
  return result.status === 0;
}

function restoreBackup(backupFile, databaseUrl, command) {
  const result = spawnSync(
    command,
    ['--clean', '--if-exists', '--no-owner', '-d', databaseUrl, backupFile],
    { encoding: 'utf8' },
  );
  return result.status === 0;
}

async function inspectPostgresTools(client) {
  const result = await client.query('SHOW server_version_num');
  const serverVersion = Number(result.rows[0]?.server_version_num);
  return assessPostgresToolCompatibility({
    serverMajor: Number.isFinite(serverVersion)
      ? Math.trunc(serverVersion / 10_000)
      : null,
    pgDumpMajor: postgresToolMajor(pgDumpBin),
    pgRestoreMajor: postgresToolMajor(pgRestoreBin),
  });
}

function postgresToolMajor(command) {
  const result = spawnSync(command, ['--version'], { encoding: 'utf8' });
  if (result.status !== 0) return null;
  const match = result.stdout.match(/PostgreSQL\)\s+(\d+)/u);
  return match ? Number(match[1]) : null;
}

function stableRecoveryFailure(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  const known = new Set([
    'postgres_tool_version_unavailable',
    'postgres_tool_major_mismatch',
    'backup_failed',
    'restore_failed',
  ]);
  const reason = message.split(':', 1)[0];
  if (known.has(reason)) return reason;
  if (message.startsWith('migration_version_mismatch:')) {
    return 'migration_version_mismatch';
  }
  return 'recovery_drill_failed';
}

async function cleanupRestoreDb(databaseUrl, dbName) {
  const client = new Client({
    connectionString: databaseUrl,
    database: 'postgres',
  });
  await client.connect();
  await client.query(
    `SELECT pg_terminate_backend(pid)
     FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
    [dbName],
  );
  await client.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await client.end();
}
