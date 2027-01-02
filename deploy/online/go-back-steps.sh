#!/usr/bin/env bash
# The go-back steps (#848), shared by update.sh (going back by itself when a new version does not start)
# and go-back.sh (going back on purpose). SOURCED, not executed.
#
# ⚑ SHIPPED AS scripts/lib/go-back-steps.sh, NOT BESIDE update.sh. The updater that installs a release
# is the one already installed, and updaters from before #848 install only the scripts folder and a
# fixed list of files at the top. A file only beside update.sh would be missing after such an update,
# and the next update would stop before it began (review 2026-12-14).
#
# ⚑ THE ORDER IS FIXED (commissioning design 2026-10-26 §10a): stop the app; put the previous
# deployment files back, so the previous release's images, scripts and migrate image are the
# installed ones; only then restore the go-back copy, through the PREVIOUS release's staged restore
# (restore-db.sh --go-back, design A1); then start the previous images. Restoring first, through the
# new release, would apply the new migrations to the copy and hand a migrated-forward database to old
# software.
#
# The caller defines TARGET, compose (the Compose command for TARGET), set_phase, progress and
# go_back_failed (which must not return), and has sourced scripts/lib.sh (env_get, free_kb). Nothing
# here is called from this file (ShellCheck: SC2317 for this file) and the variables it reads are set
# there (SC2154); GO_BACK_ERROR is read only by update.sh (SC2034 where it is set), GO_BACK_LOCK_ERROR
# by both commands.
# shellcheck disable=SC2317,SC2154

# ⚑ THE GO-BACK COPY: a plain database dump and the supporting files, taken with the app stopped right
# before the new version starts. No backup password is needed to use it, so going back needs nobody.
# It stays on this server and is no more exposed than the live database on the same disk: a 0700
# folder owned by root, the copy itself 0600, so only root can read it (review 2026-12-15: a folder of
# the login that runs the update let that login read the whole school database without root). Only an
# update run as root keeps one. It is removed only when a later update succeeds (go_back_retire), also
# after going back: until then it is the one copy of the work from before that update that needs no
# password. LESSON3_GO_BACK_DIR moves the folder (tests; a technician whose /var/lib is too small).
go_back_dir() { printf '%s' "${LESSON3_GO_BACK_DIR:-/var/lib/lesson3-update/go-back}"; }
GO_BACK_COPY_RE='^/[A-Za-z0-9._/-]+/lesson3-go-back-[0-9a-f]{16}-[0-9]{8}T[0-9]{6}Z\.tar$'

# ⚑ ONE FOLDER, MANY INSTALLATIONS (review 2026-12-14). The folder is shared by every installation on
# this server, but each copy belongs to the installation that made it: its name carries a key of that
# installation's real path, and retiring copies touches only that key's. Otherwise one installation's
# successful update would delete another's go-back copy, and that one could no longer go back.
go_back_key() { (cd "$TARGET" && pwd -P) | sha256sum | cut -c1-16; }

# Once an update has succeeded: removes every go-back copy of THIS installation except $1, the copy of
# that update (empty: none). Two places say which copies wait for this: the folder, and the record of
# every earlier update (releases/*/go-back, also those that went back).
# ⚑ THE RECORDS, NOT ONLY THE FOLDER (review 2026-12-15). LESSON3_GO_BACK_DIR can change between two
# updates; scanning only the folder set now would leave the earlier plain copy behind in the old one,
# with nothing pointing to it. A recorded copy must still carry this installation's key: one copied
# from another installation's records is that installation's to retire.
go_back_retire() {
  local keep="$1" key file record
  local -a found=()
  key="$(go_back_key)" && [[ "$key" =~ ^[0-9a-f]{16}$ ]] || return 1
  for file in "$(go_back_dir)/lesson3-go-back-$key-"*.tar; do found+=("$file"); done
  for record in "$TARGET"/releases/*/go-back; do
    [[ -f "$record" ]] || continue
    file="$(head -n1 -- "$record")" || return 1
    found+=("$file")
  done
  for file in "${found[@]}"; do
    [[ "$file" =~ $GO_BACK_COPY_RE && "${file##*/}" == "lesson3-go-back-$key-"* && "$file" != "$keep" ]] || continue
    if [[ -f "$file" || -L "$file" ]]; then rm -f -- "$file" || return 1; fi
  done
}

