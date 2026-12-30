#!/usr/bin/env bash
# One-use deletion of three attested dormant stage payload roots and four empty Docker assets.
# Production releases, ingress networks, locks, and audit receipts are outside this scope.
set -euo pipefail
IFS=$'\n\t'
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077

readonly DROPLET_ID='593344964'
readonly RELEASE_SHA='62d2499bbe901862b9f4262d955f57c03baf392f'
readonly PRODUCTION_HELPER='/usr/local/sbin/fetanagent-production-deploy-helper-v2'
readonly PRODUCTION_HELPER_SHA='0263922632b157fac3eb862c2445df71f1d8f3fd5461bb8cdcdba8a58ab8f292'
readonly PRODUCTION_SUDOERS='/etc/sudoers.d/fetanagent-production-deploy-helper-v2'
readonly PRODUCTION_SUDOERS_SHA='3c0af9cdacd5f9837c21ea49b2f7234556f5f5692f9a2db7db9094beec309451'
readonly PRODUCTION_LOCK='/var/lib/fetanagent/production/helper.lock'
readonly ASSETS_RECEIPT='/var/lib/fetanagent/hosted-stage-assets-retirement-v1/complete-v1'
readonly ASSETS_RECEIPT_SHA='79b4ddfab5cec4806e751aec63e0096f506b085c4752420c83e3b0c54558e46a'
readonly AUTHORITY_RECEIPT='/var/lib/fetanagent/hosted-stage-authority-retirement-v1/complete-v1'
readonly AUTHORITY_RECEIPT_SHA='fc25463b413249a139909581bead3b58cc4b15ff41135cb9176c5781d3ebea21'
readonly LEGACY_HELPERS_RECEIPT='/var/lib/fetanagent/stage-legacy-helper-retirement-v1/complete-v1'
readonly LEGACY_HELPERS_RECEIPT_SHA='60b6dec45e2fd9a94f9fa1efd2694788dcc37382d3ee62d6715ef783d962f9f2'
readonly PAIRING_AUDIT='/var/lib/fetanagent-companion-device-pairing/current-release'
readonly PAIRING_AUDIT_SHA='4772e82de199e7f12c2f59781688fa95caf83661a2e941a29ff05249cc1bea47'
readonly SHADOW_AUDIT='/var/lib/fetanagent/telebirr-shadow-verifier/active-release'
readonly SHADOW_AUDIT_SHA='09277e608e8ac5c250b0fe0ae7adcfcb8be0fb89206b9fa7481c43270c884dca'
readonly H19_GUARD='/usr/local/sbin/fetanagent-production-ingress-h19'
readonly H19_GUARD_SHA='73f447a25ff1c0c242a16ff04d0c0fd572fb78b20e55cec082659c8b760fd9d3'

readonly PAIRING_ROOT='/srv/fetanagent/companion-device-pairing/releases'
readonly PAIRING_TREE_SHA='e9d67e75a43626b3114b35221956903d7b386dd018f348bf0d94a8249e40b8f2'
readonly SHADOW_ROOT='/srv/fetanagent/telebirr-shadow-verifier/releases'
readonly SHADOW_TREE_SHA='838b1a30689eddf8f364513cf680f83451cf4de605c5e55430542293002abb8d'
readonly PILOT_ROOT='/var/lib/fetanagent/telebirr-device-pilot'
readonly PILOT_TREE_SHA='18974568d09e88ec78bd3c135851cd8b4806ed70c89f3b15880242038ce78a38'
readonly PAIRING_EGRESS='fetanagent-companion-device-pairing_companion_device_database_egress'
readonly PAIRING_EGRESS_ID='ab952957a32c507ed531b19d81d285321aa0108b4098db7363c33a18eedcf407'
readonly SHADOW_EGRESS='fetanagent-telebirr-shadow-verifier_telebirr_shadow_verifier_egress'
readonly SHADOW_EGRESS_ID='f9dd83c99a254692148e26aa3a6caee92bc25b12967b3976c1672190d603aae2'
readonly ASSIGNMENT_SOCKET='fetanagent-telebirr-device-pilot_telebirr_assignment_socket'
readonly DEVICE_STATE_SOCKET='fetanagent-telebirr-device-pilot_telebirr_device_state_socket'
readonly STATE='/var/lib/fetanagent/stage-payload-retirement-v1'
readonly INTENT="$STATE/intent-v1"
readonly COMPLETE="$STATE/complete-v1"
readonly CONFIRMATION='DELETE EXACT STAGE PAYLOAD V1'

