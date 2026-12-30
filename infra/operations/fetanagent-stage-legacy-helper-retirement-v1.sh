#!/usr/bin/env bash
# One-use retirement of six exact stage-pinned host helper/grant files.
# Production ingress networks, shared locks, releases, and audit receipts are immutable here.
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

readonly PAIRING_HELPER='/usr/local/sbin/fetanagent-companion-device-pairing-helper'
readonly PAIRING_HELPER_SHA='a53191bfdbfd02ae06c991e27264f4a69e31c7956fbfcb44bb1e1df3f1e7a430'
readonly SHADOW_HELPER='/usr/local/sbin/fetanagent-telebirr-shadow-verifier-helper'
readonly SHADOW_HELPER_SHA='12dde1484d5b182ef9cdfed72ba90e90738f8832d114948cb6ac048b33ef5c52'
readonly PILOT_HELPER='/usr/local/sbin/fetanagent-telebirr-device-pilot-helper'
readonly PILOT_HELPER_SHA='c8e6bc84ca348771a386a6c5550cdeff7a212eea9bc29a72d24189a65414635d'
readonly PAIRING_SUDOERS='/etc/sudoers.d/fetanagent-companion-device-pairing-helper'
readonly PAIRING_SUDOERS_SHA='3336917cb241ccbbb57c28b811ad68b86508b7f6a8dfa261872624563983e9ab'
readonly SHADOW_SUDOERS='/etc/sudoers.d/fetanagent-telebirr-shadow-verifier-helper'
readonly SHADOW_SUDOERS_SHA='68288ebb8834cf4c1838e420401f835311f3fc3e650659b9ace48c65e3126417'
readonly PILOT_SUDOERS='/etc/sudoers.d/fetanagent-telebirr-device-pilot'
readonly PILOT_SUDOERS_SHA='a3759e6d634e026572836de94fcbe7f2e91d4b8a417903f91747648e514d1650'

readonly PAIRING_RECEIPT='/var/lib/fetanagent-companion-device-pairing/current-release'
readonly PAIRING_RECEIPT_SHA='4772e82de199e7f12c2f59781688fa95caf83661a2e941a29ff05249cc1bea47'
readonly SHADOW_RECEIPT='/var/lib/fetanagent/telebirr-shadow-verifier/active-release'
readonly SHADOW_RECEIPT_SHA='09277e608e8ac5c250b0fe0ae7adcfcb8be0fb89206b9fa7481c43270c884dca'
readonly STATE='/var/lib/fetanagent/stage-legacy-helper-retirement-v1'
readonly INTENT="$STATE/intent-v1"
readonly COMPLETE="$STATE/complete-v1"
readonly CONFIRMATION='DELETE EXACT THREE STAGE LEGACY HELPERS V1'

die() { printf 'stage legacy helper retirement stopped: %s\n' "$*" >&2; exit 1; }

[[ "$(id -u)" == '0' && "$(id -un)" == 'root' ]] || die 'direct root is required'
[[ -z "${SUDO_USER:-}" && -z "${DOCKER_HOST:-}" && -z "${DOCKER_CONTEXT:-}" ]] ||
  die 'sudo or Docker overrides are forbidden'
for program in cmp curl cut docker flock grep id install pgrep readlink realpath rm runuser sha256sum sort stat sudo systemctl visudo wc; do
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

check_file() {
  local path="$1" metadata="$2" digest="$3"
  if [[ ! -e "$path" && ! -L "$path" ]]; then printf 'absent\n'; return; fi
  require_file "$path" "$metadata" "$digest"
  printf 'present\n'
}

