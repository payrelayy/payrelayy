#!/usr/bin/env bash
# One-use, root-only helper rotation after hosted staging is retired.
# This operation changes no application container, database role, or financial switch.
set -euo pipefail
IFS=$'\n\t'
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077

readonly EXPECTED_DROPLET_ID='593344964'
readonly METADATA_ID='http://169.254.169.254/metadata/v1/id'
readonly SOURCE_REVIEW='hosted-stage-retirement-v1'
# Fill these exact live values only after a read-only Droplet preflight.
readonly PREDECESSOR_SHA256='9552bd3fb9c2f1fa3cf60ff1d47c583702af1a9020e716b16186a531ddc12e1e'
readonly SUCCESSOR_SHA256='0263922632b157fac3eb862c2445df71f1d8f3fd5461bb8cdcdba8a58ab8f292'
readonly HELPER='/usr/local/sbin/fetanagent-production-deploy-helper-v2'
readonly SUDOERS='/etc/sudoers.d/fetanagent-production-deploy-helper-v2'
readonly STATE='/var/lib/fetanagent/production-v2-hosted-stage-retirement-helper-rotation-v1'
readonly HELPER_LOCK='/var/lib/fetanagent/production/helper.lock'
readonly PRODUCTION_STATE='/var/lib/fetanagent/production'
readonly EXPECTED_CURRENT_SHA='62d2499bbe901862b9f4262d955f57c03baf392f'
readonly EXPECTED_CURRENT_MODE='inert-maintenance'
readonly EXPECTED_ROUTINE_MARKER_SHA='62d2499bbe901862b9f4262d955f57c03baf392f'
readonly EXPECTED_EXECUTION_V2_MARKER_SHA='absent'
readonly CURRENT_LINK='/srv/fetanagent/production/current'
readonly EXPECTED_RELEASE="/srv/fetanagent/production/releases/$EXPECTED_CURRENT_SHA"
readonly ROUTINE_MARKER='/var/lib/fetanagent/production/routine-deposits.release'
readonly EXECUTION_V2_MARKER='/var/lib/fetanagent/production/companion-execution-v2.release'
readonly STAGED_HELPER='/root/fetanagent-production-v2-hosted-stage-retirement-helper-rotation-v1-input/fetanagent-production-deploy-helper-v2.next'
readonly PREDECESSOR_ARCHIVE="$STATE/predecessor-helper"
readonly DISABLED_SUDOERS="$STATE/disabled-predecessor-sudoers"
readonly NEXT_HELPER='/usr/local/sbin/.fetanagent-production-deploy-helper-v2.hosted-stage-retirement-rotation-v1-next'
readonly NEXT_SUDOERS="$STATE/successor-sudoers.next"
readonly INTENT="$STATE/intent-v1"
readonly COMPLETE="$STATE/completed-v1"
readonly CONFIRMATION='ROTATE EXACT PRODUCTION V2 HOSTED STAGE RETIREMENT HELPER V1'

die() { printf 'production helper rotation stopped: %s\n' "$*" >&2; exit 1; }

[[ "$PREDECESSOR_SHA256" =~ ^[0-9a-f]{64}$ &&
  "$SUCCESSOR_SHA256" =~ ^[0-9a-f]{64}$ &&
  "$EXPECTED_CURRENT_SHA" =~ ^[0-9a-f]{40}$ &&
  "$EXPECTED_CURRENT_MODE" =~ ^(operational|shadow-review|inert-maintenance)$ &&
  ( "$EXPECTED_ROUTINE_MARKER_SHA" == 'absent' ||
    "$EXPECTED_ROUTINE_MARKER_SHA" =~ ^[0-9a-f]{40}$ ) &&
  ( "$EXPECTED_EXECUTION_V2_MARKER_SHA" == 'absent' ||
    "$EXPECTED_EXECUTION_V2_MARKER_SHA" =~ ^[0-9a-f]{40}$ ) ]] ||
  die 'exact live helper, release, mode, and marker attestations are required before any rotation action'

[[ "$(id -u)" == '0' && "$(id -un)" == 'root' ]] || die 'root identity is required'
[[ -z "${SUDO_USER:-}" && -z "${DOCKER_HOST:-}" && -z "${DOCKER_CONTEXT:-}" ]] ||
  die 'sudo and Docker environment overrides are forbidden'
for command in bash cmp curl cut docker flock id install mv readlink realpath runuser sha256sum stat sudo visudo; do
  command -v "$command" >/dev/null 2>&1 || die "required command is absent: $command"
