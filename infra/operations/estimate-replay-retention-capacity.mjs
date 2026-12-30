import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCES = ['broker', 'player_validation'];
const DAY_MS = 86_400_000;
const MIN_SAMPLE_MS = 3_600_000;
const MAX_SAMPLE_MS = 14 * DAY_MS;
const ROWS_PER_BATCH = 250;
const PROPOSED_HOURLY_RUNS_PER_SOURCE = 24;

function requireCondition(condition, reason) {
  if (!condition) throw new Error(`Replay retention capacity estimate: ${reason}.`);
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function parsePrivateJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error('invalid private snapshot JSON');
  }
}

function parseSnapshot(snapshot) {
  requireCondition(snapshot && typeof snapshot === 'object', 'invalid snapshot');
  requireCondition(
    snapshot.session_user === 'postgres' && snapshot.transaction_read_only === 'on',
    'snapshot was not captured in a protected read-only session',
  );
  const observedAt = Date.parse(snapshot.observed_at);
  requireCondition(
    typeof snapshot.observed_at === 'string' && Number.isFinite(observedAt),
    'invalid observation time',
  );
  const reset = snapshot.database_stats_reset;
  requireCondition(
    reset === null || (typeof reset === 'string' && Number.isFinite(Date.parse(reset))),
    'invalid database statistics reset time',
  );
  requireCondition(
    Array.isArray(snapshot.sources) && snapshot.sources.length === SOURCES.length,
    'invalid source list',
  );
  const byName = new Map();
  for (const source of snapshot.sources) {
    requireCondition(
      source &&
        SOURCES.includes(source.source_name) &&
        !byName.has(source.source_name) &&
        source.payload_exists === true &&
        source.fingerprint_exists === true &&
        source.progress_exists === true &&
        count(source.rows_inserted_since_stats_reset) &&
        count(source.rows_deleted_since_stats_reset) &&
        count(source.deleted_rows),
      'invalid source counters',
    );
    byName.set(source.source_name, source);
  }
  return { observedAt, reset, byName };
}

function parsePolicy(policy) {
  requireCondition(
    policy &&
      typeof policy === 'object' &&
      !Array.isArray(policy) &&
      Object.keys(policy).sort().join(',') === 'enabled,maximum_batches' &&
      typeof policy.enabled === 'boolean' &&
      policy.maximum_batches &&
      typeof policy.maximum_batches === 'object' &&
      !Array.isArray(policy.maximum_batches) &&
      Object.keys(policy.maximum_batches).sort().join(',') === SOURCES.slice().sort().join(',') &&
      SOURCES.every(
        (name) =>
          Number.isSafeInteger(policy.maximum_batches[name]) &&
          policy.maximum_batches[name] >= 1 &&
          policy.maximum_batches[name] <= 25,
      ),
    'invalid checked-in schedule policy',
  );
}

function dailyCeiling(delta, elapsedMs) {
  const value = Math.ceil((delta * DAY_MS) / elapsedMs);
  requireCondition(count(value), 'rate exceeds safe integer range');
  return value;
}

