import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const retirement = fileURLToPath(
  new URL('./operations/fetanagent-hosted-stage-assets-retirement-v1.sh', import.meta.url),
);
const fixture = fileURLToPath(
  new URL('./operations/test-hosted-stage-assets-retirement.sh', import.meta.url),
);

test('cleanup is bound to exact staging resources and protects production ingress', () => {
  const source = readFileSync(retirement, 'utf8');
  assert.match(source, /readonly STAGE_SECRETS='\/srv\/fetanagent\/secrets\/staging'/u);
  assert.match(
    source,
    /readonly STAGE_VOLUME_CONTROL='fetanagent-staging-beta_kemerbet_session_control'/u,
  );
  assert.match(
    source,
    /readonly STAGE_VOLUME_SESSIONS='fetanagent-staging-beta_kemerbet_sessions'/u,
  );
  assert.match(source, /readonly PRODUCTION_NETWORK='fetanagent-telebirr-device-ingress'/u);
  assert.match(source, /require_production\n  state="\$\(require_assets\)"/u);
  assert.match(source, /require_no_stage_containers_or_mounts/u);
  assert.match(source, /docker volume rm -- "\$STAGE_VOLUME_CONTROL"/u);
  assert.match(source, /docker volume rm -- "\$STAGE_VOLUME_SESSIONS"/u);
  assert.doesNotMatch(source, /docker network rm|rm -rf -- "\$STAGE_SECRETS"/u);
});

test(
  'exact 24-file secret inventory accepts only reviewed files',
  { skip: process.platform !== 'linux' || process.getuid?.() !== 0 },
  () => {
    const result = spawnSync('/bin/bash', [fixture], {
      encoding: 'utf8',
      timeout: 10_000,
      maxBuffer: 16 * 1024,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /exact staging secret inventory/u);
  },
);
