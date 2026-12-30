import { appendFile, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const REPOSITORY = 'payrelayy/payrelayy';
const WORKFLOW = 'production-replay-payload-prune.yml';
const SOURCE_NAMES = ['broker', 'player_validation'];
const GIB = 2 ** 30;
const MAX_AGE_MS = 5 * 60_000;
const RECENT_RUN_MS = 24 * 60 * 60_000;

function requireCondition(condition, message) {
  if (!condition) throw new Error(`Replay retention monitor: ${message}.`);
}

function nonnegative(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function timestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function prettyBytes(value) {
  return `${(value / GIB).toFixed(2)} GiB`;
}

export function parseDiskCounters(line) {
  requireCondition(
    typeof line === 'string' && /^\d+\|\d+\s*$/u.test(line),
    'invalid disk counters',
  );
  const [availableBytes, sizeBytes] = line.trim().split('|').map(Number);
  requireCondition(
    nonnegative(availableBytes) &&
      nonnegative(sizeBytes) &&
      sizeBytes >= 8 * GIB &&
      availableBytes <= sizeBytes,
    'invalid disk counters',
  );
  return { availableBytes, sizeBytes };
}

export function assessTelemetry({ snapshot, disk, policy, nowMs = Date.now() }) {
  requireCondition(
    policy &&
      typeof policy === 'object' &&
      Object.keys(policy).sort().join(',') ===
        'expected_active,maximum_database_bytes,minimum_free_bytes,warning_database_bytes,warning_free_bytes' &&
      typeof policy.expected_active === 'boolean' &&
      nonnegative(policy.maximum_database_bytes) &&
      policy.maximum_database_bytes >= 8 * GIB &&
      nonnegative(policy.minimum_free_bytes) &&
      policy.minimum_free_bytes >= 5 * GIB &&
      nonnegative(policy.warning_free_bytes) &&
      policy.warning_free_bytes > policy.minimum_free_bytes &&
      nonnegative(policy.warning_database_bytes) &&
      policy.warning_database_bytes >= 8 * GIB &&
      policy.warning_database_bytes < policy.maximum_database_bytes,
    'invalid checked-in policy',
  );
  requireCondition(
    snapshot &&
      typeof snapshot === 'object' &&
      snapshot.session_user === 'postgres' &&
      snapshot.transaction_read_only === 'on' &&
      timestamp(snapshot.observed_at) &&
      Date.parse(snapshot.observed_at) <= nowMs + 60_000 &&
      nowMs - Date.parse(snapshot.observed_at) <= MAX_AGE_MS &&
      nonnegative(snapshot.database_bytes) &&
      (snapshot.database_stats_reset === null || timestamp(snapshot.database_stats_reset)) &&
      typeof snapshot.wal_bytes_since_reset === 'string' &&
      /^\d+$/u.test(snapshot.wal_bytes_since_reset) &&
      timestamp(snapshot.wal_stats_reset) &&
      nonnegative(snapshot.waiting_locks) &&
      Array.isArray(snapshot.sources) &&
      snapshot.sources.length === 2,
    'invalid or stale SQL snapshot',
  );
  const bySource = new Map();
  for (const source of snapshot.sources) {
    requireCondition(
      source &&
        SOURCE_NAMES.includes(source.source_name) &&
        !bySource.has(source.source_name) &&
        source.payload_exists === true &&
        source.fingerprint_exists === true &&
        source.progress_exists === true &&
        [
          'live_rows_estimate',
          'dead_rows_estimate',
          'rows_inserted_since_stats_reset',
          'rows_deleted_since_stats_reset',
          'autovacuum_count',
          'payload_total_bytes',
          'payload_heap_bytes',
          'fingerprint_total_bytes',
          'active_vacuums',
          'scanned_rows',
          'mirrored_rows',
          'deleted_rows',
          'completed_sweeps',
        ].every((key) => nonnegative(source[key])) &&
        (source.last_autovacuum === null || timestamp(source.last_autovacuum)) &&
        (source.sweep_cutoff === null || timestamp(source.sweep_cutoff)) &&
        timestamp(source.progress_updated_at),
      'invalid source metrics',
    );
    bySource.set(source.source_name, source);
  }
  requireCondition(
    nonnegative(disk?.availableBytes) &&
      nonnegative(disk?.sizeBytes) &&
      disk.sizeBytes >= 8 * GIB &&
      disk.availableBytes <= disk.sizeBytes,
    'invalid filesystem metrics',
  );
  const alerts = [];
  if (disk.availableBytes < policy.minimum_free_bytes)
    alerts.push(
      `Free filesystem reserve is below the ${prettyBytes(policy.minimum_free_bytes)} prune preflight threshold.`,
    );
  else if (disk.availableBytes < policy.warning_free_bytes)
    alerts.push(
      `Free filesystem space is below the early ${prettyBytes(policy.warning_free_bytes)} capacity warning.`,
    );
  if (snapshot.database_bytes >= policy.maximum_database_bytes)
    alerts.push(
      `Manual replay pruning is blocked by its ${prettyBytes(policy.maximum_database_bytes)} database-size checkpoint.`,
    );
  else if (snapshot.database_bytes >= policy.warning_database_bytes)
    alerts.push(
      `Database size has reached the early ${prettyBytes(policy.warning_database_bytes)} capacity warning.`,
    );
  if (snapshot.waiting_locks > 0) alerts.push('Database sessions are waiting on locks.');
  if (policy.expected_active) {
    for (const name of SOURCE_NAMES) {
      const source = bySource.get(name);
      if (nowMs - Date.parse(source.progress_updated_at) > 2 * 60 * 60_000) {
        alerts.push(`${name} retention progress is older than two hours.`);
      }
    }
  }
  return { alerts, bySource };
}

export function assessPruneRuns(runs, nowMs = Date.now()) {
  requireCondition(Array.isArray(runs) && runs.length <= 300, 'invalid prune run list');
  const recent = [];
  const seen = new Set();
  for (const run of runs) {
    requireCondition(
      run &&
        nonnegative(run.id) &&
        run.id > 0 &&
        !seen.has(run.id) &&
        run.repository?.full_name === REPOSITORY &&
        run.head_branch === 'main' &&
        run.path === `.github/workflows/${WORKFLOW}` &&
        run.event === 'workflow_dispatch' &&
        timestamp(run.created_at) &&
        timestamp(run.updated_at) &&
        typeof run.status === 'string' &&
        (run.conclusion === null || typeof run.conclusion === 'string'),
      'invalid prune run metadata',
    );
    seen.add(run.id);
    const age = nowMs - Date.parse(run.created_at);
    requireCondition(age >= -60_000, 'future prune run metadata');
    if (age <= RECENT_RUN_MS) recent.push(run);
  }
  recent.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) || b.id - a.id);
  const completed = recent.filter((run) => run.status === 'completed');
  const failedCount = completed.filter((run) =>
    ['failure', 'timed_out', 'startup_failure'].includes(run.conclusion),
  ).length;
  const latest = completed[0];
  return {
    recentCount: recent.length,
    failedCount,
    latestConclusion: latest?.conclusion ?? 'none',
    alert: Boolean(latest && latest.conclusion !== 'success' && latest.conclusion !== 'cancelled'),
  };
}