require_production() {
  local endpoints companion_endpoints count bots
  require_file "$PRODUCTION_HELPER" '0:0:755:1' "$PRODUCTION_HELPER_SHA"
  require_file "$PRODUCTION_SUDOERS" '0:0:440:1' "$PRODUCTION_SUDOERS_SHA"
  require_file "$ASSETS_RECEIPT" '0:0:400:1' "$ASSETS_RECEIPT_SHA"
  require_file "$AUTHORITY_RECEIPT" '0:0:400:1' "$AUTHORITY_RECEIPT_SHA"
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

require_dormant_stage_projects() {
  local project network volume callers refs ids endpoints status=0
  require_file "$PAIRING_RECEIPT" '0:0:444:1' "$PAIRING_RECEIPT_SHA"
  require_file "$SHADOW_RECEIPT" '0:0:600:1' "$SHADOW_RECEIPT_SHA"
  for project in fetanagent-companion-device-pairing fetanagent-telebirr-shadow-verifier fetanagent-telebirr-device-pilot; do
    ids="$(docker ps --all --filter "label=com.docker.compose.project=$project" --format '{{.ID}}')" ||
      die "the legacy project inventory failed: $project"
    [[ -z "$ids" ]] ||
      die "a legacy project still has containers: $project"
  done
  for network in fetanagent-companion-device-pairing_companion_device_database_egress fetanagent-telebirr-shadow-verifier_telebirr_shadow_verifier_egress; do
    endpoints="$(docker network inspect "$network" --format '{{range .Containers}}{{println .Name}}{{end}}')" ||
      die "the legacy egress network inventory failed: $network"
    [[ -z "$endpoints" ]] ||
      die "a legacy egress network has endpoints: $network"
  done
  for volume in fetanagent-telebirr-device-pilot_telebirr_assignment_socket fetanagent-telebirr-device-pilot_telebirr_device_state_socket; do
    ids="$(docker ps --all --filter "volume=$volume" --format '{{.ID}}')" ||
      die "the legacy socket volume inventory failed: $volume"
    [[ -z "$ids" ]] ||
      die "a legacy socket volume is mounted: $volume"
  done
  callers="$(pgrep -af '/usr/local/sbin/fetanagent-(companion-device-pairing-helper|telebirr-shadow-verifier-helper|telebirr-device-pilot-helper)')" || status=$?
  [[ "$status" -le 1 && -z "$callers" ]] || die 'a legacy helper process is active'
  status=0
  refs="$(grep -r -l -E 'fetanagent-(companion-device-pairing-helper|telebirr-shadow-verifier-helper|telebirr-device-pilot-helper)' \
    /etc/systemd/system /lib/systemd/system /usr/lib/systemd/system)" || status=$?
  [[ "$status" -le 1 && -z "$refs" ]] || die 'an installed systemd unit calls a legacy helper'
}

intent_body() {
  printf 'operation=stage-legacy-helper-retirement-v1\ndroplet=%s\nrelease=%s\nproduction_helper=%s\nassets_receipt=%s\nauthority_receipt=%s\npairing_helper=%s\nshadow_helper=%s\npilot_helper=%s\npairing_sudoers=%s\nshadow_sudoers=%s\npilot_sudoers=%s\n' \
    "$DROPLET_ID" "$RELEASE_SHA" "$PRODUCTION_HELPER_SHA" "$ASSETS_RECEIPT_SHA" "$AUTHORITY_RECEIPT_SHA" \
    "$PAIRING_HELPER_SHA" "$SHADOW_HELPER_SHA" "$PILOT_HELPER_SHA" \
    "$PAIRING_SUDOERS_SHA" "$SHADOW_SUDOERS_SHA" "$PILOT_SUDOERS_SHA"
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

authority_state() {
  local pairing shadow pilot pairing_grant shadow_grant pilot_grant
  pairing="$(check_file "$PAIRING_HELPER" '0:0:755:1' "$PAIRING_HELPER_SHA")"
  shadow="$(check_file "$SHADOW_HELPER" '0:0:755:1' "$SHADOW_HELPER_SHA")"
  pilot="$(check_file "$PILOT_HELPER" '0:0:755:1' "$PILOT_HELPER_SHA")"
  pairing_grant="$(check_file "$PAIRING_SUDOERS" '0:0:440:1' "$PAIRING_SUDOERS_SHA")"
  shadow_grant="$(check_file "$SHADOW_SUDOERS" '0:0:440:1' "$SHADOW_SUDOERS_SHA")"
  pilot_grant="$(check_file "$PILOT_SUDOERS" '0:0:440:1' "$PILOT_SUDOERS_SHA")"
  if [[ ! -e "$STATE" && ! -L "$STATE" ]]; then
    [[ "$pairing" == present && "$shadow" == present && "$pilot" == present &&
      "$pairing_grant" == present && "$shadow_grant" == present && "$pilot_grant" == present ]] ||
      die 'the initial six-file inventory is not exact'
    printf 'ready\n'
    return
  fi
  require_state
  if [[ -e "$COMPLETE" || -L "$COMPLETE" ]]; then
    [[ "$pairing" == absent && "$shadow" == absent && "$pilot" == absent &&
      "$pairing_grant" == absent && "$shadow_grant" == absent && "$pilot_grant" == absent ]] ||
      die 'a retired helper or grant remains'
    printf 'complete\n'
  else
    printf 'incomplete\n'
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
  local requested="$1" state path
  acquire_lock
  require_production
  require_dormant_stage_projects
  state="$(authority_state)"
  if [[ "$requested" == inspect ]]; then
    printf 'three legacy stage helpers: %s; production unchanged\n' "$state"
    return
  fi
  [[ "$requested" == "$CONFIRMATION" ]] || die 'the exact one-use confirmation is required'
  if [[ "$state" == complete ]]; then
    printf 'three legacy stage helpers already retired; production unchanged\n'
    return
  fi
  if [[ "$state" == ready ]]; then
    install -d -o root -g root -m 0700 "$STATE"
    intent_body | install -o root -g root -m 0400 /dev/stdin "$INTENT"
    require_state
  fi
  for path in "$PAIRING_SUDOERS" "$SHADOW_SUDOERS" "$PILOT_SUDOERS"; do
    if [[ -e "$path" || -L "$path" ]]; then rm -- "$path"; fi
  done
  visudo -cf /etc/sudoers >/dev/null || die 'sudoers is invalid after retiring the grants'
  for path in "$PAIRING_HELPER" "$SHADOW_HELPER" "$PILOT_HELPER"; do
    if [[ -e "$path" || -L "$path" ]]; then rm -- "$path"; fi
  done
  require_production
  require_dormant_stage_projects
  [[ "$(authority_state)" == incomplete ]] || die 'the six-file retirement is incomplete'
  (intent_body; printf 'status=complete\n') |
    install -o root -g root -m 0400 /dev/stdin "$COMPLETE"
  [[ "$(authority_state)" == complete ]] || die 'the completion check failed'
  printf 'three exact legacy stage helpers and grants retired; production healthy\n'
}

case "${1:-}" in
  inspect) [[ $# -eq 1 ]] || die 'inspect takes no other arguments'; run_operation inspect ;;
  retire) [[ $# -eq 2 ]] || die 'retire requires the exact confirmation'; run_operation "$2" ;;
  *) die 'use inspect or retire' ;;
esac
