import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseDatabaseFilesystemMetrics } from './check-replay-fingerprint-disk.mjs';

const project = 'a'.repeat(20);
const size = 18 * 2 ** 30;
const labels = (extra = '') =>
  `supabase_project_ref="${project}",service_type="db",device="/dev/test",fstype="ext4",mountpoint="/"${extra}`;
const metric = (name, value, labelSet = labels()) => `${name}{${labelSet}} ${value}\n`;

test('selects exactly one writable production database filesystem', () => {
  const body =
    metric('node_filesystem_avail_bytes', 7 * 2 ** 30) +
    metric('node_filesystem_size_bytes', size) +
    metric('node_filesystem_readonly', 0) +
    metric(
      'node_filesystem_avail_bytes',
      100 * 2 ** 30,
      'supabase_project_ref="other",service_type="db",mountpoint="/",device="/dev/test",fstype="ext4"',
    );
  assert.deepEqual(parseDatabaseFilesystemMetrics(body, project, size), {
    availableBytes: 7 * 2 ** 30,
    sizeBytes: size,
  });
});

test('fails closed for missing, ambiguous, read-only, or wrong-sized disks', () => {
  const available = metric('node_filesystem_avail_bytes', 7 * 2 ** 30);
  const provisioned = metric('node_filesystem_size_bytes', size);
  assert.throws(() => parseDatabaseFilesystemMetrics(available, project, size));
  assert.throws(() => parseDatabaseFilesystemMetrics(available + provisioned, project, size));
  assert.throws(() =>
    parseDatabaseFilesystemMetrics(
      available +
        provisioned +
        available.replace('device="/dev/test"', 'device="/dev/other"') +
        provisioned.replace('device="/dev/test"', 'device="/dev/other"'),
      project,
      size,
    ),
  );
  assert.throws(() =>
    parseDatabaseFilesystemMetrics(
      available + provisioned + metric('node_filesystem_readonly', 1),
      project,
      size,
    ),
  );
  assert.throws(() =>
    parseDatabaseFilesystemMetrics(available + provisioned, project, 32 * 2 ** 30),
  );
  assert.throws(() =>
    parseDatabaseFilesystemMetrics(available + provisioned, 'b'.repeat(20), size),
  );
});

test('rejects malformed or conflicting metric values', () => {
  const available = metric('node_filesystem_avail_bytes', 7 * 2 ** 30);
  const provisioned = metric('node_filesystem_size_bytes', size);
  assert.throws(() =>
    parseDatabaseFilesystemMetrics(available + available + provisioned, project, size),
  );
  assert.throws(() =>
    parseDatabaseFilesystemMetrics(
      available.replace('device="/dev/test"', 'device="/dev/test",device="/dev/other"') +
        provisioned,
      project,
      size,
    ),
  );
  assert.throws(() =>
    parseDatabaseFilesystemMetrics(
      available.replace(String(7 * 2 ** 30), 'NaN') + provisioned,
      project,
      size,
    ),
  );
});
