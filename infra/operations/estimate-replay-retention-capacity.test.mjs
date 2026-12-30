import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  estimateReplayRetentionCapacity,
  renderReplayRetentionCapacity,
} from './estimate-replay-retention-capacity.mjs';

const policy = {
  enabled: false,
  maximum_batches: { broker: 1, player_validation: 1 },
};

function snapshot(observedAt, brokerInserts, playerInserts, brokerPruned = 0, playerPruned = 0) {
  return {
    observed_at: observedAt,
    session_user: 'postgres',
    transaction_read_only: 'on',
    database_stats_reset: null,
    sources: [
      {
        source_name: 'broker',
        payload_exists: true,
        fingerprint_exists: true,
        progress_exists: true,
        rows_inserted_since_stats_reset: brokerInserts,
        rows_deleted_since_stats_reset: brokerPruned,
        deleted_rows: brokerPruned,
      },
      {
        source_name: 'player_validation',
        payload_exists: true,
        fingerprint_exists: true,
        progress_exists: true,
        rows_inserted_since_stats_reset: playerInserts,
        rows_deleted_since_stats_reset: playerPruned,
        deleted_rows: playerPruned,
      },
    ],
  };
}

test('compares three days of protected counters without claiming a seven-day sweep', () => {
  const earlier = snapshot('2026-12-30T21:00:00Z', 5_000_000, 5_000_000, 10_000, 10_000);
  const later = snapshot('2027-01-02T21:00:00Z', 5_006_000, 5_030_000, 12_000, 11_000);
  const result = estimateReplayRetentionCapacity({ earlier, later, policy });
  assert.equal(result.representativeWindow, true);
  assert.equal(result.scheduleEnabled, false);
  assert.deepEqual(
    result.results.map((row) => ({
      source: row.source,
      insertsPerDay: row.sampledAllSourceInsertsPerDay,
      durablePrunesPerDay: row.durablePrunesPerDay,
      requiredBatches: row.batchesPerDayForSampledInserts,
      proposedCapacity: row.proposedRowsPerDay,
      coversSample: row.proposedCapacityCoversSampledInserts,
    })),
    [
      {
        source: 'broker',
        insertsPerDay: 2_000,
        durablePrunesPerDay: 666,
        requiredBatches: 8,
        proposedCapacity: 6_000,
        coversSample: true,
      },
      {
        source: 'player_validation',
        insertsPerDay: 10_000,
        durablePrunesPerDay: 333,
        requiredBatches: 40,
        proposedCapacity: 6_000,
        coversSample: false,
      },
    ],
  );
  const report = renderReplayRetentionCapacity(result);
  assert.match(report, /Checked-in prune schedule enabled: no/u);
  assert.match(report, /sampled rates, not a future traffic limit/u);
  assert.match(report, /single-table statistics reset can invalidate/u);
  assert.match(report, /cannot authorize a schedule/u);
  assert.match(report, /full backlog sweep/u);
  assert.match(report, /below the sampled all-source insertion rate/u);
});

test('treats a short post-cutover window as an estimate, never schedule evidence', () => {
  const earlier = snapshot('2026-12-30T21:00:00Z', 5_000_000, 5_000_000);
  const later = snapshot('2026-12-30T23:00:00Z', 5_000_010, 5_000_020);
  const result = estimateReplayRetentionCapacity({ earlier, later, policy });
  assert.equal(result.representativeWindow, false);
  assert.match(renderReplayRetentionCapacity(result), /shorter than three days/u);
  assert.throws(
    () =>
      estimateReplayRetentionCapacity({
        earlier,
        later: { ...later, observed_at: '2026-12-30T21:30:00Z' },
        policy,
      }),
    /one hour through fourteen days/u,
  );
});

test('observed prune rate never rounds a rare deletion up to one per day', () => {
  const earlier = snapshot('2026-12-30T21:00:00Z', 1_000, 1_000);
  const later = snapshot('2027-01-06T21:00:00Z', 2_000, 2_000, 1, 0);
  const result = estimateReplayRetentionCapacity({ earlier, later, policy });
  assert.equal(result.results[0].pruned, 1);
  assert.equal(result.results[0].durablePrunesPerDay, 0);
  assert.match(renderReplayRetentionCapacity(result), /Pruned in sample/u);
});