die() { printf 'stage payload retirement stopped: %s\n' "$*" >&2; exit 1; }

[[ "$(id -u)" == 0 && "$(id -un)" == root ]] || die 'direct root is required'
[[ -z "${SUDO_USER:-}" && -z "${DOCKER_HOST:-}" && -z "${DOCKER_CONTEXT:-}" ]] ||
  die 'sudo or Docker overrides are forbidden'
for program in cmp curl cut docker find findmnt flock grep id install pgrep readlink realpath rm runuser sha256sum sort stat sudo visudo wc xargs; do
  command -v "$program" >/dev/null 2>&1 || die "required command is absent: $program"
done
[[ "$(curl --fail --silent --show-error --noproxy '*' --max-time 3 \
  http://169.254.169.254/metadata/v1/id)" == "$DROPLET_ID" ]] ||
  die 'this is not the reviewed production Droplet'

require_file() {
  local path="$1" metadata="$2" digest="$3"
  [[ ! -L "$path" && -f "$path" && "$(realpath -- "$path")" == "$path" &&
    "$(stat --format='%u:%g:%a:%h' "$path")" == "$metadata" &&
    "$(sha256sum -- "$path" | cut -d ' ' -f 1)" == "$digest" ]] ||
    die "the reviewed file is missing or changed: $path"
}

require_production() {
  local endpoints companion_endpoints count bots
  require_file "$PRODUCTION_HELPER" '0:0:755:1' "$PRODUCTION_HELPER_SHA"
  require_file "$PRODUCTION_SUDOERS" '0:0:440:1' "$PRODUCTION_SUDOERS_SHA"
  require_file "$ASSETS_RECEIPT" '0:0:400:1' "$ASSETS_RECEIPT_SHA"
  require_file "$AUTHORITY_RECEIPT" '0:0:400:1' "$AUTHORITY_RECEIPT_SHA"
  require_file "$LEGACY_HELPERS_RECEIPT" '0:0:400:1' "$LEGACY_HELPERS_RECEIPT_SHA"
  require_file "$PAIRING_AUDIT" '0:0:444:1' "$PAIRING_AUDIT_SHA"
  require_file "$SHADOW_AUDIT" '0:0:600:1' "$SHADOW_AUDIT_SHA"
  require_file "$H19_GUARD" '0:0:755:1' "$H19_GUARD_SHA"
  [[ -L /srv/fetanagent/production/current &&
    "$(readlink -f -- /srv/fetanagent/production/current)" == "/srv/fetanagent/production/releases/$RELEASE_SHA" &&
    "$(< /srv/fetanagent/production/current/runtime-deployment-mode)" == 'inert-maintenance' &&
    "$(< /var/lib/fetanagent/production/routine-deposits.release)" == "$RELEASE_SHA" &&
    ! -e /var/lib/fetanagent/production/companion-execution-v2.release &&
    ! -L /var/lib/fetanagent/production/companion-execution-v2.release ]] ||
    die 'the production release, mode, or markers changed'
  "$PRODUCTION_HELPER" verify "$PRODUCTION_HELPER_SHA"
  runuser -u fetanagent-admin -- sudo -n "$PRODUCTION_HELPER" verify "$PRODUCTION_HELPER_SHA" ||
    die 'the restricted production operator cannot verify the helper'
  "$PRODUCTION_HELPER" status "$RELEASE_SHA" || die 'the production runtime is not healthy'
  endpoints="$(docker network inspect fetanagent-telebirr-device-ingress \
    --format '{{range .Containers}}{{println .Name}}{{end}}' | grep -v '^$' | LC_ALL=C sort)" ||
    die 'the protected TeleBirr ingress network is unavailable'
  [[ "$endpoints" == $'fetanagent-production-gateway-1\nfetanagent-production-telebirr-device-bridge-1' ]] ||
    die 'the protected TeleBirr ingress endpoints changed'
  companion_endpoints="$(docker network inspect fetanagent-companion-device-ingress \
    --format '{{range .Containers}}{{println .Name}}{{end}}' | grep -v '^$' | LC_ALL=C sort)" ||
    die 'the protected Companion ingress network is unavailable'
  [[ "$companion_endpoints" == $'fetanagent-production-gateway-1\nfetanagent-production-production-companion-device-bridge-1' ]] ||
    die 'the protected Companion ingress endpoints changed'
  count="$(docker ps --filter label=com.docker.compose.project=fetanagent-production \
    --format '{{.ID}}' | wc -l)" || die 'production containers cannot be counted'
  bots="$(docker ps --filter label=com.docker.compose.project=fetanagent-production \
    --filter label=com.docker.compose.service=bot --format '{{.ID}}' | wc -l)" ||
    die 'production bots cannot be counted'
  [[ "$count" -eq 11 && "$bots" -eq 1 ]] ||
    die 'the production container or bot count changed'
  visudo -cf /etc/sudoers >/dev/null || die 'the sudoers configuration is invalid'
}