done
[[ "$(curl --fail --silent --show-error --noproxy '*' --max-time 3 "$METADATA_ID")" == \
  "$EXPECTED_DROPLET_ID" ]] || die 'this is not the reviewed production Droplet'

expected_sudoers() {
  local digest="$1"
  printf 'fetanagent-admin ALL=(root) NOPASSWD: sha256:%s %s *\n' "$digest" "$HELPER"
}

require_file() {
  local path="$1" mode="$2" digest="$3"
  [[ ! -L "$path" && -f "$path" && "$(realpath -- "$path")" == "$path" &&
    "$(stat --format='%u:%g:%a:%h' "$path")" == "0:0:$mode:1" &&
    "$(sha256sum -- "$path" | cut -d ' ' -f 1)" == "$digest" ]] ||
    die "an exact root-owned rotation file is absent or changed: $path"
}

require_sudoers() {
  local path="$1" digest="$2"
  [[ ! -L "$path" && -f "$path" && "$(realpath -- "$path")" == "$path" &&
    "$(stat --format='%u:%g:%a:%h' "$path")" == '0:0:440:1' ]] ||
    die "the exact sudoers file is absent or unsafe: $path"
  cmp -s -- "$path" <(expected_sudoers "$digest") || die 'the sudoers grant differs from its reviewed digest pin'
}

require_state() {
  [[ ! -L "$STATE" && -d "$STATE" && "$(realpath -- "$STATE")" == "$STATE" &&
    "$(stat --format='%u:%g:%a' "$STATE")" == '0:0:700' ]] ||
    die 'the rotation state directory is unsafe'
}

intent_body() {
  printf 'rotation=production-v2-hosted-stage-retirement-helper-v1\ndroplet_id=%s\nsource_review=%s\ncurrent_release=%s\ncurrent_mode=%s\nroutine_marker=%s\nexecution_v2_marker=%s\npredecessor_sha256=%s\nsuccessor_sha256=%s\n' \
    "$EXPECTED_DROPLET_ID" "$SOURCE_REVIEW" "$EXPECTED_CURRENT_SHA" "$EXPECTED_CURRENT_MODE" \
    "$EXPECTED_ROUTINE_MARKER_SHA" "$EXPECTED_EXECUTION_V2_MARKER_SHA" \
    "$PREDECESSOR_SHA256" "$SUCCESSOR_SHA256"
}

require_record() {
  local path="$1" expected="$2"
  [[ ! -L "$path" && -f "$path" && "$(realpath -- "$path")" == "$path" &&
    "$(stat --format='%u:%g:%a:%h' "$path")" == '0:0:400:1' ]] ||
    die "the rotation record is absent or unsafe: $path"
  cmp -s -- "$path" <("$expected") || die "the rotation record differs: $path"
}

complete_body() {
  intent_body
  printf 'status=complete\n'
}

install_record() {
  local path="$1" body="$2" next="$1.next"
  if [[ ! -e "$next" && ! -L "$next" ]]; then
    "$body" | install -o root -g root -m 0400 /dev/stdin "$next"
  fi
  require_record "$next" "$body"
  mv -T -- "$next" "$path"
  require_record "$path" "$body"
}

