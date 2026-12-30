import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const retirement = fileURLToPath(
  new URL('./operations/fetanagent-hosted-stage-authority-retirement-v1.sh', import.meta.url),
);
const fixture = fileURLToPath(
  new URL('./operations/test-hosted-stage-authority-retirement.sh', import.meta.url),
);
const helper = fileURLToPath(
  new URL('./operations/fetanagent-production-deploy-helper-v2.sh', import.meta.url),
);
const compose = fileURLToPath(new URL('./compose.production.yaml', import.meta.url));

test('only four exact stage authority files can be removed', () => {
  const source = readFileSync(retirement, 'utf8');
  assert.match(source, /require_stage_assets_retired/u);
  assert.match(source, /\$HELPER" status "\$EXPECTED_RELEASE_SHA"/u);
  assert.match(source, /require_no_active_stage_authority/u);
  assert.match(source, /for path in "\$STAGE_SUDOERS" "\$STAGE_FINALIZER_SUDOERS"/u);
  assert.match(source, /for path in "\$STAGE_HELPER" "\$STAGE_FINALIZER"/u);
  assert.doesNotMatch(source, /docker network rm|rm -rf -- "\$STAGE_/u);
  assert.doesNotMatch(source, /rm -- "\$PRODUCTION_NETWORK"|rm -- "\$PRODUCTION_HELPER_LOCK"/u);
  assert.doesNotMatch(
    readFileSync(helper, 'utf8'),
    /fetanagent-staging-(deploy-helper|continuous-availability)/u,
  );
  assert.doesNotMatch(
    readFileSync(compose, 'utf8'),
    /fetanagent-staging-(deploy-helper|continuous-availability)/u,
  );
});

test(
  'installed stage helper and grant hashes fail closed on changes',
  { skip: process.platform !== 'linux' || process.getuid?.() !== 0 },
  () => {
    const result = spawnSync('/bin/bash', [fixture], {
      encoding: 'utf8',
      timeout: 10_000,
      maxBuffer: 16 * 1024,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /exact four-file staging authority inventory/u);
  },
);
