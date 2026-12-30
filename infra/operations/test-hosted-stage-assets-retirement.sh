#!/usr/bin/env bash
set -euo pipefail

# Exercise the exact secret-file inventory guard with disposable zero-filled
# fixtures. No production path, Docker daemon, or network is accessed.
retirement="$(dirname "$0")/fetanagent-hosted-stage-assets-retirement-v1.sh"
test_root="$(mktemp -d -p /tmp)"
[[ "$test_root" == /tmp/* ]] || exit 1
trap 'rm -rf -- "$test_root"' EXIT

source <(sed -n '/^declare -A SECRET_METADATA=(/,/^)/p' "$retirement")
source <(sed -n '/^check_stage_secrets() {/,/^}/p' "$retirement")
declare -F check_stage_secrets >/dev/null

die() { printf 'fixture guard: %s\n' "$*" >&2; exit 1; }
STAGE_SECRETS="$test_root/staging"
mkdir -m 0755 -- "$STAGE_SECRETS"
[[ "${#SECRET_METADATA[@]}" -eq 24 ]] || die 'the reviewed secret file count changed'

for name in "${!SECRET_METADATA[@]}"; do
  IFS=':' read -r uid gid mode size links <<<"${SECRET_METADATA[$name]}"
  [[ "$links" == '1' ]] || die "invalid fixture link count: $name"
  truncate -s "$size" "$STAGE_SECRETS/$name"
  chown "$uid:$gid" "$STAGE_SECRETS/$name"
  chmod "$mode" "$STAGE_SECRETS/$name"
done
[[ "$(check_stage_secrets)" == '24' ]] || die 'the exact 24-file inventory was rejected'

touch "$STAGE_SECRETS/unreviewed-file"
if (check_stage_secrets) >/dev/null 2>&1; then die 'an unknown file passed'; fi
rm -- "$STAGE_SECRETS/unreviewed-file"

chmod 0600 "$STAGE_SECRETS/supabase-ca.crt"
if (check_stage_secrets) >/dev/null 2>&1; then die 'changed metadata passed'; fi
chmod 0444 "$STAGE_SECRETS/supabase-ca.crt"

rm -- "$STAGE_SECRETS/bot-token"
[[ "$(check_stage_secrets)" == '23' ]] || die 'a safe interrupted deletion was rejected'

printf 'exact staging secret inventory and interrupted cleanup verified\n'
