import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(
  new URL('./operations/fetanagent-stage-payload-retirement-v1.sh', import.meta.url),
);
const source = readFileSync(script, 'utf8');

test('the one-use action names only the seven inventoried dormant assets', () => {
  assert.match(source, /readonly RELEASE_SHA='62d2499bbe901862b9f4262d955f57c03baf392f'/u);
  assert.match(
    source,
    /readonly PAIRING_ROOT='\/srv\/fetanagent\/companion-device-pairing\/releases'/u,
  );
  assert.match(
    source,
    /readonly SHADOW_ROOT='\/srv\/fetanagent\/telebirr-shadow-verifier\/releases'/u,
  );
  assert.match(source, /readonly PILOT_ROOT='\/var\/lib\/fetanagent\/telebirr-device-pilot'/u);
  assert.match(
    source,
    /readonly PAIRING_TREE_SHA='e9d67e75a43626b3114b35221956903d7b386dd018f348bf0d94a8249e40b8f2'/u,
  );
  assert.match(
    source,
    /readonly SHADOW_TREE_SHA='838b1a30689eddf8f364513cf680f83451cf4de605c5e55430542293002abb8d'/u,
  );
  assert.match(
    source,
    /readonly PILOT_TREE_SHA='18974568d09e88ec78bd3c135851cd8b4806ed70c89f3b15880242038ce78a38'/u,
  );
  assert.match(
    source,
    /readonly PAIRING_EGRESS_ID='ab952957a32c507ed531b19d81d285321aa0108b4098db7363c33a18eedcf407'/u,
  );
  assert.match(
    source,
    /readonly SHADOW_EGRESS_ID='f9dd83c99a254692148e26aa3a6caee92bc25b12967b3976c1672190d603aae2'/u,
  );
  assert.match(
    source,
    /readonly ASSIGNMENT_SOCKET='fetanagent-telebirr-device-pilot_telebirr_assignment_socket'/u,
  );
  assert.match(
    source,
    /readonly DEVICE_STATE_SOCKET='fetanagent-telebirr-device-pilot_telebirr_device_state_socket'/u,
  );
  assert.equal(
    (source.match(/\brm -r -- "\$(?:PAIRING_ROOT|SHADOW_ROOT|PILOT_ROOT)"/gu) ?? []).length,
    3,
  );
  assert.equal(
    (source.match(/\bdocker network rm "\$(?:PAIRING_EGRESS|SHADOW_EGRESS)"/gu) ?? []).length,
    2,
  );
  assert.equal(
    (source.match(/\bdocker volume rm "\$(?:ASSIGNMENT_SOCKET|DEVICE_STATE_SOCKET)"/gu) ?? [])
      .length,
    2,
  );
  assert.doesNotMatch(
    source,
    /docker (?:container|image) rm|docker compose down|rm -rf|DELETE FROM|DROP TABLE/u,
  );
});

test('production lineage and active ingress are guarded, never removed', () => {
  assert.match(source, /require_file "\$H19_GUARD"/u);
  assert.match(source, /require_file "\$PAIRING_AUDIT"/u);
  assert.match(source, /require_file "\$SHADOW_AUDIT"/u);
  assert.match(source, /require_file "\$LEGACY_HELPERS_RECEIPT"/u);
  assert.match(source, /fetanagent-companion-device-ingress/u);
  assert.match(source, /fetanagent-telebirr-device-ingress/u);
  assert.match(source, /"\$PRODUCTION_HELPER" status "\$RELEASE_SHA"/u);
  assert.match(source, /"\$count" -eq 11 && "\$bots" -eq 1/u);
  assert.match(source, /flock --nonblock 9/u);
  assert.match(source, /find "\$root" -xdev ! -type d ! -type f/u);
  assert.match(source, /find "\$root" -xdev -type f -links \+1/u);
  assert.match(source, /findmnt -rn -o TARGET/u);
  assert.match(source, /stage_mount_overlaps "\$source" "\$PAIRING_ROOT"/u);
  assert.match(source, /stage_mount_overlaps "\$source" "\$SHADOW_ROOT"/u);
  assert.match(source, /stage_mount_overlaps "\$source" "\$PILOT_ROOT"/u);
  assert.match(source, /"\$CONFIRMATION"/u);
  assert.doesNotMatch(source, /network rm "\$[A-Za-z_]*INGRESS"/u);
});

test(
  'container mount overlap guard includes ancestors and descendants',
  {
    skip: process.platform !== 'linux',
  },
  () => {
    const helper = source.match(/stage_mount_overlaps\(\) \{[\s\S]*?\n\}/u)?.[0];
    assert.ok(helper, 'stage mount overlap guard is missing');
    const root = '/srv/fetanagent/companion-device-pairing/releases';
    const matches = ['/', '/srv', '/srv/fetanagent', root, `${root}/secrets`];
    const misses = ['/srv/fetanagent/production', `${root}-other`, '/var/lib/fetanagent'];
    for (const mount of matches) {
      const result = spawnSync(
        '/bin/bash',
        ['-c', `${helper}\nstage_mount_overlaps "$1" "$2"`, '_', mount, root],
        {
          encoding: 'utf8',
          timeout: 10_000,
        },
      );
      assert.equal(result.status, 0, `${mount}: ${result.stderr}`);
    }
    for (const mount of misses) {
      const result = spawnSync(
        '/bin/bash',
        ['-c', `${helper}\nstage_mount_overlaps "$1" "$2"`, '_', mount, root],
        {
          encoding: 'utf8',
          timeout: 10_000,
        },
      );
      assert.equal(result.status, 1, `${mount}: ${result.stderr}`);
    }
  },
);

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