test('refuses changed stats reset, reversed counters, or malformed protected snapshots', () => {
  const earlier = snapshot('2026-12-30T21:00:00Z', 5_000_000, 5_000_000);
  const later = snapshot('2027-01-01T21:00:00Z', 5_001_000, 5_002_000);
  assert.throws(
    () =>
      estimateReplayRetentionCapacity({
        earlier,
        later: { ...later, database_stats_reset: '2026-12-31T00:00:00Z' },
        policy,
      }),
    /statistics were reset/u,
  );
  const decreased = structuredClone(later);
  decreased.sources[0].rows_inserted_since_stats_reset -= 2_000;
  assert.throws(
    () => estimateReplayRetentionCapacity({ earlier, later: decreased, policy }),
    /counters moved backward/u,
  );
  assert.throws(
    () =>
      estimateReplayRetentionCapacity({
        earlier: { ...earlier, transaction_read_only: 'off' },
        later,
        policy,
      }),
    /protected read-only/u,
  );
  assert.throws(
    () =>
      estimateReplayRetentionCapacity({
        earlier,
        later: { ...later, sources: [later.sources[0], later.sources[0]] },
        policy,
      }),
    /invalid source counters/u,
  );
  const missingFingerprint = structuredClone(later);
  missingFingerprint.sources[0].fingerprint_exists = false;
  assert.throws(
    () =>
      estimateReplayRetentionCapacity({
        earlier,
        later: missingFingerprint,
        policy,
      }),
    /invalid source counters/u,
  );
  const unsafe = structuredClone(later);
  unsafe.sources[1].rows_inserted_since_stats_reset = Number.MAX_SAFE_INTEGER + 1;
  assert.throws(
    () => estimateReplayRetentionCapacity({ earlier, later: unsafe, policy }),
    /invalid source counters/u,
  );
});

test('requires a checked-in bounded schedule policy but never activates it', () => {
  const earlier = snapshot('2026-12-30T21:00:00Z', 1, 1);
  const later = snapshot('2027-01-01T21:00:00Z', 2, 2);
  assert.throws(
    () =>
      estimateReplayRetentionCapacity({
        earlier,
        later,
        policy: { enabled: true, maximum_batches: { broker: 26, player_validation: 1 } },
      }),
    /invalid checked-in schedule policy/u,
  );
  const result = estimateReplayRetentionCapacity({
    earlier,
    later,
    policy: { ...policy, maximum_batches: { broker: 25, player_validation: 25 } },
  });
  assert.equal(result.results[0].proposedRowsPerDay, 150_000);
  assert.equal(result.scheduleEnabled, false);
});

test('operator can compare two private SQL snapshots without echoing unrelated fields or writing output', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'fetanagent-replay-rate-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const earlier = snapshot('2026-12-30T21:00:00Z', 1_000, 2_000);
  earlier.payment_reference = 'FT-PRIVATE-TEST-VALUE';
  earlier.sources[0].player_id = 'PRIVATE-PLAYER-TEST-VALUE';
  const earlierPath = join(scratch, 'earlier.json');
  const laterPath = join(scratch, 'later.json');
  await writeFile(earlierPath, JSON.stringify(earlier));
  await writeFile(laterPath, JSON.stringify(snapshot('2027-01-02T21:00:00Z', 7_000, 8_000)));
  const calculator = fileURLToPath(
    new URL('./estimate-replay-retention-capacity.mjs', import.meta.url),
  );
  const estimate = spawnSync(process.execPath, [calculator, earlierPath, laterPath], {
    encoding: 'utf8',
  });
  assert.equal(estimate.status, 0, estimate.stderr);
  assert.match(estimate.stdout, /Read-only replay retention capacity estimate/u);
  assert.match(estimate.stdout, /Checked-in prune schedule enabled: no/u);
  assert.doesNotMatch(estimate.stdout, /FT-PRIVATE|PRIVATE-PLAYER|payment_reference|player_id/u);
  const malformedPath = join(scratch, 'malformed.json');
  await writeFile(malformedPath, '{"payment_reference":"FT-PRIVATE-TEST-VALUE",');
  const malformed = spawnSync(process.execPath, [calculator, malformedPath, laterPath], {
    encoding: 'utf8',
  });
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /invalid private snapshot JSON/u);
  assert.doesNotMatch(malformed.stderr, /FT-PRIVATE-TEST-VALUE/u);
  assert.deepEqual((await readdir(scratch)).sort(), [
    'earlier.json',
    'later.json',
    'malformed.json',
  ]);
});

test('daily monitor stays read-only without publishing a new rate artifact or activating prune', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/production-replay-retention-monitor.yml', import.meta.url),
    'utf8',
  );
  assert.match(workflow, /PGOPTIONS: '-c default_transaction_read_only=on/u);
  assert.doesNotMatch(workflow, /upload-artifact|capture-replay-retention-rate-snapshot/u);
  assert.doesNotMatch(workflow, /prune_routine_telebirr_replay_payload_batch/u);
  assert.doesNotMatch(workflow, /prune_telegram_player_validation_poll_payload_batch/u);
});
