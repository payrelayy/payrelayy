import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseDatabaseDiskUtilization } from './check-replay-payload-disk.mjs';

const gib = 2 ** 30;
const now = Date.parse('2026-12-30T04:20:00.000Z');
const payload = (overrides = {}) =>
  JSON.stringify({
    timestamp: '2026-12-30T04:19:00.000Z',
    metrics: {
      fs_size_bytes: 18 * gib,
      fs_avail_bytes: 7 * gib,
      fs_used_bytes: 10 * gib,
    },
    ...overrides,
  });

test('accepts fresh UTC utilization and returns same-response filesystem bytes', () => {
  assert.deepEqual(parseDatabaseDiskUtilization(payload(), now), {
    availableBytes: 7 * gib,
    sizeBytes: 18 * gib,
  });
  assert.deepEqual(
    parseDatabaseDiskUtilization(payload({ timestamp: '2026-12-30T04:19:00+00:00' }), now),
    { availableBytes: 7 * gib, sizeBytes: 18 * gib },
  );
});

test('rejects stale, future, missing, and non-UTC measurements', () => {
  for (const timestamp of [
    '2026-12-30T04:14:59Z',
    '2026-12-30T04:21:01Z',
    '2026-12-30T04:19:00+03:00',
    '2026-13-30T04:19:00Z',
    'invalid',
    null,
  ]) {
    assert.throws(() => parseDatabaseDiskUtilization(payload({ timestamp }), now));
  }
});

test('rejects absent, non-integral, unsafe, and inconsistent filesystem counters', () => {
  const base = JSON.parse(payload());
  for (const metrics of [
    {},
    { ...base.metrics, fs_size_bytes: 0 },
    { ...base.metrics, fs_size_bytes: 1.5 * gib },
    { ...base.metrics, fs_avail_bytes: 7 * gib + 0.5 },
    { ...base.metrics, fs_avail_bytes: 19 * gib },
    { ...base.metrics, fs_used_bytes: 12 * gib },
    { ...base.metrics, fs_used_bytes: -1 },
    { ...base.metrics, fs_avail_bytes: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.throws(() => parseDatabaseDiskUtilization(payload({ metrics }), now));
  }
});

test('rejects malformed and oversized responses without printing payload contents', () => {
  assert.throws(() => parseDatabaseDiskUtilization('{', now));
  assert.throws(() => parseDatabaseDiskUtilization('x'.repeat(16_385), now));
});

test('general Supabase token cannot satisfy the dedicated disk-read token gate', () => {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('./check-replay-payload-disk.mjs', import.meta.url))],
    {
      encoding: 'utf8',
      env: {
        PRODUCTION_PROJECT_REF: 'a'.repeat(20),
        REPLAY_MIN_FREE_BYTES: String(5 * gib),
        SUPABASE_ACCESS_TOKEN: 'old-general-token',
      },
    },
  );
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Protected disk preflight configuration is incomplete/u);
});
