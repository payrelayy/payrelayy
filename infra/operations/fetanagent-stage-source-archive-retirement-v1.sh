#!/usr/bin/env bash
# One-use retirement of two exact obsolete stage source archives. Preserve all
# Git refs and unreachable objects in sealed root-only historical provenance.
set -euo pipefail
IFS=$'\n\t'
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH
GIT_NO_LAZY_FETCH=1
GIT_OPTIONAL_LOCKS=0
export GIT_NO_LAZY_FETCH GIT_OPTIONAL_LOCKS
umask 077

readonly DROPLET_ID='593344964'
readonly RELEASE_SHA='c2c33b09b4a7711026f0057c675ea9341c109421'
readonly PRODUCTION_HELPER='/usr/local/sbin/fetanagent-production-deploy-helper-v2'
readonly PRODUCTION_HELPER_SHA='0263922632b157fac3eb862c2445df71f1d8f3fd5461bb8cdcdba8a58ab8f292'
readonly PRODUCTION_SUDOERS='/etc/sudoers.d/fetanagent-production-deploy-helper-v2'
readonly PRODUCTION_SUDOERS_SHA='3c0af9cdacd5f9837c21ea49b2f7234556f5f5692f9a2db7db9094beec309451'
readonly PRODUCTION_LOCK='/var/lib/fetanagent/production/helper.lock'
readonly PAYLOAD_RECEIPT='/var/lib/fetanagent/stage-payload-retirement-v1/complete-v1'
readonly PAYLOAD_RECEIPT_SHA='c43ed1ac7df17bb2c3fd1441b0ec33421ca87bc38d1f754edd207894bbd05297'
readonly H19_GUARD='/usr/local/sbin/fetanagent-production-ingress-h19'
readonly H19_GUARD_SHA='73f447a25ff1c0c242a16ff04d0c0fd572fb78b20e55cec082659c8b760fd9d3'

readonly LEGACY_RELEASES='/srv/fetanagent/releases'
readonly LEGACY_RELEASES_TREE_SHA='1c1909491d32e5f812b3682762635c910bb565e16311bad10f281949e30054a6'
readonly OWNER_PATCH_PARENT='/srv/fetanagent/owner-patches'
readonly OWNER_PATCH='/srv/fetanagent/owner-patches/826aaba79ed3e303452c4a7e04e0f6f90f699898'
readonly OWNER_PATCH_TREE_SHA='466bf953b69806731fa5ddf27b40435c2caded8b0be5baa2483603e32d536a58'
readonly GIT_TREE_SHA='d50e49972ca6b2503123df90d0a8f81f823201c2ecbf6a8468e53c4fbaff18ec'
readonly GIT_HEAD='826aaba79ed3e303452c4a7e04e0f6f90f699898'
readonly GIT_REFS_SHA='08de6fc46a01b7dde19b6a2f2b1005200df12f74f0b28c8ab31409abcb0cbe30'
readonly GIT_UNREACHABLE_SHA='373b87626020b6e9f06ba1fec9bb3ba11d4fa94cc9c6fd4b2d6772e1570390a2'

readonly CANDIDATE_BUNDLE='/var/lib/fetanagent/.retired-stage-source-history-v1.bundle.next'
readonly BUNDLE_SHA='a050ad52c874a84550ee35b4a9c47e52b3cb4f5d9faaf2b6864c65348b3ec819'
readonly BUNDLE_BYTES='3321555'
readonly STATE='/var/lib/fetanagent/retired-stage-source-history-v1'
readonly INTENT="$STATE/intent-v1"
readonly REFS="$STATE/refs-v1"
readonly UNREACHABLE="$STATE/unreachable-v1"
readonly BUNDLE="$STATE/source-history-v1.bundle"
readonly GIT_TAR="$STATE/git-objects-v1.tar"
readonly ARCHIVE_RECEIPT="$STATE/archive-v1"
readonly COMPLETE="$STATE/complete-v1"
readonly CONFIRMATION='SEAL HISTORY AND DELETE EXACT STAGE SOURCE ARCHIVES V1'

