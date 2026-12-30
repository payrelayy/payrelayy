#!/usr/bin/env bash
# One-use logical deletion of exact hosted staging assets on the production VM.
# Run only after the production v2 deploy helper has been rotated and attested.
# Production ingress networks, sealed releases, and H14/H19 provenance are outside scope.
set -euo pipefail
IFS=$'\n\t'
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077

readonly EXPECTED_DROPLET_ID='593344964'
readonly EXPECTED_RELEASE_SHA='62d2499bbe901862b9f4262d955f57c03baf392f'
readonly HELPER='/usr/local/sbin/fetanagent-production-deploy-helper-v2'
readonly HELPER_SHA256='0263922632b157fac3eb862c2445df71f1d8f3fd5461bb8cdcdba8a58ab8f292'
readonly HELPER_SUDOERS='/etc/sudoers.d/fetanagent-production-deploy-helper-v2'
readonly HELPER_SUDOERS_SHA256='3c0af9cdacd5f9837c21ea49b2f7234556f5f5692f9a2db7db9094beec309451'
readonly PRODUCTION_CURRENT='/srv/fetanagent/production/current'
readonly PRODUCTION_HELPER_LOCK='/var/lib/fetanagent/production/helper.lock'
readonly PRODUCTION_NETWORK='fetanagent-telebirr-device-ingress'
readonly STAGE_SECRETS='/srv/fetanagent/secrets/staging'
readonly STAGE_PROJECT='fetanagent-staging-beta'
readonly STAGE_VOLUME_CONTROL='fetanagent-staging-beta_kemerbet_session_control'
readonly STAGE_VOLUME_SESSIONS='fetanagent-staging-beta_kemerbet_sessions'
readonly STAGE_TIMER='fetanagent-staging-runtime-expiry-stop.timer'
readonly STAGE_SERVICE='fetanagent-staging-runtime-expiry-stop.service'
readonly UNIT_ROOT='/etc/systemd/system'
readonly TIMER_SHA256='e7845d9985cb01afbf609ff9ac7df99d8784a72472c3296a89fc0bf4bb19e06e'
readonly SERVICE_SHA256='c206af7923aae32743ddf841ee8e673544e963e5a8730c3c6074fa7852dcd063'
readonly STATE='/var/lib/fetanagent/hosted-stage-assets-retirement-v1'
readonly INTENT="$STATE/intent-v1"
readonly COMPLETE="$STATE/complete-v1"
readonly CONFIRMATION='DELETE EXACT HOSTED STAGING ASSETS V1'

die() { printf 'hosted staging retirement stopped: %s\n' "$*" >&2; exit 1; }

[[ "$(id -u)" == '0' && "$(id -un)" == 'root' ]] || die 'direct root is required'
[[ -z "${SUDO_USER:-}" && -z "${DOCKER_HOST:-}" && -z "${DOCKER_CONTEXT:-}" ]] ||
  die 'sudo or Docker overrides are forbidden'
for program in cmp curl cut docker find flock grep id install readlink realpath rm rmdir runuser sha256sum sort stat sudo systemctl; do
  command -v "$program" >/dev/null 2>&1 || die "required command is absent: $program"
done
[[ "$(curl --fail --silent --show-error --noproxy '*' --max-time 3 \
  http://169.254.169.254/metadata/v1/id)" == "$EXPECTED_DROPLET_ID" ]] ||
  die 'this is not the reviewed production Droplet'

require_file() {
  local path="$1" metadata="$2" digest="$3"
  [[ ! -L "$path" && -f "$path" && "$(realpath -- "$path")" == "$path" &&
    "$(stat --format='%u:%g:%a:%h' "$path")" == "$metadata" &&
    "$(sha256sum -- "$path" | cut -d ' ' -f 1)" == "$digest" ]] ||
    die "the exact reviewed file is missing or changed: $path"
}