export function renderReport({ snapshot, disk, policy, runStatus, nowMs = Date.now() }) {
  const { alerts, bySource } = assessTelemetry({ snapshot, disk, policy, nowMs });
  if (runStatus.alert) alerts.push('The latest completed prune run did not succeed.');
  const lines = [
    '## Replay retention read-only snapshot',
    '',
    `Observed: ${snapshot.observed_at}`,
    `Filesystem free / size: ${prettyBytes(disk.availableBytes)} / ${prettyBytes(disk.sizeBytes)}`,
    `Filesystem early warning / prune reserve: ${prettyBytes(policy.warning_free_bytes)} / ${prettyBytes(policy.minimum_free_bytes)}`,
    `Database size / manual prune checkpoint: ${prettyBytes(snapshot.database_bytes)} / ${prettyBytes(policy.maximum_database_bytes)}`,
    `Database early warning: ${prettyBytes(policy.warning_database_bytes)}`,
    `Database statistics reset: ${snapshot.database_stats_reset ?? 'not reported'}`,
    `Waiting locks: ${snapshot.waiting_locks}`,
    `WAL bytes since ${snapshot.wal_stats_reset}: ${snapshot.wal_bytes_since_reset}`,
    `Prune runs in 24h: ${runStatus.recentCount}; failed: ${runStatus.failedCount}; latest completed: ${runStatus.latestConclusion}`,
    '',
    '| Source | Live rows planner estimate | Dead rows planner estimate | Payload total | Fingerprint total | Scanned | Mirrored | Deleted | Sweeps | Progress updated | Active vacuum |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |',
  ];
  for (const name of SOURCE_NAMES) {
    const s = bySource.get(name);
    lines.push(
      `| ${name} | ${s.live_rows_estimate} | ${s.dead_rows_estimate} | ${prettyBytes(s.payload_total_bytes)} | ${prettyBytes(s.fingerprint_total_bytes)} | ${s.scanned_rows} | ${s.mirrored_rows} | ${s.deleted_rows} | ${s.completed_sweeps} | ${s.progress_updated_at} | ${s.active_vacuums} |`,
    );
    lines.push(
      `${name}: heap ${prettyBytes(s.payload_heap_bytes)}, inserted/deleted in current statistics window ${s.rows_inserted_since_stats_reset}/${s.rows_deleted_since_stats_reset}, autovacuums ${s.autovacuum_count}, last autovacuum ${s.last_autovacuum ?? 'none'}, current sweep cutoff ${s.sweep_cutoff ?? 'none'}.`,
    );
  }
  lines.push(
    '',
    'Live/dead row counts are PostgreSQL planner estimates, not bounds on the exact seven-day eligible backlog. Growth rates require a separate, reviewed measurement and counter-continuity check.',
    '',
  );
  lines.push(alerts.length ? `Alerts: ${alerts.join(' ')}` : 'Alerts: none.', '');
  return { summary: lines.join('\n'), alerts };
}

