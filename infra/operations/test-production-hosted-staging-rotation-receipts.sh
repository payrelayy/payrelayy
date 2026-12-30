#!/usr/bin/env bash
set -euo pipefail

# Exercise the checked-in read-only receipt preflight against disposable files.
# This test never reads or writes the production host.
rotation="$(dirname "$0")/fetanagent-production-v2-hosted-stage-retirement-helper-rotation-v1.sh"
test_root="$(mktemp -d -p /tmp)"
[[ "$test_root" == /tmp/* ]] || exit 1
trap 'rm -rf -- "$test_root"' EXIT

source <(sed -n '/^require_file() {/,/^}/p' "$rotation")
source <(sed -n '/^require_historical_transition_receipts() {/,/^}/p' "$rotation")
declare -F require_file >/dev/null
declare -F require_historical_transition_receipts >/dev/null

die() { printf 'receipt guard: %s\n' "$*" >&2; exit 1; }
PRODUCTION_STATE="$test_root"
EXPECTED_CURRENT_SHA='62d2499bbe901862b9f4262d955f57c03baf392f'
EXPECTED_RELEASE="/srv/fetanagent/production/releases/$EXPECTED_CURRENT_SHA"

# GitHub's Linux runner is non-root. Substitute only the root ownership facts
# for disposable fixture paths; the production rotation retains its real stat.
stat() {
  if [[ "$1" == '--format=%u:%g:%a' && "$2" == "$test_root" ]]; then
    printf '0:0:700\n'
  elif [[ "$1" == '--format=%u:%g:%a:%h' && "$2" == "$test_root"/pending-* ]]; then
    printf '0:0:600:1\n'
  else
    command stat "$@"
  fi
}

mapfile -t records < <(sed -n '/^  local -a receipts=(/,/^  )/p' "$rotation" |
  sed -n "s/^    '\(.*\)'$/\1/p")
[[ "${#records[@]}" -eq 8 ]] || die 'the historical fixture count changed'
for record in "${records[@]}"; do
  IFS='|' read -r name digest content <<<"$record"
  printf '%s\n' "$content" >"$test_root/$name"
  chmod 0600 "$test_root/$name"
  [[ "$(sha256sum "$test_root/$name" | cut -d ' ' -f 1)" == "$digest" ]] ||
    die "fixture digest mismatch: $name"
done
require_historical_transition_receipts

touch "$test_root/pending-new-transition.previous"
if (require_historical_transition_receipts) >/dev/null 2>&1; then
  die 'a new transition receipt was accepted'
fi
rm -- "$test_root/pending-new-transition.previous"

first_name="${records[0]%%|*}"
printf 'altered\n' >"$test_root/$first_name"
if (require_historical_transition_receipts) >/dev/null 2>&1; then
  die 'a changed historical receipt was accepted'
fi
IFS='|' read -r _ _ first_content <<<"${records[0]}"
printf '%s\n' "$first_content" >"$test_root/$first_name"

EXPECTED_CURRENT_SHA="${first_name#pending-}"
EXPECTED_CURRENT_SHA="${EXPECTED_CURRENT_SHA%.previous}"
EXPECTED_RELEASE="/srv/fetanagent/production/releases/$EXPECTED_CURRENT_SHA"
if (require_historical_transition_receipts) >/dev/null 2>&1; then
  die 'a receipt for the current release was accepted'
fi

printf 'historical production receipts preserved; new and changed transitions rejected\n'
