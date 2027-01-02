#!/usr/bin/env bash
# Go back to the version of Lesson3 that was installed before the last update (#848).
#
#   ./go-back.sh [--confirm GO-BACK] [/path/to/lesson3]
#
# Without --confirm GO-BACK it only says what going back would do, and changes nothing. After a power
# cut, the same command carries on from where it stopped. The steps themselves (and their fixed
# order) are in scripts/lib/go-back-steps.sh, which update.sh also uses when a new version does not
# start.

# ─── go-back.sh: a deliberate go-back ────────────────────────────────────────────────────────────────
set -euo pipefail
# As update.sh: the files put back must stay readable for the backup login, also from the browser worker.
umask 022
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# ⚑ READ ONLY, NEVER MOVED HERE (review 2026-12-14). A go-back that a power cut stopped between its two
# renames of the scripts folder (go_back_files) left no scripts folder; the set that was installed is
# then complete in .go-back-replaced, and the helpers are read from there. The rename is finished by
# the confirmed go-back carrying on, under the lock; doing it here, before the lock and before the
# confirmation, could pull the folder from under a go-back that is still running.
helpers="$here/scripts"
if [[ ! -e "$helpers" && -d "$here/.go-back-replaced" ]]; then helpers="$here/.go-back-replaced"; fi
# Read now, before going back replaces the scripts folder with the previous version's.
steps="$helpers/lib/go-back-steps.sh"
[[ -f "$steps" ]] || { echo "go-back: this installation is incomplete (missing scripts/lib/go-back-steps.sh). Call ARES." >&2; exit 1; }
# shellcheck source=deploy/online/go-back-steps.sh disable=SC1091
source "$steps"

