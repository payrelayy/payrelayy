import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(
  new URL('./operations/test-production-hosted-staging-retirement.sh', import.meta.url),
);
const receiptScript = fileURLToPath(
  new URL('./operations/test-production-hosted-staging-rotation-receipts.sh', import.meta.url),
);
const rotation = fileURLToPath(
  new URL(
    './operations/fetanagent-production-v2-hosted-stage-retirement-helper-rotation-v1.sh',
    import.meta.url,
  ),
);

test('helper rotation checks for hosted staging and exactly one production bot', () => {
  const source = readFileSync(rotation, 'utf8');
  assert.match(source, /docker container ls --all/u);
  assert.match(source, /label=com\.docker\.compose\.project=fetanagent-staging-beta/u);
  assert.match(source, /\[\[ -z "\$stage_ids" \]\]/u);
  assert.match(source, /\[\[ "\$bot_project" == 'fetanagent-production' \]\]/u);
  assert.match(source, /\[\[ "\$bot_count" -eq 1 \]\]/u);
  assert.match(source, /require_sudoers "\$SUDOERS" "\$PREDECESSOR_SHA256"/u);
  assert.match(source, /require_sudoers "\$SUDOERS" "\$SUCCESSOR_SHA256"/u);
  assert.match(source, /require_historical_transition_receipts/u);
  assert.match(source, /a new or missing production transition receipt requires review/u);
});

test(
  'known historical release receipts do not mask a new production transition',
  { skip: process.platform !== 'linux' },
  () => {
    const result = spawnSync('/bin/bash', [receiptScript], {
      encoding: 'utf8',
      timeout: 10_000,
      maxBuffer: 16 * 1024,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /new and changed transitions rejected/u);
  },
);

test(
  'helper rotation refuses to inspect outside the exact protected host',
  {
    skip: process.platform !== 'linux',
  },
  () => {
    const syntax = spawnSync('/bin/bash', ['-n', rotation], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(syntax.status, 0, syntax.stderr);
    const result = spawnSync('/bin/bash', [rotation, 'inspect'], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /root identity is required|required command is absent|this is not the reviewed production Droplet/u,
    );
  },
);

test(
  'production rollback restores its predecessor and leaves an initial failed release stopped',
  { skip: process.platform !== 'linux' },
  () => {
    const result = spawnSync('/bin/bash', [script], {
      encoding: 'utf8',
      timeout: 10_000,
      maxBuffer: 16 * 1024,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /production rollback without hosted staging verified/u);
  },
);
