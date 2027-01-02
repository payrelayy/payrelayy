#!/usr/bin/env bash
set -euo pipefail

# Exercise the checked-in capacity function with deterministic host counters.
# Keep GNU awk real: its reserved `load` identifier caused the live failure.
helper="$(dirname "$0")/fetanagent-production-deploy-helper-v2.sh"
command gawk --version | grep -q '^GNU Awk ' || {
  printf '1win capacity test requires GNU awk\n' >&2
  exit 1
}

source <(sed -n '/^onewin_capacity_preflight() {/,/^}/p' "$helper")
declare -F onewin_capacity_preflight >/dev/null

ROOT=/tmp
test_mem=6952008
test_disk=63717904384
test_cpus=4
test_load=0.36

awk() {
  if [[ $# -eq 2 && "$1" == '/^MemAvailable:/ {print $2}' && "$2" == /proc/meminfo ]]; then
    printf '%s\n' "$test_mem"
  else
    command gawk "$@"
  fi
}
df() { printf 'Avail\n%s\n' "$test_disk"; }
nproc() { printf '%s\n' "$test_cpus"; }
cut() { printf '%s\n' "$test_load"; }
die() { printf '1win capacity test: %s\n' "$*" >&2; exit 1; }

expect_pass() {
  local output
  output="$(onewin_capacity_preflight 2>&1)" || die "unexpected rejection: $output"
  [[ "$output" == *"onewin_capacity_load_one=$test_load"* ]] ||
    die 'capacity counters were not reported'
}

expect_reject() {
  local expected="$1" output
  if output="$(onewin_capacity_preflight 2>&1)"; then
    die "unexpected acceptance: $output"
  fi
  [[ "$output" == *"$expected"* ]] || die "wrong rejection: $output"
}

# Match the measured production host, then both sides of the CPU-load limit.
expect_pass
test_load=6.0
expect_pass
test_load=6.01
expect_reject 'the production host is too busy to start 1win workers safely'

test_load=0.36
test_mem=1572863
expect_reject 'the production host lacks 1win memory, disk, or CPU headroom'
test_mem=1572864
test_disk=2147483647
expect_reject 'the production host lacks 1win memory, disk, or CPU headroom'
test_disk=2147483648
expect_pass

printf '1win capacity preflight verified with GNU awk\n'