failure_message=
die() { failure_message="$*"; echo "go-back: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "'$1' is required"; }
set_phase() {
  printf '%s\n' "$2" >"$1/phase.tmp"
  mv -f "$1/phase.tmp" "$1/phase"
  sync -f "$1/phase"
  # ⚑ TEST-ONLY: stop dead after this phase is on disk, as a power cut would (no EXIT trap runs).
  if [[ -n "${UPDATE_TEST_INTERRUPT_AFTER:-}" && "$UPDATE_TEST_INTERRUPT_AFTER" == "$2" ]]; then
    echo "go-back: TEST: interrupted after '$2'"
    kill -KILL $$
  fi
}

usage() { echo "Usage: ./go-back.sh [--confirm GO-BACK] [/absolute/path/to/lesson3]"; }
confirm=
TARGET=
while (( $# )); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --confirm) [[ -n "${2:-}" ]] || die "--confirm needs the word GO-BACK"; confirm="$2"; shift ;;
    -*) die "unknown argument '$1'" ;;
    *) [[ -z "$TARGET" ]] || die "pass one installation folder"; TARGET="$1" ;;
  esac
  shift
done
[[ -n "$TARGET" ]] || TARGET="$(dirname "${BASH_SOURCE[0]}")"
TARGET="$(cd "$TARGET" 2>/dev/null && pwd)" || die "installation folder not found"
[[ -f "$TARGET/compose.yaml" && -f "$TARGET/.env" && -f "$TARGET/VERSION" ]] \
  || die "$TARGET is not a Content Manager installation"
cd "$TARGET"
# env_get and free_kb, for the room check (go_back_room). Read from the same folder as the steps.
[[ -f "$helpers/lib.sh" ]] || die "this installation is incomplete (missing scripts/lib.sh). Call ARES."
# shellcheck source=scripts/lib.sh disable=SC1091
BACKUP_REPO_DIR="$TARGET" source "$helpers/lib.sh"
need docker
need curl
need flock
# Refuse a server whose Compose is too old before anything is changed (#1166).
[[ -f "$helpers/lib/compose-check.sh" ]] || die "this installation is incomplete (missing scripts/lib/compose-check.sh). Call ARES."
# shellcheck source=scripts/lib/compose-check.sh disable=SC1091
source "$helpers/lib/compose-check.sh"
require_compose_no_env_resolution "$TARGET/compose.yaml"
compose=(docker compose --project-directory "$TARGET" --env-file "$TARGET/.env")
health_probe=(curl -fsS --noproxy '*')

# Only root can read the go-back copy (go-back-steps.sh), and only an update run as root keeps one.
[[ "$(id -u)" == 0 ]] || die "Going back needs root, the only account that can read the go-back copy. Run: sudo $TARGET/go-back.sh. Nothing was changed."
# One update or go-back at a time, the same lock as update.sh. The kernel drops it when the holder
# dies, so after a power cut the same command simply runs again.
{ exec 8>>"$TARGET/.update.lock"; } 2>/dev/null \
  || die "This login cannot use $TARGET. Run go-back.sh as the login that runs updates (on a school server: sudo ./go-back.sh). Nothing was changed."
flock -n 8 || die "An update or a go-back is already running, or the server is still starting. Wait for it to finish."
[[ ! -e "$TARGET/.update-pending" ]] \
  || die "An update has not finished. Run the same update command again to finish it first. Nothing was changed."
# And no restore of a backup while going back, nor going back during one (go_back_take_restore_lock):
# taken before the restore journal is read, held until this command exits.
need timeout
go_back_take_restore_lock || die "$GO_BACK_LOCK_ERROR Going back did not start. Nothing was changed."
# A finished go-back's record whose removal a power cut interrupted (see the end); with the lock held,
# nothing uses it.
rm -rf -- "$TARGET"/.go-back-finished.*

status_dir="$TARGET/out/ops/update"
receipt="$status_dir/previous.json"
JOURNAL="$TARGET/.go-back-pending"
if [[ -n "${LESSON3_BROWSER_GO_BACK_RECEIPT:-}" ]]; then
  [[ ! -e "$JOURNAL" && -f "$receipt" &&
    "$(sha256sum <"$receipt" | cut -d' ' -f1)" == "$LESSON3_BROWSER_GO_BACK_RECEIPT" ]] ||
    die "The version you confirmed is no longer available. Refresh the Update Content Manager page."
fi
started="$(date -u +%FT%TZ)"
from=; to=; status_phase=checking; finished_ok=0
write_status() { # result message
  local finished=null browser_run='' tmp
  [[ "$1" == running ]] || finished="\"$(date -u +%FT%TZ)\""
  (umask 022; mkdir -p "$status_dir") || return 0
  if [[ "${LESSON3_BROWSER_UPDATE_RUN_ID:-}" =~ ^[a-f0-9-]{36}$ ]]; then
    browser_run=',"browserRunId":"'${LESSON3_BROWSER_UPDATE_RUN_ID}'"'
  fi
  tmp="$(mktemp "$status_dir/.status.XXXXXX")" || return 0
  if printf '{"phase":"%s","fromVersion":"%s","toVersion":"%s","source":"go-back","started":"%s","finished":%s,"result":"%s","message":"%s","signature":null%s}\n' \
    "$status_phase" "$from" "$to" "$started" "$finished" "$1" "$2" "$browser_run" >"$tmp" && chmod 0644 "$tmp" &&
    mv -fT "$tmp" "$status_dir/status.json"; then
    return 0
  fi
  rm -f "$tmp"
  echo "go-back: could not save the status" >&2
}
progress() { status_phase="$1"; echo "go-back: $2"; write_status running "$2"; }
go_back_failed() {
  failure_message="Going back to version $to did not finish ($1). Call ARES. Nothing has been deleted. Running the same go-back command again carries on going back."
  echo "go-back: $failure_message" >&2
  exit 1
}
# Only a confirmed run records its own failure. Looking at an unfinished go-back without --confirm
# must leave the status (and the reason it stopped) as it was.
# shellcheck disable=SC2317
on_exit() {
  local status=$?
  if [[ "$status" != 0 && "$finished_ok" == 0 && "$confirm" == GO-BACK && -d "$JOURNAL" ]]; then
    write_status failed "${failure_message:-Going back stopped unexpectedly. Run the same go-back command again.}"
  fi
}
trap on_exit EXIT

# The moment the app stopped for the update and the go-back copy was taken (goBackAt), for people.
# Work saved before it is in the copy; work saved after it is what going back leaves out.
copy_time() { date -u -d "$1" '+%-d %B %Y at %H:%M UTC' 2>/dev/null || printf '%s' "$1"; }
ISO_TIME_RE='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
json_value() { sed -nE "s/.*\"$1\":\"([^\"]*)\".*/\\1/p" "$2" 2>/dev/null | head -n1; }

if [[ -d "$JOURNAL" ]]; then
  # A go-back that was confirmed and then interrupted: carry on with it, never start it again.
  for file in phase snapshot copy at from to id; do
    [[ -f "$JOURNAL/$file" ]] || die "The go-back record is incomplete (missing $file). Call ARES."
  done
  snapshot="$(<"$JOURNAL/snapshot")"; copy="$(<"$JOURNAL/copy")"; at="$(<"$JOURNAL/at")"
  from="$(<"$JOURNAL/from")"; to="$(<"$JOURNAL/to")"; id="$(<"$JOURNAL/id")"
  if [[ "$confirm" != GO-BACK ]]; then
    echo "go-back: Going back to version $to has started but has not finished."
    echo "go-back: To finish it, run: $TARGET/go-back.sh --confirm GO-BACK"
    exit 1
  fi
  echo "go-back: carrying on going back from version $from to version $to"
else
  # Refuse before asking, so nobody confirms something that cannot be done.
  nothing="Nothing was changed."
  [[ -f "$receipt" ]] || die "There is no previous version to go back to. $nothing"
  to="$(json_value version "$receipt")"
  snapshot="$(json_value path "$receipt")"
  copy="$(json_value goBack "$receipt")"
  at="$(json_value goBackAt "$receipt")"
  from="$(tr -d '[:space:]' <"$TARGET/VERSION")"
  [[ "$to" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ && "$snapshot" =~ ^releases/(v[0-9.]+)-to-(v[0-9.]+)/previous$ ]] \
    || die "There is no previous version to go back to. $nothing"
  [[ "${BASH_REMATCH[1]}" == "$to" && "${BASH_REMATCH[2]}" == "$from" ]] \
    || die "Version $from was not installed by the last update, so there is no previous version to go back to. $nothing"
  [[ -n "$copy" && "$copy" =~ $GO_BACK_COPY_RE && -f "$copy" && "$at" =~ $ISO_TIME_RE ]] \
    || die "There is no go-back copy for version $to, so this server cannot go back by itself. Call ARES. $nothing"
  [[ -f "$TARGET/$snapshot/VERSION" && "$(tr -d '[:space:]' <"$TARGET/$snapshot/VERSION")" == "$to" &&
    -f "$TARGET/$snapshot/compose.yaml" && -f "$TARGET/$snapshot/scripts/restore-db.sh" ]] \
    || die "The files of version $to are missing, so this server cannot go back by itself. Call ARES. $nothing"
  images="$("${compose[@]}" -f "$TARGET/$snapshot/compose.yaml" config --no-env-resolution --images </dev/null)" \
    || images=""
  [[ -n "$images" ]] \
    || die "The files of version $to cannot be read, so this server cannot go back by itself. Call ARES. $nothing"
  while IFS= read -r image; do
    docker image inspect --format '{{.Id}}' "$image" </dev/null >/dev/null 2>&1 \
      || die "The program of version $to is no longer on this server, so it cannot go back by itself. Call ARES. $nothing"
  done <<<"$images"
  conflict="$(go_back_restore_conflict)" || die "$conflict Going back cannot start until then. $nothing"
  # Updates before v1.37 could keep a copy that was cut short. Found only after the previous files are
  # back, it would leave the school without Content Manager.
  go_back_listing "$copy" >/dev/null 2>&1 \
    || die "The go-back copy for version $to is not complete, so this server cannot go back by itself. Call ARES. $nothing"
  # ⚑ The same room check as before an update (go_back_room), now: the disk may have filled since, and
  # found short only once the previous files are back, the restore would leave the server stopped.
  room="$(go_back_room "$copy")" || die "$room Make room, then run go-back.sh again. $nothing"

  echo "go-back: Going back puts version $to in place of version $from."
  echo "go-back: The update to version $from was made on $(copy_time "$at")."
  echo "go-back: WORK SAVED SINCE THEN WILL BE LOST: lesson plans, changes, files and accounts added or"
  echo "go-back: changed after that time will no longer be there. (A technician can still find them.)"
  if [[ "$confirm" != GO-BACK ]]; then
    echo "go-back: $nothing To go back, run: $TARGET/go-back.sh --confirm GO-BACK"
    exit 1
  fi
  id="$(date -u +%Y%m%dT%H%M%SZ)"
  rm -rf -- "$JOURNAL.new"
  mkdir -- "$JOURNAL.new"
  printf '%s\n' "$snapshot" >"$JOURNAL.new/snapshot"
  printf '%s\n' "$copy" >"$JOURNAL.new/copy"
  printf '%s\n' "$at" >"$JOURNAL.new/at"
  printf '%s\n' "$from" >"$JOURNAL.new/from"
  printf '%s\n' "$to" >"$JOURNAL.new/to"
  printf '%s\n' "$id" >"$JOURNAL.new/id"
  printf '%s\n' going-back >"$JOURNAL.new/phase"
  mv -- "$JOURNAL.new" "$JOURNAL"
  set_phase "$JOURNAL" going-back
fi
[[ "$snapshot" =~ ^releases/(v[0-9.]+)-to-(v[0-9.]+)/previous$ && "$copy" =~ $GO_BACK_COPY_RE && "$at" =~ $ISO_TIME_RE \
  && "$id" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || die "The go-back record is damaged. Call ARES."

go_back_run "$JOURNAL" "$TARGET/$snapshot" "$copy"

# Went back. Each step below can be repeated after a power cut.
release_dir="$TARGET/${snapshot%/previous}"
# Nothing is left to go back to: the receipt belonged to the update just undone. The copy stays until
# a later update succeeds (go_back_retire): it is still the work from before that update.
if [[ "$(json_value goBack "$receipt")" == "$copy" ]]; then rm -f -- "$receipt"; fi
# Keep that update's record, under a name that lets the same update be tried again.
# -T: onto a record already there it fails, plainly, rather than moving this one inside it.
if [[ -d "$release_dir" ]]; then mv -T -- "$release_dir" "$release_dir.went-back-$id"; fi
status_phase=went-back
finished_ok=1
write_status went-back "Content Manager went back to version $to. Work saved after $(copy_time "$at") is no longer shown."
# ⚑ ONE RENAME CLOSES THE RECORD. Removing it file by file could stop half-way (a power cut) and leave a
# record that is neither complete nor gone, which would block every later update and go-back.
mv -T -- "$JOURNAL" "$TARGET/.go-back-finished.$id"
sync -f "$TARGET"
# Only now, with nothing left to carry on, the files the previous version did not have (this command
# itself when an updater from before #848 installed that version). Should a power cut stop this, the
# leftover command finds no previous version and changes nothing.
go_back_drop_new_files "$release_dir.went-back-$id/previous" \
  || echo "go-back: could not remove the files version $to did not have; this does not affect it" >&2
rm -rf -- "$TARGET/.go-back-finished.$id"
echo "go-back: Content Manager went back to version $to."
