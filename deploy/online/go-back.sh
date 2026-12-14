#!/usr/bin/env bash
# Go back to the version of ARES Lesson Plans that was installed before the last update (#848).
# shellcheck disable=SC2317
#
#   ./go-back.sh [--confirm GO-BACK] [/path/to/lesson3]
#
# Without --confirm GO-BACK it only says what going back would do, and changes nothing. After a power
# cut, the same command carries on from where it stopped. update.sh also sources this file and runs
# the same steps by itself when a new version does not start.
#
# ⚑ THE ORDER IS FIXED (commissioning design 2026-10-26 §10a): stop the app; put the previous
# deployment files back, so the previous release's images, scripts and migrate image are the
# installed ones; only then restore the go-back copy, through the PREVIOUS release's staged restore
# (restore-db.sh --go-back, design A1); then start the previous images. Restoring first, through the
# new release, would apply the new migrations to the copy and hand a migrated-forward database to old
# software.

# ─── Shared with update.sh ───────────────────────────────────────────────────────────────────────────
# The caller defines TARGET, compose (the Compose command for TARGET), set_phase, progress and
# go_back_failed (which must not return). The copy is made only by update.sh, so go_back_make_copy
# and the functions it calls are never called in this file (ShellCheck: SC2317 for this file) and
# GO_BACK_ERROR is read only there (SC2034 where it is set).

# ⚑ THE GO-BACK COPY: a plain database dump and the supporting files, taken with the app stopped right
# before the new version starts. No backup password is needed to use it, so going back needs nobody.
# It stays on this server and is no more exposed than the live database on the same disk: a 0700
# folder owned by the user who runs updates (root on a school server), the copy itself 0600. It is
# removed when the next update succeeds, or once going back has put its contents live.
# LESSON3_GO_BACK_DIR moves the folder (tests; a technician whose /var/lib is too small).
go_back_dir() { printf '%s' "${LESSON3_GO_BACK_DIR:-/var/lib/lesson3-update/go-back}"; }
GO_BACK_COPY_RE='^/[A-Za-z0-9._/-]+/lesson3-go-back-[0-9]{8}T[0-9]{6}Z\.tar$'