require_staged_successor() {
  [[ ! -L "${STAGED_HELPER%/*}" && -d "${STAGED_HELPER%/*}" &&
    "$(realpath -- "${STAGED_HELPER%/*}")" == "${STAGED_HELPER%/*}" &&
    "$(stat --format='%u:%g:%a' "${STAGED_HELPER%/*}")" == '0:0:700' ]] ||
    die 'the root-only successor directory is unsafe'
  require_file "$STAGED_HELPER" 600 "$SUCCESSOR_SHA256"
  bash -n "$STAGED_HELPER" || die 'the successor helper is not valid Bash'
}

require_lock_file() {
  [[ ! -L "$HELPER_LOCK" && -f "$HELPER_LOCK" &&
    "$(realpath -- "$HELPER_LOCK")" == "$HELPER_LOCK" &&
    "$(stat --format='%u:%g:%a:%h' "$HELPER_LOCK")" == '0:0:600:1' ]] ||
    die 'the production helper lock is unsafe'
}

require_marker() {
  local path="$1" expected="$2"
  if [[ "$expected" == 'absent' ]]; then
    [[ ! -e "$path" && ! -L "$path" ]] || die "an unexpected release marker exists: $path"
    return
  fi
  [[ ! -L "$path" && -f "$path" && "$(realpath -- "$path")" == "$path" &&
    "$(stat --format='%u:%g:%a:%h' "$path")" == '0:0:600:1' ]] ||
    die "the expected release marker is missing or unsafe: $path"
  cmp -s -- "$path" <(printf '%s\n' "$expected") ||
    die "the release marker differs from its attested SHA: $path"
}

require_historical_transition_receipts() {
  local receipt name digest expected_content record actual expected
  local -a receipts=(
    'pending-276aeae5a4d595f37ad36620b5c7e17c693af90a.previous|e55f44dc19ecf0b8822e726845a959d4a5fe932403b49798b945cb49006a8509|/srv/fetanagent/production/releases/075b8804f16814de6f4f8903229b9d7e268734f7'
    'pending-5b315439f1a933c98553e386426bfc811e7c4b2c.previous|d2d008f17cdba2836d829bab43d7f3f7f0a20ca7edd0f6e5ecba612bc7497ddd|/srv/fetanagent/production/releases/69be82ac3e49ff8c63c64c9aa7926e0046b48a10'
    'pending-6123c21374140e03ac4e792b26d125f45afdcbfb.previous|aaf2eb305efd93ea141315c75e5de3c2655159d431f8730dfc3a5010f39352e8|/srv/fetanagent/production/releases/5af75a11513ad1491c72b784004b3f19aefe0fea'
    'pending-7dbd6ce21d7e9c9777249da6733eeb9bbc7c15b4.previous|1c659571cb8ce0d2cdedba2499a0d568c3d240f0696275e1351bf8d39ebfb54f|/srv/fetanagent/production/releases/ac4c920b4af8a19d787c2a476deee8b6a699a731'
    'pending-8a4d4d65b552705fa2f1327888e0090083093969.previous|1b132fc46fd58d289fbbb83514d5ed7b916f7cacd6810a72078602c00d6bc6b5|/srv/fetanagent/production/releases/b4801e851315c6118d21c495b4003c8611b78362'
    'pending-bot-bcc479be0f2e807203df5612d380002fd6df2ee5.previous|50f8ebd6a25451e4be58bf620d768a3302f461c9393ccbe72b385a8388445e0f|69be82ac3e49ff8c63c64c9aa7926e0046b48a10'
    'pending-e864035fc5ba865a294ceeb638be15c22b8e3568.previous|1ab0402be766593c94940cbd766aaac07386d47c07151bd4dc0524f8fa4aa7f8|/srv/fetanagent/production/releases/69c9f8f469ec21507b935e4bf4c5a17b82188cde'
    'pending-ff360aef044a659e0d16a779e3043b838771934e.previous|1c659571cb8ce0d2cdedba2499a0d568c3d240f0696275e1351bf8d39ebfb54f|/srv/fetanagent/production/releases/ac4c920b4af8a19d787c2a476deee8b6a699a731'
  )
  [[ ! -L "$PRODUCTION_STATE" && -d "$PRODUCTION_STATE" &&
    "$(realpath -- "$PRODUCTION_STATE")" == "$PRODUCTION_STATE" &&
    "$(stat --format='%u:%g:%a' "$PRODUCTION_STATE")" == '0:0:700' ]] ||
    die 'the production state directory is unsafe'
  expected="$(printf '%s\n' "${receipts[@]}" | cut -d '|' -f 1 | LC_ALL=C sort)"
  actual="$(find "$PRODUCTION_STATE" -mindepth 1 -maxdepth 1 -name 'pending-*' \
    -printf '%f\n' | LC_ALL=C sort)"
  [[ "$actual" == "$expected" ]] ||
    die 'a new or missing production transition receipt requires review before helper rotation'
  for record in "${receipts[@]}"; do
    IFS='|' read -r name digest expected_content <<<"$record"
    receipt="$PRODUCTION_STATE/$name"
    require_file "$receipt" 600 "$digest"
    [[ "$(<"$receipt")" == "$expected_content" &&
      "$name" != "pending-$EXPECTED_CURRENT_SHA.previous" &&
      "$expected_content" != "$EXPECTED_CURRENT_SHA" &&
      "$expected_content" != "$EXPECTED_RELEASE" ]] ||
      die 'a historical production transition receipt is no longer safe'
  done
}

require_current_release() {
  local stage_ids bot_ids id bot_project bot_count=0
  [[ -L "$CURRENT_LINK" && "$(readlink -f -- "$CURRENT_LINK")" == "$EXPECTED_RELEASE" &&
    ! -L "$EXPECTED_RELEASE/runtime-deployment-mode" &&
    -f "$EXPECTED_RELEASE/runtime-deployment-mode" &&
    "$(stat --format='%u:%g:%a:%h' "$EXPECTED_RELEASE/runtime-deployment-mode")" == '0:0:444:1' &&
    "$(<"$EXPECTED_RELEASE/runtime-deployment-mode")" == "$EXPECTED_CURRENT_MODE" ]] ||
    die 'the active production release or deployment mode differs from the read-only attestation'
  require_marker "$ROUTINE_MARKER" "$EXPECTED_ROUTINE_MARKER_SHA"
  require_marker "$EXECUTION_V2_MARKER" "$EXPECTED_EXECUTION_V2_MARKER_SHA"
  require_historical_transition_receipts
  stage_ids="$(docker container ls --all \
    --filter 'label=com.docker.compose.project=fetanagent-staging-beta' --format '{{.ID}}')" ||
    die 'the hosted staging container inventory is unavailable'
  [[ -z "$stage_ids" ]] || die 'hosted staging containers are still running'
  bot_ids="$(docker container ls --filter 'label=com.docker.compose.service=bot' --format '{{.ID}}')" ||
    die 'the Telegram bot inventory is unavailable'
  while IFS= read -r id; do
    [[ -n "$id" ]] || continue
    bot_project="$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' "$id")" ||
      die 'a Telegram bot container cannot be inspected'
    [[ "$bot_project" == 'fetanagent-production' ]] ||
      die 'another Telegram bot is running; retire it before rotating the production helper'
    bot_count=$((bot_count + 1))
  done <<<"$bot_ids"
  [[ "$bot_count" -eq 1 ]] || die 'exactly one production Telegram bot must be running'
}

acquire_lock() {
  require_lock_file
  exec 9>>"$HELPER_LOCK"
  flock --nonblock 9 || die 'a production deployment operation is in progress'
}

require_completed_state() {
  require_current_release
  require_file "$HELPER" 755 "$SUCCESSOR_SHA256"
  require_sudoers "$SUDOERS" "$SUCCESSOR_SHA256"
  require_state
  require_record "$INTENT" intent_body
  require_record "$COMPLETE" complete_body
  require_file "$PREDECESSOR_ARCHIVE" 400 "$PREDECESSOR_SHA256"
  require_sudoers "$DISABLED_SUDOERS" "$PREDECESSOR_SHA256"
  [[ ! -e "$NEXT_HELPER" && ! -L "$NEXT_HELPER" &&
    ! -e "$NEXT_SUDOERS" && ! -L "$NEXT_SUDOERS" &&
    ! -e "$INTENT.next" && ! -L "$INTENT.next" &&
    ! -e "$COMPLETE.next" && ! -L "$COMPLETE.next" ]] ||
    die 'an unexpected partial install remains after completion'
  visudo -cf /etc/sudoers >/dev/null || die 'the installed sudoers configuration is invalid'
  runuser -u fetanagent-admin -- sudo -n "$HELPER" verify "$SUCCESSOR_SHA256" ||
    die 'the restricted deployment account cannot verify the successor helper'
  "$HELPER" status "$EXPECTED_CURRENT_SHA" ||
    die 'the live production release did not pass the successor helper health check'
}

inspect() {
  local installed_sha
  acquire_lock
  require_current_release
  installed_sha="$(sha256sum -- "$HELPER" | cut -d ' ' -f 1)"
  case "$installed_sha" in
    "$PREDECESSOR_SHA256")
      require_file "$HELPER" 755 "$PREDECESSOR_SHA256"
      require_sudoers "$SUDOERS" "$PREDECESSOR_SHA256"
      [[ ! -e "$STATE" && ! -L "$STATE" ]] || die 'unexpected partial rotation state'
      visudo -cf /etc/sudoers >/dev/null || die 'the installed sudoers configuration is invalid'
      runuser -u fetanagent-admin -- sudo -n "$HELPER" verify "$PREDECESSOR_SHA256" ||
        die 'the restricted deployment account cannot verify the predecessor helper'
      "$HELPER" status "$EXPECTED_CURRENT_SHA" ||
        die 'the live production release did not pass the predecessor helper health check'
      printf 'predecessor-exact; no production runtime changed\n'
      ;;
    "$SUCCESSOR_SHA256")
      require_completed_state
      printf 'successor-exact; rotation complete; no production runtime changed\n'
      ;;
    *) die 'the installed helper has an unknown digest' ;;
  esac
}

rotate() {
  local installed_sha
  [[ $# -eq 1 && "$1" == "$CONFIRMATION" ]] || die 'the exact rotation confirmation is required'
  require_staged_successor
  acquire_lock
  require_current_release
  visudo -cf /etc/sudoers >/dev/null || die 'the installed sudoers configuration is invalid'

  if [[ ! -e "$STATE" && ! -L "$STATE" ]]; then
    require_file "$HELPER" 755 "$PREDECESSOR_SHA256"
    require_sudoers "$SUDOERS" "$PREDECESSOR_SHA256"
    "$HELPER" status "$EXPECTED_CURRENT_SHA" ||
      die 'the live production release did not pass the predecessor helper health check'
    install -d -o root -g root -m 0700 "$STATE"
  fi
  require_state
  if [[ -e "$COMPLETE" || -L "$COMPLETE" ]]; then
    require_completed_state
    printf 'successor-exact; rotation complete; no production runtime changed\n'
    return
  fi
  if [[ ! -e "$INTENT" && ! -L "$INTENT" ]]; then
    install_record "$INTENT" intent_body
  fi
  require_record "$INTENT" intent_body

  if [[ ! -e "$PREDECESSOR_ARCHIVE" && ! -L "$PREDECESSOR_ARCHIVE" ]]; then
    require_file "$HELPER" 755 "$PREDECESSOR_SHA256"
    install -o root -g root -m 0400 "$HELPER" "$PREDECESSOR_ARCHIVE"
  fi
  require_file "$PREDECESSOR_ARCHIVE" 400 "$PREDECESSOR_SHA256"

  if [[ -e "$SUDOERS" || -L "$SUDOERS" ]]; then
    if cmp -s -- "$SUDOERS" <(expected_sudoers "$PREDECESSOR_SHA256"); then
      [[ ! -e "$DISABLED_SUDOERS" && ! -L "$DISABLED_SUDOERS" ]] ||
        die 'a predecessor grant is active despite an archived grant'
      require_sudoers "$SUDOERS" "$PREDECESSOR_SHA256"
      mv -T -- "$SUDOERS" "$DISABLED_SUDOERS"
    else
      require_sudoers "$SUDOERS" "$SUCCESSOR_SHA256"
    fi
  fi
  require_sudoers "$DISABLED_SUDOERS" "$PREDECESSOR_SHA256"

  installed_sha="$(sha256sum -- "$HELPER" | cut -d ' ' -f 1)"
  if [[ "$installed_sha" == "$PREDECESSOR_SHA256" ]]; then
    require_file "$HELPER" 755 "$PREDECESSOR_SHA256"
    [[ ! -e "$SUDOERS" && ! -L "$SUDOERS" ]] || die 'the predecessor grant was not disabled'
    if [[ ! -e "$NEXT_HELPER" && ! -L "$NEXT_HELPER" ]]; then
      install -o root -g root -m 0755 "$STAGED_HELPER" "$NEXT_HELPER"
    fi
    require_file "$NEXT_HELPER" 755 "$SUCCESSOR_SHA256"
    mv -T -- "$NEXT_HELPER" "$HELPER"
  fi
  require_file "$HELPER" 755 "$SUCCESSOR_SHA256"
  "$HELPER" verify "$SUCCESSOR_SHA256"

  if [[ ! -e "$SUDOERS" && ! -L "$SUDOERS" ]]; then
    if [[ ! -e "$NEXT_SUDOERS" && ! -L "$NEXT_SUDOERS" ]]; then
      expected_sudoers "$SUCCESSOR_SHA256" |
        install -o root -g root -m 0440 /dev/stdin "$NEXT_SUDOERS"
    fi
    require_sudoers "$NEXT_SUDOERS" "$SUCCESSOR_SHA256"
    visudo -cf "$NEXT_SUDOERS" >/dev/null || die 'the successor sudoers rule is invalid'
    mv -T -- "$NEXT_SUDOERS" "$SUDOERS"
  fi
  require_sudoers "$SUDOERS" "$SUCCESSOR_SHA256"
  visudo -cf /etc/sudoers >/dev/null || die 'the installed sudoers configuration is invalid'
  runuser -u fetanagent-admin -- sudo -n "$HELPER" verify "$SUCCESSOR_SHA256" ||
    die 'the restricted deployment account could not verify the successor helper'
  require_current_release
  "$HELPER" status "$EXPECTED_CURRENT_SHA" ||
    die 'the live production release did not pass the successor helper health check'

  if [[ ! -e "$COMPLETE" && ! -L "$COMPLETE" ]]; then
    install_record "$COMPLETE" complete_body
  fi
  require_record "$COMPLETE" complete_body
  printf 'successor-exact; rotation complete; no production runtime changed\n'
}

case "${1:-}" in
  inspect) [[ $# -eq 1 ]] || die 'inspect takes no other argument'; inspect ;;
  rotate) shift; rotate "$@" ;;
  *) die 'use inspect or rotate' ;;
esac
