#!/usr/bin/env bash
# One-use removal of four exact hosted-staging operator authority files.
# Preserve the active production ingress network, its shared mutation lock,
# sealed H14/H19 evidence, and every production release.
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
readonly STAGE_ASSETS_STATE='/var/lib/fetanagent/hosted-stage-assets-retirement-v1'
readonly STAGE_ASSETS_COMPLETE="$STAGE_ASSETS_STATE/complete-v1"
readonly STAGE_HELPER='/usr/local/sbin/fetanagent-staging-deploy-helper'
readonly STAGE_HELPER_SHA256='8c7230cea5101f182f05b11b094049822ddbe43884d7bda80a9a46b883eee4b4'
readonly STAGE_FINALIZER='/usr/local/sbin/fetanagent-staging-continuous-availability'
readonly STAGE_FINALIZER_SHA256='1ab7df7d5e530db75ba5f378169de0fda178c1a264df3a48fbb5acf76220f34f'
readonly STAGE_SUDOERS='/etc/sudoers.d/fetanagent-staging-deploy-helper'
readonly STAGE_SUDOERS_SHA256='19812382d8c43076726cf301c715b601a0da375bb130b17960bcffad154f7422'
readonly STAGE_FINALIZER_SUDOERS='/etc/sudoers.d/fetanagent-staging-continuous-availability'
readonly STAGE_FINALIZER_SUDOERS_SHA256='0978f4785d4661db46d8fe9bb8e29d81fa5ff2954aceb36aa6cc7d2ec4a71807'
readonly STATE='/var/lib/fetanagent/hosted-stage-authority-retirement-v1'
readonly INTENT="$STATE/intent-v1"
readonly COMPLETE="$STATE/complete-v1"
readonly CONFIRMATION='DELETE EXACT HOSTED STAGING AUTHORITY V1'

die() { printf 'hosted staging authority retirement stopped: %s\n' "$*" >&2; exit 1; }

[[ "$(id -u)" == '0' && "$(id -un)" == 'root' ]] || die 'direct root is required'
[[ -z "${SUDO_USER:-}" && -z "${DOCKER_HOST:-}" && -z "${DOCKER_CONTEXT:-}" ]] ||
  die 'sudo or Docker overrides are forbidden'
for program in cmp curl cut docker find flock grep id install pgrep readlink realpath rm runuser sha256sum sort stat sudo systemctl visudo wc; do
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

stage_assets_complete_body() {
  printf 'operation=hosted-stage-assets-retirement-v1\ndroplet=%s\nrelease=%s\nhelper=%s\nsecret_count=24\nvolumes=fetanagent-staging-beta_kemerbet_session_control,fetanagent-staging-beta_kemerbet_sessions\nunits=fetanagent-staging-runtime-expiry-stop.timer,fetanagent-staging-runtime-expiry-stop.service\nstatus=complete\n' \
    "$EXPECTED_DROPLET_ID" "$EXPECTED_RELEASE_SHA" "$HELPER_SHA256"
}

require_stage_assets_retired() {
  local path volume unit state stage_volumes stage_containers
  [[ ! -L "$STAGE_ASSETS_STATE" && -d "$STAGE_ASSETS_STATE" &&
    "$(realpath -- "$STAGE_ASSETS_STATE")" == "$STAGE_ASSETS_STATE" &&
    "$(stat --format='%u:%g:%a' "$STAGE_ASSETS_STATE")" == '0:0:700' ]] ||
    die 'the preceding hosted staging retirement state is unsafe'
  [[ ! -L "$STAGE_ASSETS_COMPLETE" && -f "$STAGE_ASSETS_COMPLETE" &&
    "$(stat --format='%u:%g:%a:%h' "$STAGE_ASSETS_COMPLETE")" == '0:0:400:1' ]] ||
    die 'the preceding hosted staging retirement is incomplete'
  cmp -s -- "$STAGE_ASSETS_COMPLETE" <(stage_assets_complete_body) ||
    die 'the preceding hosted staging completion receipt changed'
  for path in /srv/fetanagent/secrets/staging; do
    [[ ! -e "$path" && ! -L "$path" ]] || die 'the hosted staging secret directory remains'
  done
  for volume in fetanagent-staging-beta_kemerbet_session_control fetanagent-staging-beta_kemerbet_sessions; do
    if docker volume inspect "$volume" >/dev/null 2>&1; then
      die "a hosted staging volume remains: $volume"
    fi
  done
  stage_volumes="$(docker volume ls --filter label=com.docker.compose.project=fetanagent-staging-beta \
    --format '{{.Name}}')" || die 'the hosted staging volume inventory is unavailable'
  [[ -z "$stage_volumes" ]] || die 'a hosted staging volume remains'
  stage_containers="$(docker container ls --all \
    --filter label=com.docker.compose.project=fetanagent-staging-beta --format '{{.ID}}')" ||
    die 'the hosted staging container inventory is unavailable'
  [[ -z "$stage_containers" ]] ||
    die 'a hosted staging container remains'
  for unit in fetanagent-staging-runtime-expiry-stop.timer fetanagent-staging-runtime-expiry-stop.service; do
    path="/etc/systemd/system/$unit"
    [[ ! -e "$path" && ! -L "$path" ]] || die "a hosted staging unit remains: $unit"
    state="$(systemctl is-active "$unit" 2>/dev/null || true)"
    [[ "$state" == 'inactive' || "$state" == 'unknown' ]] ||
      die "a hosted staging unit is not confirmed inactive: $unit"
  done
}

