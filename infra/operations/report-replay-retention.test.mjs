import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  assessPruneRuns,
  assessTelemetry,
  parseDiskCounters,
  renderReport,
} from './report-replay-retention.mjs';

const NOW = Date.parse('2026-12-30T12:00:00Z');
const GIB = 2 ** 30;
const policy = {
  expected_active: false,
  minimum_free_bytes: 6 * GIB,
  warning_free_bytes: 8 * GIB,
  maximum_database_bytes: 14 * GIB,
  warning_database_bytes: 12 * GIB,
};

function source(sourceName) {
  return {
    source_name: sourceName,
    payload_exists: true,
    fingerprint_exists: true,
    progress_exists: true,
    live_rows_estimate: 5_000_000,
    dead_rows_estimate: 10_000,
    rows_inserted_since_stats_reset: 5_200_000,
    rows_deleted_since_stats_reset: 200_000,
    last_autovacuum: null,
    autovacuum_count: 0,
    payload_total_bytes: 6 * GIB,
    payload_heap_bytes: 4 * GIB,
    fingerprint_total_bytes: 100_000_000,
    active_vacuums: 0,
    sweep_cutoff: null,
    progress_updated_at: '2026-12-30T10:00:00Z',
    scanned_rows: 300,
    mirrored_rows: 299,
    deleted_rows: 299,
    completed_sweeps: 0,
  };
}

function snapshot() {
  return {
    observed_at: '2026-12-30T11:59:00Z',
    session_user: 'postgres',
    transaction_read_only: 'on',
    database_bytes: 10 * GIB,
    database_stats_reset: '2026-12-29T00:00:00Z',
    wal_bytes_since_reset: '123456789012345',
    wal_stats_reset: '2026-12-29T00:00:00Z',
    waiting_locks: 0,
    sources: [source('broker'), source('player_validation')],
  };
}

const disk = { availableBytes: 8 * GIB, sizeBytes: 24 * GIB };

function run(id, conclusion, updated = '2026-12-30T11:55:00Z') {
  return {
    id,
    repository: { full_name: 'payrelayy/payrelayy' },
    head_branch: 'main',
    path: '.github/workflows/production-replay-payload-prune.yml',
    event: 'workflow_dispatch',
    created_at: '2026-12-30T11:50:00Z',
    updated_at: updated,
    status: 'completed',
    conclusion,
  };
}

test('parses only consistent read-only disk helper output', () => {
  assert.deepEqual(parseDiskCounters(`${8 * GIB}|${24 * GIB}\n`), disk);
  assert.throws(() => parseDiskCounters('secret\n'), /invalid disk counters/u);
  assert.throws(() => parseDiskCounters(`${25 * GIB}|${24 * GIB}`), /invalid disk counters/u);
});

test('reports a healthy snapshot without claiming exact backlog or growth', () => {
  const runStatus = assessPruneRuns([run(10, 'success')], NOW);
  const result = renderReport({ snapshot: snapshot(), disk, policy, runStatus, nowMs: NOW });
  assert.deepEqual(result.alerts, []);
  assert.match(result.summary, /Live rows planner estimate/u);
  assert.match(result.summary, /not bounds on the exact seven-day eligible backlog/u);
  assert.match(result.summary, /Growth rates require a separate, reviewed measurement/u);
  assert.match(result.summary, /Prune runs in 24h: 1; failed: 0; latest completed: success/u);
});

test('accepts a fresh PostgreSQL statistics collector with no reported database reset time', () => {
  const data = snapshot();
  data.database_stats_reset = null;
  const result = renderReport({
    snapshot: data,
    disk,
    policy,
    runStatus: assessPruneRuns([], NOW),
    nowMs: NOW,
  });
  assert.deepEqual(result.alerts, []);
  assert.match(result.summary, /Database statistics reset: not reported/u);
});

test('flags both capacity guards and waiting locks while scheduler is dormant', () => {
  const data = snapshot();
  data.database_bytes = 14 * GIB;
  data.waiting_locks = 2;
  data.sources[0].progress_updated_at = '2026-12-01T00:00:00Z';
  const result = assessTelemetry({
    snapshot: data,
    disk: { ...disk, availableBytes: 5 * GIB },
    policy,
    nowMs: NOW,
  });
  assert.equal(result.alerts.length, 3);
  assert.ok(result.alerts.some((message) => message.includes('Manual replay pruning')));
  assert.ok(result.alerts.every((message) => !message.includes('progress is older')));
});

test('warns before either hard capacity stop without duplicating alerts', () => {
  const data = snapshot();
  data.database_bytes = 12 * GIB;
  const result = assessTelemetry({
    snapshot: data,
    disk: { ...disk, availableBytes: 7 * GIB },
    policy,
    nowMs: NOW,
  });
  assert.equal(result.alerts.length, 2);
  assert.ok(result.alerts.some((message) => message.includes('early 8.00 GiB')));
  assert.ok(result.alerts.some((message) => message.includes('early 12.00 GiB')));
  assert.ok(result.alerts.every((message) => !message.includes('progress is older')));
});