die() { printf 'stage source archive retirement stopped: %s\n' "$*" >&2; exit 1; }

[[ "$(id -u)" == 0 && "$(id -un)" == root ]] || die 'direct root is required'
[[ -z "${SUDO_USER:-}" && -z "${DOCKER_HOST:-}" && -z "${DOCKER_CONTEXT:-}" ]] ||
  die 'sudo or Docker overrides are forbidden'
for program in chmod cmp curl cut df docker find findmnt flock git grep id install mv readlink realpath rm rmdir runuser sha256sum sort stat sudo tail tar visudo wc xargs; do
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
  require_file "$PAYLOAD_RECEIPT" '0:0:400:1' "$PAYLOAD_RECEIPT_SHA"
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

require_unreferenced() {
  local ids container mounts source root references caller_dir
  local -a caller_dirs=(/usr/local/sbin /etc/sudoers.d)
  ids="$(docker ps --all --quiet)" || die 'container mount inventory failed'
  [[ -n "$ids" ]] || die 'the production container inventory is unexpectedly empty'
  while IFS= read -r container; do
    mounts="$(docker inspect "$container" --format '{{range .Mounts}}{{println .Source}}{{end}}')" ||
      die "container mounts could not be inspected: $container"
    while IFS= read -r source; do
      for root in "$LEGACY_RELEASES" "$OWNER_PATCH_PARENT"; do
        if stage_mount_overlaps "$source" "$root"; then
          die "a container mount overlaps a legacy source archive: $container"
        fi
      done
    done <<< "$mounts"
  done <<< "$ids"
  for caller_dir in /etc/systemd/system /lib/systemd/system /usr/lib/systemd/system; do
    if [[ -d "$caller_dir" ]]; then
      caller_dirs+=("$caller_dir")
    elif [[ -e "$caller_dir" || -L "$caller_dir" ]]; then
      die "an installed caller directory changed type: $caller_dir"
    fi
  done
  for root in "$LEGACY_RELEASES" "$OWNER_PATCH_PARENT"; do
    references="$(grep -RlF -- "$root" "${caller_dirs[@]}" 2>/dev/null)" ||
      [[ $? -eq 1 ]] || die 'installed caller inventory failed'
    [[ -z "$references" ]] || die "an installed caller references a legacy archive: $root"
  done
}

tree_digest() {
  local root="$1"
  (cd "$root" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d ' ' -f 1)
}