require_production() {
  local attached count bots
  require_file "$HELPER" '0:0:755:1' "$HELPER_SHA256"
  require_file "$HELPER_SUDOERS" '0:0:440:1' "$HELPER_SUDOERS_SHA256"
  [[ -L "$PRODUCTION_CURRENT" &&
    "$(readlink -f -- "$PRODUCTION_CURRENT")" == \
      "/srv/fetanagent/production/releases/$EXPECTED_RELEASE_SHA" &&
    "$(<"$PRODUCTION_CURRENT/runtime-deployment-mode")" == 'inert-maintenance' &&
    "$(< /var/lib/fetanagent/production/routine-deposits.release)" == "$EXPECTED_RELEASE_SHA" &&
    ! -e /var/lib/fetanagent/production/companion-execution-v2.release &&
    ! -L /var/lib/fetanagent/production/companion-execution-v2.release ]] ||
    die 'the production release, mode, or markers changed'
  "$HELPER" verify "$HELPER_SHA256"
  runuser -u fetanagent-admin -- sudo -n "$HELPER" verify "$HELPER_SHA256" ||
    die 'the restricted production operator cannot verify the helper'
  "$HELPER" status "$EXPECTED_RELEASE_SHA" || die 'the production runtime is not healthy'
  attached="$(docker network inspect "$PRODUCTION_NETWORK" \
    --format '{{range .Containers}}{{println .Name}}{{end}}' | grep -v '^$' | LC_ALL=C sort)" ||
    die 'the protected production ingress network is unavailable'
  [[ "$attached" == $'fetanagent-production-gateway-1\nfetanagent-production-telebirr-device-bridge-1' ]] ||
    die 'the protected production ingress endpoints changed'
  count="$(docker ps --filter label=com.docker.compose.project=fetanagent-production \
    --format '{{.ID}}' | wc -l)" || die 'production containers cannot be counted'
  bots="$(docker ps --filter label=com.docker.compose.project=fetanagent-production \
    --filter label=com.docker.compose.service=bot --format '{{.ID}}' | wc -l)" ||
    die 'production bots cannot be counted'
  [[ "$count" -eq 11 && "$bots" -eq 1 ]] || die 'the production container or bot count changed'
  require_stage_assets_retired
  visudo -cf /etc/sudoers >/dev/null || die 'the sudoers configuration is invalid'
}

require_no_active_stage_authority() {
  local callers references pgrep_status=0 grep_status=0
  callers="$(pgrep -af '/usr/local/sbin/fetanagent-staging-(deploy-helper|continuous-availability)')" ||
    pgrep_status=$?
  [[ "$pgrep_status" -le 1 ]] || die 'the hosted staging process inventory failed'
  [[ -z "$callers" ]] || die 'a hosted staging helper process is active'
  references="$(grep -r -l -E 'fetanagent-staging-(deploy-helper|continuous-availability)' \
    /etc/systemd/system /lib/systemd/system /usr/lib/systemd/system)" || grep_status=$?
  [[ "$grep_status" -le 1 ]] || die 'the installed systemd unit inventory failed'
  [[ -z "$references" ]] ||
    die 'an installed systemd unit still references hosted staging authority'
}

check_authority_file() {
  local path="$1" metadata="$2" digest="$3"
  if [[ ! -e "$path" && ! -L "$path" ]]; then
    printf 'absent\n'
    return
  fi
  require_file "$path" "$metadata" "$digest"
  printf 'present\n'
}