require_production() {
  local attached
  require_file "$HELPER" '0:0:755:1' "$HELPER_SHA256"
  require_file "$HELPER_SUDOERS" '0:0:440:1' "$HELPER_SUDOERS_SHA256"
  [[ -L "$PRODUCTION_CURRENT" &&
    "$(readlink -f -- "$PRODUCTION_CURRENT")" == \
      "/srv/fetanagent/production/releases/$EXPECTED_RELEASE_SHA" ]] ||
    die 'the active production release changed'
  [[ "$(<"$PRODUCTION_CURRENT/runtime-deployment-mode")" == 'inert-maintenance' &&
    "$(< /var/lib/fetanagent/production/routine-deposits.release)" == "$EXPECTED_RELEASE_SHA" &&
    ! -e /var/lib/fetanagent/production/companion-execution-v2.release &&
    ! -L /var/lib/fetanagent/production/companion-execution-v2.release ]] ||
    die 'the production deployment mode or release markers changed'
  "$HELPER" verify "$HELPER_SHA256"
  runuser -u fetanagent-admin -- sudo -n "$HELPER" verify "$HELPER_SHA256" ||
    die 'the restricted deployment account cannot verify the rotated helper'
  "$HELPER" status "$EXPECTED_RELEASE_SHA" || die 'the production runtime is not healthy'
  attached="$(docker network inspect "$PRODUCTION_NETWORK" \
    --format '{{range .Containers}}{{println .Name}}{{end}}' | grep -v '^$' | LC_ALL=C sort)" ||
    die 'the protected production ingress network is unavailable'
  [[ "$attached" == $'fetanagent-production-gateway-1\nfetanagent-production-telebirr-device-bridge-1' ]] ||
    die 'the production TeleBirr ingress network changed'
}

require_no_stage_containers_or_mounts() {
  local container_id container_name container_names mounts stage_ids container_ids stage_volume_names volume_name
  stage_ids="$(docker container ls --all --quiet \
    --filter "label=com.docker.compose.project=$STAGE_PROJECT")" ||
    die 'the hosted staging container inventory is unavailable'
  [[ -z "$stage_ids" ]] ||
    die 'a hosted staging container still exists'
  container_names="$(docker container ls --all --format '{{.Names}}')" ||
    die 'the Docker container names inventory is unavailable'
  while IFS= read -r container_name; do
    [[ "$container_name" != fetanagent-staging-beta-* ]] ||
      die 'a hosted staging named container still exists'
  done <<<"$container_names"
  stage_volume_names="$(docker volume ls \
    --filter "label=com.docker.compose.project=$STAGE_PROJECT" \
    --format '{{.Name}}')" || die 'the hosted staging volume inventory is unavailable'
  while IFS= read -r volume_name; do
    [[ -n "$volume_name" ]] || continue
    [[ "$volume_name" == "$STAGE_VOLUME_CONTROL" ||
      "$volume_name" == "$STAGE_VOLUME_SESSIONS" ]] ||
      die 'an unreviewed hosted staging volume exists'
  done <<<"$stage_volume_names"
  container_ids="$(docker container ls --all --quiet)" ||
    die 'the complete Docker container inventory is unavailable'
  while IFS= read -r container_id; do
    [[ -n "$container_id" ]] || continue
    mounts="$(docker inspect --format \
      '{{range .Mounts}}{{println .Name}}{{println .Source}}{{end}}' "$container_id")" ||
      die 'Docker container mounts could not be checked'
    if grep -Fxq -- "$STAGE_VOLUME_CONTROL" <<<"$mounts" ||
       grep -Fxq -- "$STAGE_VOLUME_SESSIONS" <<<"$mounts" ||
       grep -Eq -- '^/srv/fetanagent/secrets/staging(/|$)' <<<"$mounts"; then
      die 'a container still mounts one of the exact hosted staging assets'
    fi
  done <<<"$container_ids"
}