test('rejects reversed or missing early-warning thresholds', () => {
  assert.throws(() =>
    assessTelemetry({
      snapshot: snapshot(),
      disk,
      policy: {
        ...policy,
        warning_free_bytes: 5 * GIB,
      },
      nowMs: NOW,
    }),
  );
  assert.throws(() =>
    assessTelemetry({
      snapshot: snapshot(),
      disk,
      policy: {
        ...policy,
        warning_database_bytes: 15 * GIB,
      },
      nowMs: NOW,
    }),
  );
  const { warning_free_bytes: _warningFreeBytes, ...missingWarning } = policy;
  assert.throws(() =>
    assessTelemetry({ snapshot: snapshot(), disk, policy: missingWarning, nowMs: NOW }),
  );
});

test('active policy detects stalled progress, but requires a separately reviewed policy change', () => {
  const data = snapshot();
  data.sources[0].progress_updated_at = '2026-12-30T09:00:00Z';
  const result = assessTelemetry({
    snapshot: data,
    disk,
    policy: { ...policy, expected_active: true },
    nowMs: NOW,
  });
  assert.deepEqual(result.alerts, ['broker retention progress is older than two hours.']);
});

test('rejects stale, wrong-role, missing-source, or writable SQL evidence', () => {
  const stale = snapshot();
  stale.observed_at = '2026-12-30T11:50:00Z';
  assert.throws(() => assessTelemetry({ snapshot: stale, disk, policy, nowMs: NOW }));
  const wrongRole = snapshot();
  wrongRole.session_user = 'service_role';
  assert.throws(() => assessTelemetry({ snapshot: wrongRole, disk, policy, nowMs: NOW }));
  const missing = snapshot();
  missing.sources[1].fingerprint_exists = false;
  assert.throws(() => assessTelemetry({ snapshot: missing, disk, policy, nowMs: NOW }));
  const writable = snapshot();
  writable.transaction_read_only = 'off';
  assert.throws(() => assessTelemetry({ snapshot: writable, disk, policy, nowMs: NOW }));
});

test('latest prune failure alerts, while a later success clears the alert', () => {
  const failed = run(10, 'failure', '2026-12-30T11:40:00Z');
  const recovered = run(11, 'success', '2026-12-30T11:55:00Z');
  assert.equal(assessPruneRuns([failed], NOW).alert, true);
  assert.deepEqual(assessPruneRuns([failed, recovered], NOW), {
    recentCount: 2,
    failedCount: 1,
    latestConclusion: 'success',
    alert: false,
  });
  assert.throws(() =>
    assessPruneRuns([{ ...failed, repository: { full_name: 'other/repo' } }], NOW),
  );
});

test('scheduled workflow keeps exact manual target checks, protected reads, and no writes', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/production-replay-retention-monitor.yml', import.meta.url),
    'utf8',
  );
  const sql = readFileSync(
    new URL('../sql/production-replay-retention-telemetry.sql', import.meta.url),
    'utf8',
  );
  const checkedInPolicy = JSON.parse(
    readFileSync(new URL('./replay-retention-monitor-policy.json', import.meta.url), 'utf8'),
  );
  assert.deepEqual(checkedInPolicy, policy);
  const pruneWorkflow = readFileSync(
    new URL('../../.github/workflows/production-replay-payload-prune.yml', import.meta.url),
    'utf8',
  );
  assert.match(
    pruneWorkflow,
    new RegExp(`MAX_DATABASE_BYTES: '${checkedInPolicy.maximum_database_bytes}'`, 'u'),
  );
  assert.match(workflow, /workflow_dispatch:/u);
  assert.match(workflow, /^  schedule:/mu);
  assert.match(workflow, /^    - cron: '17 6 \* \* \*'/mu);
  assert.match(workflow, /\[\[ "\$GITHUB_REF" == 'refs\/heads\/main' \]\]/u);
  assert.match(
    workflow,
    /workflow_dispatch\)[\s\S]*?\[\[ "\$CONFIRMED_COMMIT" == "\$GITHUB_SHA" \]\][\s\S]*?\[\[ "\$CONFIRMED_PROJECT" == "\$PRODUCTION_PROJECT_REF" \]\]/u,
  );
  assert.match(
    workflow,
    /schedule\)[\s\S]*?\[\[ -z "\$CONFIRMED_COMMIT" && -z "\$CONFIRMED_PROJECT" \]\]/u,
  );
  assert.match(workflow, /case "\$GITHUB_EVENT_NAME" in/u);
  assert.match(workflow, /environment: production/u);
  assert.match(workflow, /PGOPTIONS: '-c default_transaction_read_only=on/u);
  assert.match(workflow, /Check out reviewed main without persisted credentials/u);
  assert.match(workflow, /Require passing exact-main production CI/u);
  assert.match(sql, /begin read only;/u);
  assert.doesNotMatch(
    sql,
    /\b(?:delete|update|insert|truncate|vacuum)\s+(?:from|into|table|app\.)/iu,
  );
});
