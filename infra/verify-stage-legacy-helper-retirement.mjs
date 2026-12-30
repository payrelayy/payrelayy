import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(
  new URL('./operations/fetanagent-stage-legacy-helper-retirement-v1.sh', import.meta.url),
);
const source = readFileSync(script, 'utf8');

test('the one-use action removes only six reviewed host authority files', () => {
  assert.match(
    source,
    /readonly PAIRING_HELPER_SHA='a53191bfdbfd02ae06c991e27264f4a69e31c7956fbfcb44bb1e1df3f1e7a430'/u,
  );
  assert.match(
    source,
    /readonly SHADOW_HELPER_SHA='12dde1484d5b182ef9cdfed72ba90e90738f8832d114948cb6ac048b33ef5c52'/u,
  );
  assert.match(
    source,
    /readonly PILOT_HELPER_SHA='c8e6bc84ca348771a386a6c5550cdeff7a212eea9bc29a72d24189a65414635d'/u,
  );
  assert.match(source, /for path in "\$PAIRING_SUDOERS" "\$SHADOW_SUDOERS" "\$PILOT_SUDOERS"/u);
  assert.match(source, /for path in "\$PAIRING_HELPER" "\$SHADOW_HELPER" "\$PILOT_HELPER"/u);
  assert.equal((source.match(/\brm -- "\$path"/gu) ?? []).length, 2);
  assert.doesNotMatch(
    source,
    /rm -rf|docker (?:network|volume|container) rm|systemctl (?:stop|disable)|DELETE FROM|DROP TABLE/u,
  );
  assert.match(source, /require_file "\$ASSETS_RECEIPT"/u);
  assert.match(source, /require_file "\$AUTHORITY_RECEIPT"/u);
  assert.match(source, /fetanagent-companion-device-ingress/u);
  assert.match(source, /fetanagent-telebirr-device-ingress/u);
  assert.match(source, /\$PRODUCTION_HELPER" status "\$RELEASE_SHA"/u);
  assert.match(source, /\$count" -eq 11 && "\$bots" -eq 1/u);
});

test('inspect refuses to run on another host', { skip: process.platform !== 'linux' }, () => {
  const syntax = spawnSync('/bin/bash', ['-n', script], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(syntax.status, 0, syntax.stderr);
  const result = spawnSync('/bin/bash', [script, 'inspect'], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.notEqual(result.status, 0);
  assert.match(
    result.stderr,
    /direct root is required|required command is absent|not the reviewed production Droplet/u,
  );
});
