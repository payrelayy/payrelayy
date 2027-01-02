#!/usr/bin/env bash
set -euo pipefail
IFS=$'\n\t'
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077

readonly PROJECT_NAME='fetanagent-production'
readonly ROOT='/srv/fetanagent/production'
readonly RELEASE_ROOT="$ROOT/releases"
readonly CURRENT_LINK="$ROOT/current"
readonly STATE_ROOT='/var/lib/fetanagent/production'
readonly LEGACY_TELEBIRR_PROJECT='fetanagent-telebirr-device-pilot'
readonly TELEBIRR_INGRESS_NETWORK='fetanagent-telebirr-device-ingress'
readonly TELEBIRR_PUBLIC_ORIGIN='https://device.fetanagent.com'
readonly HELPER_PATH='/usr/local/sbin/fetanagent-production-deploy-helper-v2'
readonly COMPANION_EXECUTION_V2_MARKER="$STATE_ROOT/companion-execution-v2.release"
readonly COMPANION_EXECUTION_V2_KEY='/etc/fetanagent/companion-execution-secrets/production-execution-signer.pkcs8.der'
readonly COMPANION_EXECUTION_V2_KEY_SHA256='c7028976e436f39a10634631a9e0e610b2b054d78cc7c89f115d6260371d21e2'
readonly COMPANION_EXECUTION_SECRETS='/etc/fetanagent/companion-execution-secrets'
readonly ROUTINE_DEPOSITS_MARKER="$STATE_ROOT/routine-deposits.release"
readonly ONEWIN_MARKER="$STATE_ROOT/onewin.release"
readonly ROUTINE_DEPOSITS_CONTAINER_SIGNER="$COMPANION_EXECUTION_SECRETS/production-routine-execution-signer.pkcs8.der"
readonly ROUTINE_DEPOSITS_DATABASE_URL='/etc/fetanagent/companion-execution-secrets/production-routine-deposit-database-url'
readonly HISTORICAL_THREE_SECOND_API_SHA='3a3dbb693853b2bf6cbed53590f3696b3ed50c70'

die() {
  printf 'fetanagent production deploy helper: %s\n' "$*" >&2
  exit 1
}

[[ "$(id -u)" == '0' ]] || die 'root execution is required'

require_sha() {
  [[ "$1" =~ ^[0-9a-f]{40}$ ]] || die 'an exact 40-character commit SHA is required'
}

require_tag() {
  [[ "$1" =~ ^[0-9a-f]{12}$ ]] || die 'an exact 12-character image tag is required'
}

release_dir() {
  require_sha "$1"
  printf '%s/%s\n' "$RELEASE_ROOT" "$1"
}

require_release() {
  local sha="$1" release
  release="$(release_dir "$sha")"
  [[ ! -L "$release" && -d "$release" && "$(realpath -- "$release")" == "$release" ]] ||
    die 'the exact production release is absent or unsafe'
  [[ "$(<"$release/.release-sha")" == "$sha" ]] || die 'the production release marker is wrong'
  printf '%s\n' "$release"
}

release_deployment_mode() {
  local release="$1" marker="$1/runtime-deployment-mode" mode
  if [[ ! -e "$marker" && ! -L "$marker" ]]; then
    printf 'legacy\n'
    return
  fi
  [[ ! -L "$marker" && -f "$marker" && "$(realpath -- "$marker")" == "$marker" &&
    "$(stat --format='%u:%g:%a:%h' "$marker")" == '0:0:444:1' &&
    "$(stat --format='%s' "$marker")" -le 64 ]] ||
    die 'the runtime deployment-mode marker is unsafe'
  mode="$(<"$marker")"
  case "$mode" in
    operational|shadow-review|inert-maintenance) printf '%s\n' "$mode" ;;
    *) die 'the runtime deployment mode is invalid' ;;
  esac
}

acquire_operation_lock() {
  command -v flock >/dev/null || die 'the production operation lock is unavailable'
  [[ ! -L "$STATE_ROOT" ]] || die 'the production state directory is unsafe'
  if [[ ! -e "$STATE_ROOT" ]]; then install -d -m 0700 -o root -g root "$STATE_ROOT"; fi
  [[ -d "$STATE_ROOT" && "$(stat --format='%u:%g:%a' "$STATE_ROOT")" == '0:0:700' ]] ||
    die 'the production state directory is unsafe'
  local lock_file="$STATE_ROOT/helper.lock"
  [[ ! -L "$lock_file" ]] || die 'the production operation lock is unsafe'
  if [[ -e "$lock_file" ]]; then
    [[ -f "$lock_file" && "$(stat --format='%u:%g:%a' "$lock_file")" == '0:0:600' ]] ||
      die 'the production operation lock is unsafe'
  fi
  exec 9>>"$lock_file"
  flock --nonblock 9 || die 'another production operation is in progress; retry after it finishes'
}

# Caller holds the operation lock. Validation itself never changes services or receipts.
validate_rollback_transition() {
  local sha="$1" release="$2" receipt="$STATE_ROOT/pending-$1.previous"
  local previous='' current='' previous_sha='' current_sha='' ids='' revisions='' id revision
  local -a receipt_lines=() container_ids=()
  [[ "$(require_release "$sha")" == "$release" ]] || die 'the rollback candidate is not exact'
  [[ ! -L "$receipt" && -f "$receipt" &&
    "$(stat --format='%u:%g:%a' "$receipt")" == '0:0:600' &&
    "$(stat --format='%s' "$receipt")" -le 4096 ]] ||
    die 'the pending rollback receipt is absent or unsafe'
  mapfile -t receipt_lines <"$receipt"
  [[ "${#receipt_lines[@]}" -eq 1 ]] || die 'the pending rollback receipt is malformed'
  previous="${receipt_lines[0]}"
  if [[ -n "$previous" ]]; then
    previous_sha="${previous##*/}"
    [[ "$previous" == "$(require_release "$previous_sha")" && "$previous" != "$release" ]] ||
      die 'the rollback predecessor is not exact'
  fi
  if [[ -L "$CURRENT_LINK" ]]; then
    current="$(readlink -f -- "$CURRENT_LINK")" || die 'the current production release link is unsafe'
    current_sha="${current##*/}"
    [[ "$current" == "$(require_release "$current_sha")" ]] ||
      die 'the current production release link is unsafe'
  elif [[ -e "$CURRENT_LINK" ]]; then
    die 'the current production release marker is unsafe'
  fi
  [[ "$current" == "$release" ||
    ( -n "$previous" && "$current" == "$previous" ) ||
    ( -z "$previous" && -z "$current" ) ]] ||
    die 'stale rollback refused: production is outside this pending transition'
  ids="$(docker container ls --all --quiet --filter "label=com.docker.compose.project=$PROJECT_NAME")" ||
    die 'the production container identities could not be read'
  if [[ -n "$ids" ]]; then
    mapfile -t container_ids <<<"$ids"
    for id in "${container_ids[@]}"; do
      [[ "$id" =~ ^[0-9a-f]{12,64}$ ]] || die 'a production container identity is malformed'
    done
    revisions="$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "${container_ids[@]}")" ||
      die 'the production container revisions could not be read'
    mapfile -t receipt_lines <<<"$revisions"
    [[ "${#receipt_lines[@]}" -eq "${#container_ids[@]}" ]] ||
      die 'the production container revision count is wrong'
    for revision in "${receipt_lines[@]}"; do
      [[ "$revision" =~ ^[0-9a-f]{40}$ &&
        ( "$revision" == "$sha" || ( -n "$previous_sha" && "$revision" == "$previous_sha" ) ) ]] ||
        die 'stale rollback refused: a production container is outside this pending transition'
    done
  fi
  ROLLBACK_PREVIOUS="$previous"
}

validate_companion_execution_v2_material() {
  local release="$1" derived
  [[ ! -L "$COMPANION_EXECUTION_V2_KEY" && -f "$COMPANION_EXECUTION_V2_KEY" &&
    "$(realpath -- "$COMPANION_EXECUTION_V2_KEY")" == "$COMPANION_EXECUTION_V2_KEY" &&
    "$(stat --format='%u:%g:%a:%h' "$COMPANION_EXECUTION_V2_KEY")" == '0:0:400:1' ]] ||
    die 'the protected companion execution signer is absent or unsafe'
  openssl pkey -inform DER -in "$COMPANION_EXECUTION_V2_KEY" -check -noout >/dev/null 2>&1 ||
    die 'the protected companion execution signer is invalid'
  derived="$(openssl pkey -inform DER -in "$COMPANION_EXECUTION_V2_KEY" -pubout -outform DER 2>/dev/null | sha256sum | cut -d ' ' -f 1)"
  [[ "$derived" == "$COMPANION_EXECUTION_V2_KEY_SHA256" ]] ||
    die 'the protected companion execution signer identity is wrong'
  jq -e \
    --arg execution_digest "sha256:$COMPANION_EXECUTION_V2_KEY_SHA256" \
    --slurpfile base "$release/secrets/companion-bridge-runtime-manifest.v2.json" '
      type == "object" and
      keys == ["contractVersion", "deploymentTarget", "exactFiveReadOnlyLookupAllowed", "executionSignerKeyId", "executionSignerPublicKeySpki", "executionSignerPublicKeySpkiSha256", "executionTransportAllowed", "pairingAllowed", "serverMoneyMovementAllowed", "serverProviderActionAllowed", "serverSignerId", "serverSignerKeyId", "serverSignerPublicKeySpkiSha256"] and
      .contractVersion == 3 and .deploymentTarget == "production" and
      .pairingAllowed == true and .exactFiveReadOnlyLookupAllowed == true and
      .executionTransportAllowed == true and .serverProviderActionAllowed == false and
      .serverMoneyMovementAllowed == false and
      .executionSignerKeyId == "companion-execution-production-v1" and
      .executionSignerPublicKeySpkiSha256 == $execution_digest and
      .serverSignerId == $base[0].serverSignerId and
      .serverSignerKeyId == $base[0].serverSignerKeyId and
      .serverSignerPublicKeySpkiSha256 == $base[0].serverSignerPublicKeySpkiSha256
    ' "$release/secrets/companion-bridge-runtime-manifest.v3.json" >/dev/null ||
    die 'the companion execution runtime manifest is invalid'
}

companion_execution_v2_enabled_for_release() {
  local release="$1" sha
  if [[ ! -e "$COMPANION_EXECUTION_V2_MARKER" && ! -L "$COMPANION_EXECUTION_V2_MARKER" ]]; then
    return 1
  fi
  [[ ! -L "$COMPANION_EXECUTION_V2_MARKER" && -f "$COMPANION_EXECUTION_V2_MARKER" &&
    "$(realpath -- "$COMPANION_EXECUTION_V2_MARKER")" == "$COMPANION_EXECUTION_V2_MARKER" &&
    "$(stat --format='%u:%g:%a:%h' "$COMPANION_EXECUTION_V2_MARKER")" == '0:0:600:1' ]] ||
    die 'the companion execution-v2 release marker is unsafe'
  sha="${release##*/}"
  [[ "$(<"$COMPANION_EXECUTION_V2_MARKER")" == "$sha" ]] || return 1
  validate_companion_execution_v2_material "$release"
  return 0
}

