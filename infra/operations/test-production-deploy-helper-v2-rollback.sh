#!/usr/bin/env bash
set -euo pipefail

# Execute the checked-in rollback function with disposable paths and fake services.
# No production path, Docker daemon, network, or database is accessed.
helper="$(dirname "$0")/fetanagent-production-deploy-helper-v2.sh"
test_root="$(mktemp -d -p /tmp)"
[[ "$test_root" == /tmp/* ]] || exit 1
trap 'rm -rf -- "$test_root"' EXIT

CURRENT_LINK="$test_root/current"
candidate="$test_root/candidate"
predecessor="$test_root/predecessor"
call_log="$test_root/calls"
mkdir -- "$candidate" "$predecessor"

validate_rollback_transition() { :; }
compose_release() {
  printf 'compose %s %s\n' "$1" "$2" >>"$call_log"
  case "$2" in
    down) if [[ "$down_stops_bot" == true ]]; then bot_ids=''; fi ;;
    up) bot_ids='one-production-bot' ;;
  esac
}
restore_routine_marker_for_rollback() {
  printf 'marker %s\n' "$2" >>"$call_log"
}
restore_onewin_marker_for_rollback() {
  printf 'onewin marker %s\n' "$2" >>"$call_log"
}
restore_legacy_telebirr_bridge() { printf 'bridge %s\n' "$1" >>"$call_log"; }

source <(sed -n '/^rollback_transition() {/,/^}/p' "$helper")
declare -F rollback_transition >/dev/null
source <(sed -n '/^require_no_other_telegram_bot() {/,/^}/p' "$helper")
declare -F require_no_other_telegram_bot >/dev/null

PROJECT_NAME='fetanagent-production'
bot_ids='one-production-bot'
bot_project='fetanagent-production'
down_stops_bot=true
die() { printf 'bot guard: %s\n' "$*" >&2; exit 1; }
docker() {
  case "$1 $2" in
    'container ls') printf '%s\n' "$bot_ids" ;;
    'inspect --format') printf '%s\n' "$bot_project" ;;
    *) die 'unexpected Docker call in the isolated test' ;;
  esac
}
require_no_other_telegram_bot exactly-one
bot_project='unrelated-telegram-poller'
if (require_no_other_telegram_bot at-most-one) >/dev/null 2>&1; then
  die 'a second Telegram poller was accepted'
fi
bot_project='fetanagent-production'
bot_ids=$'one-production-bot\nsecond-production-bot'
if (require_no_other_telegram_bot at-most-one) >/dev/null 2>&1; then
  die 'two production Telegram bots were accepted'
fi
bot_ids=''
if (require_no_other_telegram_bot exactly-one) >/dev/null 2>&1; then
  die 'an absent production Telegram bot passed the exact-one check'
fi
bot_ids='one-production-bot'

ROLLBACK_PREVIOUS="$predecessor"
ln -s -- "$candidate" "$CURRENT_LINK"
bot_ids=$'one-production-bot\nsecond-production-bot'
if (rollback_transition "${candidate##*/}" "$candidate") >/dev/null 2>&1; then
  die 'rollback accepted two running production Telegram bots'
fi
[[ ! -s "$call_log" && "$(readlink -f -- "$CURRENT_LINK")" == "$candidate" ]] ||
  die 'rejected rollback mutated the production release'

bot_ids='one-production-bot'
down_stops_bot=false
if (rollback_transition "${candidate##*/}" "$candidate") >/dev/null 2>&1; then
  die 'rollback restarted a predecessor while the failed bot remained running'
fi
cmp -s -- "$call_log" <(printf 'compose %s down\n' "$candidate") ||
  die 'rollback did not stop before the predecessor restart'
[[ "$(readlink -f -- "$CURRENT_LINK")" == "$candidate" ]] ||
  die 'failed rollback switched the current release'
down_stops_bot=true
bot_ids='one-production-bot'
: >"$call_log"

rollback_transition "${candidate##*/}" "$candidate"
[[ "$(readlink -f -- "$CURRENT_LINK")" == "$predecessor" ]] ||
  { printf 'production predecessor was not restored\n' >&2; exit 1; }
cmp -s -- "$call_log" <(printf 'compose %s down\nonewin marker %s\nmarker %s\ncompose %s up\nbridge %s\n' \
  "$candidate" "$predecessor" \
  "$predecessor" "$predecessor" "${candidate##*/}") ||
  { printf 'production rollback order changed\n' >&2; exit 1; }

ROLLBACK_PREVIOUS=''
: >"$call_log"
rm -- "$CURRENT_LINK"
ln -s -- "$candidate" "$CURRENT_LINK"
bot_ids='one-production-bot'
rollback_transition "${candidate##*/}" "$candidate" 2>"$test_root/no-predecessor.stderr"
[[ ! -e "$CURRENT_LINK" && ! -L "$CURRENT_LINK" ]] ||
  { printf 'failed release remained current without a predecessor\n' >&2; exit 1; }
grep -Fq 'No production predecessor exists; the failed release remains stopped' \
  "$test_root/no-predecessor.stderr" ||
  { printf 'missing explicit no-predecessor recovery notice\n' >&2; exit 1; }
cmp -s -- "$call_log" <(printf 'compose %s down\nonewin marker \nmarker \nbridge %s\n' \
  "$candidate" "${candidate##*/}") ||
  { printf 'no-predecessor rollback restarted another service\n' >&2; exit 1; }

printf 'production v2 rollback and bot uniqueness verified\n'