declare -A SECRET_METADATA=(
  [api-action-capability-hmac]='10001:10001:400:65:1'
  [api-action-payload-hmac]='10001:10001:400:65:1'
  [api-action-semantic-hmac]='10001:10001:400:65:1'
  [api-action-transport-hmac]='10001:10001:400:65:1'
  [beta-database-url]='10001:10001:400:182:1'
  [beta-payload-hmac]='10001:10001:400:65:1'
  [beta-transport-hmac]='10001:10001:400:65:1'
  [bot-action-transport-hmac]='10001:10001:400:65:1'
  [bot-token]='10001:10001:400:39:1'
  [bot-transport-hmac]='10001:10001:400:65:1'
  [cbe-deposit-reference-encryption-key]='10001:10001:400:65:1'
  [cbe-deposit-reference-fingerprint-key]='10001:10001:400:65:1'
  [cbe-deposit-reference-key-profile.v1.json]='0:0:444:217:1'
  [customer-web-database-url]='10001:10001:400:180:1'
  [customer-web-publishable-key]='10001:10001:400:47:1'
  [customer-web-rate-limit-hmac]='10001:10001:400:65:1'
  [deposit-proof-reference-encryption-master]='10001:10001:400:65:1'
  [deposit-proof-reference-fingerprint-master]='10001:10001:400:65:1'
  [deposit-proof-reference-profile.v2.json]='0:0:444:223:1'
  [owner-database-url.direct-before-pooler-20260830]='0:0:400:181:1'
  [owner-database-url]='10001:10001:400:181:1'
  [player-action-database-url]='10001:10001:400:182:1'
  [publishable-key]='10001:10001:400:47:1'
  [supabase-ca.crt]='0:0:444:1368:1'
)

check_stage_secrets() {
  local path name count=0
  if [[ ! -e "$STAGE_SECRETS" && ! -L "$STAGE_SECRETS" ]]; then
    printf 'absent\n'
    return
  fi
  [[ ! -L "$STAGE_SECRETS" && -d "$STAGE_SECRETS" &&
    "$(realpath -- "$STAGE_SECRETS")" == "$STAGE_SECRETS" &&
    "$(stat --format='%u:%g:%a' "$STAGE_SECRETS")" == '0:0:755' ]] ||
    die 'the hosted staging secret directory is unsafe'
  shopt -s nullglob dotglob
  for path in "$STAGE_SECRETS"/*; do
    name="${path##*/}"
    [[ "$name" =~ ^[a-zA-Z0-9._-]+$ && -v SECRET_METADATA["$name"] ]] ||
      die 'the hosted staging secret directory contains an unknown entry'
    [[ ! -L "$path" && -f "$path" && "$(realpath -- "$path")" == "$path" &&
      "$(stat --format='%u:%g:%a:%s:%h' "$path")" == "${SECRET_METADATA[$name]}" ]] ||
      die "a hosted staging secret file changed metadata: $name"
    count=$((count + 1))
  done
  shopt -u nullglob dotglob
  printf '%s\n' "$count"
}

check_volume() {
  local name="$1" suffix="$2" details volume_names
  if ! docker volume inspect "$name" >/dev/null 2>&1; then
    volume_names="$(docker volume ls --format '{{.Name}}')" ||
      die 'the Docker volume inventory is unavailable'
    ! grep -Fxq -- "$name" <<<"$volume_names" ||
      die "the existing staging volume could not be inspected: $name"
    printf 'absent\n'
    return
  fi
  details="$(docker volume inspect "$name" --format \
    '{{.Name}}|{{.Driver}}|{{index .Labels "com.docker.compose.project"}}|{{index .Labels "com.docker.compose.volume"}}')" ||
    die "the staging volume cannot be inspected: $name"
  [[ "$details" == "$name|local|$STAGE_PROJECT|$suffix" ]] ||
    die "the staging volume identity changed: $name"
  printf 'present\n'
}