validate_routine_deposit_material() {
  local release="$1" database_url
  validate_companion_execution_v2_material "$release"
  # File-backed Compose secrets are bind mounts: their declared uid/gid/mode are
  # not applied. Keep the host directory root-only, and make only these two
  # container-specific source files readable by the non-root bridge identity.
  [[ ! -L "$COMPANION_EXECUTION_SECRETS" && -d "$COMPANION_EXECUTION_SECRETS" &&
    "$(realpath -- "$COMPANION_EXECUTION_SECRETS")" == "$COMPANION_EXECUTION_SECRETS" &&
    "$(stat --format='%u:%g:%a' "$COMPANION_EXECUTION_SECRETS")" == '0:0:700' ]] ||
    die 'the protected companion execution secret directory is unsafe'
  [[ ! -L "$ROUTINE_DEPOSITS_CONTAINER_SIGNER" && -f "$ROUTINE_DEPOSITS_CONTAINER_SIGNER" &&
    "$(realpath -- "$ROUTINE_DEPOSITS_CONTAINER_SIGNER")" == "$ROUTINE_DEPOSITS_CONTAINER_SIGNER" &&
    "$(stat --format='%u:%g:%a:%h' "$ROUTINE_DEPOSITS_CONTAINER_SIGNER")" == '10001:10001:400:1' ]] &&
    cmp --silent -- "$COMPANION_EXECUTION_V2_KEY" "$ROUTINE_DEPOSITS_CONTAINER_SIGNER" ||
    die 'the protected routine-deposit container signer is absent or unsafe'
  [[ ! -L "$ROUTINE_DEPOSITS_DATABASE_URL" && -f "$ROUTINE_DEPOSITS_DATABASE_URL" &&
    "$(realpath -- "$ROUTINE_DEPOSITS_DATABASE_URL")" == "$ROUTINE_DEPOSITS_DATABASE_URL" &&
    "$(stat --format='%u:%g:%a:%h' "$ROUTINE_DEPOSITS_DATABASE_URL")" == '10001:10001:400:1' &&
    "$(stat --format='%s' "$ROUTINE_DEPOSITS_DATABASE_URL")" -le 1024 ]] ||
    die 'the protected routine-deposit database credential is absent or unsafe'
  database_url="$(<"$ROUTINE_DEPOSITS_DATABASE_URL")"
  # The protected direct route supports a separately guarded stopped SMS
  # recovery. Both routes retain the same isolated role and TLS.
  { [[ "$database_url" =~ ^postgresql://fetanagent_routine_deposit_broker_runtime\.xzztugbgtulptnbpoelr:[0-9a-f]{64}@aws-0-eu-west-1\.pooler\.supabase\.com:5432/postgres\?sslmode=verify-full$ ]] ||
    [[ "$database_url" =~ ^postgresql://fetanagent_routine_deposit_broker_runtime:[0-9a-f]{64}@db\.xzztugbgtulptnbpoelr\.supabase\.co:5432/postgres\?sslmode=verify-full$ ]]; } ||
    die 'the protected routine-deposit database credential is malformed'
}

routine_deposits_enabled_for_release() {
  local release="$1" sha
  if [[ ! -e "$ROUTINE_DEPOSITS_MARKER" && ! -L "$ROUTINE_DEPOSITS_MARKER" ]]; then
    return 1
  fi
  [[ ! -L "$ROUTINE_DEPOSITS_MARKER" && -f "$ROUTINE_DEPOSITS_MARKER" &&
    "$(realpath -- "$ROUTINE_DEPOSITS_MARKER")" == "$ROUTINE_DEPOSITS_MARKER" &&
    "$(stat --format='%u:%g:%a:%h' "$ROUTINE_DEPOSITS_MARKER")" == '0:0:600:1' ]] ||
    die 'the routine-deposit release marker is unsafe'
  sha="${release##*/}"
  [[ "$(<"$ROUTINE_DEPOSITS_MARKER")" == "$sha" ]] || return 1
  validate_routine_deposit_material "$release"
  return 0
}

onewin_enabled_for_release() {
  local release="$1" sha
  if [[ ! -e "$ONEWIN_MARKER" && ! -L "$ONEWIN_MARKER" ]]; then return 1; fi
  [[ ! -L "$ONEWIN_MARKER" && -f "$ONEWIN_MARKER" &&
    "$(realpath -- "$ONEWIN_MARKER")" == "$ONEWIN_MARKER" &&
    "$(stat --format='%u:%g:%a:%h' "$ONEWIN_MARKER")" == '0:0:600:1' ]] ||
    die 'the 1win release marker is unsafe'
  sha="${release##*/}"
  [[ "$(<"$ONEWIN_MARKER")" == "$sha" ]] || return 1
  [[ -f "$release/compose.production.onewin.yaml" &&
    -f "$release/compose.production.onewin-customer-flow.yaml" ]] ||
    die 'the active 1win overlays are incomplete'
  return 0
}

bind_onewin_marker() {
  local sha="$1" next="$STATE_ROOT/.onewin-$1.next"
  require_sha "$sha"
  [[ ! -e "$next" && ! -L "$next" ]] || die 'a 1win marker replacement already exists'
  printf '%s\n' "$sha" | install -o root -g root -m 0600 /dev/stdin "$next"
  mv -Tf -- "$next" "$ONEWIN_MARKER"
  [[ ! -L "$ONEWIN_MARKER" && -f "$ONEWIN_MARKER" &&
    "$(stat --format='%u:%g:%a:%h' "$ONEWIN_MARKER")" == '0:0:600:1' &&
    "$(<"$ONEWIN_MARKER")" == "$sha" ]] ||
    die 'the 1win release marker was not bound'
}

onewin_capacity_preflight() {
  local available_kib disk_available_bytes cpu_count load_one
  available_kib="$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)"
  disk_available_bytes="$(df -B1 --output=avail "$ROOT" | tail -n 1 | tr -d ' ')"
  cpu_count="$(nproc)"
  load_one="$(cut -d ' ' -f 1 /proc/loadavg)"
  [[ "$available_kib" =~ ^[0-9]+$ && "$disk_available_bytes" =~ ^[0-9]+$ &&
    "$cpu_count" =~ ^[0-9]+$ && "$load_one" =~ ^[0-9]+([.][0-9]+)?$ ]] ||
    die 'the 1win host capacity counters are unavailable'
  printf 'onewin_capacity_mem_available_kib=%s\nonewin_capacity_disk_available_bytes=%s\nonewin_capacity_cpu_count=%s\nonewin_capacity_load_one=%s\n' \
    "$available_kib" "$disk_available_bytes" "$cpu_count" "$load_one"
  # Four new containers each cap at 256 MiB. Leave another 512 MiB for the
  # existing production services and at least 2 GiB for Docker logs/recovery.
  (( available_kib >= 1572864 && disk_available_bytes >= 2147483648 && cpu_count >= 1 )) ||
    die 'the production host lacks 1win memory, disk, or CPU headroom'
  awk -v current_load="$load_one" -v cpus="$cpu_count" 'BEGIN {exit !(current_load <= cpus * 1.5)}' ||
    die 'the production host is too busy to start 1win workers safely'
}

require_routine_marker() {
  [[ ! -L "$ROUTINE_DEPOSITS_MARKER" && -f "$ROUTINE_DEPOSITS_MARKER" &&
    "$(realpath -- "$ROUTINE_DEPOSITS_MARKER")" == "$ROUTINE_DEPOSITS_MARKER" &&
    "$(stat --format='%u:%g:%a:%h' "$ROUTINE_DEPOSITS_MARKER")" == '0:0:600:1' ]] ||
    die 'the routine-deposit release marker is unsafe'
}

bind_routine_marker() {
  local sha="$1" next="$STATE_ROOT/.routine-deposits-$1.next"
  require_sha "$sha"
  [[ ! -e "$next" && ! -L "$next" ]] || die 'a routine-deposit marker replacement already exists'
  printf '%s\n' "$sha" | install -o root -g root -m 0600 /dev/stdin "$next"
  mv -Tf -- "$next" "$ROUTINE_DEPOSITS_MARKER"
  require_routine_marker
  [[ "$(<"$ROUTINE_DEPOSITS_MARKER")" == "$sha" ]] ||
    die 'the routine-deposit release marker was not rebound'
}

handoff_routine_marker() {
  local sha="$1" previous="$2" release="$3" previous_sha receipt
  previous_sha="${previous##*/}"
  receipt="$STATE_ROOT/pending-$sha.routine-marker"
  [[ "$previous" == "$(require_release "$previous_sha")" &&
    "$(release_deployment_mode "$release")" == 'inert-maintenance' ]] ||
    die 'the routine-deposit handoff is outside the reviewed release'
  [[ ! -e "$COMPANION_EXECUTION_V2_MARKER" && ! -L "$COMPANION_EXECUTION_V2_MARKER" ]] ||
    die 'the execution-v2 marker blocks routine-deposit handoff'
  routine_deposits_enabled_for_release "$previous" ||
    die 'the reviewed predecessor has no active routine-deposit marker'
  validate_routine_deposit_material "$release"
  [[ ! -e "$receipt" && ! -L "$receipt" ]] ||
    die 'a routine-deposit handoff receipt already exists'
  printf '%s\n' "$previous_sha" |
    install -o root -g root -m 0600 /dev/stdin "$receipt"
  bind_routine_marker "$sha"
  routine_deposits_enabled_for_release "$release" ||
    die 'the new release did not inherit the signed routine transport'
}

restore_routine_marker_for_rollback() {
  local sha="$1" previous="$2" receipt="$STATE_ROOT/pending-$1.routine-marker" previous_sha marker_sha
  [[ -e "$receipt" || -L "$receipt" ]] || return 0
  previous_sha="${previous##*/}"
  [[ "$previous" == "$(require_release "$previous_sha")" &&
    ! -L "$receipt" && -f "$receipt" &&
    "$(stat --format='%u:%g:%a:%h' "$receipt")" == '0:0:600:1' &&
    "$(<"$receipt")" == "$previous_sha" ]] ||
    die 'the routine-deposit rollback receipt is unsafe'
  require_routine_marker
  marker_sha="$( <"$ROUTINE_DEPOSITS_MARKER" )"
  case "$marker_sha" in
    "$sha") bind_routine_marker "$previous_sha" ;;
    "$previous_sha") ;;
    *) die 'the routine-deposit marker changed outside this release' ;;
  esac
  routine_deposits_enabled_for_release "$previous" ||
    die 'the predecessor routine transport was not restored'
  rm -f -- "$receipt"
}

handoff_onewin_marker() {
  local sha="$1" previous="$2" release="$3" previous_sha receipt
  previous_sha="${previous##*/}"
  receipt="$STATE_ROOT/pending-$sha.onewin-marker"
  [[ "$previous" == "$(require_release "$previous_sha")" &&
    -f "$release/compose.production.onewin.yaml" &&
    -f "$release/compose.production.onewin-customer-flow.yaml" ]] ||
    die 'the active 1win profile cannot hand off to this release'
  onewin_enabled_for_release "$previous" || die 'the predecessor has no active 1win profile'
  [[ ! -e "$receipt" && ! -L "$receipt" ]] ||
    die 'a 1win handoff receipt already exists'
  printf '%s\n' "$previous_sha" |
    install -o root -g root -m 0600 /dev/stdin "$receipt"
  bind_onewin_marker "$sha"
  onewin_enabled_for_release "$release" || die 'the 1win profile was not inherited'
}

restore_onewin_marker_for_rollback() {
  local sha="$1" previous="$2" receipt="$STATE_ROOT/pending-$1.onewin-marker" previous_sha marker_sha
  [[ -e "$receipt" || -L "$receipt" ]] || return 0
  previous_sha="${previous##*/}"
  [[ "$previous" == "$(require_release "$previous_sha")" &&
    ! -L "$receipt" && -f "$receipt" &&
    "$(stat --format='%u:%g:%a:%h' "$receipt")" == '0:0:600:1' &&
    "$(<"$receipt")" == "$previous_sha" ]] ||
    die 'the 1win rollback receipt is unsafe'
  [[ ! -L "$ONEWIN_MARKER" && -f "$ONEWIN_MARKER" &&
    "$(stat --format='%u:%g:%a:%h' "$ONEWIN_MARKER")" == '0:0:600:1' ]] ||
    die 'the 1win marker is unsafe during rollback'
  marker_sha="$(<"$ONEWIN_MARKER")"
  case "$marker_sha" in
    "$sha") bind_onewin_marker "$previous_sha" ;;
    "$previous_sha") ;;
    *) die 'the 1win marker changed outside this release' ;;
  esac
  onewin_enabled_for_release "$previous" || die 'the predecessor 1win profile was not restored'
  rm -f -- "$receipt"
}

compose_release() {
  local release="$1"
  shift
  local tag signer_id deployment_mode execution_v2_enabled=false routine_deposits_enabled=false onewin_enabled=false
  local -a compose_files=(--file "$release/compose.production.yaml")
  local -a compose_profiles=(--profile production)
  if { [[ -e "$COMPANION_EXECUTION_V2_MARKER" || -L "$COMPANION_EXECUTION_V2_MARKER" ]] &&
    [[ -e "$ROUTINE_DEPOSITS_MARKER" || -L "$ROUTINE_DEPOSITS_MARKER" ]]; }; then
    die 'companion execution-v2 and routine-deposit markers cannot coexist'
  fi
  tag="$(<"$release/.image-tag")"
  signer_id="$(<"$release/telebirr-assignment-signer-key-id")"
  deployment_mode="$(release_deployment_mode "$release")"
  require_tag "$tag"
  [[ "$signer_id" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$ ]] ||
    die 'the production assignment signer identifier is malformed'
  if companion_execution_v2_enabled_for_release "$release"; then execution_v2_enabled=true; fi
  if routine_deposits_enabled_for_release "$release"; then routine_deposits_enabled=true; fi
  if onewin_enabled_for_release "$release"; then onewin_enabled=true; fi
  [[ "$execution_v2_enabled" != true || "$routine_deposits_enabled" != true ]] ||
    die 'companion execution-v2 and routine deposits cannot be enabled in the same release'
  if [[ "$execution_v2_enabled" == true ]]; then
    compose_files+=(--file "$release/compose.production.companion-execution-v2.yaml")
  fi
  if [[ "$routine_deposits_enabled" == true ]]; then
    compose_files+=(--file "$release/compose.production.routine-deposits.yaml")
  fi
  if [[ "$deployment_mode" == 'shadow-review' ]]; then
    compose_files+=(--file "$release/compose.production.shadow-review.yaml")
  fi
  if [[ "$deployment_mode" == 'inert-maintenance' ]]; then
    compose_files+=(--file "$release/compose.production.inert-maintenance.yaml")
  fi
  if [[ "$onewin_enabled" == true ]]; then
    compose_files+=(--file "$release/compose.production.onewin.yaml")
    compose_files+=(--file "$release/compose.production.onewin-customer-flow.yaml")
    compose_profiles+=(--profile onewin)
  fi
  FETANAGENT_IMAGE_TAG="$tag" \
    FETANAGENT_PRODUCTION_SECRET_DIR="$release/secrets" \
    FETANAGENT_TELEBIRR_ASSIGNMENT_SIGNER_KEY_ID="$signer_id" \
    docker compose --project-name "$PROJECT_NAME" \
      "${compose_files[@]}" "${compose_profiles[@]}" "$@"
}

