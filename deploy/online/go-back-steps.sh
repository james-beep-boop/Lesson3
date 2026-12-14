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
# go_back_failed (which must not return). Nothing here is called from this file (ShellCheck: SC2317
# for this file) and the variables it reads are set there (SC2154); GO_BACK_ERROR is read only by
# update.sh (SC2034 where it is set).
# shellcheck disable=SC2317,SC2154

# ⚑ THE GO-BACK COPY: a plain database dump and the supporting files, taken with the app stopped right
# before the new version starts. No backup password is needed to use it, so going back needs nobody.
# It stays on this server and is no more exposed than the live database on the same disk: a 0700
# folder owned by the user who runs updates (root on a school server), the copy itself 0600. It is
# removed only when a later update succeeds (go_back_retire), also after going back: until then it is
# the one copy of the work from before that update that needs no password.
# LESSON3_GO_BACK_DIR moves the folder (tests; a technician whose /var/lib is too small).
go_back_dir() { printf '%s' "${LESSON3_GO_BACK_DIR:-/var/lib/lesson3-update/go-back}"; }
GO_BACK_COPY_RE='^/[A-Za-z0-9._/-]+/lesson3-go-back-[0-9]{8}T[0-9]{6}Z\.tar$'

# Once an update has succeeded: removes every go-back copy in the folder except $1, the copy of that
# update (empty: none). The folder itself is the record of which copies are waiting for this.
go_back_retire() {
  local keep="$1" file
  for file in "$(go_back_dir)"/lesson3-go-back-*.tar; do
    [[ -f "$file" && "$file" =~ $GO_BACK_COPY_RE && "$file" != "$keep" ]] || continue
    rm -f -- "$file"
  done
}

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
#   commands read their helpers from it before anything else; so each finishes that rename first
#   (go-back.sh and update.sh, at their start), from the complete, synced copy .go-back-scripts.
go_back_files() {
  local snapshot="$1" file
  for file in compose.yaml VERSION .env.example install.sh update.sh scripts/restore-db.sh; do
    [[ -f "$snapshot/$file" ]] || return 1
  done
  if ! diff -qr -- "$snapshot/scripts" "$TARGET/scripts" >/dev/null 2>&1; then
    rm -rf -- "$TARGET/.go-back-scripts" "$TARGET/.go-back-replaced" &&
      cp -Rp -- "$snapshot/scripts" "$TARGET/.go-back-scripts" && sync -f "$TARGET/.go-back-scripts" || return 1
    if [[ -d "$TARGET/scripts" ]]; then mv -T -- "$TARGET/scripts" "$TARGET/.go-back-replaced" || return 1; fi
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
  "${compose[@]}" -f "$TARGET/compose.yaml" up -d --no-build --pull never </dev/null ||
    go_back_failed "version $version did not start"
  wait_until_ready || go_back_failed "version $version did not answer within five minutes"
  set_phase "$journal" went-back
}

