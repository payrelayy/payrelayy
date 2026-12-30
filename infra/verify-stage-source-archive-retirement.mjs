import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(
  new URL('./operations/fetanagent-stage-source-archive-retirement-v1.sh', import.meta.url),
);
const source = readFileSync(script, 'utf8');

test('the one-use action seals historical Git objects before deleting two exact archives', () => {
  assert.match(source, /readonly RELEASE_SHA='c2c33b09b4a7711026f0057c675ea9341c109421'/u);
  assert.match(source, /readonly LEGACY_RELEASES='\/srv\/fetanagent\/releases'/u);
  assert.match(source, /readonly OWNER_PATCH_PARENT='\/srv\/fetanagent\/owner-patches'/u);
  assert.match(
    source,
    /readonly OWNER_PATCH='\/srv\/fetanagent\/owner-patches\/826aaba79ed3e303452c4a7e04e0f6f90f699898'/u,
  );
  assert.match(
    source,
    /readonly LEGACY_RELEASES_TREE_SHA='1c1909491d32e5f812b3682762635c910bb565e16311bad10f281949e30054a6'/u,
  );
  assert.match(
    source,
    /readonly OWNER_PATCH_TREE_SHA='466bf953b69806731fa5ddf27b40435c2caded8b0be5baa2483603e32d536a58'/u,
  );
  assert.match(
    source,
    /readonly GIT_TREE_SHA='d50e49972ca6b2503123df90d0a8f81f823201c2ecbf6a8468e53c4fbaff18ec'/u,
  );
  assert.match(
    source,
    /readonly GIT_REFS_SHA='08de6fc46a01b7dde19b6a2f2b1005200df12f74f0b28c8ab31409abcb0cbe30'/u,
  );
  assert.match(
    source,
    /readonly GIT_UNREACHABLE_SHA='373b87626020b6e9f06ba1fec9bb3ba11d4fa94cc9c6fd4b2d6772e1570390a2'/u,
  );
  assert.match(
    source,
    /readonly BUNDLE_SHA='a050ad52c874a84550ee35b4a9c47e52b3cb4f5d9faaf2b6864c65348b3ec819'/u,
  );
  assert.match(source, /readonly BUNDLE_BYTES='3321555'/u);
  assert.match(source, /GIT_NO_LAZY_FETCH=1/u);
  assert.match(source, /require_file "\$CANDIDATE_BUNDLE" '0:0:400:1' "\$BUNDLE_SHA"/u);
  assert.match(source, /mv -- "\$CANDIDATE_BUNDLE" "\$BUNDLE"/u);
  assert.match(source, /bundle verify "\$BUNDLE"/u);
  assert.match(source, /tar -cf "\$GIT_TAR\.tmp" -C "\$OWNER_PATCH" \.git/u);
  assert.match(source, /tar -df "\$GIT_TAR\.tmp" -C "\$OWNER_PATCH"/u);
  const archivePosition = source.indexOf(
    'require_archive\n  require_sources\n  rm -r -- "$LEGACY_RELEASES"',
  );
  assert.ok(archivePosition > 0, 'sealed archive must be verified before deletion');
  assert.equal((source.match(/\brm -r -- "\$(?:LEGACY_RELEASES|OWNER_PATCH)"/gu) ?? []).length, 2);
  assert.match(source, /rmdir -- "\$OWNER_PATCH_PARENT"/u);
  assert.doesNotMatch(
    source,
    /rm -rf|docker (?:network|volume|container) rm|DELETE FROM|DROP TABLE/u,
  );
});

test('production runtime, mount boundaries, and audit receipts remain guarded', () => {
  assert.match(source, /require_file "\$PAYLOAD_RECEIPT"/u);
  assert.match(source, /require_file "\$H19_GUARD"/u);
  assert.match(source, /fetanagent-companion-device-ingress/u);
  assert.match(source, /fetanagent-telebirr-device-ingress/u);
  assert.match(source, /"\$PRODUCTION_HELPER" status "\$RELEASE_SHA"/u);
  assert.match(source, /"\$count" -eq 11 && "\$bots" -eq 1/u);
  assert.match(source, /flock --nonblock 9/u);
  assert.match(source, /stage_mount_overlaps "\$source" "\$root"/u);
  assert.match(source, /\/lib\/systemd\/system \/usr\/lib\/systemd\/system/u);
  assert.match(source, /find "\$root" -xdev ! -type d ! -type f/u);
  assert.match(source, /find "\$root" -xdev -type f -links \+1/u);
  assert.match(source, /findmnt -rn -o TARGET/u);
  assert.match(source, /"\$CONFIRMATION"/u);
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