# Supabase session-pooler backends can remain accounted for briefly after Docker has stopped the
# previous client. Keep each runtime's application pool and PostgreSQL role single-connection,
# but give the replacement container a bounded opportunity to reconnect after that handoff.
# Every attempt still uses Compose's health gate; exhausting the attempts fails closed and lets
# the activation ERR trap restore the previous release.
start_release_services_with_session_handoff_retry() {
  local release="$1"
  shift
  local attempt
  for attempt in 1 2 3; do
    if compose_release "$release" up --detach --no-build --wait --wait-timeout 120 "$@"; then
      return 0
    fi
    [[ "$attempt" -lt 3 ]] ||
      die 'production services did not become healthy after bounded database-session handoff retries'
    sleep "$((attempt * 5))"
  done
}

container_for() {
  local project="$1" service="$2"
  mapfile -t matches < <(
    docker container ls --all --quiet \
      --filter "label=com.docker.compose.project=$project" \
      --filter "label=com.docker.compose.service=$service"
  )
  [[ "${#matches[@]}" -le 1 ]] || die "multiple $project/$service containers are present"
  if [[ "${#matches[@]}" -eq 1 ]]; then printf '%s\n' "${matches[0]}"; fi
}

verify_api_financial_mode_for_release() {
  local release="$1" deployment_mode expected id
  local -a configured_modes=()
  deployment_mode="$(release_deployment_mode "$release")"
  case "$deployment_mode" in
    shadow-review) expected='dry_run' ;;
    operational|inert-maintenance) expected='live' ;;
    legacy) return ;;
    *) die 'the runtime deployment mode is invalid' ;;
  esac
  id="$(container_for "$PROJECT_NAME" api)"
  container_running "$id" || die 'the production API is not running'
  mapfile -t configured_modes < <(
    docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id" |
      sed -n 's/^FINANCIAL_ACTIONS_MODE=//p'
  )
  [[ "${#configured_modes[@]}" -eq 1 && "${configured_modes[0]}" == "$expected" ]] ||
    die 'the production API financial mode does not match the sealed deployment mode'
}

container_running() {
  [[ -n "$1" && "$(docker inspect --format '{{.State.Running}}' "$1")" == 'true' ]]
}

stop_if_running() {
  local id="$1"
  if container_running "$id"; then docker container stop --time 20 "$id" >/dev/null; fi
}

start_if_stopped() {
  local id="$1"
  if [[ -n "$id" ]] && ! container_running "$id"; then docker container start "$id" >/dev/null; fi
}

require_no_other_telegram_bot() {
  [[ $# -eq 1 ]] || die 'a Telegram bot singleton mode is required'
  local mode="$1" ids id project count=0
  case "$mode" in at-most-one|exactly-one|none) ;; *) die 'invalid Telegram bot singleton mode' ;; esac
  ids="$(docker container ls --filter 'label=com.docker.compose.service=bot' --format '{{.ID}}')" ||
    die 'the Telegram bot inventory is unavailable'
  while IFS= read -r id; do
    [[ -n "$id" ]] || continue
    project="$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' "$id")" ||
      die 'a Telegram bot container cannot be inspected'
    [[ "$project" == "$PROJECT_NAME" ]] ||
      die 'another Telegram bot is running; stop it before starting production polling'
    count=$((count + 1))
    [[ "$count" -le 1 ]] || die 'multiple production Telegram bots are running'
  done <<<"$ids"
  case "$mode" in
    exactly-one) [[ "$count" -eq 1 ]] || die 'the production Telegram bot is not running' ;;
    none) [[ "$count" -eq 0 ]] || die 'a Telegram bot remains running after production was stopped' ;;
  esac
}

verify_images() {
  local sha="$1" tag="$2" release="${3:-}" image
  local -a images=(owner-control customer-web api bot gateway)
  require_sha "$sha"
  require_tag "$tag"
  if [[ -n "$release" ]] && grep -Fq '  cbe-bank-lookup:' "$release/compose.production.yaml"; then
    images+=(cbe-bank-worker)
  fi
  if [[ -n "$release" ]] && grep -Fq '  beta-admission:' "$release/compose.production.yaml"; then
    images+=(beta-admission)
  fi
  if [[ -n "$release" ]] && grep -Fq '  telebirr-assignment-broker:' "$release/compose.production.yaml"; then
    images+=(telebirr-assignment-broker telebirr-device-state-broker telebirr-device-bridge)
  fi
  if [[ -n "$release" ]] && grep -Fq '  production-companion-device-bridge:' "$release/compose.production.yaml"; then
    images+=(companion-device-bridge)
  fi
  if [[ -n "$release" && -f "$release/compose.production.onewin.yaml" ]]; then
    images+=(onewin-credit-worker)
  fi
  for image in "${images[@]}"; do
    [[ "$(docker image inspect "fetanagent-$image:$tag" --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}')" == "$sha" ]] ||
      die "the $image image is absent or has the wrong revision"
  done
}