require_tree() {
  local root="$1" metadata="$2" files="$3" dirs="$4" digest="$5" entry mount mounts
  [[ ! -L "$root" && -d "$root" && "$(realpath -- "$root")" == "$root" &&
    "$(stat --format='%u:%g:%a:%h' "$root")" == "$metadata" ]] ||
    die "the reviewed archive root changed: $root"
  entry="$(find "$root" -xdev ! -type d ! -type f -print -quit)" || die 'archive file type inventory failed'
  [[ -z "$entry" ]] || die "an archive contains a symlink or special file: $root"
  entry="$(find "$root" -xdev -type f -links +1 -print -quit)" || die 'archive hardlink inventory failed'
  [[ -z "$entry" ]] || die "an archive contains a hardlinked file: $root"
  mounts="$(findmnt -rn -o TARGET)" || die 'the host mount inventory failed'
  while IFS= read -r mount; do
    case "$mount" in "$root"|"$root"/*) die "an archive tree is mounted: $mount" ;; esac
  done <<< "$mounts"
  [[ "$(find "$root" -xdev -type f | wc -l)" -eq "$files" &&
    "$(find "$root" -xdev -type d | wc -l)" -eq "$dirs" ]] ||
    die "the archive file or directory inventory changed: $root"
  [[ "$(tree_digest "$root")" == "$digest" ]] || die "the archive tree digest changed: $root"
}

require_sources() {
  local entry refs fsck status
  require_tree "$LEGACY_RELEASES" '0:0:755:101' 99 199 "$LEGACY_RELEASES_TREE_SHA"
  [[ ! -L "$OWNER_PATCH_PARENT" && -d "$OWNER_PATCH_PARENT" &&
    "$(realpath -- "$OWNER_PATCH_PARENT")" == "$OWNER_PATCH_PARENT" &&
    "$(stat --format='%u:%g:%a:%h' "$OWNER_PATCH_PARENT")" == '0:0:700:3' ]] ||
    die 'the owner-patches parent changed'
  entry="$(find "$OWNER_PATCH_PARENT" -mindepth 1 -maxdepth 1 -printf '%f\n')" ||
    die 'the owner-patches child inventory failed'
  [[ "$entry" == "$GIT_HEAD" ]] || die 'the owner-patches parent contains another child'
  require_tree "$OWNER_PATCH" '0:0:755:11' 664 112 "$OWNER_PATCH_TREE_SHA"
  require_tree "$OWNER_PATCH/.git" '0:0:755:8' 39 17 "$GIT_TREE_SHA"
  [[ "$(GIT_OPTIONAL_LOCKS=0 git -C "$OWNER_PATCH" rev-parse HEAD)" == "$GIT_HEAD" ]] ||
    die 'the owner-patches checkout revision changed'
  [[ -z "$(GIT_OPTIONAL_LOCKS=0 git -C "$OWNER_PATCH" status --porcelain --untracked-files=all)" ]] ||
    die 'the owner-patches checkout is not clean'
  refs="$(GIT_OPTIONAL_LOCKS=0 git -C "$OWNER_PATCH" show-ref | LC_ALL=C sort | sha256sum | cut -d ' ' -f 1)" ||
    die 'the historical refs could not be read'
  [[ "$refs" == "$GIT_REFS_SHA" &&
    "$(GIT_OPTIONAL_LOCKS=0 git -C "$OWNER_PATCH" show-ref | wc -l)" -eq 74 ]] ||
    die 'the historical Git refs changed'
  fsck="$(GIT_OPTIONAL_LOCKS=0 git -C "$OWNER_PATCH" fsck --full --no-reflogs --unreachable | LC_ALL=C sort | sha256sum | cut -d ' ' -f 1)" ||
    die 'the historical Git objects failed integrity checking'
  [[ "$fsck" == "$GIT_UNREACHABLE_SHA" &&
    "$(GIT_OPTIONAL_LOCKS=0 git -C "$OWNER_PATCH" fsck --full --no-reflogs --unreachable | wc -l)" -eq 2022 ]] ||
    die 'the unreachable historical objects changed'
}

intent_body() {
  printf 'operation=stage-source-archive-retirement-v1\ndroplet=%s\nrelease=%s\nproduction_helper=%s\npayload_receipt=%s\nlegacy_releases_tree=%s\nowner_patch_tree=%s\ngit_tree=%s\ngit_head=%s\ngit_refs=%s\ngit_unreachable=%s\nbundle=%s\n' \
    "$DROPLET_ID" "$RELEASE_SHA" "$PRODUCTION_HELPER_SHA" "$PAYLOAD_RECEIPT_SHA" \
    "$LEGACY_RELEASES_TREE_SHA" "$OWNER_PATCH_TREE_SHA" "$GIT_TREE_SHA" "$GIT_HEAD" \
    "$GIT_REFS_SHA" "$GIT_UNREACHABLE_SHA" "$BUNDLE_SHA"
}

archive_body() {
  printf 'bundle_sha256=%s\nbundle_bytes=%s\ngit_tar_sha256=%s\ngit_tar_bytes=%s\n' \
    "$(sha256sum -- "$BUNDLE" | cut -d ' ' -f 1)" "$(stat --format='%s' "$BUNDLE")" \
    "$(sha256sum -- "$GIT_TAR" | cut -d ' ' -f 1)" "$(stat --format='%s' "$GIT_TAR")"
}

require_state() {
  [[ ! -L "$STATE" && -d "$STATE" && "$(realpath -- "$STATE")" == "$STATE" &&
    "$(stat --format='%u:%g:%a' "$STATE")" == '0:0:700' ]] ||
    die 'the one-use state is unsafe'
  require_file "$INTENT" '0:0:400:1' "$(intent_body | sha256sum | cut -d ' ' -f 1)"
  cmp -s -- "$INTENT" <(intent_body) || die 'the one-use intent changed'
}

require_archive() {
  local line refs_line
  [[ ! -L "$BUNDLE" && -f "$BUNDLE" &&
    "$(stat --format='%u:%g:%a:%h' "$BUNDLE")" == '0:0:400:1' &&
    ! -L "$GIT_TAR" && -f "$GIT_TAR" &&
    "$(stat --format='%u:%g:%a:%h' "$GIT_TAR")" == '0:0:400:1' ]] ||
    die 'the sealed Git archives are missing or unsafe'
  require_file "$REFS" '0:0:400:1' "$GIT_REFS_SHA"
  require_file "$UNREACHABLE" '0:0:400:1' "$GIT_UNREACHABLE_SHA"
  require_file "$BUNDLE" '0:0:400:1' "$BUNDLE_SHA"
  [[ "$(stat --format='%s' "$BUNDLE")" == "$BUNDLE_BYTES" ]] ||
    die 'the sealed Git bundle size changed'
  [[ "$(git bundle list-heads "$BUNDLE" | grep -v ' HEAD$' | LC_ALL=C sort | sha256sum | cut -d ' ' -f 1)" == "$GIT_REFS_SHA" ]] ||
    die 'the Git bundle does not preserve all reviewed refs'
  line="$(git bundle list-heads "$BUNDLE" | grep ' HEAD$')" || die 'the detached checkout HEAD is missing from the bundle'
  [[ "$line" == "$GIT_HEAD HEAD" ]] || die 'the bundle detached checkout HEAD changed'
  tar -tf "$GIT_TAR" >/dev/null || die 'the sealed Git object snapshot is unreadable'
  [[ ! -L "$ARCHIVE_RECEIPT" && -f "$ARCHIVE_RECEIPT" &&
    "$(stat --format='%u:%g:%a:%h' "$ARCHIVE_RECEIPT")" == '0:0:400:1' ]] ||
    die 'the archive receipt is unsafe'
  cmp -s -- "$ARCHIVE_RECEIPT" <(intent_body; archive_body) ||
    die 'the sealed archive checksums or receipt changed'
}

acquire_lock() {
  [[ ! -L "$PRODUCTION_LOCK" && -f "$PRODUCTION_LOCK" &&
    "$(stat --format='%u:%g:%a:%h' "$PRODUCTION_LOCK")" == '0:0:600:1' ]] ||
    die 'the production helper lock is unsafe'
  exec 9>>"$PRODUCTION_LOCK"
  flock --nonblock 9 || die 'another production operation is running'
}

run_operation() {
  local requested="$1" available
  acquire_lock
  require_production
  require_unreferenced
  if [[ -e "$STATE" || -L "$STATE" ]]; then
    [[ "$requested" == inspect || "$requested" == "$CONFIRMATION" ]] ||
      die 'the exact one-use confirmation is required'
    require_state
    require_archive
    [[ ! -L "$COMPLETE" && -f "$COMPLETE" &&
      "$(stat --format='%u:%g:%a:%h' "$COMPLETE")" == '0:0:400:1' ]] ||
      die 'an incomplete one-use archival action requires manual review'
    cmp -s -- "$COMPLETE" <(intent_body; archive_body; printf 'status=complete\n') ||
      die 'the completion receipt changed'
    [[ ! -e "$LEGACY_RELEASES" && ! -L "$LEGACY_RELEASES" &&
      ! -e "$OWNER_PATCH_PARENT" && ! -L "$OWNER_PATCH_PARENT" ]] ||
      die 'a retired source archive remains'
    printf 'stage source archives: complete; production unchanged\n'
    return
  fi
  require_sources
  if [[ "$requested" == inspect ]]; then
    printf 'stage source archives: ready; production unchanged\n'
    return
  fi
  [[ "$requested" == "$CONFIRMATION" ]] || die 'the exact one-use confirmation is required'
  require_file "$CANDIDATE_BUNDLE" '0:0:400:1' "$BUNDLE_SHA"
  [[ "$(stat --format='%s' "$CANDIDATE_BUNDLE")" == "$BUNDLE_BYTES" ]] ||
    die 'the staged full Git bundle size changed'
  [[ "$(git bundle list-heads "$CANDIDATE_BUNDLE" | grep -v ' HEAD$' | LC_ALL=C sort | sha256sum | cut -d ' ' -f 1)" == "$GIT_REFS_SHA" &&
    "$(git bundle list-heads "$CANDIDATE_BUNDLE" | grep ' HEAD$')" == "$GIT_HEAD HEAD" ]] ||
    die 'the staged Git bundle does not preserve the reviewed refs and detached HEAD'
  available="$(df -B1 --output=avail /var/lib/fetanagent | tail -1)" || die 'archive capacity unavailable'
  [[ "$available" =~ ^[0-9]+$ && "$available" -gt 100000000 ]] ||
    die 'insufficient capacity to seal historical Git objects'
  install -d -o root -g root -m 0700 "$STATE"
  intent_body | install -o root -g root -m 0400 /dev/stdin "$INTENT"
  require_state
  GIT_OPTIONAL_LOCKS=0 git -C "$OWNER_PATCH" show-ref | LC_ALL=C sort |
    install -o root -g root -m 0400 /dev/stdin "$REFS"
  GIT_OPTIONAL_LOCKS=0 git -C "$OWNER_PATCH" fsck --full --no-reflogs --unreachable | LC_ALL=C sort |
    install -o root -g root -m 0400 /dev/stdin "$UNREACHABLE"
  mv -- "$CANDIDATE_BUNDLE" "$BUNDLE"
  git -c init.defaultBranch=main init -q "$STATE/bundle-verify"
  git -C "$STATE/bundle-verify" bundle verify "$BUNDLE" >/dev/null 2>&1 ||
    die 'the full-ref bundle is not independently restorable'
  rm -r -- "$STATE/bundle-verify"
  tar -cf "$GIT_TAR.tmp" -C "$OWNER_PATCH" .git
  tar -df "$GIT_TAR.tmp" -C "$OWNER_PATCH" >/dev/null ||
    die 'the full Git object snapshot differs from the source clone'
  chmod 0400 "$GIT_TAR.tmp"
  mv -- "$GIT_TAR.tmp" "$GIT_TAR"
  (intent_body; archive_body) | install -o root -g root -m 0400 /dev/stdin "$ARCHIVE_RECEIPT"
  require_archive
  require_sources
  rm -r -- "$LEGACY_RELEASES"
  rm -r -- "$OWNER_PATCH"
  rmdir -- "$OWNER_PATCH_PARENT"
  require_production
  require_unreferenced
  [[ ! -e "$LEGACY_RELEASES" && ! -L "$LEGACY_RELEASES" &&
    ! -e "$OWNER_PATCH_PARENT" && ! -L "$OWNER_PATCH_PARENT" ]] ||
    die 'the exact source archive retirement is incomplete'
  (intent_body; archive_body; printf 'status=complete\n') |
    install -o root -g root -m 0400 /dev/stdin "$COMPLETE"
  require_archive
  printf 'two exact obsolete stage source archives retired; historical Git refs and objects sealed; production healthy\n'
}

case "${1:-}" in
  inspect) [[ $# -eq 1 ]] || die 'inspect takes no other arguments'; run_operation inspect ;;
  retire) [[ $# -eq 2 ]] || die 'retire requires the exact confirmation'; run_operation "$2" ;;
  *) die 'use inspect or retire' ;;
esac