stage_mount_overlaps() {
  local source="$1" root="$2"
  [[ "$source" == / || "$source" == "$root" || "$source" == "$root"/* || "$root" == "$source"/* ]]
}

require_dormant_projects() {
  local project ids callers status=0 source container mounts
  for project in fetanagent-companion-device-pairing fetanagent-telebirr-shadow-verifier fetanagent-telebirr-device-pilot; do
    ids="$(docker ps --all --filter "label=com.docker.compose.project=$project" --format '{{.ID}}')" ||
      die "the stage container inventory failed: $project"
    [[ -z "$ids" ]] || die "a stage project has containers: $project"
  done
  for source in \
    /usr/local/sbin/fetanagent-companion-device-pairing-helper \
    /usr/local/sbin/fetanagent-telebirr-shadow-verifier-helper \
    /usr/local/sbin/fetanagent-telebirr-device-pilot-helper \
    /etc/sudoers.d/fetanagent-companion-device-pairing-helper \
    /etc/sudoers.d/fetanagent-telebirr-shadow-verifier-helper \
    /etc/sudoers.d/fetanagent-telebirr-device-pilot; do
    [[ ! -e "$source" && ! -L "$source" ]] || die "a retired stage authority path returned: $source"
  done
  callers="$(pgrep -af '/usr/local/sbin/fetanagent-(companion-device-pairing-helper|telebirr-shadow-verifier-helper|telebirr-device-pilot-helper)')" || status=$?
  [[ "$status" -le 1 && -z "$callers" ]] || die 'a retired stage helper process is active'
  ids="$(docker ps --all --quiet)" || die 'container mount inventory failed'
  [[ -n "$ids" ]] || die 'the production container inventory is unexpectedly empty'
  while IFS= read -r container; do
    mounts="$(docker inspect "$container" --format '{{range .Mounts}}{{println .Source}}{{end}}')" ||
      die "container mounts could not be inspected: $container"
    while IFS= read -r source; do
      if stage_mount_overlaps "$source" "$PAIRING_ROOT" ||
        stage_mount_overlaps "$source" "$SHADOW_ROOT" ||
        stage_mount_overlaps "$source" "$PILOT_ROOT"; then
        die "a container mount overlaps a stage payload: $container"
      fi
    done <<< "$mounts"
  done <<< "$ids"
}

root_state() {
  local root="$1" metadata="$2" files="$3" dirs="$4" digest="$5" entry mount mounts actual
  if [[ ! -e "$root" && ! -L "$root" ]]; then printf 'absent\n'; return; fi
  [[ ! -L "$root" && -d "$root" && "$(realpath -- "$root")" == "$root" &&
    "$(stat --format='%u:%g:%a:%h' "$root")" == "$metadata" ]] ||
    die "the reviewed stage root changed: $root"
  entry="$(find "$root" -xdev ! -type d ! -type f -print -quit)" || die 'stage tree type inventory failed'
  [[ -z "$entry" ]] || die "a stage tree has a symlink or special file: $root"
  entry="$(find "$root" -xdev -type f -links +1 -print -quit)" || die 'stage hardlink inventory failed'
  [[ -z "$entry" ]] || die "a stage tree has a hardlinked file: $root"
  mounts="$(findmnt -rn -o TARGET)" || die 'the host mount inventory failed'
  while IFS= read -r mount; do
    case "$mount" in "$root"|"$root"/*) die "a stage tree is mounted: $mount" ;; esac
  done <<< "$mounts"
  [[ "$(find "$root" -xdev -type f | wc -l)" -eq "$files" &&
    "$(find "$root" -xdev -type d | wc -l)" -eq "$dirs" ]] ||
    die "the stage tree file or directory inventory changed: $root"
  actual="$(cd "$root" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d ' ' -f 1)" ||
    die "the stage tree digest could not be calculated: $root"
  [[ "$actual" == "$digest" ]] || die "the stage tree digest changed: $root"
  printf 'present\n'
}

network_state() {
  local name="$1" expected="$2" actual endpoints
  if ! docker network inspect "$name" >/dev/null 2>&1; then printf 'absent\n'; return; fi
  actual="$(docker network inspect "$name" --format '{{.Name}}|{{.ID}}|{{.Driver}}|{{.Internal}}|{{.Attachable}}|{{index .Labels "com.docker.compose.project"}}|{{index .Labels "com.docker.compose.network"}}|{{index .Labels "com.docker.compose.version"}}|{{index .Labels "com.docker.compose.config-hash"}}')" ||
    die "network metadata could not be inspected: $name"
  [[ "$actual" == "$expected" ]] || die "the reviewed network changed: $name"
  endpoints="$(docker network inspect "$name" --format '{{range .Containers}}{{println .Name}}{{end}}')" ||
    die "network endpoints could not be inspected: $name"
  [[ -z "$endpoints" ]] || die "the stage egress network has endpoints: $name"
  printf 'present\n'
}

volume_state() {
  local name="$1" expected="$2" actual mount ids entries
  if ! docker volume inspect "$name" >/dev/null 2>&1; then printf 'absent\n'; return; fi
  actual="$(docker volume inspect "$name" --format '{{.Name}}|{{.Driver}}|{{.Mountpoint}}|{{index .Labels "com.docker.compose.project"}}|{{index .Labels "com.docker.compose.volume"}}|{{index .Labels "com.docker.compose.version"}}|{{index .Labels "com.docker.compose.config-hash"}}')" ||
    die "volume metadata could not be inspected: $name"
  [[ "$actual" == "$expected" ]] || die "the reviewed volume changed: $name"
  ids="$(docker ps --all --filter "volume=$name" --format '{{.ID}}')" ||
    die "volume mounts could not be inspected: $name"
  [[ -z "$ids" ]] || die "the stage socket volume is mounted: $name"
  mount="$(docker volume inspect "$name" --format '{{.Mountpoint}}')" || die 'volume mountpoint unavailable'
  [[ ! -L "$mount" && -d "$mount" && "$(realpath -- "$mount")" == "$mount" ]] ||
    die "the volume mountpoint is unsafe: $name"
  entries="$(find "$mount" -mindepth 1 -maxdepth 1 -print -quit)" || die 'volume contents unavailable'
  [[ -z "$entries" ]] || die "the stage socket volume is not empty: $name"
  printf 'present\n'
}

inventory() {
  local pairing shadow pilot network_a network_b volume_a volume_b
  pairing="$(root_state "$PAIRING_ROOT" '0:0:755:16' 70 57 "$PAIRING_TREE_SHA")"
  shadow="$(root_state "$SHADOW_ROOT" '0:0:700:7' 60 6 "$SHADOW_TREE_SHA")"
  pilot="$(root_state "$PILOT_ROOT" '0:0:700:16' 163 15 "$PILOT_TREE_SHA")"
  network_a="$(network_state "$PAIRING_EGRESS" "$PAIRING_EGRESS|$PAIRING_EGRESS_ID|bridge|false|false|fetanagent-companion-device-pairing|companion_device_database_egress|5.1.4|561f01509b05ddf696da420548f088bc90a4b3c6890bd8a402767753feab7257")"
  network_b="$(network_state "$SHADOW_EGRESS" "$SHADOW_EGRESS|$SHADOW_EGRESS_ID|bridge|false|false|fetanagent-telebirr-shadow-verifier|telebirr_shadow_verifier_egress|5.1.4|0a6b66f935afd676591b009f17d63ba90f869433e194b90ae83e1cc15ae337b7")"
  volume_a="$(volume_state "$ASSIGNMENT_SOCKET" "$ASSIGNMENT_SOCKET|local|/var/lib/docker/volumes/$ASSIGNMENT_SOCKET/_data|fetanagent-telebirr-device-pilot|telebirr_assignment_socket|5.1.4|ba5c37e9176ca6974e41c3bebf3944a3e2debc14673dfb483bc37fbb315749fa")"
  volume_b="$(volume_state "$DEVICE_STATE_SOCKET" "$DEVICE_STATE_SOCKET|local|/var/lib/docker/volumes/$DEVICE_STATE_SOCKET/_data|fetanagent-telebirr-device-pilot|telebirr_device_state_socket|5.1.4|6a9d6b7e3f382da42ec6b9a742f6cffb17e6c32806b2855226f2cafe426982ff")"
  if [[ ! -e "$STATE" && ! -L "$STATE" ]]; then
    [[ "$pairing" == present && "$shadow" == present && "$pilot" == present &&
      "$network_a" == present && "$network_b" == present &&
      "$volume_a" == present && "$volume_b" == present ]] ||
      die 'the initial seven-asset inventory is not exact'
    printf 'ready\n'; return
  fi
  require_state
  if [[ -e "$COMPLETE" || -L "$COMPLETE" ]]; then
    [[ "$pairing" == absent && "$shadow" == absent && "$pilot" == absent &&
      "$network_a" == absent && "$network_b" == absent &&
      "$volume_a" == absent && "$volume_b" == absent ]] ||
      die 'a retired stage payload or Docker asset remains'
    printf 'complete\n'
  else
    printf 'incomplete\n'
  fi
}

intent_body() {
  printf 'operation=stage-payload-retirement-v1\ndroplet=%s\nrelease=%s\nproduction_helper=%s\nlegacy_helpers_receipt=%s\npairing_tree=%s\nshadow_tree=%s\npilot_tree=%s\npairing_egress=%s\nshadow_egress=%s\nassignment_socket=%s\ndevice_state_socket=%s\n' \
    "$DROPLET_ID" "$RELEASE_SHA" "$PRODUCTION_HELPER_SHA" "$LEGACY_HELPERS_RECEIPT_SHA" \
    "$PAIRING_TREE_SHA" "$SHADOW_TREE_SHA" "$PILOT_TREE_SHA" "$PAIRING_EGRESS_ID" "$SHADOW_EGRESS_ID" \
    "$ASSIGNMENT_SOCKET" "$DEVICE_STATE_SOCKET"
}

require_state() {
  [[ ! -L "$STATE" && -d "$STATE" && "$(realpath -- "$STATE")" == "$STATE" &&
    "$(stat --format='%u:%g:%a' "$STATE")" == '0:0:700' &&
    ! -L "$INTENT" && -f "$INTENT" &&
    "$(stat --format='%u:%g:%a:%h' "$INTENT")" == '0:0:400:1' ]] ||
    die 'the one-use state is unsafe'
  cmp -s -- "$INTENT" <(intent_body) || die 'the one-use intent changed'
  if [[ -e "$COMPLETE" || -L "$COMPLETE" ]]; then
    [[ ! -L "$COMPLETE" && -f "$COMPLETE" &&
      "$(stat --format='%u:%g:%a:%h' "$COMPLETE")" == '0:0:400:1' ]] ||
      die 'the completion receipt is unsafe'
    cmp -s -- "$COMPLETE" <(intent_body; printf 'status=complete\n') ||
      die 'the completion receipt changed'
  fi
}

acquire_lock() {
  [[ ! -L "$PRODUCTION_LOCK" && -f "$PRODUCTION_LOCK" &&
    "$(stat --format='%u:%g:%a:%h' "$PRODUCTION_LOCK")" == '0:0:600:1' ]] ||
    die 'the production helper lock is unsafe'
  exec 9>>"$PRODUCTION_LOCK"
  flock --nonblock 9 || die 'another production operation is running'
}

run_operation() {
  local requested="$1" state
  acquire_lock
  require_production
  require_dormant_projects
  state="$(inventory)"
  if [[ "$requested" == inspect ]]; then
    printf 'stage payload retirement: %s; production unchanged\n' "$state"
    return
  fi
  [[ "$requested" == "$CONFIRMATION" ]] || die 'the exact one-use confirmation is required'
  if [[ "$state" == complete ]]; then
    printf 'stage payloads already retired; production unchanged\n'
    return
  fi
  if [[ "$state" == ready ]]; then
    install -d -o root -g root -m 0700 "$STATE"
    intent_body | install -o root -g root -m 0400 /dev/stdin "$INTENT"
    require_state
  fi
  # Every target above was checked against an exact path, tree digest or Docker ID,
  # labels, zero endpoints or mounts, and the current production release.
  [[ ! -e "$PAIRING_ROOT" ]] || rm -r -- "$PAIRING_ROOT"
  [[ ! -e "$SHADOW_ROOT" ]] || rm -r -- "$SHADOW_ROOT"
  [[ ! -e "$PILOT_ROOT" ]] || rm -r -- "$PILOT_ROOT"
  if docker network inspect "$PAIRING_EGRESS" >/dev/null 2>&1; then docker network rm "$PAIRING_EGRESS"; fi
  if docker network inspect "$SHADOW_EGRESS" >/dev/null 2>&1; then docker network rm "$SHADOW_EGRESS"; fi
  if docker volume inspect "$ASSIGNMENT_SOCKET" >/dev/null 2>&1; then docker volume rm "$ASSIGNMENT_SOCKET"; fi
  if docker volume inspect "$DEVICE_STATE_SOCKET" >/dev/null 2>&1; then docker volume rm "$DEVICE_STATE_SOCKET"; fi
  require_production
  require_dormant_projects
  [[ "$(inventory)" == incomplete ]] || die 'the seven-asset retirement is incomplete'
  (intent_body; printf 'status=complete\n') |
    install -o root -g root -m 0400 /dev/stdin "$COMPLETE"
  [[ "$(inventory)" == complete ]] || die 'the completion check failed'
  printf 'three exact stage payload roots and four empty Docker assets retired; production healthy\n'
}

case "${1:-}" in
  inspect) [[ $# -eq 1 ]] || die 'inspect takes no other arguments'; run_operation inspect ;;
  retire) [[ $# -eq 2 ]] || die 'retire requires the exact confirmation'; run_operation "$2" ;;
  *) die 'use inspect or retire' ;;
esac