verify_release_files() {
  local release="$1" name deployment_mode
  local -a required=(
    api-action-capability-hmac
    api-action-payload-hmac
    api-action-semantic-hmac
    api-action-transport-hmac
    bot-action-transport-hmac
    bot-token
    cbe-deposit-reference-encryption-key
    cbe-deposit-reference-fingerprint-key
    cbe-deposit-reference-key-profile.v1.json
    customer-web-database-url
    customer-web-rate-limit-hmac
    deposit-proof-reference-encryption-master
    deposit-proof-reference-fingerprint-master
    deposit-proof-reference-profile.v2.json
    owner-database-url
    owner-routine-enrollment-signer-pkcs8
    player-action-database-url
    publishable-key
    supabase-ca.crt
    telebirr-assignment.spki.der
    telebirr-bridge-runtime-manifest.v1.json
    telebirr-bridge-server-signer.pkcs8.der
    telebirr-device-state-database-url
  )
  if grep -Fq '  cbe-bank-lookup:' "$release/compose.production.yaml"; then
    required+=(cbe-bank-lookup-database-url cbe-bank-settlement-database-url)
  fi
  if grep -Fq '  beta-admission:' "$release/compose.production.yaml"; then
    required+=(beta-database-url beta-payload-hmac beta-transport-hmac bot-transport-hmac)
  fi
  if grep -Fq "BOT_SCREENSHOT_REFERENCE_READER_ENABLED: 'true'" \
    "$release/compose.production.yaml"; then
    required+=(bot-screenshot-reference-model-access-key)
  fi
  if grep -Fq "INTERNAL_OWNER_CBE_BIRR_LOOKUP_KEY_LOADING_ENABLED: 'true'" \
    "$release/compose.production.yaml"; then
    required+=(
      owner-cbe-birr-lookup-encryption-master
      owner-cbe-birr-lookup-fingerprint-master
      owner-cbe-birr-receiver-lookup-profile.v2.json
    )
  fi
  if grep -Fq "INTERNAL_OWNER_FULL_PAYMENT_IDENTIFIERS_ENABLED: 'true'" \
    "$release/compose.production.yaml"; then
    required+=(receiver-sms-owner-display-encryption-master)
    grep -Fq 'OWNER_SMS_DISPLAY_ENCRYPTION_MASTER_FILE: /run/secrets/owner_sms_display_encryption_master' \
      "$release/compose.production.yaml" ||
      die 'the Owner SMS display secret mount is absent'
  fi
  deployment_mode="$(release_deployment_mode "$release")"
  if grep -Fq "INTERNAL_OWNER_FULL_PAYMENT_IDENTIFIERS_ENABLED: 'true'" \
    "$release/compose.production.yaml"; then
    [[ "$deployment_mode" == 'inert-maintenance' ]] ||
      die 'Owner full payment identifiers require the SMS maintenance overlay'
    grep -Fq "INTERNAL_RECEIVER_SMS_OWNER_DISPLAY_ENABLED: 'true'" \
      "$release/compose.production.inert-maintenance.yaml" &&
      grep -Fq 'RECEIVER_SMS_OWNER_DISPLAY_ENCRYPTION_MASTER_FILE: /run/secrets/receiver_sms_owner_display_encryption_master' \
        "$release/compose.production.inert-maintenance.yaml" ||
      die 'the receiver SMS display secret mount is absent'
  fi
  if [[ "$deployment_mode" != 'legacy' ]]; then
    [[ ! -L "$release/compose.production.shadow-review.yaml" &&
      -f "$release/compose.production.shadow-review.yaml" &&
      "$(stat --format='%u:%g:%a:%h' "$release/compose.production.shadow-review.yaml")" == '0:0:444:1' ]] ||
      die 'the shadow-review production overlay is absent or unsafe'
    grep -Fq 'FINANCIAL_ACTIONS_MODE: dry_run' \
      "$release/compose.production.shadow-review.yaml" ||
      die 'the shadow-review production overlay is malformed'
    [[ ! -L "$release/compose.production.inert-maintenance.yaml" &&
      -f "$release/compose.production.inert-maintenance.yaml" &&
      "$(stat --format='%u:%g:%a:%h' "$release/compose.production.inert-maintenance.yaml")" == '0:0:444:1' ]] ||
      die 'the inert-maintenance production overlay is absent or unsafe'
    grep -Fq "TELEBIRR_ASSIGNMENT_BROKER_ENROLLMENT_ONLY_ENABLED: 'true'" \
      "$release/compose.production.inert-maintenance.yaml" ||
      die 'the inert-maintenance production overlay is malformed'
    if grep -Fq "INTERNAL_ROUTINE_NO_MONEY_BROKER_ENABLED: 'true'" \
      "$release/compose.production.inert-maintenance.yaml"; then
      grep -Fq "INTERNAL_ROUTINE_NO_MONEY_BRIDGE_ENABLED: 'true'" \
        "$release/compose.production.inert-maintenance.yaml" ||
        die 'the routine no-money bridge is not mounted'
      grep -Fq -- '- telebirr_assignment_database_egress' \
        "$release/compose.production.inert-maintenance.yaml" ||
        die 'the routine no-money database egress is missing'
      ! grep -Fq 'network_mode: none' "$release/compose.production.inert-maintenance.yaml" ||
        die 'the routine no-money broker cannot use isolated network mode'
      if grep -Fq "INTERNAL_ROUTINE_PAID_POLL_BROKER_ENABLED: 'true'" \
        "$release/compose.production.inert-maintenance.yaml"; then
        grep -Fq "INTERNAL_ROUTINE_PAID_POLL_BRIDGE_ENABLED: 'true'" \
          "$release/compose.production.inert-maintenance.yaml" ||
          die 'the routine paid poll bridge is not mounted'
        grep -Fq "INTERNAL_ROUTINE_PAID_UPLOAD_BRIDGE_ENABLED: 'true'" \
          "$release/compose.production.inert-maintenance.yaml" ||
          die 'the routine paid upload bridge is not mounted'
      fi
    fi
    if grep -Fq "INTERNAL_RECEIVER_SMS_BROKER_ENABLED: 'true'" \
      "$release/compose.production.inert-maintenance.yaml"; then
      grep -Fq "INTERNAL_RECEIVER_SMS_SETTLEMENT_ENABLED: 'true'" \
        "$release/compose.production.inert-maintenance.yaml" ||
        die 'the SMS settlement loop is not mounted'
      grep -Fq "INTERNAL_RECEIVER_SMS_BRIDGE_ENABLED: 'true'" \
        "$release/compose.production.inert-maintenance.yaml" ||
        die 'the SMS phone bridge is not mounted'
      grep -Fq -- '- telebirr_assignment_database_egress' \
        "$release/compose.production.inert-maintenance.yaml" ||
        die 'the SMS broker has no database egress'
      ! grep -Fq "INTERNAL_ROUTINE_PAID_POLL_BROKER_ENABLED: 'true'" \
        "$release/compose.production.inert-maintenance.yaml" ||
        die 'the receipt poll cannot share the SMS broker'
      if grep -Fq "INTERNAL_ROUTINE_NO_MONEY_BROKER_ENABLED: 'true'" \
        "$release/compose.production.inert-maintenance.yaml"; then
        ! grep -Fq "INTERNAL_ROUTINE_PAID_SETTLEMENT_WORKER_ENABLED: 'true'" \
          "$release/compose.production.inert-maintenance.yaml" ||
          die 'paid settlement cannot share the no-money SMS recovery overlay'
      fi
    elif ! grep -Fq "INTERNAL_ROUTINE_NO_MONEY_BROKER_ENABLED: 'true'" \
      "$release/compose.production.inert-maintenance.yaml"; then
      grep -Fq 'network_mode: none' "$release/compose.production.inert-maintenance.yaml" ||
        die 'the inert-maintenance production overlay is malformed'
    fi
  fi
  if [[ "$deployment_mode" == 'operational' || "$deployment_mode" == 'shadow-review' ]] ||
    { [[ "$deployment_mode" == 'legacy' ]] &&
      grep -Fq 'TELEBIRR_ASSIGNMENT_BROKER_DATABASE_URL_FILE:' "$release/compose.production.yaml"; }; then
    required+=(
      telebirr-assignment-database-url
      telebirr-assignment-runtime-manifest.v1.json
      telebirr-assignment-signer.pkcs8.der
      telebirr-reference-opening-key.v1.json
    )
  fi
  if [[ "$deployment_mode" == 'inert-maintenance' ]] &&
    grep -Fq "INTERNAL_ROUTINE_NO_MONEY_BROKER_ENABLED: 'true'" \
      "$release/compose.production.inert-maintenance.yaml"; then
    required+=(
      routine-no-money-database-url
      routine-no-money-lookup-signer.pkcs8.der
      routine-no-money-lookup-signer.v1.json
      telebirr-reference-opening-key.v1.json
    )
    if grep -Fq "INTERNAL_ROUTINE_PAID_POLL_BROKER_ENABLED: 'true'" \
      "$release/compose.production.inert-maintenance.yaml"; then
      required+=(routine-paid-poll-database-url)
    fi
    if grep -Fq "INTERNAL_ROUTINE_PAID_SETTLEMENT_WORKER_ENABLED: 'true'" \
      "$release/compose.production.inert-maintenance.yaml"; then
      grep -Fq '  routine-paid-settlement:' \
        "$release/compose.production.inert-maintenance.yaml" ||
        die 'the isolated paid settlement service is absent'
      required+=(routine-paid-settlement-database-url)
    fi
  fi
  if [[ "$deployment_mode" == 'inert-maintenance' ]] &&
    grep -Fq "INTERNAL_RECEIVER_SMS_BROKER_ENABLED: 'true'" \
      "$release/compose.production.inert-maintenance.yaml"; then
    required+=(receiver-sms-ingest-database-url receiver-sms-settlement-database-url)
  fi
  if grep -Fq '  production-companion-device-bridge:' "$release/compose.production.yaml"; then
    required+=(companion-device-database-url companion-bridge-server-signer.pkcs8.der companion-bridge-runtime-manifest.v2.json companion-bridge-runtime-manifest.v3.json)
    [[ ! -L "$release/compose.production.companion-execution-v2.yaml" &&
      -f "$release/compose.production.companion-execution-v2.yaml" &&
      "$(stat --format='%u:%g:%a:%h' "$release/compose.production.companion-execution-v2.yaml")" == '0:0:444:1' ]] ||
      die 'the companion execution-v2 production overlay is absent or unsafe'
    [[ ! -L "$release/compose.production.routine-deposits.yaml" &&
      -f "$release/compose.production.routine-deposits.yaml" &&
      "$(stat --format='%u:%g:%a:%h' "$release/compose.production.routine-deposits.yaml")" == '0:0:444:1' ]] ||
      die 'the routine-deposit production overlay is absent or unsafe'
  fi
  if [[ -e "$release/compose.production.onewin.yaml" ||
        -L "$release/compose.production.onewin.yaml" ]]; then
    [[ ! -L "$release/compose.production.onewin.yaml" &&
      -f "$release/compose.production.onewin.yaml" &&
      "$(stat --format='%u:%g:%a:%h' "$release/compose.production.onewin.yaml")" == '0:0:444:1' ]] ||
      die 'the staged 1win overlay is unsafe'
    for service in onewin-cbe-bank-lookup onewin-cbe-bank-settlement \
      onewin-receiver-sms-settlement onewin-credit; do
      grep -Fq "  $service:" "$release/compose.production.onewin.yaml" ||
        die 'the staged 1win overlay is incomplete'
    done
    grep -Fq 'profiles: [onewin]' "$release/compose.production.onewin.yaml" ||
      die 'the staged 1win overlay has no explicit profile'
    ! grep -Eq '^[[:space:]]+(privileged:|network_mode:|ports:|build:)' \
      "$release/compose.production.onewin.yaml" ||
      die 'the staged 1win overlay requests a forbidden container privilege'
    required+=(
      onewin-cbe-bank-lookup-database-url
      onewin-cbe-bank-settlement-database-url
      onewin-receiver-sms-settlement-database-url
      onewin-credit-database-url
      onewin-credit-api-key
    )
  fi
  if [[ -e "$release/compose.production.onewin-customer-flow.yaml" ||
        -L "$release/compose.production.onewin-customer-flow.yaml" ]]; then
    [[ -f "$release/compose.production.onewin.yaml" &&
      ! -L "$release/compose.production.onewin-customer-flow.yaml" &&
      -f "$release/compose.production.onewin-customer-flow.yaml" &&
      "$(stat --format='%u:%g:%a:%h' "$release/compose.production.onewin-customer-flow.yaml")" == '0:0:444:1' &&
      "$(sha256sum "$release/compose.production.onewin-customer-flow.yaml" | cut -d ' ' -f 1)" == '3dfa4e4ef4d56a5b81d5a96bdf2b56e48efce0d9f0c0b222f65152f00c358095' ]] ||
      die 'the staged 1win customer-flow overlay is absent, modified, or unsafe'
  fi
  [[ ! -L "$release/secrets" && -d "$release/secrets" ]] || die 'the secret directory is unsafe'
  for name in "${required[@]}"; do
    [[ ! -L "$release/secrets/$name" && -f "$release/secrets/$name" && -s "$release/secrets/$name" ]] ||
      die "the production release is missing $name"
    case "$name" in
      supabase-ca.crt|cbe-deposit-reference-key-profile.v1.json|deposit-proof-reference-profile.v2.json|owner-cbe-birr-receiver-lookup-profile.v2.json|telebirr-assignment.spki.der|telebirr-bridge-runtime-manifest.v1.json|companion-bridge-runtime-manifest.v2.json|companion-bridge-runtime-manifest.v3.json)
        [[ "$(stat --format='%u:%g:%a' "$release/secrets/$name")" == '0:0:444' ]] ||
          die "the production config metadata is wrong for $name"
        ;;
      *)
        [[ "$(stat --format='%u:%g:%a' "$release/secrets/$name")" == '10001:10001:400' ]] ||
          die "the production secret metadata is wrong for $name"
        ;;
    esac
  done
  if grep -Fq "BOT_SCREENSHOT_REFERENCE_READER_ENABLED: 'true'" \
    "$release/compose.production.yaml"; then
    [[ "$(stat --format='%s' "$release/secrets/bot-screenshot-reference-model-access-key")" -le 257 ]] &&
      LC_ALL=C grep -Eq '^[A-Za-z0-9_-]{40,256}$' \
        "$release/secrets/bot-screenshot-reference-model-access-key" ||
      die 'the screenshot model access key is malformed'
  fi
  if grep -Fq "INTERNAL_OWNER_FULL_PAYMENT_IDENTIFIERS_ENABLED: 'true'" \
    "$release/compose.production.yaml"; then
    [[ "$(stat --format='%s' "$release/secrets/receiver-sms-owner-display-encryption-master")" -eq 65 ]] &&
      LC_ALL=C grep -Eq '^[0-9a-f]{64}$' \
        "$release/secrets/receiver-sms-owner-display-encryption-master" &&
      ! cmp -s "$release/secrets/receiver-sms-owner-display-encryption-master" \
        "$release/secrets/deposit-proof-reference-encryption-master" &&
      ! cmp -s "$release/secrets/receiver-sms-owner-display-encryption-master" \
        "$release/secrets/deposit-proof-reference-fingerprint-master" ||
      die 'the Owner SMS display key is malformed or reused'
  fi
  if [[ -f "$release/compose.production.onewin.yaml" ]]; then
    local onewin_role onewin_file onewin_url
    local -a onewin_compose_files=(
      --file "$release/compose.production.yaml"
      --file "$release/compose.production.onewin.yaml"
    )
    if [[ -f "$release/compose.production.onewin-customer-flow.yaml" ]]; then
      onewin_compose_files+=(--file "$release/compose.production.onewin-customer-flow.yaml")
    fi
    for onewin_role in onewin_cbe_bank_lookup onewin_cbe_bank_settlement \
      onewin_receiver_sms_settlement onewin_credit; do
      onewin_file="$release/secrets/${onewin_role//_/-}-database-url"
      [[ "$(stat --format='%s' "$onewin_file")" -le 256 ]] ||
        die 'a staged 1win database credential is oversized'
      onewin_url="$(<"$onewin_file")"
      [[ "$onewin_url" =~ ^postgresql://fetanagent_${onewin_role}_runtime\.xzztugbgtulptnbpoelr:[0-9a-f]{64}@aws-0-eu-west-1\.pooler\.supabase\.com:5432/postgres\?sslmode=verify-full$ ]] ||
        die 'a staged 1win database credential is malformed'
    done
    [[ "$(stat --format='%s' "$release/secrets/onewin-credit-api-key")" -le 4097 &&
      "$(wc -l <"$release/secrets/onewin-credit-api-key")" -eq 1 ]] &&
      LC_ALL=C grep -Eq '^[!-~]{1,4096}$' \
        "$release/secrets/onewin-credit-api-key" ||
      die 'the staged 1win API key is malformed'
    FETANAGENT_IMAGE_TAG="$(<"$release/.image-tag")" \
      FETANAGENT_PRODUCTION_SECRET_DIR="$release/secrets" \
      FETANAGENT_TELEBIRR_ASSIGNMENT_SIGNER_KEY_ID="$(<"$release/telebirr-assignment-signer-key-id")" \
      docker compose --project-name "$PROJECT_NAME" \
        "${onewin_compose_files[@]}" \
        --profile production --profile onewin config --quiet ||
      die 'the staged 1win Compose profile is invalid'
  fi
  [[ "$(find -P "$release/secrets" -mindepth 1 -maxdepth 1 -type f | wc -l)" -eq "${#required[@]}" ]] ||
    die 'the production secret directory contains an unexpected file'
  [[ -z "$(find -P "$release/secrets" -mindepth 1 -maxdepth 1 ! -type f -print -quit)" ]] ||
    die 'the production secret directory contains a non-file entry'
}

restore_legacy_telebirr_bridge() {
  local sha="$1" receipt="$STATE_ROOT/pending-$1.legacy-bridge" id
  if [[ ! -e "$receipt" && ! -L "$receipt" ]]; then return; fi
  [[ ! -L "$receipt" && -f "$receipt" && "$(stat --format='%U:%G:%a' "$receipt")" == 'root:root:600' ]] ||
    die 'the legacy TeleBirr bridge rollback receipt is unsafe'
  id="$(<"$receipt")"
  [[ "$id" =~ ^[0-9a-f]{12,64}$ ]] || die 'the legacy TeleBirr bridge rollback identity is malformed'
  [[ "$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' "$id")" == "$LEGACY_TELEBIRR_PROJECT" &&
    "$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.service" }}' "$id")" == 'telebirr-device-bridge' ]] ||
    die 'the legacy TeleBirr bridge rollback identity is not exact'
  start_if_stopped "$id"
  rm -f -- "$receipt"
}

quiesce_legacy_telebirr_bridge() {
  local sha="$1" receipt="$STATE_ROOT/pending-$1.legacy-bridge" id inspection
  [[ ! -e "$receipt" && ! -L "$receipt" ]] || die 'a legacy TeleBirr bridge rollback receipt already exists'
  id="$(container_for "$LEGACY_TELEBIRR_PROJECT" telebirr-device-bridge)"
  if ! container_running "$id"; then return; fi
  inspection="$(docker inspect "$id")"
  jq -e --arg project "$LEGACY_TELEBIRR_PROJECT" --arg network "$TELEBIRR_INGRESS_NETWORK" '
    length == 1 and
    .[0].Config.Labels["com.docker.compose.project"] == $project and
    .[0].Config.Labels["com.docker.compose.service"] == "telebirr-device-bridge" and
    .[0].State.Status == "running" and
    .[0].State.Health.Status == "healthy" and
    .[0].HostConfig.RestartPolicy.Name == "unless-stopped" and
    (.[0].NetworkSettings.Networks | has($network))
  ' <<<"$inspection" >/dev/null || die 'the legacy TeleBirr bridge is not safe to hand over'
  printf '%s\n' "$id" >"$receipt"
  chown root:root "$receipt"
  chmod 0600 "$receipt"
  stop_if_running "$id"
}

negative_telebirr_public_smoke() {
  local status route
  status="$(curl --http1.1 --silent --show-error --output /dev/null --write-out '%{http_code}' \
    --max-time 8 --request POST \
    --header 'Content-Type: application/vnd.fetanagent.telebirr-device-bridge+json' \
    --data '{}' "$TELEBIRR_PUBLIC_ORIGIN/v1/telebirr/device/enrollments:pair")"
  [[ "$status" == '401' ]] || die 'the production pairing route did not reject an unsigned request'
  for route in \
    '/v1/telebirr/device/assignments:poll' \
    '/v1/telebirr/device/heartbeat' \
    '/v1/telebirr/device/observations:upload'
  do
    status="$(curl --http1.1 --silent --show-error --output /dev/null --write-out '%{http_code}' \
      --max-time 8 --request POST \
      --header 'Content-Type: application/vnd.fetanagent.telebirr-device-bridge+json' \
      --data '{}' "$TELEBIRR_PUBLIC_ORIGIN$route")"
    [[ "$status" == '400' ]] || die 'a production device route did not reach the rejecting bridge'
  done
}

negative_receiver_sms_public_smoke() {
  local release="$1" status
  if ! grep -Fq "INTERNAL_RECEIVER_SMS_BRIDGE_ENABLED: 'true'" \
    "$release/compose.production.inert-maintenance.yaml"; then return; fi
  status="$(curl --http1.1 --silent --show-error --output /dev/null --write-out '%{http_code}' \
    --proto '=https' --tlsv1.2 --max-time 8 --request POST \
    --header 'Content-Type: application/vnd.fetanagent.receiver-sms-event.v1+json' \
    --header 'X-FetanAgent-Deployment-Target: production' \
    --data '{}' "$TELEBIRR_PUBLIC_ORIGIN/v1/receiver-sms/events:upload")"
  [[ "$status" == '400' ]] || die 'the SMS upload route did not reach the rejecting bridge'
  status="$(curl --http1.1 --silent --show-error --output /dev/null --write-out '%{http_code}' \
    --proto '=https' --tlsv1.2 --max-time 8 --request POST \
    --header 'Content-Type: application/vnd.fetanagent.receiver-sms-event.v1+json' \
    --data '{}' "$TELEBIRR_PUBLIC_ORIGIN/v1/receiver-sms/events:upload")"
  [[ "$status" == '404' ]] || die 'an SMS upload without a production target reached the bridge'
}

negative_no_money_public_smoke() {
  local release="$1" status
  if ! grep -Fq "INTERNAL_ROUTINE_NO_MONEY_BRIDGE_ENABLED: 'true'" \
    "$release/compose.production.inert-maintenance.yaml"; then return; fi
  status="$(curl --http1.1 --silent --show-error --output /dev/null --write-out '%{http_code}' \
    --proto '=https' --tlsv1.2 --max-time 8 --request POST \
    --header 'Content-Type: application/vnd.fetanagent.telebirr-routine-no-money.v1+json' \
    --header 'X-FetanAgent-Deployment-Target: production' \
    --data '{}' "$TELEBIRR_PUBLIC_ORIGIN/v1/telebirr/routine/assignments:poll")"
  [[ "$status" == '400' ]] || die 'the no-money phone route did not reach the rejecting bridge'
  status="$(curl --http1.1 --silent --show-error --output /dev/null --write-out '%{http_code}' \
    --proto '=https' --tlsv1.2 --max-time 8 --request POST \
    --header 'Content-Type: application/vnd.fetanagent.telebirr-routine-no-money.v1+json' \
    --data '{}' "$TELEBIRR_PUBLIC_ORIGIN/v1/telebirr/routine/assignments:poll")"
  [[ "$status" == '404' ]] || die 'a no-money request without a production target reached the bridge'
}

negative_companion_public_smoke() {
  local release="$1" status route routine_status=503
  if ! grep -Fq '  production-companion-device-bridge:' "$release/compose.production.yaml"; then return; fi
  for route in \
    '/v1/companion/device/enrollments:pair' \
    '/v1/companion/device/lookup-assignments:poll' \
    '/v1/companion/device/lookup-results:submit' \
    '/v2/companion/device/execution-assignments:poll' \
    '/v2/companion/device/execution-authorities:consume' \
    '/v2/companion/device/execution-results:submit' \
    '/v2/companion/device/execution-status:query'
  do
    status="$(curl --http1.1 --silent --show-error --output /dev/null --write-out '%{http_code}' \
      --proto '=https' --tlsv1.2 --max-time 8 --request POST \
      --header 'Content-Type: application/vnd.fetanagent.companion-device-bridge+json' \
      --header 'Accept: application/vnd.fetanagent.companion-device-bridge+json' \
      --data '{}' "https://device.fetanagent.com$route")"
    [[ "$status" == '401' ]] || die 'a production companion route did not reject an unsigned request'
  done
  if routine_deposits_enabled_for_release "$release"; then routine_status=400; fi
  status="$(curl --http1.1 --silent --show-error --output /dev/null --write-out '%{http_code}' \
    --proto '=https' --tlsv1.2 --max-time 8 --request POST \
    --header 'Content-Type: application/vnd.fetanagent.companion-device-bridge+json' \
    --header 'Accept: application/vnd.fetanagent.companion-device-bridge+json' \
    --data '{}' "https://device.fetanagent.com/v3/companion/device/routine-deposits:command")"
  [[ "$status" == "$routine_status" ]] ||
    die 'the production routine-deposit route did not match its guarded deployment state'
}

# A predecessor with the historical three-second Docker API probe may time out
# while its authenticated catalog is ready. Accept only that exact probe shape
# with a fresh bounded HTTP 200; other services still need Docker's healthy state.
predecessor_api_timeout_only() {
  local sha="$1" id="$2" inspection probe
  [[ "$sha" == "$HISTORICAL_THREE_SECOND_API_SHA" ]] || return 1
  inspection="$(docker inspect "$id")" || return 1
  probe="fetch('http://127.0.0.1:3000/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
  jq -e --arg sha "$sha" --arg probe "$probe" '
    length == 1 and
    .[0].Config.Labels["com.docker.compose.project"] == "fetanagent-production" and
    .[0].Config.Labels["com.docker.compose.service"] == "api" and
    .[0].Config.Labels["org.opencontainers.image.revision"] == $sha and
    .[0].State.Status == "running" and
    .[0].State.Health.Status == "unhealthy" and
    .[0].State.Health.FailingStreak >= 4 and
    .[0].Config.Healthcheck.Timeout == 3000000000 and
    .[0].Config.Healthcheck.Test == ["CMD", "node", "-e", $probe] and
    (.[0].State.Health.Log | length) >= 4 and
    (.[0].State.Health.Log[-4:] | all(.[];
      .ExitCode == -1 and .Output == "Health check exceeded timeout (3s)"))
  ' <<<"$inspection" >/dev/null || return 1
  timeout 12s docker exec "$id" node -e \
    "fetch('http://127.0.0.1:3000/readyz',{signal:AbortSignal.timeout(9000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" \
    >/dev/null 2>&1
}

rollback_transition() {
  local sha="$1" release="$2" previous=''
  validate_rollback_transition "$sha" "$release"
  previous="$ROLLBACK_PREVIOUS"
  require_no_other_telegram_bot at-most-one
  compose_release "$release" down --remove-orphans --timeout 30 >/dev/null 2>&1 || true
  require_no_other_telegram_bot none
  restore_onewin_marker_for_rollback "$sha" "$previous"
  restore_routine_marker_for_rollback "$sha" "$previous"
  if [[ -n "$previous" ]]; then
    compose_release "$previous" up --detach --no-build --wait --wait-timeout 120
    require_no_other_telegram_bot exactly-one
    ln -sfn -- "$previous" "$CURRENT_LINK.next"
    mv -Tf -- "$CURRENT_LINK.next" "$CURRENT_LINK"
  else
    rm -f -- "$CURRENT_LINK"
    printf '%s\n' 'No production predecessor exists; the failed release remains stopped for explicit recovery.' >&2
  fi
  restore_legacy_telebirr_bridge "$sha"
}

rollback_onewin_start() {
  local release="$1"
  trap - ERR
  set +e
  compose_release "$release" stop onewin-cbe-bank-lookup onewin-cbe-bank-settlement \
    onewin-receiver-sms-settlement onewin-credit >/dev/null 2>&1
  compose_release "$release" rm --force onewin-cbe-bank-lookup onewin-cbe-bank-settlement \
    onewin-receiver-sms-settlement onewin-credit >/dev/null 2>&1
  rm -f -- "$ONEWIN_MARKER"
  compose_release "$release" up --detach --no-build --wait --wait-timeout 120 \
    api bot >/dev/null 2>&1
  die '1win startup failed; the base API and Telegram bot restoration was attempted'
}

restore_onewin_stop() {
  local release="$1" sha="${1##*/}"
  trap - ERR
  set +e
  if [[ ! -e "$ONEWIN_MARKER" && ! -L "$ONEWIN_MARKER" ]]; then
    bind_onewin_marker "$sha"
  fi
  compose_release "$release" up --detach --no-build --wait --wait-timeout 120 \
    onewin-cbe-bank-lookup onewin-cbe-bank-settlement \
    onewin-receiver-sms-settlement onewin-credit api bot >/dev/null 2>&1
  die '1win stop failed; the 1win worker and customer-flow restoration was attempted'
}

# Hold the same host lock throughout activation, including its internal ERR rollback.
case "${1:-}" in
  preflight|prepare-incoming|cleanup-incoming|install|activate|finalize|rollback|stop|check-rollback|onewin-start|onewin-stop)
    acquire_operation_lock
    ;;