# The name of a new go-back copy for this installation.
# ⚑ NEVER THE NAME OF A COPY ALREADY THERE (CI, 2026-12-14). Names are to the second, and the copy kept
# after going back stays until a later update succeeds; a retry that starts within the same second
# would otherwise overwrite it (go_back_make_copy replaces its target) and then keep the new one as
# "this update's", leaving no copy of the attempt before. The time in the name is only a label
# (goBackAt records when the app stopped), so a taken second moves the name to the next free one.
go_back_new_copy_name() {
  local key at name
  key="$(go_back_key)" && [[ "$key" =~ ^[0-9a-f]{16}$ ]] || return 1
  at="$(date -u +%s)" && [[ "$at" =~ ^[0-9]+$ ]] || return 1
  while :; do
    name="$(go_back_dir)/lesson3-go-back-$key-$(date -u -d "@$at" +%Y%m%dT%H%M%SZ).tar" || return 1
    if [[ ! -e "$name" && ! -L "$name" && ! -e "$name.partial" && ! -e "$name.work" ]]; then break; fi
    at=$((at + 1))
  done
  printf '%s' "$name"
}

# Creates the folder if needed. True only when this runs as root and the folder is a real folder owned
# by root with mode 0700 (see the top: the copy is root's alone).
go_back_prepare_dir() {
  local dir
  dir="$(go_back_dir)"
  [[ "$(id -u)" == 0 && "$dir" == /* && "$dir/" != *'/../'* ]] || return 1
  if [[ ! -e "$dir" ]]; then
    (umask 077 && mkdir -p -- "$dir") 2>/dev/null || return 1
  fi
  [[ -d "$dir" && ! -L "$dir" && "$(stat -c '%u %a' -- "$dir")" == "0 700" ]]
}

# The database login the backup uses (BACKUP_DB_USER, default lesson3), for go_back_psql and pg_dump.
go_back_db_user() {
  GO_BACK_DB_USER="$(env_get BACKUP_DB_USER)"
  GO_BACK_DB_USER="${GO_BACK_DB_USER:-lesson3}"
}

# The live database, through the installation's Compose file.
go_back_psql() {
  "${compose[@]}" -f "$TARGET/compose.yaml" exec -T postgres \
    psql -X -U "$GO_BACK_DB_USER" -d lesson3 -tA -v ON_ERROR_STOP=1 -c "$1" </dev/null
}

# Fills folder $1 with database.dump and supporting-files.tar, the archive layout restore-db.sh reads.
# ⚑ Every step returns its own failure: this runs inside `if`, where bash ignores set -e.
go_back_fill() {
  local work="$1" size have tables query names found folder legacy bad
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
  # Read to its end: a custom-format dump cut short still lists its contents without an error.
  "${compose[@]}" -f "$TARGET/compose.yaml" exec -T postgres \
    pg_restore -f /dev/null <"$work/database.dump" || return 1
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
  if [[ -n "$query" ]]; then
    # The last line, a full stop, proves that the list was read to its end.
    names="$(go_back_psql "$query SELECT '.';")" && [[ $'\n'"$names" == *$'\n.' ]] || return 1
    printf '%s' "${names%.}" >"$work/names" || return 1
  fi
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
    # ⚑ THE CONTAINER WRITES THE ARCHIVE INTO THE FOLDER ITSELF, NEVER THROUGH ITS OUTPUT (2027-01-02).
    # Docker can drop the last part of a container's output when the container stops, and still report
    # success: on a server with 1.28 GB of files the copy was cut short every time, and going back then
    # failed. As root in the container, because only root can write in this folder (see the top).
    # shellcheck disable=SC2016
    SUPPORTING_FILES_MOUNT="$work" supporting_files_volume "$folder" \
      'if [ ! -d "$dir" ] && [ "$2" != - ]; then dir="${dir%/*}/$2"; fi; cd "$dir"; set -f; set -- $(cat)
      tar -cf /lesson3-copy/supporting-files.tar "$@"
      for name; do stat -c "%s %n" "./$name"; done >/lesson3-copy/sizes' \
      "$legacy" <"$work/names" || return 1
  else
    tar -cf "$work/supporting-files.tar" -T /dev/null && : >"$work/sizes" || return 1
  fi
}

# One line "SIZE NAME" for every supporting file in the go-back copy $1, sorted. Fails unless both the
# copy and the archive inside it can be read to their ends.
go_back_listing() (
  set -o pipefail
  unset TAR_OPTIONS
  tar -xOf "$1" supporting-files.tar | LC_ALL=C tar -tvf - |
    awk 'NF != 6 || $1 !~ /^-/ { exit 1 } { sub(/^\.\//, "", $6); print $3, $6 }' | LC_ALL=C sort
)

# ⚑ THE COPY IS CHECKED BEFORE ANYTHING IT PROTECTS IS CHANGED (2027-01-02). An update once reported
# success with a copy that was cut short, which was found only when going back left the school without
# Content Manager. $1 is the finished copy, $2 the folder it was made from: the same dump, and every
# file the database names, with the size it has on the server.
go_back_check_copy() (
  set -o pipefail
  unset TAR_OPTIONS
  [[ "$(tar -tf "$1")" == $'database.dump\nsupporting-files.tar' ]] || exit 1
  tar -xOf "$1" database.dump | cmp -s - "$2/database.dump" || exit 1
  [[ "$(wc -l <"$2/sizes")" == "$(wc -l <"$2/names")" ]] || exit 1
  sed 's, \./, ,' "$2/sizes" | LC_ALL=C sort >"$2/expected" || exit 1
  go_back_listing "$1" >"$2/listing" && cmp -s "$2/expected" "$2/listing"
)

# ⚑ ROOM TO GO BACK, CHECKED BEFORE GOING BACK CAN BE NEEDED (review 2026-12-15): by update.sh once the
# copy is written and before any migration, by go-back.sh before it asks. Going back is the previous
# release's staged restore: it unpacks the copy into a temporary folder and restores it as a second
# database beside the live one before it swaps them. Found short of room only when the new version has
# failed, it would leave the school with no working version. The rules are restore-db.sh's own:
# - the temporary folder: restore-db.sh first asks for the size of the WHOLE copy plus 64 MB, then
#   unpacks the dump there keeping 64 MB free. ⚑ The whole copy, supporting files included (review
#   2026-12-16): a small database with many large attachments passed a check on the dump alone and was
#   then refused by the restore. Asked here: the whole copy plus 64 MB, and 64 MB more to spare.
# - the database volume: the larger of the live database and 8 times the dump, plus 10 % and 256 MB.
# - ⚑ the attachments' volume (review 2026-12-17): the restore unpacks the copy's supporting files into a
#   new folder there while the live ones are still in theirs: their size, plus 64 MB.
# ⚑ AND ALL AT ONCE WHERE THEY SHARE A DISK (review 2026-12-17). When the restore unpacks the attachments,
# the dump is still in the temporary folder and the second database is on its volume. On a school server
# all three are usually one disk, so each disk must hold what every place on it needs, added up. Places
# are told apart by their filesystem's device number, which a container sees as the host does.
# $1 is the go-back copy. Prints the plain reason and returns 1 when short.
go_back_room() {
  local copy="$1" tmp="${TMPDIR:-/tmp}" estimate copy_bytes dump_bytes files_bytes live_bytes out i j total
  local -a label=() dev=() have=() need=()
  go_back_db_user
  copy_bytes="$(wc -c <"$copy" | tr -d '[:space:]')" || copy_bytes=
  dump_bytes="$( (unset TAR_OPTIONS; tar -xOf "$copy" database.dump) | wc -c | tr -d '[:space:]')" || dump_bytes=
  files_bytes="$( (unset TAR_OPTIONS; tar -xOf "$copy" supporting-files.tar) | wc -c | tr -d '[:space:]')" || files_bytes=
  live_bytes="$(go_back_psql "SELECT pg_database_size('lesson3');")" || live_bytes=
  [[ "$copy_bytes" =~ ^[0-9]+$ && "$dump_bytes" =~ ^[1-9][0-9]*$ && "$files_bytes" =~ ^[0-9]+$ && "$live_bytes" =~ ^[0-9]+$ ]] || {
    printf 'The room needed to go back could not be worked out.'
    return 1
  }
  estimate=$((dump_bytes * 8))
  ((live_bytes > estimate)) && estimate="$live_bytes"
  label[0]="in $tmp"
  dev[0]="$(stat -c %d -- "$tmp" 2>/dev/null)" || dev[0]=
  have[0]="$(free_kb "$tmp" 2>/dev/null)" || have[0]=
  need[0]=$((copy_bytes / 1024 + 65536 + 65536))
  label[1]='on the database disk'
  dev[1]="$("${compose[@]}" -f "$TARGET/compose.yaml" exec -T postgres stat -c %d /var/lib/postgresql/data </dev/null)" || dev[1]=
  have[1]="$("${compose[@]}" -f "$TARGET/compose.yaml" exec -T postgres df -Pk /var/lib/postgresql/data </dev/null | awk 'NR==2 {print $4}')" || have[1]=
  need[1]=$((estimate * 11 / 10240 + 262144))
  label[2]='on the disk of the attached files'
  # shellcheck disable=SC2016
  out="$("${compose[@]}" -f "$TARGET/compose.yaml" run --rm --no-deps -T --entrypoint sh app -ec \
    'd="${ARTIFACT_CACHE_DIR:-/var/cache/lesson3}"; stat -c %d "$d"; df -Pk "$d" | awk "NR==2 {print \$4}"' </dev/null)" || out=
  dev[2]="$(sed -n 1p <<<"$out")"
  have[2]="$(sed -n 2p <<<"$out")"
  need[2]=$((files_bytes / 1024 + 65536))
  for i in 0 1 2; do
    if [[ ! "${dev[i]}" =~ ^[0-9]+$ || ! "${have[i]}" =~ ^[0-9]+$ ]]; then
      printf 'The free disk space %s could not be read, so the room needed to go back could not be worked out.' "${label[i]}"
      return 1
    fi
  done
  for i in 0 1 2; do
    total=0
    for j in 0 1 2; do
      [[ "${dev[j]}" != "${dev[i]}" ]] || total=$((total + need[j]))
    done
    if ((have[i] < total)); then
      printf 'There is not enough free disk space %s to go back to the previous version (need %s KB, have %s KB).' \
        "${label[i]}" "$total" "${have[i]}"
      return 1
    fi
  done
}

# Makes (or makes again) the go-back copy at path $1, with the app already stopped. A failure leaves
# nothing under that name; GO_BACK_ERROR may hold a plain reason.
go_back_make_copy() {
  local final="$1" work="$1.work"
  # shellcheck disable=SC2034
  GO_BACK_ERROR=
  [[ "$final" =~ $GO_BACK_COPY_RE ]] || return 1
  go_back_db_user
  rm -rf -- "$work" "$final.partial" || return 1
  local old_umask status=1
  old_umask="$(umask)"
  umask 077
  # shellcheck disable=SC2034
  if mkdir -- "$work" && go_back_fill "$work" &&
    (unset TAR_OPTIONS; tar -cf "$final.partial" -C "$work" database.dump supporting-files.tar) &&
    { go_back_check_copy "$final.partial" "$work" ||
      { GO_BACK_ERROR='The go-back copy is not complete.'; false; }; } &&
    chmod 0600 "$final.partial" && sync "$final.partial" && mv -f -- "$final.partial" "$final" && sync -f "$final"; then
    status=0
  fi
  umask "$old_umask"
  rm -rf -- "$work" "$final.partial"
  return "$status"
}

# Copies $1 to $2 so that $2 is always either the old or the new file.
go_back_install_file() { cp -p -- "$1" "$2.go-back-tmp" && mv -f -- "$2.go-back-tmp" "$2"; }

# An update or go-back keeps the installed service groups and their settings. Older releases
# and installations that do not use school services have nothing to refresh.
refresh_school_services() {
  local installer="$TARGET/scripts/school/install-services.sh"
  if [[ -x "$installer" ]]; then
    "$installer" --refresh
  fi
}

# The deployment files at the top of an installation that going back puts back.
GO_BACK_TOP_FILES=(.env.example DEPLOYMENT.md OPS.md NOTICE install.sh update.sh go-back.sh VERSION compose.yaml)

# Puts the previous release's deployment files (snapshot $1) back in place. Repeating it is harmless.
# .env and update-signers stay as they are: an update never changes .env, and the key the server
# trusts now must not fall back to an older one.
# ⚑ THE COMMAND THAT CARRIES ON GOING BACK MUST SURVIVE A POWER CUT HERE (review 2026-12-14):
# - A file at the top that the previous version did not have is NOT removed here, only once the
#   go-back is closed (go_back_drop_new_files). An updater from before #848 installs no go-back.sh, so
#   removing it now would delete the very command a technician must run again to finish.
# - The scripts folder is replaced by two renames. Between them there is no scripts folder, and both
#   commands read their helpers from it before anything else; so each then reads them, without moving
#   anything, from .go-back-replaced (the complete set that was installed). Only this function, run
#   again by the command that carries on and under the update lock, finishes the replacement.
# - ⚑ .go-back-replaced IS THEN THE ONLY SET EITHER COMMAND CAN LOAD (review 2026-12-15). With no scripts
#   folder it stays untouched until a complete scripts folder is in place again; removing it first and
#   then losing power while copying would leave neither, and both commands would stop before reading
#   their journal. Only once scripts is complete again may it go.
go_back_files() {
  local snapshot="$1" file
  for file in compose.yaml VERSION .env.example install.sh update.sh scripts/restore-db.sh; do
    [[ -f "$snapshot/$file" ]] || return 1
  done
  if ! diff -qr -- "$snapshot/scripts" "$TARGET/scripts" >/dev/null 2>&1; then
    rm -rf -- "$TARGET/.go-back-scripts" &&
      cp -Rp -- "$snapshot/scripts" "$TARGET/.go-back-scripts" && sync -f "$TARGET/.go-back-scripts" || return 1
    # ⚑ TEST-ONLY: a power cut once the copy is made (no EXIT trap runs).
    if [[ "${UPDATE_TEST_INTERRUPT_AFTER:-}" == scripts-copied ]]; then kill -KILL $$; fi
    if [[ -d "$TARGET/scripts" ]]; then
      # A complete scripts folder is there, so a .go-back-replaced left from earlier is not needed.
      rm -rf -- "$TARGET/.go-back-replaced" && mv -T -- "$TARGET/scripts" "$TARGET/.go-back-replaced" || return 1
    fi
    # ⚑ TEST-ONLY: a power cut between the two renames (no EXIT trap runs).
    if [[ "${UPDATE_TEST_INTERRUPT_AFTER:-}" == scripts-set-aside ]]; then kill -KILL $$; fi
    # -T: never into a scripts folder that is (again) there; that fails instead.
    mv -T -- "$TARGET/.go-back-scripts" "$TARGET/scripts" || return 1
  fi
  rm -rf -- "$TARGET/.go-back-replaced" || return 1
  for file in "${GO_BACK_TOP_FILES[@]}"; do
    if [[ -f "$snapshot/$file" ]]; then
      cmp -s -- "$snapshot/$file" "$TARGET/$file" || go_back_install_file "$snapshot/$file" "$TARGET/$file" || return 1
    fi
  done
  # The snapshot may hold the root-only file that an older updater installed (see umask in update.sh).
  chmod 0644 "$TARGET/compose.yaml"
}

# Once the go-back is closed: removes the files at the top that the previous version (snapshot $1)
# did not have, which go_back_files left in place while they might be needed to carry on.
go_back_drop_new_files() {
  local snapshot="$1" file
  [[ -f "$snapshot/VERSION" ]] || return 1
  for file in "${GO_BACK_TOP_FILES[@]}"; do
    [[ -f "$snapshot/$file" ]] || rm -f -- "$TARGET/$file" || return 1
  done
}

# One key of the restore journal (restore-db.sh writes one "key": "value" per line).
go_back_journal() {
  sed -n "s/^  \"$1\": \"\\(.*\\)\",\\{0,1\\}\$/\\1/p" "$TARGET/out/ops/restore-journal.json" 2>/dev/null | head -n1
}

# ⚑ CHECKED BEFORE ANYTHING IS STOPPED (review 2026-12-14): a restore of a backup that has not
# finished blocks the restore that goes back (restore-db.sh refuses to start one over a journal in any
# state but provisional, accepted or undone, the rule in its live path). Found only after the app was
# stopped and the previous files were put back, it would leave the server down until a technician
# sorted out an unrelated restore. Prints the plain reason and returns 1 when such a restore is there.
# (Only asked before a go-back starts; one that a power cut interrupted carries on its own journal.)
go_back_restore_conflict() {
  local state
  [[ -f "$TARGET/out/ops/restore-journal.json" ]] || return 0
  state="$(go_back_journal state)"
  case "$state" in provisional|accepted|undone) return 0 ;; esac
  printf "A restore of a backup has not finished (state '%s'). Finish or cancel it first: %s/scripts/restore-db.sh --status says how." \
    "${state:-unknown}" "$TARGET"
  return 1
}

# The account that owns out/ops, as uid:gid, when this runs as root and that is another account (the
# backup login on a school server); otherwise nothing.
go_back_ops_owner() {
  local ops="$TARGET/out/ops" owner
  [[ "$(id -u)" == 0 && -d "$ops" && ! -L "$ops" ]] || return 0
  owner="$(stat -c '%u:%g' -- "$ops")" || return 1
  [[ "$owner" == 0:* ]] || printf '%s' "$owner"
}

# ⚑ ONE RESTORE LOCK FOR UPDATES, GO-BACKS AND RESTORES (review 2026-12-15). An update and a go-back
# hold restore-db.sh's own lock (out/ops/.restore.lock, a kernel flock on descriptor 9) from before they
# read the restore journal until they exit, so no browser or terminal restore can start in between: one
# that did could swap databases and start the app after the go-back copy was taken, and going back
# would then silently remove the work saved meanwhile. restore-db.sh run by going back inherits the
# lock (RESTORE_LOCK_INHERITED, go_back_restore_db). Returns 1 with the plain reason in
# GO_BACK_LOCK_ERROR when it cannot take it. The lock file is made for the owner of out/ops (see
# go_back_restore_db). ⚑ Call it directly, never in $(…): the lock belongs to the shell that opens it.
# shellcheck disable=SC2034
go_back_take_restore_lock() {
  local ops="$TARGET/out/ops" owner
  GO_BACK_LOCK_ERROR=
  owner="$(go_back_ops_owner)" || { GO_BACK_LOCK_ERROR="The restore lock in $ops cannot be checked."; return 1; }
  if [[ ! -e "$ops/.restore.lock" && ! -L "$ops/.restore.lock" ]]; then
    if ! { (umask 022 && mkdir -p -- "$ops") && (umask 077 && : >>"$ops/.restore.lock") &&
      { [[ -z "$owner" ]] || chown -h -- "$owner" "$ops/.restore.lock"; }; } 2>/dev/null; then
      GO_BACK_LOCK_ERROR="The restore lock $ops/.restore.lock cannot be made."
      return 1
    fi
  fi
  if ! { exec 9>>"$ops/.restore.lock"; } 2>/dev/null; then
    GO_BACK_LOCK_ERROR="The restore lock $ops/.restore.lock cannot be opened by this login."
    return 1
  fi
  flock -n 9 || {
    GO_BACK_LOCK_ERROR='A restore of a backup is running. Wait for it to finish, then try again.'
    return 1
  }
}

# Gives everything a restore writes under out/ops back to the account that owns out/ops, when this runs
# as root (see go_back_restore_db). Repeating it is harmless.
go_back_give_back_restore_files() {
  local ops="$TARGET/out/ops" owner status=0 file
  owner="$(go_back_ops_owner)" || return 1
  [[ -n "$owner" ]] || return 0
  # -h and -R without -L: never through a symbolic link, wherever it points.
  for file in .restore.lock restore-journal.json restore.log restore-retained restore-history; do
    if [[ -e "$ops/$file" || -L "$ops/$file" ]]; then chown -hR -- "$owner" "$ops/$file" || status=1; fi
  done
  return "$status"
}

# Runs the installed restore-db.sh with arguments $@, under the restore lock this command holds.
# ⚑ THE RESTORE FILES STAY WITH THE ACCOUNT THAT OWNS out/ops (review 2026-12-14). On a school server
# that is the backup login: its browser jobs open the restore lock for writing and hard-link the
# journal into restore-retained/, which the kernel refuses for a file another account owns. Going back
# must run the restore as root, the only account that can read the go-back copy (it stays root's
# alone), so everything the restore wrote under out/ops is given back afterwards, also when it failed.
# ⚑ A power cut before that is mended by the run that carries on (go_back_restore), also when the
# journal already says the restore finished (review 2026-12-15).
go_back_restore_db() {
  local status=0
  RESTORE_LOCK_INHERITED=1 BACKUP_REPO_DIR="$TARGET" bash "$TARGET/scripts/restore-db.sh" "$@" </dev/null || status=1
  # ⚑ TEST-ONLY: a power cut once the restore has written its journal, before it is given back.
  if [[ "${UPDATE_TEST_INTERRUPT_AFTER:-}" == restore-returned ]]; then kill -KILL $$; fi
  go_back_give_back_restore_files || status=1
  return "$status"
}

# Restores copy $1 through the restore-db.sh now installed, which go_back_files made the previous
# release's. Its journal says how far an interrupted run got: finished, carry on, or start again.
go_back_restore() {
  local copy="$1"
  if [[ "$(go_back_journal backup)" == "$copy" && "$(go_back_journal state)" != accepted ]]; then
    # Before the swap --resume reverses it (the live database was not changed); after, it completes it.
    go_back_restore_db --resume || return 1
  fi
  if [[ "$(go_back_journal backup)" != "$copy" ]]; then
    go_back_restore_db --go-back "$copy" || return 1
  fi
  [[ "$(go_back_journal backup)" == "$copy" && "$(go_back_journal state)" == accepted ]] || return 1
  # Also when an earlier run finished the restore and lost power before giving its files back.
  go_back_give_back_restore_files
}

# Starts the services of Compose file $2 (and any further -f options), giving up after $1 seconds.
# ⚑ BOUNDED (review 2026-12-15): Compose waits for the migration service to finish before it starts
# the app, so a migration that hangs (a lock it never gets) would otherwise hang this command for good,
# with the app stopped and nothing reported. Killed, Compose leaves that migration running; whoever
# goes on stops it (go_back_run stops every service before anything is restored).
compose_up_within() {
  local seconds="$1"
  shift
  timeout -k 15 "$seconds" "${compose[@]}" "$@" up -d --no-build --pull never </dev/null
}

# The last 100 lines of the log of Compose file $1, for whoever reads the terminal after a failure.
# ⚑ BOUNDED (review 2026-12-18): printed on the way to going back, so a stalled Compose CLI must not
# keep the updater from getting there.
compose_logs() { timeout -k 5 15 "${compose[@]}" -f "$1" logs --tail 100 </dev/null >&2 || true; }

# The private check (wait_until_ready private): /login asked from inside the app's own container,
# which a new version started without its published port (update.sh, private_compose) can still answer.
# The same rule as curl -f without -L: any answer below 400.
PRIVATE_PROBE_JS='fetch("http://127.0.0.1:3000/login", { redirect: "manual", signal: AbortSignal.timeout(Number(process.argv[1]) * 1000) }).then((r) => process.exit(r.status >= 200 && r.status < 400 ? 0 : 1), () => process.exit(1))'

# The time allowed for a version to start and answer: UPDATE_READY_SECONDS, five minutes by default.
ready_seconds() {
  local limit="${UPDATE_READY_SECONDS:-300}"
  [[ "$limit" =~ ^[1-9][0-9]*$ ]] || limit=300
  printf '%s' "$limit"
}

# True once Lesson3 answers on /login, within $2 seconds (default: ready_seconds).
# UPDATE_HEALTH_URL is for the stack test, whose app has no port the updater can reach.
# $1 says where to ask: "public" on its port, "private" inside its container (Compose file
# $PRIVATE_COMPOSE). Anything else is a mistake in the caller and fails at once.
wait_until_ready() {
  local mode="${1:-}" limit="${2:-$(ready_seconds)}" deadline remaining step url="${UPDATE_HEALTH_URL:-http://127.0.0.1:3001/login}"
  [[ "$mode" == public || "$mode" == private ]] || { echo "wait_until_ready: unknown mode '$mode'" >&2; return 2; }
  [[ "$limit" =~ ^[0-9]+$ ]] || return 2
  ((limit > 0)) || return 1
  deadline=$((SECONDS + limit))
  for _ in $(seq 1 $(((limit + 4) / 5))); do
    remaining=$((deadline - SECONDS))
    ((remaining > 0)) || return 1
    step=$((remaining < 5 ? remaining : 5))
    if [[ "$mode" == private ]]; then
      # ⚑ THE COMPOSE CALL ITSELF IS BOUNDED TOO (review 2026-12-18): the probe's own timer starts only
      # once Node runs, and a Compose CLI that stalls before that would hold the updater past its
      # deadline, with both locks, and never reach going back. Two seconds more for Node to start.
      if timeout -k 2 "$((step + 2))" "${compose[@]}" -f "$PRIVATE_COMPOSE" exec -T app node -e "$PRIVATE_PROBE_JS" "$step" \
        </dev/null >/dev/null 2>&1; then
        return 0
      fi
    elif "${health_probe[@]}" --max-time "$step" "$url" >/dev/null 2>&1; then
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
  local journal="$1" snapshot="$2" copy="$3" phase version deadline
  phase="$(cat "$journal/phase")"
  [[ "$phase" != went-back ]] || return 0
  version="$(tr -d '[:space:]' <"$snapshot/VERSION")" || go_back_failed "the files of the previous version are missing"
  if [[ "$phase" == going-back ]]; then
    progress going-back "Stopping Content Manager to go back to version $version."
    # ⚑ EVERY SERVICE, NOT ONLY THE APP (review 2026-12-15): a migration of the version that failed may
    # still run (compose_up_within gave up on it) and must not touch the database while the previous
    # version's is put back. The previous version's database service is started again just below.
    "${compose[@]}" -f "$TARGET/compose.yaml" stop </dev/null || go_back_failed "Content Manager could not be stopped"
    go_back_files "$snapshot" || go_back_failed "the files of version $version could not be put back"
    set_phase "$journal" restoring
    phase=restoring
  fi
  if [[ "$phase" == restoring ]]; then
    progress restoring "Putting back the lesson plans and accounts from before the update."
    # The database service of the version that failed may have stopped, or be configured differently.
    # Bring up the previous version's, and only that: the app stays stopped until the restore is done.
    # (A restore that already finished, before a power cut, needs nothing more.)
    if [[ "$(go_back_journal backup)" != "$copy" || "$(go_back_journal state)" != accepted ]]; then
      "${compose[@]}" -f "$TARGET/compose.yaml" up -d --no-build --pull never --wait --wait-timeout 300 postgres </dev/null ||
        go_back_failed "the database of version $version did not start"
    fi
    [[ -f "$copy" ]] || go_back_failed "the go-back copy is missing"
    go_back_restore "$copy" || go_back_failed "the database from before the update could not be put back"
    set_phase "$journal" restored
    phase=restored
  fi
  [[ "$phase" == restored ]] || go_back_failed "unknown go-back step '$phase'"
  progress starting-previous "Starting version $version."
  deadline=$((SECONDS + $(ready_seconds)))
  compose_up_within "$(ready_seconds)" -f "$TARGET/compose.yaml" || go_back_failed "version $version did not start"
  wait_until_ready public "$((deadline - SECONDS))" || go_back_failed "version $version did not answer within five minutes"
  refresh_school_services || go_back_failed "version $version is running, but its school services could not be restored"
  set_phase "$journal" went-back
}