check_unit() {
  local unit="$1" digest="$2" enabled="$3" path active
  path="$UNIT_ROOT/$unit"
  if [[ ! -e "$path" && ! -L "$path" ]]; then
    active="$(systemctl is-active "$unit" 2>/dev/null || true)"
    [[ "$active" == 'inactive' || "$active" == 'unknown' ]] ||
      die "the removed hosted staging unit is not confirmed inactive: $unit"
    printf 'absent\n'
    return
  fi
  require_file "$path" '0:0:644:1' "$digest"
  [[ "$(systemctl is-enabled "$unit" 2>/dev/null || true)" == "$enabled" &&
    "$(systemctl is-active "$unit" 2>/dev/null || true)" == 'inactive' ]] ||
    die "the hosted staging unit is enabled or active: $unit"
  printf 'present\n'
}

intent_body() {
  printf 'operation=hosted-stage-assets-retirement-v1\ndroplet=%s\nrelease=%s\nhelper=%s\nsecret_count=24\nvolumes=%s,%s\nunits=%s,%s\n' \
    "$EXPECTED_DROPLET_ID" "$EXPECTED_RELEASE_SHA" "$HELPER_SHA256" \
    "$STAGE_VOLUME_CONTROL" "$STAGE_VOLUME_SESSIONS" "$STAGE_TIMER" "$STAGE_SERVICE"
}

require_state() {
  [[ ! -L "$STATE" && -d "$STATE" && "$(realpath -- "$STATE")" == "$STATE" &&
    "$(stat --format='%u:%g:%a' "$STATE")" == '0:0:700' ]] ||
    die 'the one-use retirement state is unsafe'
  [[ ! -L "$INTENT" && -f "$INTENT" &&
    "$(stat --format='%u:%g:%a:%h' "$INTENT")" == '0:0:400:1' ]] ||
    die 'the one-use retirement intent is missing or unsafe'
  cmp -s -- "$INTENT" <(intent_body) || die 'the one-use retirement intent changed'
  if [[ -e "$COMPLETE" || -L "$COMPLETE" ]]; then
    [[ ! -L "$COMPLETE" && -f "$COMPLETE" &&
      "$(stat --format='%u:%g:%a:%h' "$COMPLETE")" == '0:0:400:1' ]] ||
      die 'the one-use completion receipt is unsafe'
    cmp -s -- "$COMPLETE" <(intent_body; printf 'status=complete\n') ||
      die 'the one-use completion receipt changed'
  fi
}

acquire_lock() {
  [[ ! -L "$PRODUCTION_HELPER_LOCK" && -f "$PRODUCTION_HELPER_LOCK" &&
    "$(stat --format='%u:%g:%a:%h' "$PRODUCTION_HELPER_LOCK")" == '0:0:600:1' ]] ||
    die 'the production helper lock is unsafe'
  exec 9>>"$PRODUCTION_HELPER_LOCK"
  flock --nonblock 9 || die 'another production deploy or retirement operation is running'
}

require_assets() {
  local secret_count control_state sessions_state timer_state service_state
  require_no_stage_containers_or_mounts
  secret_count="$(check_stage_secrets)"
  control_state="$(check_volume "$STAGE_VOLUME_CONTROL" kemerbet_session_control)"
  sessions_state="$(check_volume "$STAGE_VOLUME_SESSIONS" kemerbet_sessions)"
  timer_state="$(check_unit "$STAGE_TIMER" "$TIMER_SHA256" disabled)"
  service_state="$(check_unit "$STAGE_SERVICE" "$SERVICE_SHA256" static)"
  if [[ ! -e "$STATE" && ! -L "$STATE" ]]; then
    [[ "$secret_count" == '24' && "$control_state" == 'present' &&
      "$sessions_state" == 'present' && "$timer_state" == 'present' &&
      "$service_state" == 'present' ]] ||
      die 'the initial hosted staging inventory is not exact'
    printf 'ready\n'
    return
  fi
  require_state
  if [[ -e "$COMPLETE" || -L "$COMPLETE" ]]; then
    [[ "$secret_count" == 'absent' && "$control_state" == 'absent' &&
      "$sessions_state" == 'absent' && "$timer_state" == 'absent' &&
      "$service_state" == 'absent' ]] ||
      die 'completed retirement has a remaining hosted staging asset'
    printf 'complete\n'
  else
    [[ "$secret_count" =~ ^([0-9]|1[0-9]|2[0-4]|absent)$ ]] ||
      die 'the partial hosted staging inventory is unsafe'
    printf 'incomplete\n'
  fi
}

