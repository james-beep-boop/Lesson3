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
GO_BACK_COPY_RE='^/[A-Za-z0-9._/-]+/lesson3-go-back-[0-9a-f]{16}-[0-9]{8}T[0-9]{6}Z\.tar$'

# ⚑ ONE FOLDER, MANY INSTALLATIONS (review 2026-12-14). The folder is shared by every installation on
# this server, but each copy belongs to the installation that made it: its name carries a key of that
# installation's real path, and retiring copies touches only that key's. Otherwise one installation's
# successful update would delete another's go-back copy, and that one could no longer go back.
go_back_key() { (cd "$TARGET" && pwd -P) | sha256sum | cut -c1-16; }

# Once an update has succeeded: removes every go-back copy of THIS installation except $1, the copy of
# that update (empty: none). The folder itself is the record of which copies are waiting for this.
go_back_retire() {
  local keep="$1" key file
  key="$(go_back_key)" && [[ "$key" =~ ^[0-9a-f]{16}$ ]] || return 1
  for file in "$(go_back_dir)/lesson3-go-back-$key-"*.tar; do
    [[ -f "$file" && "$file" =~ $GO_BACK_COPY_RE && "$file" != "$keep" ]] || continue
    rm -f -- "$file"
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
#   commands read their helpers from it before anything else; so each then reads them, without moving
#   anything, from .go-back-replaced (the complete set that was installed). Only this function, run
#   again by the command that carries on and under the update lock, finishes the replacement.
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

# Runs the installed restore-db.sh with arguments $@.
# ⚑ THE RESTORE FILES STAY WITH THE ACCOUNT THAT OWNS out/ops (review 2026-12-14). On a school server
# that is the backup login: its browser jobs open the restore lock for writing and hard-link the
# journal into restore-retained/, which the kernel refuses for a file another account owns. Going back
# must run the restore as root, the only account that can read the go-back copy (it stays root's
# alone), so the lock is made for that login first, and everything the restore wrote under out/ops is
# given back afterwards, also when it failed. A power cut in between is mended by the run that carries on.
go_back_restore_db() {
  local ops="$TARGET/out/ops" owner='' status=0 file
  if [[ "$(id -u)" == 0 && -d "$ops" && ! -L "$ops" ]]; then
    owner="$(stat -c '%u:%g' -- "$ops")" || return 1
    [[ "$owner" != 0:* ]] || owner=''
  fi
  if [[ -n "$owner" && ! -e "$ops/.restore.lock" && ! -L "$ops/.restore.lock" ]]; then
    { (umask 077 && : >>"$ops/.restore.lock") && chown -h -- "$owner" "$ops/.restore.lock"; } || return 1
  fi
  BACKUP_REPO_DIR="$TARGET" bash "$TARGET/scripts/restore-db.sh" "$@" </dev/null || status=1
  if [[ -n "$owner" ]]; then
    # -h and -R without -L: never through a symbolic link, wherever it points.
    for file in .restore.lock restore-journal.json restore.log restore-retained restore-history; do
      if [[ -e "$ops/$file" || -L "$ops/$file" ]]; then chown -hR -- "$owner" "$ops/$file" || status=1; fi
    done
  fi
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
  [[ "$(go_back_journal backup)" == "$copy" && "$(go_back_journal state)" == accepted ]]
}

# The private check (wait_until_ready private): /login asked from inside the app's own container,
# which a new version started without its published port (update.sh, private_compose) can still answer.
# The same rule as curl -f without -L: any answer below 400.
PRIVATE_PROBE_JS='fetch("http://127.0.0.1:3000/login", { redirect: "manual", signal: AbortSignal.timeout(Number(process.argv[1]) * 1000) }).then((r) => process.exit(r.status >= 200 && r.status < 400 ? 0 : 1), () => process.exit(1))'

# True once ARES Lesson Plans answers on /login, within UPDATE_READY_SECONDS (five minutes).
# UPDATE_HEALTH_URL is for the stack test, whose app has no port the updater can reach.
# $1 says where to ask: "public" on its port, "private" inside its container (Compose file
# $PRIVATE_COMPOSE). Anything else is a mistake in the caller and fails at once.
wait_until_ready() {
  local mode="${1:-}" limit="${UPDATE_READY_SECONDS:-300}" deadline remaining step url="${UPDATE_HEALTH_URL:-http://127.0.0.1:3001/login}"
  [[ "$mode" == public || "$mode" == private ]] || { echo "wait_until_ready: unknown mode '$mode'" >&2; return 2; }
  [[ "$limit" =~ ^[1-9][0-9]*$ ]] || limit=300
  deadline=$((SECONDS + limit))
  for _ in $(seq 1 $(((limit + 4) / 5))); do
    remaining=$((deadline - SECONDS))
    ((remaining > 0)) || return 1
    step=$((remaining < 5 ? remaining : 5))
    if [[ "$mode" == private ]]; then
      if "${compose[@]}" -f "$PRIVATE_COMPOSE" exec -T app node -e "$PRIVATE_PROBE_JS" "$step" </dev/null >/dev/null 2>&1; then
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
  wait_until_ready public || go_back_failed "version $version did not answer within five minutes"
  set_phase "$journal" went-back
}

