import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const fixture = fileURLToPath(
  new URL('./operations/test-production-onewin-capacity.sh', import.meta.url),
);

test(
  '1win host capacity check accepts headroom and rejects overload with GNU awk',
  { skip: process.platform !== 'linux' },
  () => {
    const result = spawnSync('/bin/bash', [fixture], {
      encoding: 'utf8',
      timeout: 10_000,
      maxBuffer: 16 * 1024,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /1win capacity preflight verified with GNU awk/u);
  },
);