# Creates the folder if needed. True only for a real folder owned by this user with mode 0700.
go_back_prepare_dir() {
  local dir
  dir="$(go_back_dir)"
  [[ "$dir" == /* && "$dir/" != *'/../'* ]] || return 1
  if [[ ! -e "$dir" ]]; then
    (umask 077 && mkdir -p -- "$dir") 2>/dev/null || return 1
  fi
  [[ -d "$dir" && ! -L "$dir" && "$(stat -c '%u %a' -- "$dir")" == "$(id -u) 700" ]]
}

# The live database, through the installation's Compose file.
go_back_psql() {
  "${compose[@]}" -f "$TARGET/compose.yaml" exec -T postgres \
    psql -X -U "$GO_BACK_DB_USER" -d lesson3 -tA -v ON_ERROR_STOP=1 -c "$1" </dev/null
}

# Fills folder $1 with database.dump and supporting-files.tar, the archive layout restore-db.sh reads.
# ⚑ Every step returns its own failure: this runs inside `if`, where bash ignores set -e.
go_back_fill() {
  local work="$1" size have tables query found folder legacy bad
  size="$(go_back_psql "SELECT pg_database_size('lesson3');")" || return 1
  have="$(free_kb "$work")" || return 1
  [[ "$size" =~ ^[0-9]+$ && "$have" =~ ^[0-9]+$ ]] || return 1
  # A compressed dump is smaller than the database; keep 256 MB spare for everything else.
  if (( have < size / 1024 + 262144 )); then
    # shellcheck disable=SC2034
    GO_BACK_ERROR="There is not enough free disk space in $(go_back_dir) for the go-back copy."
    return 1
  fi
  "${compose[@]}" -f "$TARGET/compose.yaml" exec -T postgres \
    pg_dump -U "$GO_BACK_DB_USER" -d lesson3 -Fc </dev/null >"$work/database.dump" || return 1
  [[ -s "$work/database.dump" ]] || return 1
  # The names restore-db.sh checks against the archive: supporting_files, plus recently_deleted_files
  # where the schema has it. The app is stopped, so nothing changes between the dump and this list.
  tables="$(go_back_psql "SELECT (to_regclass('public.supporting_files') IS NOT NULL)::text || ' ' ||
    (to_regclass('public.recently_deleted_files') IS NOT NULL)::text;")" || return 1
  case "$tables" in
    'true true') query="SELECT COALESCE(filename, '') FROM supporting_files UNION ALL SELECT filename FROM recently_deleted_files;" ;;
    'true false') query="SELECT COALESCE(filename, '') FROM supporting_files;" ;;
    'false false') query='' ;;
    *) return 1 ;;
  esac
  : >"$work/names" || return 1
  if [[ -n "$query" ]]; then go_back_psql "$query" >"$work/names" || return 1; fi
  # The same rule as restore-db.sh. A missing (empty) name fails here rather than at going back.
  # grep finding no bad name (status 1) is the only pass; a bad name (0) or an error (2) is not.
  bad=0
  grep -qEv '^[[:alnum:]_][[:alnum:]_.-]*$' "$work/names" || bad=$?
  [[ "$bad" == 1 ]] || return 1
  if [[ -s "$work/names" ]]; then
    found="$(supporting_files_folder "$GO_BACK_DB_USER" lesson3)" || return 1
    read -r folder legacy <<<"$found"
    # The key's folder, or the old one the migration recorded while the app has not moved it yet
    # (the same rule as backup-db.sh).
    # shellcheck disable=SC2016
    supporting_files_volume "$folder" \
      'if [ ! -d "$dir" ] && [ "$2" != - ]; then dir="${dir%/*}/$2"; fi; cd "$dir"; set -f; set -- $(cat); exec tar -cf - "$@"' \
      "$legacy" <"$work/names" >"$work/supporting-files.tar" || return 1
  else
    tar -cf "$work/supporting-files.tar" -T /dev/null || return 1
  fi
}

# Makes (or makes again) the go-back copy at path $1, with the app already stopped. A failure leaves
# nothing under that name; GO_BACK_ERROR may hold a plain reason.
go_back_make_copy() {
  local final="$1" work="$1.work"
  # shellcheck disable=SC2034
  GO_BACK_ERROR=
  [[ "$final" =~ $GO_BACK_COPY_RE ]] || return 1
  GO_BACK_DB_USER="$(env_get BACKUP_DB_USER)"
  GO_BACK_DB_USER="${GO_BACK_DB_USER:-lesson3}"
  rm -rf -- "$work" "$final.partial" || return 1
  local old_umask status=1
  old_umask="$(umask)"
  umask 077
  if mkdir -- "$work" && go_back_fill "$work" &&
    (unset TAR_OPTIONS; tar -cf "$final.partial" -C "$work" database.dump supporting-files.tar) &&
    chmod 0600 "$final.partial" && sync "$final.partial" && mv -f -- "$final.partial" "$final" && sync -f "$final"; then
    status=0
  fi
  umask "$old_umask"
  rm -rf -- "$work" "$final.partial"
  return "$status"
}

# Copies $1 to $2 so that $2 is always either the old or the new file.
go_back_install_file() { cp -p -- "$1" "$2.go-back-tmp" && mv -f -- "$2.go-back-tmp" "$2"; }

# Puts the previous release's deployment files (snapshot $1) back in place. Repeating it is harmless.
# .env and update-signers stay as they are: an update never changes .env, and the key the server
# trusts now must not fall back to an older one.
go_back_files() {
  local snapshot="$1" file
  for file in compose.yaml VERSION .env.example install.sh update.sh scripts/restore-db.sh; do
    [[ -f "$snapshot/$file" ]] || return 1
  done
  if ! diff -qr -- "$snapshot/scripts" "$TARGET/scripts" >/dev/null 2>&1; then
    rm -rf -- "$TARGET/.go-back-scripts" "$TARGET/.go-back-replaced" &&
      cp -Rp -- "$snapshot/scripts" "$TARGET/.go-back-scripts" || return 1
    if [[ -d "$TARGET/scripts" ]]; then mv -- "$TARGET/scripts" "$TARGET/.go-back-replaced" || return 1; fi
    mv -- "$TARGET/.go-back-scripts" "$TARGET/scripts" && rm -rf -- "$TARGET/.go-back-replaced" || return 1
  fi
  for file in .env.example DEPLOYMENT.md OPS.md NOTICE install.sh update.sh go-back.sh VERSION compose.yaml; do
    if [[ -f "$snapshot/$file" ]]; then
      cmp -s -- "$snapshot/$file" "$TARGET/$file" || go_back_install_file "$snapshot/$file" "$TARGET/$file" || return 1
    else
      rm -f -- "$TARGET/$file" || return 1
    fi
  done
}

# One key of the restore journal (restore-db.sh writes one "key": "value" per line).
go_back_journal() {
  sed -n "s/^  \"$1\": \"\\(.*\\)\",\\{0,1\\}\$/\\1/p" "$TARGET/out/ops/restore-journal.json" 2>/dev/null | head -n1
}

# Restores copy $1 through the restore-db.sh now installed, which go_back_files made the previous
# release's. Its journal says how far an interrupted run got: finished, carry on, or start again.
go_back_restore() {
  local copy="$1"
  if [[ "$(go_back_journal backup)" == "$copy" && "$(go_back_journal state)" != accepted ]]; then
    # Before the swap --resume reverses it (the live database was not changed); after, it completes it.
    BACKUP_REPO_DIR="$TARGET" bash "$TARGET/scripts/restore-db.sh" --resume </dev/null || return 1
  fi
  if [[ "$(go_back_journal backup)" != "$copy" ]]; then
    BACKUP_REPO_DIR="$TARGET" bash "$TARGET/scripts/restore-db.sh" --go-back "$copy" </dev/null || return 1
  fi
  [[ "$(go_back_journal backup)" == "$copy" && "$(go_back_journal state)" == accepted ]]
}

# True once ARES Lesson Plans answers on /login, within UPDATE_READY_SECONDS (five minutes).
# UPDATE_HEALTH_URL is for the stack test, whose app has no published port.
wait_until_ready() {
  local limit="${UPDATE_READY_SECONDS:-300}" deadline remaining url="${UPDATE_HEALTH_URL:-http://127.0.0.1:3001/login}"
  [[ "$limit" =~ ^[1-9][0-9]*$ ]] || limit=300
  deadline=$((SECONDS + limit))
  for _ in $(seq 1 $(((limit + 4) / 5))); do
    remaining=$((deadline - SECONDS))
    ((remaining > 0)) || return 1
    if "${health_probe[@]}" --max-time "$((remaining < 5 ? remaining : 5))" "$url" >/dev/null 2>&1; then
      return 0
    fi
    remaining=$((deadline - SECONDS))
    ((remaining > 0)) || return 1
    sleep "$((remaining < 5 ? remaining : 5))"
  done
  return 1
}

# The go-back itself, journaled in "$1/phase": going-back -> restoring -> restored -> went-back.
# $2 is the previous release's deployment snapshot, $3 the go-back copy.
go_back_run() {
  local journal="$1" snapshot="$2" copy="$3" phase version
  phase="$(cat "$journal/phase")"
  [[ "$phase" != went-back ]] || return 0
  version="$(tr -d '[:space:]' <"$snapshot/VERSION")" || go_back_failed "the files of the previous version are missing"
  if [[ "$phase" == going-back ]]; then
    progress going-back "Stopping ARES Lesson Plans to go back to version $version."
    "${compose[@]}" -f "$TARGET/compose.yaml" stop app </dev/null || go_back_failed "ARES Lesson Plans could not be stopped"
    go_back_files "$snapshot" || go_back_failed "the files of version $version could not be put back"
    set_phase "$journal" restoring
    phase=restoring
  fi
  if [[ "$phase" == restoring ]]; then
    progress restoring "Putting back the lesson plans and accounts from before the update."
    [[ -f "$copy" ]] || go_back_failed "the go-back copy is missing"
    go_back_restore "$copy" || go_back_failed "the database from before the update could not be put back"
    set_phase "$journal" restored
    phase=restored
  fi
  [[ "$phase" == restored ]] || go_back_failed "unknown go-back step '$phase'"
  progress starting-previous "Starting version $version."
  "${compose[@]}" -f "$TARGET/compose.yaml" up -d --no-build --pull never </dev/null ||
    go_back_failed "version $version did not start"
  wait_until_ready || go_back_failed "version $version did not answer within five minutes"
  set_phase "$journal" went-back
}

# Sourced by update.sh: stop here, with only the definitions above.
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi

# ─── go-back.sh: a deliberate go-back ────────────────────────────────────────────────────────────────
set -euo pipefail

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
  || die "$TARGET is not an ARES Lesson Plans installation"
cd "$TARGET"
need docker
need curl
need flock
compose=(docker compose --project-directory "$TARGET" --env-file "$TARGET/.env")
health_probe=(curl -fsS --noproxy '*')

# One update or go-back at a time, the same lock as update.sh. The kernel drops it when the holder
# dies, so after a power cut the same command simply runs again.
# On a school server the lock belongs to root, so a technician who forgot sudo stops here, plainly.
{ exec 8>>"$TARGET/.update.lock"; } 2>/dev/null \
  || die "This login cannot use $TARGET. Run go-back.sh as the login that runs updates (on a school server: sudo ./go-back.sh). Nothing was changed."
flock -n 8 || die "An update or a go-back is already running. Wait for it to finish."
[[ ! -e "$TARGET/.update-pending" ]] \
  || die "An update has not finished. Run the same update command again to finish it first. Nothing was changed."

status_dir="$TARGET/out/ops/update"
receipt="$status_dir/previous.json"
JOURNAL="$TARGET/.go-back-pending"
started="$(date -u +%FT%TZ)"
from=; to=; status_phase=checking; finished_ok=0
write_status() { # result message
  local finished=null tmp
  [[ "$1" == running ]] || finished="\"$(date -u +%FT%TZ)\""
  (umask 022; mkdir -p "$status_dir") || return 0
  tmp="$(mktemp "$status_dir/.status.XXXXXX")" || return 0
  if printf '{"phase":"%s","fromVersion":"%s","toVersion":"%s","source":"go-back","started":"%s","finished":%s,"result":"%s","message":"%s","signature":null}\n' \
    "$status_phase" "$from" "$to" "$started" "$finished" "$1" "$2" >"$tmp" && chmod 0644 "$tmp" &&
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
# shellcheck disable=SC2317
on_exit() {
  local status=$?
  if [[ "$status" != 0 && "$finished_ok" == 0 && -d "$JOURNAL" ]]; then
    write_status failed "${failure_message:-Going back stopped unexpectedly. Run the same go-back command again.}"
  fi
}
trap on_exit EXIT

# The time the go-back copy was taken, from its name, for people.
copy_time() {
  local stamp="${1##*-}"
  stamp="${stamp%.tar}"
  date -d "${stamp:0:4}-${stamp:4:2}-${stamp:6:2}T${stamp:9:2}:${stamp:11:2}:${stamp:13:2}Z" '+%-d %B %Y at %H:%M %Z' 2>/dev/null \
    || printf '%s' "$stamp"
}
json_value() { sed -nE "s/.*\"$1\":\"([^\"]*)\".*/\\1/p" "$2" 2>/dev/null | head -n1; }

if [[ -d "$JOURNAL" ]]; then
  # A go-back that was confirmed and then interrupted: carry on with it, never start it again.
  for file in phase snapshot copy from to id; do
    [[ -f "$JOURNAL/$file" ]] || die "The go-back record is incomplete (missing $file). Call ARES."
  done
  snapshot="$(<"$JOURNAL/snapshot")"; copy="$(<"$JOURNAL/copy")"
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
  from="$(tr -d '[:space:]' <"$TARGET/VERSION")"
  [[ "$to" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ && "$snapshot" =~ ^releases/(v[0-9.]+)-to-(v[0-9.]+)/previous$ ]] \
    || die "There is no previous version to go back to. $nothing"
  [[ "${BASH_REMATCH[1]}" == "$to" && "${BASH_REMATCH[2]}" == "$from" ]] \
    || die "Version $from was not installed by the last update, so there is no previous version to go back to. $nothing"
  [[ -n "$copy" && "$copy" =~ $GO_BACK_COPY_RE && -f "$copy" ]] \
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

  echo "go-back: Going back puts version $to in place of version $from."
  echo "go-back: The update to version $from was made on $(copy_time "$copy")."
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
  printf '%s\n' "$from" >"$JOURNAL.new/from"
  printf '%s\n' "$to" >"$JOURNAL.new/to"
  printf '%s\n' "$id" >"$JOURNAL.new/id"
  printf '%s\n' going-back >"$JOURNAL.new/phase"
  mv -- "$JOURNAL.new" "$JOURNAL"
  set_phase "$JOURNAL" going-back
fi
[[ "$snapshot" =~ ^releases/(v[0-9.]+)-to-(v[0-9.]+)/previous$ && "$copy" =~ $GO_BACK_COPY_RE ]] \
  || die "The go-back record is damaged. Call ARES."

go_back_run "$JOURNAL" "$TARGET/$snapshot" "$copy"

# Went back. Each step below can be repeated after a power cut.
release_dir="$TARGET/${snapshot%/previous}"
# Nothing is left to go back to: the receipt and the copy belonged to the update just undone.
if [[ "$(json_value goBack "$receipt")" == "$copy" ]]; then rm -f -- "$receipt"; fi
# Keep that update's record, under a name that lets the same update be tried again.
if [[ -d "$release_dir" ]]; then mv -- "$release_dir" "$release_dir.went-back-$id"; fi
rm -f -- "$copy"
status_phase=went-back
finished_ok=1
write_status went-back "ARES Lesson Plans went back to version $to. Work saved after $(copy_time "$copy") is no longer shown."
rm -rf -- "$JOURNAL"
echo "go-back: ARES Lesson Plans went back to version $to."
