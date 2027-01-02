#!/usr/bin/env bash
set -euo pipefail

# Exercise the checked-in marker functions with disposable local files only.
helper="$(dirname "$0")/fetanagent-production-deploy-helper-v2.sh"
test_root="$(mktemp -d -p /tmp)"
[[ "$test_root" == /tmp/* ]] || exit 1
trap 'rm -rf -- "$test_root"' EXIT

STATE_ROOT="$test_root/state"
ONEWIN_MARKER="$STATE_ROOT/onewin.release"
previous_sha='5555555555555555555555555555555555555555'
next_sha='6666666666666666666666666666666666666666'
fixture_uid="$(id -u)"
fixture_gid="$(id -g)"
fixture_owner="${fixture_uid}:${fixture_gid}:600:1"
previous="$test_root/releases/$previous_sha"
successor="$test_root/releases/$next_sha"
install -d -m 0700 "$STATE_ROOT" "$previous" "$successor"
touch "$previous/compose.production.onewin.yaml" \
  "$previous/compose.production.onewin-customer-flow.yaml"
printf '%s\n' "$previous_sha" |
  install -o "$fixture_uid" -g "$fixture_gid" -m 0600 /dev/stdin "$ONEWIN_MARKER"

die() { printf '1win marker handoff test: %s\n' "$*" >&2; exit 1; }
require_sha() { [[ "$1" =~ ^[0-9a-f]{40}$ ]] || die 'invalid SHA'; }
require_release() {
  require_sha "$1"
  [[ -d "$test_root/releases/$1" ]] || die 'release absent'
  printf '%s\n' "$test_root/releases/$1"
}

# The production functions require root-owned markers. Substitute only the
# disposable fixture's own uid/gid while exercising those same functions on
# unprivileged CI runners; the checked-in production helper stays unchanged.
fixture_function() {
  sed -n "/^$1() {/,/^}/p" "$helper" |
    sed -e "s/'0:0:600:1'/'$fixture_owner'/g" \
      -e "s/install -o root -g root/install -o $fixture_uid -g $fixture_gid/g"
}
source <(fixture_function onewin_enabled_for_release)
source <(fixture_function bind_onewin_marker)
source <(fixture_function handoff_onewin_marker)
source <(fixture_function restore_onewin_marker_for_rollback)
declare -F onewin_enabled_for_release bind_onewin_marker \
  handoff_onewin_marker restore_onewin_marker_for_rollback >/dev/null

if (handoff_onewin_marker "$next_sha" "$previous" "$successor") 2>/dev/null; then
  die 'handoff accepted an incomplete successor overlay'
fi
[[ "$(<"$ONEWIN_MARKER")" == "$previous_sha" ]] ||
  die 'failed handoff changed the predecessor marker'
touch "$successor/compose.production.onewin.yaml" \
  "$successor/compose.production.onewin-customer-flow.yaml"

chmod 0644 "$ONEWIN_MARKER"
if (handoff_onewin_marker "$next_sha" "$previous" "$successor") 2>/dev/null; then
  die 'handoff accepted an unsafe predecessor marker'
fi
chmod 0600 "$ONEWIN_MARKER"

handoff_onewin_marker "$next_sha" "$previous" "$successor"
receipt="$STATE_ROOT/pending-$next_sha.onewin-marker"
[[ "$(<"$ONEWIN_MARKER")" == "$next_sha" &&
  "$(<"$receipt")" == "$previous_sha" &&
  "$(stat --format='%u:%g:%a:%h' "$receipt")" == "$fixture_owner" ]] ||
  die 'the successor marker or rollback receipt is wrong'
restore_onewin_marker_for_rollback "$next_sha" "$previous"
[[ "$(<"$ONEWIN_MARKER")" == "$previous_sha" && ! -e "$receipt" ]] ||
  die 'rollback did not restore the predecessor marker'

printf '%s\n' "$previous_sha" |
  install -o "$fixture_uid" -g "$fixture_gid" -m 0600 /dev/stdin "$receipt"
restore_onewin_marker_for_rollback "$next_sha" "$previous"
[[ ! -e "$receipt" ]] || die 'pre-swap rollback receipt was not cleared'

printf '%s\n' "$previous_sha" |
  install -o "$fixture_uid" -g "$fixture_gid" -m 0600 /dev/stdin "$receipt"
printf '%s\n' '7777777777777777777777777777777777777777' |
  install -o "$fixture_uid" -g "$fixture_gid" -m 0600 /dev/stdin "$ONEWIN_MARKER"
if (restore_onewin_marker_for_rollback "$next_sha" "$previous") 2>/dev/null; then
  die 'rollback overwrote an unrelated active marker'
fi
[[ -f "$receipt" ]] || die 'rejected rollback lost its receipt'
printf '1win marker handoff and rollback verified\n'