run_operation() {
  local requested="$1" state path
  acquire_lock
  require_production
  state="$(require_assets)"
  if [[ "$requested" == 'inspect' ]]; then
    printf 'hosted staging assets: %s; production unchanged\n' "$state"
    return
  fi
  [[ "$requested" == "$CONFIRMATION" ]] || die 'the exact one-use confirmation is required'
  if [[ "$state" == 'complete' ]]; then
    printf 'hosted staging assets already retired; production unchanged\n'
    return
  fi
  if [[ "$state" == 'ready' ]]; then
    install -d -o root -g root -m 0700 "$STATE"
    intent_body | install -o root -g root -m 0400 /dev/stdin "$INTENT"
    require_state
  fi
  if [[ -d "$STAGE_SECRETS" ]]; then
    shopt -s nullglob dotglob
    for path in "$STAGE_SECRETS"/*; do rm -- "$path"; done
    shopt -u nullglob dotglob
    rmdir -- "$STAGE_SECRETS"
  fi
  if [[ "$(check_volume "$STAGE_VOLUME_CONTROL" kemerbet_session_control)" == 'present' ]]; then
    docker volume rm -- "$STAGE_VOLUME_CONTROL" >/dev/null
  fi
  if [[ "$(check_volume "$STAGE_VOLUME_SESSIONS" kemerbet_sessions)" == 'present' ]]; then
    docker volume rm -- "$STAGE_VOLUME_SESSIONS" >/dev/null
  fi
  if [[ "$(check_unit "$STAGE_TIMER" "$TIMER_SHA256" disabled)" == 'present' ]]; then
    rm -- "$UNIT_ROOT/$STAGE_TIMER"
  fi
  if [[ "$(check_unit "$STAGE_SERVICE" "$SERVICE_SHA256" static)" == 'present' ]]; then
    rm -- "$UNIT_ROOT/$STAGE_SERVICE"
  fi
  systemctl daemon-reload
  require_production
  [[ "$(require_assets)" == 'incomplete' &&
    "$(check_stage_secrets)" == 'absent' &&
    "$(check_volume "$STAGE_VOLUME_CONTROL" kemerbet_session_control)" == 'absent' &&
    "$(check_volume "$STAGE_VOLUME_SESSIONS" kemerbet_sessions)" == 'absent' &&
    "$(check_unit "$STAGE_TIMER" "$TIMER_SHA256" disabled)" == 'absent' &&
    "$(check_unit "$STAGE_SERVICE" "$SERVICE_SHA256" static)" == 'absent' ]] ||
    die 'an exact hosted staging asset remains after the one-use operation'
  (intent_body; printf 'status=complete\n') |
    install -o root -g root -m 0400 /dev/stdin "$COMPLETE"
  [[ "$(require_assets)" == 'complete' ]] || die 'the retirement completion check failed'
  printf 'exact hosted staging secrets, two volumes, and inactive units retired; production healthy\n'
}

case "${1:-}" in
  inspect) [[ $# -eq 1 ]] || die 'inspect takes no other arguments'; run_operation inspect ;;
  retire) [[ $# -eq 2 ]] || die 'retire requires the exact confirmation'; run_operation "$2" ;;
  *) die 'use inspect or retire' ;;
esac
