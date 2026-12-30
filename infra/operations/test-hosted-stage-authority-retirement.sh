#!/usr/bin/env bash
set -euo pipefail

# Test the reviewed hashes and absent/changed-file behavior in a disposable
# root-owned fixture. No host authority path or Docker daemon is touched.
source_root="$(cd "$(dirname "$0")/.." && pwd)"
retirement="$source_root/operations/fetanagent-hosted-stage-authority-retirement-v1.sh"
test_root="$(mktemp -d -p /tmp)"
[[ "$test_root" == /tmp/* ]] || exit 1
trap 'rm -rf -- "$test_root"' EXIT

source <(sed -n '/^require_file() {/,/^}/p' "$retirement")
source <(sed -n '/^check_authority_file() {/,/^}/p' "$retirement")
die() { printf 'authority fixture guard: %s\n' "$*" >&2; exit 1; }

install -o root -g root -m 0755 \
  "$source_root/operations/fetanagent-staging-deploy-helper.sh" \
  "$test_root/stage-helper"
install -o root -g root -m 0755 \
  "$source_root/operations/fetanagent-staging-continuous-availability.sh" \
  "$test_root/finalizer"
install -o root -g root -m 0440 \
  "$source_root/operations/fetanagent-staging-continuous-availability.sudoers" \
  "$test_root/finalizer-sudoers"
printf 'fetanagent-admin ALL=(root) NOPASSWD: /usr/local/sbin/fetanagent-staging-deploy-helper *\n' |
  install -o root -g root -m 0440 /dev/stdin "$test_root/stage-sudoers"

[[ "$(check_authority_file "$test_root/stage-helper" '0:0:755:1' \
  '8c7230cea5101f182f05b11b094049822ddbe43884d7bda80a9a46b883eee4b4')" == 'present' ]]
[[ "$(check_authority_file "$test_root/finalizer" '0:0:755:1' \
  '1ab7df7d5e530db75ba5f378169de0fda178c1a264df3a48fbb5acf76220f34f')" == 'present' ]]
[[ "$(check_authority_file "$test_root/stage-sudoers" '0:0:440:1' \
  '19812382d8c43076726cf301c715b601a0da375bb130b17960bcffad154f7422')" == 'present' ]]
[[ "$(check_authority_file "$test_root/finalizer-sudoers" '0:0:440:1' \
  '0978f4785d4661db46d8fe9bb8e29d81fa5ff2954aceb36aa6cc7d2ec4a71807')" == 'present' ]]

chmod 0600 "$test_root/stage-sudoers"
if (check_authority_file "$test_root/stage-sudoers" '0:0:440:1' \
  '19812382d8c43076726cf301c715b601a0da375bb130b17960bcffad154f7422') \
  >/dev/null 2>&1; then
  die 'a changed grant passed'
fi
chmod 0440 "$test_root/stage-sudoers"
rm -- "$test_root/finalizer"
[[ "$(check_authority_file "$test_root/finalizer" '0:0:755:1' \
  '1ab7df7d5e530db75ba5f378169de0fda178c1a264df3a48fbb5acf76220f34f')" == 'absent' ]]

printf 'exact four-file staging authority inventory verified\n'