esac

case "${1:-}" in
  verify)
    [[ $# -eq 2 && "$2" =~ ^[0-9a-f]{64}$ ]] || die 'verify requires one SHA-256 digest'
    [[ "$(sha256sum "$HELPER_PATH" | cut -d ' ' -f 1)" == "$2" ]] || die 'installed helper digest mismatch'
    ;;

  preflight)
    [[ $# -eq 2 ]] || die 'preflight requires the expected image-bundle byte count'
    [[ "$2" =~ ^[1-9][0-9]*$ ]] || die 'the image-bundle byte count is invalid'
    command -v docker >/dev/null
    docker compose version >/dev/null
    docker network inspect fetanagent-companion-device-ingress >/dev/null
    docker network inspect fetanagent-telebirr-device-ingress >/dev/null
    install -d -m 0700 -o root -g root "$ROOT" "$RELEASE_ROOT" "$STATE_ROOT"
    available="$(df --output=avail --block-size=1 "$ROOT" | tail -n 1 | tr -d ' ')"
    [[ "$available" =~ ^[0-9]+$ && "$available" -gt $((2 * $2 + 1073741824)) ]] ||
      die 'insufficient storage for a sealed production release and rollback margin'
    ;;

  current-state)
    [[ $# -eq 1 ]] || die 'current-state accepts no arguments'
    if [[ -L "$CURRENT_LINK" ]]; then
      release="$(readlink -f -- "$CURRENT_LINK")"
      [[ "$release" == "$RELEASE_ROOT/"* && ! -L "$release" && -d "$release" ]] ||
        die 'the current production release link is unsafe'
      require_release "$(<"$release/.release-sha")" >/dev/null
      printf 'present\n'
    elif [[ -e "$CURRENT_LINK" ]]; then
      die 'the current production release marker is unsafe'
    else
      for service in owner-control customer-web api beta-admission bot cbe-bank-lookup cbe-bank-settlement telebirr-assignment-broker telebirr-device-state-broker telebirr-device-bridge production-companion-device-bridge gateway; do
        [[ -z "$(container_for "$PROJECT_NAME" "$service")" ]] ||
          die 'production containers exist without a current release marker'
      done
      printf 'absent\n'
    fi
    ;;

  current-sha)
    [[ $# -eq 1 && -L "$CURRENT_LINK" ]] || die 'current-sha requires a running production release'
    release="$(readlink -f -- "$CURRENT_LINK")" || die 'the current release link is unsafe'
    sha="${release##*/}"
    [[ "$release" == "$(require_release "$sha")" ]] ||
      die 'the current release link is outside the sealed production release'
    printf '%s\n' "$sha"
    ;;

  check-release-mode)
    [[ $# -eq 3 ]] || die 'check-release-mode requires an exact commit SHA and deployment mode'
    sha="$2"
    requested_mode="$3"
    require_sha "$sha"
    case "$requested_mode" in
      operational|shadow-review|inert-maintenance) ;;
      *) die 'the requested runtime deployment mode is invalid' ;;
    esac
    release="$(release_dir "$sha")"
    if [[ -e "$release" || -L "$release" ]]; then
      release="$(require_release "$sha")"
      [[ "$(release_deployment_mode "$release")" == "$requested_mode" ]] ||
        die 'the exact commit is sealed in another deployment mode; prepare a separately reviewed release'
      [[ ! -L "$CURRENT_LINK" || "$(readlink -f -- "$CURRENT_LINK")" != "$release" ]] ||
        die 'the requested release is already current; inspect status instead of redeploying it'
    fi
    ;;

  prepare-incoming)
    [[ $# -eq 2 ]] || die 'prepare-incoming requires one exact commit SHA'
    sha="$2"
    require_sha "$sha"
    incoming="/tmp/fetanagent-production-$sha"
    if [[ -e "$incoming" || -L "$incoming" ]]; then
      [[ ! -L "$incoming" && -d "$incoming" && "$(realpath -- "$incoming")" == "$incoming" &&
        "$(stat --format='%U:%G:%a' "$incoming")" == 'fetanagent-admin:fetanagent-admin:700' ]] ||
        die 'an unsafe incoming production path already exists'
      rm -rf -- "$incoming"
    fi
    install -d -m 0700 -o fetanagent-admin -g fetanagent-admin "$incoming"
    ;;

  cleanup-incoming)
    [[ $# -eq 2 ]] || die 'cleanup-incoming requires one exact commit SHA'
    sha="$2"
    require_sha "$sha"
    incoming="/tmp/fetanagent-production-$sha"
    if [[ -e "$incoming" || -L "$incoming" ]]; then
      [[ ! -L "$incoming" && -d "$incoming" && "$(realpath -- "$incoming")" == "$incoming" &&
        "$(stat --format='%U:%G:%a' "$incoming")" == 'fetanagent-admin:fetanagent-admin:700' ]] ||
        die 'the incoming production path is unsafe and was not removed'
      rm -rf -- "$incoming"
    fi
    ;;

  install)
    [[ $# -eq 4 ]] || die 'install requires commit SHA, image tag, and incoming directory'
    sha="$2"
    tag="$3"
    incoming="$4"
    require_sha "$sha"
    require_tag "$tag"
    [[ "$tag" == "${sha:0:12}" ]] || die 'the image tag does not match the commit SHA'
    [[ "$incoming" == "/tmp/fetanagent-production-$sha" ]] || die 'the incoming path is not exact'
    [[ ! -L "$incoming" && -d "$incoming" && "$(realpath -- "$incoming")" == "$incoming" ]] ||
      die 'the incoming release directory is unsafe'
    [[ "$(stat --format='%U:%G:%a' "$incoming")" == 'fetanagent-admin:fetanagent-admin:700' ]] ||
      die 'the incoming release owner or mode is wrong'
    [[ ! -L "$incoming/runtime-deployment-mode" &&
      -f "$incoming/runtime-deployment-mode" &&
      "$(stat --format='%s' "$incoming/runtime-deployment-mode")" -le 64 ]] ||
      die 'the incoming runtime deployment-mode marker is absent or unsafe'
    deployment_mode="$(<"$incoming/runtime-deployment-mode")"
    case "$deployment_mode" in
      operational|shadow-review|inert-maintenance) ;;
      *) die 'the incoming runtime deployment mode is invalid' ;;
    esac
    [[ ! -L "$incoming/compose.production.shadow-review.yaml" &&
      -f "$incoming/compose.production.shadow-review.yaml" &&
      -s "$incoming/compose.production.shadow-review.yaml" ]] ||
      die 'the incoming shadow-review production overlay is absent or unsafe'
    [[ ! -L "$incoming/compose.production.inert-maintenance.yaml" &&
      -f "$incoming/compose.production.inert-maintenance.yaml" &&
      -s "$incoming/compose.production.inert-maintenance.yaml" ]] ||
      die 'the incoming inert-maintenance production overlay is absent or unsafe'
    [[ ! -L "$incoming/compose.production.routine-deposits.yaml" &&
      -f "$incoming/compose.production.routine-deposits.yaml" &&
      -s "$incoming/compose.production.routine-deposits.yaml" ]] ||
      die 'the incoming routine-deposit production overlay is absent or unsafe'
    release="$RELEASE_ROOT/$sha"
    if [[ -e "$release" || -L "$release" ]]; then
      [[ ! -L "$release" && -d "$release" && "$(<"$release/.release-sha")" == "$sha" &&
        "$(<"$release/.image-tag")" == "$tag" ]] || die 'an unsafe conflicting release already exists'
      [[ "$(release_deployment_mode "$release")" == "$deployment_mode" ]] ||
        die 'the exact commit already exists with a different deployment mode'
      if [[ -f "$incoming/compose.production.onewin.yaml" ]]; then
        [[ -f "$release/compose.production.onewin.yaml" ]] ||
          die 'the exact commit already exists without the staged 1win package'
      else
        [[ ! -e "$release/compose.production.onewin.yaml" ]] ||
          die 'the exact commit already exists with a staged 1win package'
      fi
      if [[ -f "$incoming/compose.production.onewin-customer-flow.yaml" ]]; then
        [[ -f "$release/compose.production.onewin-customer-flow.yaml" ]] ||
          die 'the exact commit already exists without the staged 1win customer flow'
      else
        [[ ! -e "$release/compose.production.onewin-customer-flow.yaml" ]] ||
          die 'the exact commit already exists with a staged 1win customer flow'
      fi
      rm -rf -- "$incoming"
      verify_release_files "$release"
      verify_images "$sha" "$tag" "$release"
      exit 0
    fi
    local_count="$(find -P "$incoming" -mindepth 1 -maxdepth 1 -type f | wc -l)"
    expected_count=35
    if grep -Fq "INTERNAL_OWNER_FULL_PAYMENT_IDENTIFIERS_ENABLED: 'true'" \
      "$incoming/compose.production.yaml"; then
      expected_count=$((expected_count + 1))
      [[ ! -L "$incoming/receiver-sms-owner-display-encryption-master" &&
        -f "$incoming/receiver-sms-owner-display-encryption-master" &&
        -s "$incoming/receiver-sms-owner-display-encryption-master" ]] ||
        die 'the Owner SMS display key is missing'
    fi
    if grep -Fq "BOT_SCREENSHOT_REFERENCE_READER_ENABLED: 'true'" \
      "$incoming/compose.production.yaml"; then
      expected_count=$((expected_count + 1))
      [[ ! -L "$incoming/bot-screenshot-reference-model-access-key" &&
        -f "$incoming/bot-screenshot-reference-model-access-key" &&
        -s "$incoming/bot-screenshot-reference-model-access-key" ]] ||
        die 'the screenshot model access key is missing'
    fi
    if grep -Fq '  beta-admission:' "$incoming/compose.production.yaml"; then
      expected_count=$((expected_count + 4))
    fi
    if [[ "$deployment_mode" == 'operational' || "$deployment_mode" == 'shadow-review' ]]; then
      expected_count=$((expected_count + 4))
      for name in \
        telebirr-assignment-database-url \
        telebirr-assignment-runtime-manifest.v1.json \
        telebirr-assignment-signer.pkcs8.der \
        telebirr-reference-opening-key.v1.json
      do
        [[ ! -L "$incoming/$name" && -f "$incoming/$name" && -s "$incoming/$name" ]] ||
          die "the operational production bundle is missing $name"
      done
    elif grep -Fq "INTERNAL_ROUTINE_NO_MONEY_BROKER_ENABLED: 'true'" \
      "$incoming/compose.production.inert-maintenance.yaml"; then
      expected_count=$((expected_count + 4))
      for name in \
        routine-no-money-database-url \
        routine-no-money-lookup-signer.pkcs8.der \
        routine-no-money-lookup-signer.v1.json \
        telebirr-reference-opening-key.v1.json
      do
        [[ ! -L "$incoming/$name" && -f "$incoming/$name" && -s "$incoming/$name" ]] ||
          die "the routine no-money bundle is missing $name"
      done
      if grep -Fq "INTERNAL_ROUTINE_PAID_POLL_BROKER_ENABLED: 'true'" \
        "$incoming/compose.production.inert-maintenance.yaml"; then
        expected_count=$((expected_count + 1))
        [[ ! -L "$incoming/routine-paid-poll-database-url" &&
          -f "$incoming/routine-paid-poll-database-url" &&
          -s "$incoming/routine-paid-poll-database-url" ]] ||
          die 'the routine paid poll database URL is missing'
      else
        [[ ! -e "$incoming/routine-paid-poll-database-url" &&
          ! -L "$incoming/routine-paid-poll-database-url" ]] ||
          die 'the inert bundle unexpectedly contains a paid poll credential'
      fi
      if grep -Fq "INTERNAL_ROUTINE_PAID_SETTLEMENT_WORKER_ENABLED: 'true'" \
        "$incoming/compose.production.inert-maintenance.yaml"; then
        expected_count=$((expected_count + 1))
        [[ ! -L "$incoming/routine-paid-settlement-database-url" &&
          -f "$incoming/routine-paid-settlement-database-url" &&
          -s "$incoming/routine-paid-settlement-database-url" ]] ||
          die 'the isolated paid settlement database URL is missing'
      else
        [[ ! -e "$incoming/routine-paid-settlement-database-url" &&
          ! -L "$incoming/routine-paid-settlement-database-url" ]] ||
          die 'the inert bundle unexpectedly contains a paid settlement credential'
      fi
      if grep -Fq "INTERNAL_RECEIVER_SMS_BROKER_ENABLED: 'true'" \
        "$incoming/compose.production.inert-maintenance.yaml"; then
        ! grep -Fq "INTERNAL_ROUTINE_PAID_POLL_BROKER_ENABLED: 'true'" \
          "$incoming/compose.production.inert-maintenance.yaml" ||
          die 'the receipt poll cannot share the SMS broker'
        ! grep -Fq "INTERNAL_ROUTINE_PAID_SETTLEMENT_WORKER_ENABLED: 'true'" \
          "$incoming/compose.production.inert-maintenance.yaml" ||
          die 'paid settlement cannot share the no-money SMS recovery overlay'
        expected_count=$((expected_count + 2))
        for name in receiver-sms-ingest-database-url receiver-sms-settlement-database-url; do
          [[ ! -L "$incoming/$name" && -f "$incoming/$name" && -s "$incoming/$name" ]] ||
            die "the SMS production bundle is missing $name"
        done
      fi
      for name in \
        telebirr-assignment-database-url \
        telebirr-assignment-runtime-manifest.v1.json \
        telebirr-assignment-signer.pkcs8.der
      do
        [[ ! -e "$incoming/$name" && ! -L "$incoming/$name" ]] ||
          die "the inert production bundle unexpectedly contains $name"
      done
    elif grep -Fq "INTERNAL_RECEIVER_SMS_BROKER_ENABLED: 'true'" \
      "$incoming/compose.production.inert-maintenance.yaml"; then
      expected_count=$((expected_count + 2))
      for name in receiver-sms-ingest-database-url receiver-sms-settlement-database-url; do
        [[ ! -L "$incoming/$name" && -f "$incoming/$name" && -s "$incoming/$name" ]] ||
          die "the SMS production bundle is missing $name"
      done
      for name in routine-no-money-database-url routine-paid-poll-database-url \
        routine-paid-settlement-database-url routine-no-money-lookup-signer.pkcs8.der \
        routine-no-money-lookup-signer.v1.json telebirr-reference-opening-key.v1.json; do
        [[ ! -e "$incoming/$name" && ! -L "$incoming/$name" ]] ||
          die "the SMS bundle unexpectedly contains $name"
      done
    else
      for name in \
        telebirr-assignment-database-url \
        telebirr-assignment-runtime-manifest.v1.json \
        telebirr-assignment-signer.pkcs8.der \
        telebirr-reference-opening-key.v1.json
      do
        [[ ! -e "$incoming/$name" && ! -L "$incoming/$name" ]] ||
          die "the inert production bundle unexpectedly contains $name"
      done
    fi
    if grep -Fq '  production-companion-device-bridge:' "$incoming/compose.production.yaml"; then
      expected_count=$((expected_count + 5))
    fi
    if [[ -e "$incoming/compose.production.onewin.yaml" ||
          -L "$incoming/compose.production.onewin.yaml" ]]; then
      [[ ! -L "$incoming/compose.production.onewin.yaml" &&
        -f "$incoming/compose.production.onewin.yaml" &&
        -s "$incoming/compose.production.onewin.yaml" ]] ||
        die 'the incoming 1win overlay is unsafe'
      expected_count=$((expected_count + 6))
      for name in onewin-cbe-bank-lookup-database-url \
        onewin-cbe-bank-settlement-database-url \
        onewin-receiver-sms-settlement-database-url \
        onewin-credit-database-url onewin-credit-api-key; do
        [[ ! -L "$incoming/$name" && -f "$incoming/$name" &&
          -s "$incoming/$name" ]] || die 'the incoming 1win secret is missing'
      done
    fi
    if [[ -e "$incoming/compose.production.onewin-customer-flow.yaml" ||
          -L "$incoming/compose.production.onewin-customer-flow.yaml" ]]; then
      [[ -f "$incoming/compose.production.onewin.yaml" &&
        ! -L "$incoming/compose.production.onewin-customer-flow.yaml" &&
        -f "$incoming/compose.production.onewin-customer-flow.yaml" &&
        -s "$incoming/compose.production.onewin-customer-flow.yaml" &&
        "$(sha256sum "$incoming/compose.production.onewin-customer-flow.yaml" | cut -d ' ' -f 1)" == '3dfa4e4ef4d56a5b81d5a96bdf2b56e48efce0d9f0c0b222f65152f00c358095' ]] ||
        die 'the incoming 1win customer-flow overlay is unsafe or modified'
      expected_count=$((expected_count + 1))
    fi
    [[ "$local_count" -eq "$expected_count" && -z "$(find -P "$incoming" -mindepth 1 -maxdepth 1 ! -type f -print -quit)" ]] ||
      die "the incoming production bundle shape is wrong (files=$local_count expected=$expected_count)"
    [[ -s "$incoming/fetanagent-production-images.tar" && -s "$incoming/compose.production.yaml" &&
      -s "$incoming/telebirr-assignment-signer-key-id" ]] || die 'the incoming production contract is incomplete'
    install -d -m 0700 "$incoming/secrets"
    for file in "$incoming"/*; do
      case "${file##*/}" in
        fetanagent-production-images.tar|compose.production.yaml|compose.production.companion-execution-v2.yaml|compose.production.routine-deposits.yaml|compose.production.shadow-review.yaml|compose.production.inert-maintenance.yaml|compose.production.onewin.yaml|compose.production.onewin-customer-flow.yaml|runtime-deployment-mode|telebirr-assignment-signer-key-id|secrets) ;;
        *) mv -- "$file" "$incoming/secrets/" ;;
      esac
    done
    printf '%s\n' "$sha" >"$incoming/.release-sha"
    printf '%s\n' "$tag" >"$incoming/.image-tag"
    chown -R root:root "$incoming"
    chmod 0700 "$incoming" "$incoming/secrets"
    chown 10001:10001 "$incoming/secrets"/*
    chmod 0400 "$incoming/secrets"/*
    chown root:root \
      "$incoming/secrets/supabase-ca.crt" \
      "$incoming/secrets/cbe-deposit-reference-key-profile.v1.json" \
      "$incoming/secrets/deposit-proof-reference-profile.v2.json" \
      "$incoming/secrets/owner-cbe-birr-receiver-lookup-profile.v2.json" \
      "$incoming/secrets/telebirr-assignment.spki.der" \
      "$incoming/secrets/telebirr-bridge-runtime-manifest.v1.json"
    chmod 0444 \
      "$incoming/secrets/supabase-ca.crt" \
      "$incoming/secrets/cbe-deposit-reference-key-profile.v1.json" \
      "$incoming/secrets/deposit-proof-reference-profile.v2.json" \
      "$incoming/secrets/owner-cbe-birr-receiver-lookup-profile.v2.json" \
      "$incoming/secrets/telebirr-assignment.spki.der" \
      "$incoming/secrets/telebirr-bridge-runtime-manifest.v1.json"
    chmod 0444 "$incoming/compose.production.yaml" \
      "$incoming/compose.production.companion-execution-v2.yaml" \
      "$incoming/compose.production.routine-deposits.yaml" \
      "$incoming/compose.production.shadow-review.yaml" \
      "$incoming/compose.production.inert-maintenance.yaml" \
      "$incoming/runtime-deployment-mode" \
      "$incoming/telebirr-assignment-signer-key-id" \
      "$incoming/.release-sha" "$incoming/.image-tag"
    if [[ -f "$incoming/compose.production.onewin.yaml" ]]; then
      chmod 0444 "$incoming/compose.production.onewin.yaml"
    fi
    if [[ -f "$incoming/compose.production.onewin-customer-flow.yaml" ]]; then
      chmod 0444 "$incoming/compose.production.onewin-customer-flow.yaml"
    fi
    if grep -Fq '  production-companion-device-bridge:' "$incoming/compose.production.yaml"; then
      chown root:root "$incoming/secrets/companion-bridge-runtime-manifest.v2.json"
      chown root:root "$incoming/secrets/companion-bridge-runtime-manifest.v3.json"
      chmod 0444 "$incoming/secrets/companion-bridge-runtime-manifest.v2.json" \
        "$incoming/secrets/companion-bridge-runtime-manifest.v3.json"
    fi
    mv -- "$incoming" "$release"
    verify_release_files "$release"
    docker load --input "$release/fetanagent-production-images.tar" >/dev/null
    rm -f -- "$release/fetanagent-production-images.tar"
    verify_images "$sha" "$tag" "$release"
    ;;

  activate)
    [[ $# -ge 2 && $# -le 4 ]] ||
      die 'activate requires one exact commit SHA and reviewed marker handoffs'
    sha="$2"
    carry_routine_marker=false
    carry_onewin_marker=false
    shift 2
    for marker_option in "$@"; do
      case "$marker_option" in
        carry-routine-marker)
          [[ "$carry_routine_marker" == false ]] || die 'duplicate routine marker handoff'
          carry_routine_marker=true ;;
        carry-onewin-marker)
          [[ "$carry_onewin_marker" == false ]] || die 'duplicate 1win marker handoff'
          carry_onewin_marker=true ;;
        *) die 'unreviewed release marker handoff' ;;
      esac
    done
    release="$(require_release "$sha")"
    previous_file="$STATE_ROOT/pending-$sha.previous"
    [[ ! -e "$previous_file" && ! -L "$previous_file" ]] ||
      die 'a pending activation already exists; inspect its rollback boundary before retrying'
    previous=''
    if [[ -L "$CURRENT_LINK" ]]; then
      previous="$(readlink -f -- "$CURRENT_LINK")"
      [[ "$previous" == "$(require_release "${previous##*/}")" ]] ||
        die 'the current production release link is unsafe'
      [[ "$previous" != "$release" ]] ||
        die 'the requested release is already current; use status instead of reactivating it'
    elif [[ -e "$CURRENT_LINK" ]]; then
      die 'the current production release marker is unsafe'
    fi
    if [[ -e "$ONEWIN_MARKER" || -L "$ONEWIN_MARKER" ]]; then
      [[ "$carry_onewin_marker" == true && -n "$previous" ]] ||
        die 'an active 1win profile requires a reviewed handoff'
      onewin_enabled_for_release "$previous" ||
        die 'the active 1win marker does not match the predecessor'
    else
      [[ "$carry_onewin_marker" == false ]] || die 'no 1win profile exists to carry'
    fi
    # The protected main workflow arms the database credit drain and waits for
    # idle before requesting this exact marker handoff. Keep that marker and
    # its predecessor receipt bound to the activation rollback boundary.
    tag="$(<"$release/.image-tag")"
    verify_release_files "$release"
    verify_images "$sha" "$tag" "$release"
    require_no_other_telegram_bot at-most-one
    printf '%s\n' "$previous" >"$previous_file"
    trap 'rollback_transition "$sha" "$release"' ERR
    if [[ "$carry_routine_marker" == true ]]; then
      handoff_routine_marker "$sha" "$previous" "$release"
    fi
    if [[ "$carry_onewin_marker" == true ]]; then
      handoff_onewin_marker "$sha" "$previous" "$release"
    fi
    compose_release "$release" config --quiet
    core_services=(owner-control customer-web api telebirr-assignment-broker telebirr-device-state-broker)
    if grep -Fq '  cbe-bank-lookup:' "$release/compose.production.yaml"; then
      core_services+=(cbe-bank-lookup cbe-bank-settlement)
    fi
    if grep -Fq '  beta-admission:' "$release/compose.production.yaml"; then
      core_services+=(beta-admission)
    fi
    if [[ "$carry_onewin_marker" == true ]]; then
      core_services+=(onewin-cbe-bank-lookup onewin-cbe-bank-settlement
        onewin-receiver-sms-settlement onewin-credit)
    fi
    start_release_services_with_session_handoff_retry "$release" "${core_services[@]}"
    if [[ "$(release_deployment_mode "$release")" == 'inert-maintenance' ]] &&
      grep -Fq "INTERNAL_ROUTINE_PAID_SETTLEMENT_WORKER_ENABLED: 'true'" \
        "$release/compose.production.inert-maintenance.yaml"; then
      start_release_services_with_session_handoff_retry "$release" routine-paid-settlement
    fi
    verify_api_financial_mode_for_release "$release"
    quiesce_legacy_telebirr_bridge "$sha"
    compose_release "$release" up --detach --no-build --wait --wait-timeout 120 \
      telebirr-device-bridge
    if grep -Fq '  production-companion-device-bridge:' "$release/compose.production.yaml"; then
      start_release_services_with_session_handoff_retry "$release" production-companion-device-bridge
    fi
    require_no_other_telegram_bot at-most-one
    compose_release "$release" up --detach --no-build --wait --wait-timeout 120 bot gateway
    require_no_other_telegram_bot exactly-one
    owner_body="$(curl --fail --silent --show-error --proto '=https' --tlsv1.2 --max-time 15 https://owner.fetanagent.com/owner)"
    if ! grep -Fq 'Private production control' <<<"$owner_body"; then
      rollback_transition "$sha" "$release"
      trap - ERR
      die 'the public Owner page is not production-bound'
    fi
    negative_telebirr_public_smoke
    negative_receiver_sms_public_smoke "$release"
    negative_no_money_public_smoke "$release"
    negative_companion_public_smoke "$release"
    ln -sfn -- "$release" "$CURRENT_LINK.next"
    mv -Tf -- "$CURRENT_LINK.next" "$CURRENT_LINK"
    trap - ERR
    ;;

  status)
    [[ $# -eq 2 ]] || die 'status requires one exact commit SHA'
    sha="$2"
    release="$(require_release "$sha")"
    [[ -L "$CURRENT_LINK" && "$(readlink -f -- "$CURRENT_LINK")" == "$release" ]] ||
      die 'the requested release is not current'
    tag="$(<"$release/.image-tag")"
    verify_images "$sha" "$tag" "$release"
    services=(owner-control customer-web api gateway)
    if grep -Fq '  cbe-bank-lookup:' "$release/compose.production.yaml"; then
      services+=(cbe-bank-lookup cbe-bank-settlement)
    fi
    if grep -Fq '  telebirr-assignment-broker:' "$release/compose.production.yaml"; then
      services=(owner-control customer-web api telebirr-assignment-broker telebirr-device-state-broker telebirr-device-bridge gateway)
      if grep -Fq '  cbe-bank-lookup:' "$release/compose.production.yaml"; then
        services+=(cbe-bank-lookup cbe-bank-settlement)
      fi
    fi
    if grep -Fq '  beta-admission:' "$release/compose.production.yaml"; then
      services+=(beta-admission)
    fi
    if grep -Fq '  production-companion-device-bridge:' "$release/compose.production.yaml"; then
      services+=(production-companion-device-bridge)
    fi
    if onewin_enabled_for_release "$release"; then
      services+=(onewin-cbe-bank-lookup onewin-cbe-bank-settlement
        onewin-receiver-sms-settlement onewin-credit)
    fi
    if [[ "$(release_deployment_mode "$release")" == 'inert-maintenance' ]] &&
      grep -Fq "INTERNAL_ROUTINE_PAID_SETTLEMENT_WORKER_ENABLED: 'true'" \
        "$release/compose.production.inert-maintenance.yaml"; then
      services+=(routine-paid-settlement)
    fi
    for service in "${services[@]}"; do
      id="$(container_for "$PROJECT_NAME" "$service")"
      container_running "$id" || die "$service is not running"
      if [[ "$(docker inspect --format '{{.State.Health.Status}}' "$id")" != 'healthy' ]]; then
        [[ "$service" == 'api' ]] && predecessor_api_timeout_only "$sha" "$id" ||
          die "$service is not healthy"
      fi
      [[ "$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$id")" == "$sha" ]] ||
        die "$service revision is wrong"
    done
    verify_api_financial_mode_for_release "$release"
    id="$(container_for "$PROJECT_NAME" bot)"
    container_running "$id" || die 'the Telegram bot is not running'
    require_no_other_telegram_bot exactly-one
    [[ "$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$id")" == "$sha" ]] ||
      die 'the Telegram bot revision is wrong'
    if grep -Fq 'apps/bot/dist/telegram-polling-healthcheck.js' "$release/compose.production.yaml"; then
      [[ "$(docker inspect --format '{{.State.Health.Status}}' "$id")" == 'healthy' ]] ||
        die 'the Telegram bot has no recent successful polling check'
    else
      printf '%s\n' 'Legacy release: Telegram polling health is unverified; only process and revision were checked.' >&2
    fi
    if onewin_enabled_for_release "$release"; then
      api_id="$(container_for "$PROJECT_NAME" api)"
      docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$api_id" |
        grep -Fxq 'INTERNAL_TELEGRAM_ONEWIN_CUSTOMER_FLOW_ENABLED=true' ||
        die 'the 1win API customer flow is not active'
      docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id" |
        grep -Fxq 'INTERNAL_TELEGRAM_ONEWIN_CUSTOMER_FLOW_ENABLED=true' ||
        die 'the 1win Telegram customer flow is not active'
      docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id" |
        grep -Fxq 'INTERNAL_TELEGRAM_ONEWIN_OUTCOME_NOTIFIER_ENABLED=true' ||
        die 'the 1win outcome notifier is not active'
    fi
    negative_telebirr_public_smoke
    negative_receiver_sms_public_smoke "$release"
    negative_companion_public_smoke "$release"
    ;;

  onewin-state)
    [[ $# -eq 2 ]] || die 'onewin-state requires one exact current commit SHA'
    sha="$2"
    release="$(require_release "$sha")"
    [[ -L "$CURRENT_LINK" && "$(readlink -f -- "$CURRENT_LINK")" == "$release" ]] ||
      die 'the requested 1win state does not belong to the current release'
    if onewin_enabled_for_release "$release"; then
      printf 'active\n'
    elif [[ -e "$ONEWIN_MARKER" || -L "$ONEWIN_MARKER" ]]; then
      die 'the 1win marker is bound to another release'
    else
      for service in onewin-cbe-bank-lookup onewin-cbe-bank-settlement \
        onewin-receiver-sms-settlement onewin-credit; do
        [[ -z "$(container_for "$PROJECT_NAME" "$service")" ]] ||
          die 'a 1win worker container remains after the profile became inactive'
      done
      for service in api bot; do
        id="$(container_for "$PROJECT_NAME" "$service")"
        [[ -n "$id" ]] || die "$service is missing while checking the inactive 1win profile"
        if docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id" |
          grep -Eq '^INTERNAL_TELEGRAM_ONEWIN_(CUSTOMER_FLOW|OUTCOME_NOTIFIER)_ENABLED=true$'; then
          die "$service still has the 1win customer-flow overlay while the profile is inactive"
        fi
      done
      printf 'inactive\n'
    fi
    ;;

  onewin-capacity)
    [[ $# -eq 2 ]] || die 'onewin-capacity requires one exact current commit SHA'
    sha="$2"
    release="$(require_release "$sha")"
    [[ -L "$CURRENT_LINK" && "$(readlink -f -- "$CURRENT_LINK")" == "$release" &&
      -f "$release/compose.production.onewin.yaml" &&
      -f "$release/compose.production.onewin-customer-flow.yaml" ]] ||
      die 'the exact current release lacks the sealed 1win package'
    onewin_capacity_preflight
    ;;

  onewin-start)
    [[ $# -eq 2 ]] || die 'onewin-start requires one exact current commit SHA'
    sha="$2"
    release="$(require_release "$sha")"
    [[ -L "$CURRENT_LINK" && "$(readlink -f -- "$CURRENT_LINK")" == "$release" &&
      ! -e "$ONEWIN_MARKER" && ! -L "$ONEWIN_MARKER" &&
      -f "$release/compose.production.onewin.yaml" &&
      -f "$release/compose.production.onewin-customer-flow.yaml" ]] ||
      die 'the current release is not eligible for first 1win activation'
    verify_release_files "$release"
    verify_images "$sha" "$(<"$release/.image-tag")" "$release"
    onewin_capacity_preflight
    for service in onewin-cbe-bank-lookup onewin-cbe-bank-settlement \
      onewin-receiver-sms-settlement onewin-credit; do
      [[ -z "$(container_for "$PROJECT_NAME" "$service")" ]] ||
        die 'a 1win container already exists; inspect before activation'
    done
    require_no_other_telegram_bot exactly-one
    bind_onewin_marker "$sha"
    trap 'rollback_onewin_start "$release"' ERR
    compose_release "$release" config --quiet
    start_release_services_with_session_handoff_retry "$release" \
      onewin-cbe-bank-lookup onewin-cbe-bank-settlement \
      onewin-receiver-sms-settlement onewin-credit
    compose_release "$release" up --detach --no-build --wait --wait-timeout 120 api
    compose_release "$release" up --detach --no-build --wait --wait-timeout 120 bot
    require_no_other_telegram_bot exactly-one
    for service in onewin-cbe-bank-lookup onewin-cbe-bank-settlement \
      onewin-receiver-sms-settlement onewin-credit api bot; do
      id="$(container_for "$PROJECT_NAME" "$service")"
      container_running "$id" || die 'a 1win activation service is not running'
      [[ "$(docker inspect --format '{{.State.Health.Status}}' "$id")" == 'healthy' ]] ||
        die 'a 1win activation service is not healthy'
    done
    trap - ERR
    ;;

  onewin-stop)
    [[ $# -eq 3 && "$3" == 'ROUTE_OFF_AND_WORK_DRAINED' ]] ||
      die 'onewin-stop requires the exact current commit and a reviewed off-and-drained preflight'
    sha="$2"
    release="$(require_release "$sha")"
    [[ -L "$CURRENT_LINK" && "$(readlink -f -- "$CURRENT_LINK")" == "$release" ]] ||
      die 'only the current 1win release can be stopped'
    onewin_enabled_for_release "$release" || die 'the 1win profile is not active'
    require_no_other_telegram_bot exactly-one
    trap 'restore_onewin_stop "$release"' ERR
    compose_release "$release" stop onewin-cbe-bank-lookup onewin-cbe-bank-settlement \
      onewin-receiver-sms-settlement onewin-credit
    rm -f -- "$ONEWIN_MARKER"
    compose_release "$release" up --detach --no-build --wait --wait-timeout 120 api bot
    require_no_other_telegram_bot exactly-one
    for service in onewin-cbe-bank-lookup onewin-cbe-bank-settlement \
      onewin-receiver-sms-settlement onewin-credit; do
      id="$(container_for "$PROJECT_NAME" "$service")"
      if [[ -n "$id" ]]; then
        [[ "$(docker inspect --format '{{.State.Running}}' "$id")" == 'false' ]] ||
          die 'a 1win worker continued running after stop'
        docker container rm -- "$id" >/dev/null
      fi
    done
    trap - ERR
    ;;

  finalize)
    [[ $# -eq 2 ]] || die 'finalize requires one exact commit SHA'
    sha="$2"
    release="$(require_release "$sha")"
    [[ -L "$CURRENT_LINK" && "$(readlink -f -- "$CURRENT_LINK")" == "$release" ]] ||
      die 'only the current production release can be finalized'
    routine_receipt="$STATE_ROOT/pending-$sha.routine-marker"
    onewin_receipt="$STATE_ROOT/pending-$sha.onewin-marker"
    if [[ -e "$routine_receipt" || -L "$routine_receipt" ]]; then
      previous_file="$STATE_ROOT/pending-$sha.previous"
      [[ ! -L "$previous_file" && -f "$previous_file" &&
        "$(stat --format='%u:%g:%a' "$previous_file")" == '0:0:600' ]] ||
        die 'the pending predecessor receipt is unsafe'
      previous="$(<"$previous_file")"
      previous_sha="${previous##*/}"
      [[ "$previous" == "$(require_release "$previous_sha")" &&
        ! -L "$routine_receipt" && -f "$routine_receipt" &&
        "$(stat --format='%u:%g:%a:%h' "$routine_receipt")" == '0:0:600:1' &&
        "$(<"$routine_receipt")" == "$previous_sha" ]] ||
        die 'the routine-deposit handoff receipt is unsafe'
      routine_deposits_enabled_for_release "$release" ||
        die 'the signed routine transport was not retained'
    fi
    if [[ -e "$onewin_receipt" || -L "$onewin_receipt" ]]; then
      previous_file="$STATE_ROOT/pending-$sha.previous"
      [[ ! -L "$previous_file" && -f "$previous_file" &&
        "$(stat --format='%u:%g:%a' "$previous_file")" == '0:0:600' ]] ||
        die 'the 1win predecessor receipt is unsafe'
      previous="$(<"$previous_file")"
      previous_sha="${previous##*/}"
      [[ "$previous" == "$(require_release "$previous_sha")" &&
        ! -L "$onewin_receipt" && -f "$onewin_receipt" &&
        "$(stat --format='%u:%g:%a:%h' "$onewin_receipt")" == '0:0:600:1' &&
        "$(<"$onewin_receipt")" == "$previous_sha" ]] ||
        die 'the 1win handoff receipt is unsafe'
      onewin_enabled_for_release "$release" || die 'the 1win runtime was not retained'
    fi
    id="$(container_for "$PROJECT_NAME" beta-admission)"
    if [[ -n "$id" ]] && ! grep -Fq '  beta-admission:' "$release/compose.production.yaml"; then
      stop_if_running "$id"
      docker container rm -- "$id" >/dev/null
    fi
    for service in telebirr-device-bridge telebirr-device-state-broker telebirr-assignment-broker; do
      stop_if_running "$(container_for "$LEGACY_TELEBIRR_PROJECT" "$service")"
    done
    rm -f -- "$STATE_ROOT/pending-$sha.legacy-bridge"
    rm -f -- "$STATE_ROOT/pending-$sha.previous"
    # Retain the handoff receipt through every fallible cleanup operation so
    # an ERR-triggered workflow rollback can still restore the old marker.
    if [[ -e "$routine_receipt" || -L "$routine_receipt" ]]; then
      rm -f -- "$routine_receipt"
    fi
    if [[ -e "$onewin_receipt" || -L "$onewin_receipt" ]]; then
      rm -f -- "$onewin_receipt"
    fi
    ;;

  rollback)
    [[ $# -eq 2 ]] || die 'rollback requires one exact commit SHA'
    sha="$2"
    release="$(require_release "$sha")"
    previous_file="$STATE_ROOT/pending-$sha.previous"
    if [[ -e "$previous_file" || -L "$previous_file" ]]; then
      rollback_transition "$sha" "$release"
      rm -f -- "$previous_file"
    elif [[ -L "$CURRENT_LINK" ]]; then
      current="$(readlink -f -- "$CURRENT_LINK")"
      [[ "$current" == "$RELEASE_ROOT/"* && -d "$current" ]] ||
        die 'the current production release link is unsafe'
      [[ "$current" != "$release" ]] ||
        die 'a finalized production release cannot be rolled back without a pending predecessor'
    elif [[ -e "$CURRENT_LINK" ]]; then
      die 'the current production release marker is unsafe'
    fi
    ;;

  check-rollback)
    [[ $# -eq 2 ]] || die 'check-rollback requires one exact commit SHA'
    sha="$2"
    release="$(require_release "$sha")"
    validate_rollback_transition "$sha" "$release"
    printf '%s\n' 'The pending rollback boundary is valid; no services or receipts were changed.'
    ;;

  stop)
    [[ $# -eq 1 ]] || die 'stop accepts no arguments'
    [[ ! -e "$ONEWIN_MARKER" && ! -L "$ONEWIN_MARKER" ]] ||
      die 'an active 1win profile requires the guarded 1win profile stop first'
    if [[ -L "$CURRENT_LINK" ]]; then
      release="$(readlink -f -- "$CURRENT_LINK")"
      [[ "$release" == "$RELEASE_ROOT/"* && -d "$release" ]] || die 'the current release link is unsafe'
      compose_release "$release" down --remove-orphans --timeout 30
      rm -f -- "$CURRENT_LINK"
    elif [[ -e "$CURRENT_LINK" ]]; then
      die 'the current release marker is unsafe'
    fi
    ;;

  *)
    die 'expected verify, preflight, current-state, current-sha, check-release-mode, prepare-incoming, cleanup-incoming, install, activate, status, finalize, rollback, check-rollback, stop, or a guarded 1win operation'
    ;;
esac