export function estimateReplayRetentionCapacity({ earlier, later, policy }) {
  const before = parseSnapshot(earlier);
  const after = parseSnapshot(later);
  parsePolicy(policy);
  const elapsedMs = after.observedAt - before.observedAt;
  requireCondition(
    elapsedMs >= MIN_SAMPLE_MS && elapsedMs <= MAX_SAMPLE_MS,
    'sample must span one hour through fourteen days',
  );
  requireCondition(before.reset === after.reset, 'database statistics were reset');
  const results = SOURCES.map((name) => {
    const first = before.byName.get(name);
    const last = after.byName.get(name);
    const inserted = last.rows_inserted_since_stats_reset - first.rows_inserted_since_stats_reset;
    const tableDeleted = last.rows_deleted_since_stats_reset - first.rows_deleted_since_stats_reset;
    const pruned = last.deleted_rows - first.deleted_rows;
    requireCondition(
      inserted >= 0 && tableDeleted >= 0 && pruned >= 0,
      `${name} counters moved backward`,
    );
    const sampledAllSourceInsertsPerDay = dailyCeiling(inserted, elapsedMs);
    const durablePrunesPerDay = Math.floor((pruned * DAY_MS) / elapsedMs);
    requireCondition(count(durablePrunesPerDay), 'rate exceeds safe integer range');
    const proposedBatchesPerDay = PROPOSED_HOURLY_RUNS_PER_SOURCE * policy.maximum_batches[name];
    return {
      source: name,
      inserted,
      tableDeleted,
      pruned,
      sampledAllSourceInsertsPerDay,
      durablePrunesPerDay,
      batchesPerDayForSampledInserts: Math.ceil(sampledAllSourceInsertsPerDay / ROWS_PER_BATCH),
      proposedBatchesPerDay,
      proposedRowsPerDay: proposedBatchesPerDay * ROWS_PER_BATCH,
      proposedCapacityCoversSampledInserts:
        proposedBatchesPerDay * ROWS_PER_BATCH >= sampledAllSourceInsertsPerDay,
    };
  });
  return {
    earlierAt: earlier.observed_at,
    laterAt: later.observed_at,
    elapsedHours: elapsedMs / 3_600_000,
    representativeWindow: elapsedMs >= 3 * DAY_MS,
    statisticsResetReported: before.reset !== null,
    scheduleEnabled: policy.enabled,
    results,
  };
}

export function renderReplayRetentionCapacity(estimate) {
  const lines = [
    '## Read-only replay retention capacity estimate',
    '',
    `Sample: ${estimate.earlierAt} to ${estimate.laterAt} (${estimate.elapsedHours.toFixed(1)} hours).`,
    `Checked-in prune schedule enabled: ${estimate.scheduleEnabled ? 'yes' : 'no'}.`,
    'The hourly schedule figures below are hypothetical capacity, not permission to delete.',
    '',
    '| Source | Sampled all-source inserts/day (rounded up) | Pruned in sample | Durable prunes/day (floor) | Batches/day for sampled inserts | Proposed batches/day | Proposed rows/day |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const row of estimate.results) {
    lines.push(
      `| ${row.source} | ${row.sampledAllSourceInsertsPerDay} | ${row.pruned} | ${row.durablePrunesPerDay} | ${row.batchesPerDayForSampledInserts} | ${row.proposedBatchesPerDay} | ${row.proposedRowsPerDay} |`,
    );
  }
  lines.push(
    '',
    'These are sampled rates, not a future traffic limit. Insert counters include rows that are never prune-eligible; the batch count is a comparison against all sampled inserts, not an exact seven-day backlog measurement.',
    'The estimate assumes per-table statistics counters stayed continuous. A single-table statistics reset can invalidate the difference without changing the database reset timestamp, even if the later counter is higher. Corroborate with independent snapshots and live progress; this comparison alone cannot authorize a schedule.',
    'A full backlog sweep, live deposit latency, WAL, locks, replica lag, autovacuum, filesystem free space, and physical page reuse must be checked separately.',
  );
  if (!estimate.representativeWindow) {
    lines.push('This sample is shorter than three days; do not size a recurring schedule from it.');
  }
  if (!estimate.statisticsResetReported) {
    lines.push(
      'The database did not report a statistics-reset timestamp; matching null values and monotonic counters were required.',
    );
  }
  if (estimate.results.some((row) => !row.proposedCapacityCoversSampledInserts)) {
    lines.push(
      'The proposed hourly capacity is below the sampled all-source insertion rate for at least one source.',
    );
  }
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    requireCondition(
      process.argv.length === 4,
      'usage: node estimate-replay-retention-capacity.mjs EARLIER.json LATER.json',
    );
    const [earlier, later, policy] = await Promise.all([
      readFile(process.argv[2], 'utf8').then(parsePrivateJson),
      readFile(process.argv[3], 'utf8').then(parsePrivateJson),
      readFile(new URL('./replay-payload-schedule-policy.json', import.meta.url), 'utf8').then(
        JSON.parse,
      ),
    ]);
    process.stdout.write(
      renderReplayRetentionCapacity(estimateReplayRetentionCapacity({ earlier, later, policy })),
    );
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