authority_state() {
  local helper finalizer sudoers finalizer_sudoers
  require_no_active_stage_authority
  helper="$(check_authority_file "$STAGE_HELPER" '0:0:755:1' "$STAGE_HELPER_SHA256")"
  finalizer="$(check_authority_file "$STAGE_FINALIZER" '0:0:755:1' "$STAGE_FINALIZER_SHA256")"
  sudoers="$(check_authority_file "$STAGE_SUDOERS" '0:0:440:1' "$STAGE_SUDOERS_SHA256")"
  finalizer_sudoers="$(check_authority_file "$STAGE_FINALIZER_SUDOERS" '0:0:440:1' "$STAGE_FINALIZER_SUDOERS_SHA256")"
  if [[ ! -e "$STATE" && ! -L "$STATE" ]]; then
    [[ "$helper" == 'present' && "$finalizer" == 'present' &&
      "$sudoers" == 'present' && "$finalizer_sudoers" == 'present' ]] ||
      die 'the initial hosted staging authority inventory is not exact'
    printf 'ready\n'
    return
  fi
  require_state
  if [[ -e "$COMPLETE" || -L "$COMPLETE" ]]; then
    [[ "$helper" == 'absent' && "$finalizer" == 'absent' &&
      "$sudoers" == 'absent' && "$finalizer_sudoers" == 'absent' ]] ||
      die 'a retired hosted staging authority file remains'
    printf 'complete\n'
  else
    printf 'incomplete\n'
  fi
}

intent_body() {
  printf 'operation=hosted-stage-authority-retirement-v1\ndroplet=%s\nrelease=%s\nproduction_helper=%s\nstage_helper=%s\nstage_finalizer=%s\nstage_sudoers=%s\nstage_finalizer_sudoers=%s\n' \
    "$EXPECTED_DROPLET_ID" "$EXPECTED_RELEASE_SHA" "$HELPER_SHA256" \
    "$STAGE_HELPER_SHA256" "$STAGE_FINALIZER_SHA256" \
    "$STAGE_SUDOERS_SHA256" "$STAGE_FINALIZER_SUDOERS_SHA256"
}

require_state() {
  [[ ! -L "$STATE" && -d "$STATE" && "$(realpath -- "$STATE")" == "$STATE" &&
    "$(stat --format='%u:%g:%a' "$STATE")" == '0:0:700' &&
    ! -L "$INTENT" && -f "$INTENT" &&
    "$(stat --format='%u:%g:%a:%h' "$INTENT")" == '0:0:400:1' ]] ||
    die 'the one-use authority retirement state is unsafe'
  cmp -s -- "$INTENT" <(intent_body) || die 'the one-use authority intent changed'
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
  flock --nonblock 9 || die 'another production operation is running'
}

run_operation() {
  local requested="$1" state path
  acquire_lock
  require_production
  state="$(authority_state)"
  if [[ "$requested" == 'inspect' ]]; then
    printf 'hosted staging authority: %s; production unchanged\n' "$state"
    return
  fi
  [[ "$requested" == "$CONFIRMATION" ]] || die 'the exact one-use confirmation is required'
  if [[ "$state" == 'complete' ]]; then
    printf 'hosted staging authority already retired; production unchanged\n'
    return
  fi
  if [[ "$state" == 'ready' ]]; then
    install -d -o root -g root -m 0700 "$STATE"
    intent_body | install -o root -g root -m 0400 /dev/stdin "$INTENT"
    require_state
  fi
  for path in "$STAGE_SUDOERS" "$STAGE_FINALIZER_SUDOERS"; do
    if [[ -e "$path" || -L "$path" ]]; then rm -- "$path"; fi
  done
  visudo -cf /etc/sudoers >/dev/null || die 'sudoers is invalid after retiring the stage grants'
  for path in "$STAGE_HELPER" "$STAGE_FINALIZER"; do
    if [[ -e "$path" || -L "$path" ]]; then rm -- "$path"; fi
  done
  require_production
  [[ "$(authority_state)" == 'incomplete' &&
    "$(check_authority_file "$STAGE_HELPER" '0:0:755:1' "$STAGE_HELPER_SHA256")" == 'absent' &&
    "$(check_authority_file "$STAGE_FINALIZER" '0:0:755:1' "$STAGE_FINALIZER_SHA256")" == 'absent' &&
    "$(check_authority_file "$STAGE_SUDOERS" '0:0:440:1' "$STAGE_SUDOERS_SHA256")" == 'absent' &&
    "$(check_authority_file "$STAGE_FINALIZER_SUDOERS" '0:0:440:1' "$STAGE_FINALIZER_SUDOERS_SHA256")" == 'absent' ]] ||
    die 'a hosted staging authority file remains after retirement'
  (intent_body; printf 'status=complete\n') |
    install -o root -g root -m 0400 /dev/stdin "$COMPLETE"
  [[ "$(authority_state)" == 'complete' ]] || die 'the authority completion check failed'
  printf 'four exact hosted staging authority files retired; production healthy\n'
}

case "${1:-}" in
  inspect) [[ $# -eq 1 ]] || die 'inspect takes no other arguments'; run_operation inspect ;;
  retire) [[ $# -eq 2 ]] || die 'retire requires the exact confirmation'; run_operation "$2" ;;
  *) die 'use inspect or retire' ;;
esac