async function fetchRecentRuns(token, fetchImpl = fetch) {
  requireCondition(typeof token === 'string' && token.length > 0, 'missing GitHub token');
  const all = [];
  for (let page = 1; page <= 3; page += 1) {
    const url = `https://api.github.com/repos/${REPOSITORY}/actions/workflows/${WORKFLOW}/runs?branch=main&per_page=100&page=${page}`;
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2026-03-10',
        },
      });
    } catch {
      throw new Error('Replay retention monitor: GitHub run read failed.');
    }
    requireCondition(response?.status === 200, 'GitHub run read failed');
    let data;
    try {
      const body = await response.text();
      requireCondition(body.length <= 2_000_000, 'GitHub response too large');
      data = JSON.parse(body);
    } catch {
      throw new Error('Replay retention monitor: invalid GitHub run response.');
    }
    requireCondition(
      nonnegative(data?.total_count) &&
        Array.isArray(data.workflow_runs) &&
        data.workflow_runs.length <= 100,
      'invalid GitHub run response',
    );
    all.push(...data.workflow_runs);
    if (
      data.workflow_runs.length < 100 ||
      Date.now() - Date.parse(data.workflow_runs.at(-1)?.created_at) > RECENT_RUN_MS
    )
      break;
    requireCondition(page < 3, 'GitHub run history exceeds the bounded read');
  }
  return all;
}

async function main() {
  requireCondition(process.env.GITHUB_REPOSITORY === REPOSITORY, 'wrong repository');
  const [rawSql, rawDisk, rawPolicy, runs] = await Promise.all([
    readFile(process.env.REPLAY_SQL_SNAPSHOT_PATH, 'utf8'),
    readFile(process.env.REPLAY_DISK_COUNTERS_PATH, 'utf8'),
    readFile(new URL('./replay-retention-monitor-policy.json', import.meta.url), 'utf8'),
    fetchRecentRuns(process.env.GH_TOKEN),
  ]);
  requireCondition(rawSql.length <= 32_768, 'SQL snapshot too large');
  const snapshot = JSON.parse(rawSql.trim());
  const disk = parseDiskCounters(rawDisk);
  const policy = JSON.parse(rawPolicy);
  const runStatus = assessPruneRuns(runs);
  const { summary, alerts } = renderReport({ snapshot, disk, policy, runStatus });
  await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  if (alerts.length > 0) {
    console.error(
      'Replay retention monitor reported a capacity, lock, progress, or prune-run alert.',
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error('Replay retention monitor could not produce a trusted report.');
    process.exitCode = 1;
  });
}
