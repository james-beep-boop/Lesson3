#!/usr/bin/env bash
#
# Restore a Lesson3 backup produced by backup-db.sh (SPEC §11 / readiness #9).
#
#   rclone copy from the configured destination  ->  age -d -i <identity>  ->  pg_restore into a DB
#
# This is also the RESTORE DRILL: run it periodically against a throwaway DB to prove the backups are
# actually recoverable (an untested backup is not a backup). See docs/OPS.md.
#
# USAGE
#   # List available backups:
#   scripts/restore-db.sh --list [daily|premigrate]
#   Add --offsite to --list or --from to use this Online school's Kenya Lessons copies.
#
#   # Restore a specific backup into a TARGET database (created if missing). Requires the age identity:
#   AGE_IDENTITY=~/lesson3-backup.key \
#     scripts/restore-db.sh --from daily/lesson3-20260629T030000Z.dump.age --into lesson3_restore_check
#   For a copied backup, use --local-file /path/to/daily/name.dump.age [--pool-dir /path/to/files].
#
#   # Replace the LIVE database (design A1, docs/archive/DESIGN-backup-recovery-2026-10-21.md). Staged and
#   # journaled; the live database is renamed aside, never dropped, and stays until --discard-previous:
#   AGE_IDENTITY=~/lesson3-backup.key \
#     scripts/restore-db.sh --from daily/lesson3-20260629T030000Z.dump.age --into lesson3 --force-prod \
#     [--check-plan <lesson plan id>]
#   scripts/restore-db.sh --status              # what the journal says, and what you can do next
#   scripts/restore-db.sh --resume              # after an interruption: complete or reverse, per journal
#   scripts/restore-db.sh --confirm             # after you signed in, opened a lesson and exported it
#   scripts/restore-db.sh --undo                # put the previous database back (until --discard-previous)
#   scripts/restore-db.sh --discard-previous    # drop the database that is not live, close the journal
#
#   # Go back to the installed (previous) version's own database after an update (#848). The updater and
#   # go-back.sh run this AFTER putting the previous release's files back; the copy is a plain archive
#   # (database.dump + supporting-files.tar), so no backup password is needed. Unattended; it ends
#   # 'accepted', the newer database kept as lesson3_before_restore_<id>. --undo is refused for it.
#   scripts/restore-db.sh --go-back /var/lib/lesson3-update/go-back/lesson3-go-back-<UTC>.tar
#   scripts/restore-db.sh --can-go-back         # exits 0: this release can do the above
#
# SAFETY: refuses to restore into the live 'lesson3' unless --force-prod is given. Default target is a
# disposable check DB, so a drill never risks the corpus.
set -euo pipefail

# Shared PATH + repo-root cd + env_get (reads .env keys without sourcing it). See scripts/lib.sh.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/backup-common.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/backup-offsite.sh"

BACKUP_RCLONE_REMOTE="$(destination_setting BACKUP_RCLONE_REMOTE '')"
DB_USER="$(env_get BACKUP_DB_USER)"; DB_USER="${DB_USER:-lesson3}"
die() { echo "restore-db: ERROR: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "'$1' not found on PATH — see docs/OPS.md setup"; }
need docker

MODE=""; FROM=""; INTO="lesson3_restore_check"; FORCE_PROD=0; LOCAL_FILE=""; LOCAL_POOL=""; CHECK_PLAN=""
DISCARD_CHECK=0; OLDER_THAN=""; BROWSER_ID=""; TYPED_DATE=""; GO_BACK=0; GO_BACK_MARK=""; INTO_GIVEN=0
CHECK_CREATED=0
OFFSITE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --list) MODE="list"; shift; STREAM="${1:-}"; [[ "$STREAM" == -* ]] && STREAM=""; [[ -n "$STREAM" ]] && shift || true ;;
    --from) FROM="${2:?--from needs a path}"; shift 2 ;;
    --offsite) OFFSITE=1; shift ;;
    --into) INTO="${2:?--into needs a db name}"; INTO_GIVEN=1; shift 2 ;;
    --force-prod) FORCE_PROD=1; shift ;;
    --discard-check) DISCARD_CHECK=1; shift ;;
    # ⚑ THE SAFE DRILL PATH, AND IT IS NAMED RATHER THAN IMPROVISED. The private age identity is held
    # off-box (SPEC §11), so a drill has to bring the CIPHERTEXT to the key rather than the key to the
    # ciphertext — the backup is encrypted and safe to move; the identity is not. The first working
    # drill did this by temporarily redefining BACKUP_RCLONE_REMOTE to a local directory, which worked
    # and was far too clever to be the documented procedure. This option is that workflow, obvious and
    # supported: no remote, no rclone, just a file you already have beside the key.
    --local-file) LOCAL_FILE="${2:?--local-file needs a path}"; shift 2 ;;
    --pool-dir) LOCAL_POOL="${2:?--pool-dir needs a path}"; shift 2 ;;
    --check-plan) CHECK_PLAN="${2:?--check-plan needs a lesson plan id}"; shift 2 ;;
    --older-than) OLDER_THAN="${2:?--older-than needs 30d}"; shift 2 ;;
    --browser-id) BROWSER_ID="${2:?--browser-id needs a request id}"; shift 2 ;;
    --backup-date) TYPED_DATE="${2:?--backup-date needs a date}"; shift 2 ;;
    --status|--resume|--confirm|--undo|--discard-previous) MODE="${1#--}"; shift ;;
    # ⚑ GO-BACK (#848): the previous release restores its own go-back copy into the live database.
    # Releases from before #848 reject --can-go-back, so the updater knows not to rely on them.
    --go-back) GO_BACK=1; LOCAL_FILE="${2:?--go-back needs the go-back copy}"; shift 2 ;;
    --can-go-back) exit 0 ;;
    *) die "unknown arg: $1" ;;
  esac
done
if [[ "$OFFSITE" == 1 ]]; then
  [[ -z "$LOCAL_FILE" && ( "$MODE" == list || ( -z "$MODE" && -n "$FROM" ) ) ]] ||
    die '--offsite needs --list or --from'
fi
[[ -z "$OLDER_THAN" || ( "$MODE" == discard-previous && "$OLDER_THAN" == 30d ) ]] ||
  die '--older-than 30d is only for scheduled discard'
if [[ -n "$OLDER_THAN" && "$(env_get BACKUP_BROWSER_CONTROL)" != 1 ]]; then exit 0; fi
if [[ -n "$BROWSER_ID" ]]; then
  [[ "$(env_get BACKUP_BROWSER_CONTROL)" == 1 ]] || die "browser restore is disabled"
  [[ "$BROWSER_ID" =~ ^[0-9a-f]{32}$ ]] || die "invalid browser restore id"
  case "$MODE" in
    undo|resume) [[ -z "$TYPED_DATE" ]] || die "unexpected backup date" ;;
    '') [[ "$INTO" == lesson3 && "$FORCE_PROD" == 1 && "$TYPED_DATE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] ||
        die "browser restore needs the typed backup date and the live target" ;;
    *) die "unexpected browser restore id" ;;
  esac
elif [[ -n "$TYPED_DATE" ]]; then
  die "--backup-date is only for browser restore"
fi
if [[ "$GO_BACK" == 1 ]]; then
  [[ -z "$MODE$FROM$BROWSER_ID$LOCAL_POOL$CHECK_PLAN$OLDER_THAN" && "$INTO_GIVEN" == 0 && "$FORCE_PROD" == 0 \
    && "$DISCARD_CHECK" == 0 ]] || die "--go-back takes only the go-back copy"
  INTO=lesson3; FORCE_PROD=1; GO_BACK_MARK=1
fi

# ⚑ ONLY THE TYPED CONFIRMATIONS READ THE OPERATOR'S INPUT. `docker compose exec` and `run` forward
# stdin into the container, so any of the dozen docker calls before a prompt could swallow an answer
# typed ahead or piped in, and the prompt would then read end-of-file and decline. Every command gets
# /dev/null; the prompts read the original input, saved on fd 3.
exec 3<&0 0</dev/null

# ─── Live replacement: journal, lock and database helpers (design A1) ─────────────────────────────
#
# ⚑ THE LIVE DATABASE IS NEVER DROPPED BY A RESTORE. Until 2026-10-21 `--force-prod` ran
# `DROP DATABASE lesson3` and only then `pg_restore`, verifying afterwards — so a truncated or
# incompatible backup destroyed the corpus before anything had looked at it. Now the backup is restored
# into `lesson3_incoming_<UTC>`, counted, schema-checked, migrated and rendered THERE; writers are
# stopped; and two renames in ONE transaction swap it in, keeping the old database as
# `lesson3_before_restore_<UTC>`. Only `--discard-previous`, after `--confirm`, drops anything live-sized.
#
# ⚑ EVERY STEP IS WRITTEN TO THE JOURNAL BEFORE THE NEXT BEGINS, so `--resume` after a crash, a killed
# shell or a power cut reads where it was instead of guessing. Before the typed confirmation an
# interrupted restore is REVERSED (nothing live had changed; drop the incoming copy). After it, the
# operator's intent is on record, so the restore is COMPLETED. Whether the swap committed is read from
# Postgres's own catalog — the one source that cannot disagree with itself — never inferred.
LIVE_DB="lesson3"
OPS_DIR="$REPO_DIR/out/ops"
JOURNAL="$OPS_DIR/restore-journal.json"
ACTIVE_JOURNAL="$JOURNAL"
RETAINED="$OPS_DIR/restore-retained"
RESTORE_LOG="$OPS_DIR/restore.log"
LOCK="$OPS_DIR/.restore.lock"
TMP=""
J_KEYS="id state backup backupDate backupTime browserId undoUntil incoming previous undone incomingOid previousOid installed checkPlan checkVersion services undoFrom incomingFolder incomingLegacy previousFolder previousLegacy supersedes goBack startedAt updatedAt"

now_utc() { date -u +%Y-%m-%dT%H:%M:%SZ; }

cleanup() {
  local status=$?
  if [[ "$CHECK_CREATED" == 1 ]] && ! drop_restored_database "$INTO"; then
    echo 'restore-db: could not remove the browser check database' >&2
    status=1
  fi
  if [[ -n "$TMP" ]]; then rm -rf "$TMP" || status=1; fi
  exit "$status"
}
trap cleanup EXIT

# One restore at a time: a kernel `flock` on a file that is never removed. The kernel releases it when
# the holder exits for any reason (SIGKILL, power cut), so there is no stale state to judge — the
# journal, not the lock, carries where an interrupted restore was.
#
# ⚑ NOT A DIRECTORY WITH A PID IN IT, which is what this was until review on 2026-10-21. Between one
# run's `mkdir` and its writing the PID, another run saw an empty lock, judged it stale, removed it and
# took its own — two restores then ran at once and collided over the journal (reproduced). Every
# repair of that shape (PID liveness, then "not us and still restore-db.sh") left the same window.
#
# ⚑ INHERITED FROM AN UPDATE OR A GO-BACK (#848, review 2026-12-15). update.sh and go-back.sh hold this
# lock on descriptor 9 for their whole run, so no other restore starts while they work, and run this
# script with RESTORE_LOCK_INHERITED=1 to go back. It then uses that descriptor, which must be the lock
# file and already hold the lock (flock on the same open file succeeds); opening the file anew would
# make a second lock that waits on the first for ever. The same pattern as backup-db.sh's scheduler lock.
take_lock() {
  need flock
  mkdir -p "$OPS_DIR"
  if [[ "${RESTORE_LOCK_INHERITED:-}" == 1 ]]; then
    [[ /proc/self/fd/9 -ef "$LOCK" ]] && flock -n 9 || die "missing the restore lock the update holds ($LOCK)"
    drop_scratch
    return 0
  fi
  exec 9>"$LOCK" || die "cannot open the restore lock at $LOCK"
  flock -n 9 || die "another restore-db.sh is running (it holds $LOCK); wait for it to finish"
  # ⚑ NOR WHILE AN UPDATE OR A GO-BACK IS UNFINISHED (review 2026-12-16). The lock above protects only a
  # RUNNING update or go-back; one that a power cut stopped holds nothing, but its record is still open
  # and its go-back copy is the work from before it. A restore now (and work saved after it) would be
  # silently replaced by that older copy when the update carries on and goes back, which would then say
  # nothing was lost. So, under the lock (no update or go-back can start meanwhile), such a record must
  # be closed first. Only the restore an update or go-back runs itself (inherited lock, above) goes on.
  # An update that can no longer go back by itself does not block: one without a go-back copy (that is
  # the restore a technician is told to make by hand), and one already open to people ("opening").
  # ⚑ FAIL CLOSED: the update's folder is root's alone on a school server, so the backup login's browser
  # restore cannot look inside it; a record it cannot read blocks.
  local pending="$REPO_DIR/.update-pending" phase
  [[ ! -e "$REPO_DIR/.go-back-pending" && ! -L "$REPO_DIR/.go-back-pending" ]] ||
    die "going back to the previous version of Content Manager has not finished. Finish it first: run go-back.sh --confirm GO-BACK again. Nothing was changed."
  if [[ -e "$pending" || -L "$pending" ]]; then
    phase="$(cat "$pending/phase" 2>/dev/null)" || phase=''
    if [[ "$phase" != opening ]] && ! [[ -d "$pending" && -r "$pending" && -x "$pending" && -n "$phase" &&
      ! -e "$pending/go-back" && ! -L "$pending/go-back" ]]; then
      die "an update of Content Manager has not finished, and it may still go back to the version before it ($pending). Finish it first: run the same update command again. Nothing was changed."
    fi
  fi
  drop_scratch
}

# ⚑ ONE SCRATCH FOLDER PER INSTALLATION, UNDER A FIXED NAME (review 2026-12-18). The decrypted or unpacked
# dump is put in a folder under TMPDIR that the EXIT trap removes. A power cut skips the trap; a folder
# with a random name would then stay for good, holding a whole database (a go-back copy unpacks to its
# full size), and the run that carries on would ask for that room again beside it, and could be refused
# on a disk that held one. The name is fixed per installation, so whoever next holds the restore lock
# (take_lock) removes what an interrupted run left, before anything else. It is made with mkdir, never
# reused: rm -rf removes a symbolic link put there, not what it points to, and a folder somebody makes
# in between stops this run (mkdir fails) rather than receiving the dump.
scratch_dir() {
  local key
  key="$(cd "$REPO_DIR" && pwd -P | sha256sum | cut -c1-16)" || key=
  [[ "$key" =~ ^[0-9a-f]{16}$ ]] || die "cannot name the restore's temporary folder. Nothing was changed."
  printf '%s/lesson3-restore-%s' "${TMPDIR:-/tmp}" "$key"
}
drop_scratch() {
  local dir
  dir="$(scratch_dir)"
  rm -rf -- "$dir" || die "cannot remove $dir, left by a restore that was stopped. Remove it, then try again. Nothing was changed."
}

# Journal values are identifiers, timestamps, version strings and validated file names only, so this
# flat one-key-per-line JSON needs no escaping and is read back without a JSON tool on the server.
j_get() {
  local file="${2:-$JOURNAL}"
  [[ -f "$file" ]] || { printf ''; return 0; }
  sed -n "s/^  \"$1\": \"\\(.*\\)\",\\{0,1\\}\$/\\1/p" "$file" | head -n1
}

j_write() { # key=value … — rewrites the whole journal atomically with the given keys changed
  local k v kv tmp fresh=0
  if [[ "$1" == --new ]]; then fresh=1; shift; fi
  mkdir -p "$OPS_DIR"
  tmp="$(mktemp "$OPS_DIR/.restore-journal.XXXXXX")"
  {
    printf '{\n  "version": "1"'
    for k in $J_KEYS; do
      v=""
      if [[ "$fresh" == 0 ]]; then v="$(j_get "$k")"; fi
      for kv in "$@"; do [[ "${kv%%=*}" == "$k" ]] && v="${kv#*=}"; done
      [[ "$k" == updatedAt ]] && v="$(now_utc)"
      printf ',\n  "%s": "%s"' "$k" "$v"
    done
    printf '\n}\n'
  } >"$tmp"
  chmod 0644 "$tmp"
  mv -f "$tmp" "$JOURNAL"
  # A power cut must not roll the journal back past the approval or the cache invalidation.
  sync -f "$OPS_DIR"
}

# Move to a new state: journal first, then a line in the append-only log (the timeline of a recovery).
set_state() {
  if [[ "$1" == staging ]]; then
    j_write --new "state=$1" "${@:2}"
  else
    j_write "state=$1" "${@:2}"
  fi
  echo "$(now_utc) $(j_get id) $1" >>"$RESTORE_LOG"
  # ⚑ TEST-ONLY: simulate an interruption right after this state is durable. SIGKILL skips the EXIT
  # trap, exactly as a power cut would, so the lock is left behind and the journal is all that remains.
  if [[ -n "${RESTORE_TEST_INTERRUPT_AFTER:-}" && "$RESTORE_TEST_INTERRUPT_AFTER" == "$1" ]]; then
    echo "restore-db: TEST: interrupted after '$1'"
    kill -KILL $$
  fi
}

close_journal() { # outcome
  local id prior history
  id="$(j_get id)"
  [[ "$id" =~ ^[A-Za-z0-9_]+$ ]] || die 'invalid restore journal id'
  prior="$(j_get supersedes)"
  j_write "state=$1"
  echo "$(now_utc) $id $1" >>"$RESTORE_LOG"
  mkdir -p "$OPS_DIR/restore-history"
  history="$OPS_DIR/restore-history/restore-$id.json"
  if [[ "$1" == reversed && -n "$prior" ]]; then
    # Before approval the live database still belongs to the earlier restore. Put its undo back
    # in one rename. Until then the reversed state can be resumed if power is cut again.
    [[ "$prior" =~ ^[0-9]{8}T[0-9]{6}Z$ && "$(j_get id "$RETAINED/$prior.json")" == "$prior" ]] ||
      die 'the earlier restore journal is missing; ask a technician before restoring again'
    if [[ ! "$JOURNAL" -ef "$history" ]]; then ln -f "$JOURNAL" "$history"; fi
    mv -f "$RETAINED/$prior.json" "$JOURNAL"
  else
    if [[ "$1" == closed && "$JOURNAL" == "$ACTIVE_JOURNAL" && "$id" =~ ^[0-9]{8}T[0-9]{6}Z$ ]]; then
      rm -f -- "$RETAINED/$id.json"
    fi
    mv -f "$JOURNAL" "$history"
  fi
  sync -f "$OPS_DIR"
}

journal_open() { [[ -f "$JOURNAL" ]]; }

check_browser_journal() {
  [[ -z "$BROWSER_ID" || "$(j_get browserId)" == "$BROWSER_ID" ]] ||
    die 'the restore has changed; check its current state first'
}

undo_deadline() { date -u -d '+30 days' +%Y-%m-%dT%H:%M:%SZ; }

deadline_epoch() {
  local value
  value="$(j_get undoUntil)"
  [[ "$value" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] ||
    die 'the journal has no valid undo deadline'
  date -u -d "$value" +%s
}

psql_admin() { docker compose exec -T postgres psql -U "$DB_USER" -d postgres -tA -v ON_ERROR_STOP=1 "$@"; }

db_exists() {
  [[ "$(psql_admin -c "SELECT 1 FROM pg_database WHERE datname = '$1';")" == "1" ]]
}

# The supporting files folders of database $1, whose `datallowconn` is $2, as "<folder> <legacy>"
# (supporting_files_folder in lib.sh; <legacy> is `-` when there is none). A database that accepts
# connections is read. One that refuses them is NEVER reopened to be read: the journal keeps the
# previous and undone databases fenced so nothing can connect before an undo renames them, and a run
# killed while one was open would leave it open with nothing to close it. For those the journal
# recorded both values when the restore began (previousFolder and previousLegacy, incomingFolder and
# incomingLegacy). ⚑ BOTH, because an old `<oid>` folder the app has not moved yet is in use just as
# much as the key's folder: after a cluster move another database here can have that OID as its own,
# and dropping it must not delete files the fenced one still needs (review 2026-11-29). A journal
# missing either value, and any other fenced database, is unknown, so the caller keeps the files.
db_files_folder() { # name allow-connections(t|f)
  local found legacy record="$JOURNAL" key id name_key expected_oid oid
  if [[ "$2" == t ]]; then
    supporting_files_folder "$DB_USER" "$1"
    return
  fi
  case "$1" in
    "$(j_get previous)") key=previous ;;
    "$(j_get incoming)"|"$(j_get undone)") key=incoming ;;
    *)
      # Older fenced copies still own their supporting files while they wait for retention.
      [[ "$1" =~ ^lesson3_(before_restore|undone)_([0-9]{8}T[0-9]{6}Z)$ ]] || return 1
      name_key=previous; key=previous
      if [[ "${BASH_REMATCH[1]}" == undone ]]; then name_key=undone; key=incoming; fi
      id="${BASH_REMATCH[2]}"; record="$RETAINED/$id.json"
      if [[ "$(j_get id "$ACTIVE_JOURNAL")" == "$id" ]]; then record="$ACTIVE_JOURNAL"; fi
      [[ "$(j_get id "$record")" == "$id" && "$(j_get "$name_key" "$record")" == "$1" ]] || return 1 ;;
  esac
  # If a database name was reused, that database could own a different folder. Keep the files
  # when its identity differs from the one in the browser restore's journal.
  if [[ "$record" != "$ACTIVE_JOURNAL" || -n "$(j_get browserId "$record")" ]]; then
    expected_oid="$(j_get "${key}Oid" "$record")"
    [[ "$expected_oid" =~ ^[1-9][0-9]{0,9}$ ]] || return 1
    oid="$(psql_admin -c "SELECT oid FROM pg_database WHERE datname = '$1';")" || return 1
    [[ "$oid" == "$expected_oid" ]] || return 1
  fi
  found="$(j_get "${key}Folder" "$record")"; legacy="$(j_get "${key}Legacy" "$record")"
  [[ "$found" =~ $STORAGE_KEY_RE || "$found" =~ ^[0-9]+$ ]] || return 1
  [[ "$legacy" == - || "$legacy" =~ ^[0-9]+$ ]] || return 1
  printf '%s %s' "$found" "$legacy"
}

# ⚑ A DROPPED DATABASE'S FILES GO WITH IT, UNLESS ANOTHER DATABASE HERE NAMES THE SAME FOLDER. Every
# database this script restores gets a fresh storage key, so its tools never make two databases share a
# folder. A copy made by hand beside the original does share one (app/src/lib/supportingFileStorage.ts),
# and so, for a moment, does a staged copy whose dump brought the live key, if a run stops before it
# gets its own. Removing that folder would silently delete the other database's files, so it is kept
# (operator decision 2026-11-29). Every database is checked, templates included: a database cloned into
# a template keeps the key, and so do the template's own clones. Another database names a folder as
# its key or as the old folder it has not moved yet. ⚑ EVERY database that exists after the drop, by no
# name excluded: the dropped one is gone, so a database listed under its name took that name since (an
# administrator renaming a copy that shares the key, say) and must be checked like any other.
#
# ⚑ DROP FIRST, THEN CHECK. The folder is read before the drop (afterwards there is nothing to read),
# but the other databases are listed only once the drop has returned. CREATE DATABASE … TEMPLATE <db>
# holds a lock on <db> that DROP DATABASE waits for, so every clone of it has committed by then and is
# in the list; after the drop no new clone can be made. Checking first would miss a clone committed
# between the check and the drop, and delete the folder it still uses.
#
# Whenever sharing cannot be ruled out, the files are kept too: a folder that cannot be read, a database
# whose name is not a plain identifier, a fenced database the journal does not know, a probe that timed
# out on somebody's lock. ⚑ The catalog query itself sorts names: a plain one is listed, any other
# becomes `unsupported|` with no name at all. A raw name could hold a newline, and a line-based list
# would split it into a plain name and a fragment, checking one database twice and the real one never.
# A leftover folder costs disk space; a wrong deletion costs files. The database is dropped either way,
# so an unreadable copy can never block reversing a restore. template0 alone is skipped: PostgreSQL
# keeps it closed and unchanged, so it can hold no key. Only the key's folder is ever deleted: an old
# `<oid>` folder the app had not moved yet is left in place.
drop_restored_database() {
  local db="$1" allow found folder="" others line other other_key other_legacy keep=""
  [[ "$db" =~ $PLAIN_DB_NAME_RE ]] || { echo "restore-db: refusing to drop '$db'" >&2; return 1; }
  allow="$(psql_admin -c "SELECT datallowconn FROM pg_database WHERE datname = '$db';")" || return 1
  if found="$(db_files_folder "$db" "$allow")"; then
    folder="${found%% *}"
  else
    keep="its supporting files folder could not be read"
  fi
  psql_admin -c "DROP DATABASE \"$db\" WITH (FORCE);" >/dev/null || return 1
  if [[ -z "$keep" ]] && ! others="$(psql_admin -c "SELECT CASE WHEN datname ~ '$PLAIN_DB_NAME_RE'
    THEN datallowconn || '|' || datname ELSE 'unsupported|' END FROM pg_database;")"; then
    keep="the other databases could not be listed"
  fi
  if [[ -z "$keep" ]]; then
    while IFS= read -r line; do
      [[ -n "$line" && -z "$keep" ]] || continue
      other="${line#*|}"
      if [[ "$line" == 'false|template0' ]]; then
        continue
      elif [[ ! "$line" =~ ^(true|false)\| || ! "$other" =~ $PLAIN_DB_NAME_RE ]]; then
        keep="a database name that is not a plain identifier could not be checked"
      elif ! found="$(db_files_folder "$other" "${line:0:1}")"; then
        keep="the folder of '$other' could not be read"
      else
        other_key="${found%% *}"; other_legacy="${found#* }"
        [[ "$other_key" != "$folder" && "$other_legacy" != "$folder" ]] || keep="'$other' uses the same folder"
      fi
    done <<<"$others"
  fi
  if [[ -n "$keep" ]]; then
    echo "restore-db: WARNING: kept the supporting files of '$db'${folder:+ (supporting-files/$folder)}: $keep" >&2
    return 0
  fi
  supporting_files_volume "$folder" 'rm -rf -- "$dir"'
}

# Which of the journal's databases exist right now, as "name name …" in a fixed order.
db_set() {
  local n out=""
  for n in "$LIVE_DB" "$@"; do db_exists "$n" && out+="$n "; done
  printf '%s' "${out% }"
}

# ⚑ WRITERS: everything running except the database and the PDF converter. In an installation that is
# `app`, whose process also runs the job queue; listing what is actually running (instead of naming
# `app` alone) also catches a second app container, such as the CI stack's private-PDF instance.
running_writers() {
  local s out=""
  while IFS= read -r s; do
    [[ -n "$s" && "$s" != postgres && "$s" != gotenberg ]] && out+="$s "
  done < <(docker compose ps --services --status running 2>/dev/null || true)
  printf '%s' "${out% }"
}

stop_writers() { # services
  local services="$1" n i
  if [[ -n "$services" ]]; then
    echo "restore-db: stopping: $services"
    # shellcheck disable=SC2086
    docker compose stop $services
  fi
  echo "restore-db: blocking new connections to '$LIVE_DB' and ending any that remain"
  psql_admin -c "ALTER DATABASE \"$LIVE_DB\" ALLOW_CONNECTIONS false;" >/dev/null
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    psql_admin -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$LIVE_DB' AND pid <> pg_backend_pid();" >/dev/null
    n="$(psql_admin -c "SELECT count(*) FROM pg_stat_activity WHERE datname = '$LIVE_DB';")"
    [[ "$n" == "0" ]] && { echo "restore-db: no connections remain to '$LIVE_DB'"; return 0; }
    sleep 2
  done
  die "connections to '$LIVE_DB' remain after 30 seconds; nothing was swapped. Run --resume to try again."
}

allow_connections() { psql_admin -c "ALTER DATABASE \"$1\" ALLOW_CONNECTIONS true;" >/dev/null; }

# ⚑ THE SWAP IS TWO RENAMES IN ONE TRANSACTION. ALTER DATABASE … RENAME is transactional in Postgres
# (unlike CREATE/DROP DATABASE): verified on the pinned 16.15 on 2026-10-21 and again by
# scripts/test-restore-db-stack.sh. If the second rename fails, psql stops, the transaction aborts and
# neither rename happened — there is no half-renamed state to recover from.
swap_databases() { # live_new_name incoming_name
  psql_admin <<SQL >/dev/null
BEGIN;
ALTER DATABASE "$LIVE_DB" RENAME TO "$1";
ALTER DATABASE "$2" RENAME TO "$LIVE_DB";
COMMIT;
SQL
}

# ⚑ THE EXPORT CACHE IS KEYED BY VERSION ID (`render:<generator>:version:<id>`), and ids are only
# unique within one database. After a swap, the restored database's sequences hand out ids whose cached
# DOCX/PDF bytes came from the OTHER database, so exports would serve another lesson plan's document.
# The app is stopped here, so emptying the cache races nothing; it refills on demand.
# A missing directory has nothing to invalidate. Any deletion error must leave writers stopped and
# the journal at swapped/undo-swapped, so --resume retries invalidation after the fault is repaired.
# BusyBox find (the Alpine app image) can return 0 when -delete fails, so verify the postcondition.
clear_export_cache() {
  echo "restore-db: emptying the export cache (it is keyed by version id, which the swap reuses)"
  docker compose run --rm --no-deps -T --entrypoint sh app -c \
    'd="${ARTIFACT_CACHE_DIR:-/var/cache/lesson3}"; if [ -d "$d" ]; then
       find "$d" -mindepth 1 -maxdepth 1 -type f -delete &&
       remaining="$(find "$d" -mindepth 1 -maxdepth 1 -type f -print -quit)" && [ -z "$remaining" ]
     fi' \
    >/dev/null || die "could not empty the export cache; the app remains stopped. Repair the cache filesystem, then run scripts/restore-db.sh --resume."
}

# ⚑ A GO-BACK WAITS ON NOTHING FOR EVER (#848, review 2026-12-17). Nobody watches it: the updater or
# go-back.sh runs it with the app stopped, and tells the school to call ARES only once this returns. So
# each step that waits on a container is bounded: migrating the staged copy, starting the PDF converter
# and the services (Compose waits for the migrate service before it starts the app, and a migration that
# never ends would hold it), the checks, and every probe of the app (always, also outside a go-back). A
# step that runs out of time fails like any other: before the swap the staged copy is dropped and the
# live database was not changed; after it, --resume repeats it. RESTORE_START_SECONDS (default 300) is
# for the tests.
go_back_bounded() { # seconds command…
  local seconds="$1"
  shift
  if [[ "$(j_get goBack)" == 1 ]]; then timeout -k 15 "$seconds" "$@"; else "$@"; fi
}
start_seconds() {
  local limit="${RESTORE_START_SECONDS:-300}"
  [[ "$limit" =~ ^[1-9][0-9]*$ ]] || limit=300
  printf '%s' "$limit"
}

start_services() { # services
  local services="$1"
  [[ " $services " == *" app "* ]] || services="app${services:+ $services}"
  echo "restore-db: starting: $services"
  # shellcheck disable=SC2086
  go_back_bounded "$(start_seconds)" docker compose up -d $services </dev/null ||
    die "the services did not start (a go-back gives them $(start_seconds) seconds). Run --resume to start them again."
}

wait_for_app() {
  # RESTORE_APP_POLL_SECONDS is for the stack test, which restarts the app dozens of times; an operator
  # never needs it, and the default keeps the live restore's behaviour unchanged.
  local waited=0 limit="${RESTORE_APP_WAIT_SECONDS:-180}" poll="${RESTORE_APP_POLL_SECONDS:-5}"
  while (( waited < limit )); do
    # Each probe is bounded: an app that takes the connection and never answers must not hold it.
    if timeout -k 5 "$((poll + 10))" docker compose exec -T app node -e \
      "fetch('http://localhost:3000/',{redirect:'manual',signal:AbortSignal.timeout(10000)}).then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))" \
      </dev/null >/dev/null 2>&1; then
      echo "restore-db: the app answers"
      return 0
    fi
    sleep "$poll"; waited=$((waited + poll))
  done
  return 1
}

# The in-server check (app/scripts/restore-check.ts) in the migrate image, against DATABASE_URI.
# ⚑ The URI travels in the ENVIRONMENT (`-e DATABASE_URI` with no value takes it from this process),
# never on a command line, where `ps` would show the database password to every user on the host.
run_check() { # database version-id-or-empty
  local db="$1" version="$2" out
  out="$(DATABASE_URI="$(db_uri "$db")" RESTORE_CHECK_VERSION="$version" RESTORE_CHECK_PLAN="$(j_get checkPlan)" \
    go_back_bounded "$(( $(start_seconds) * 2 ))" docker compose run --rm --no-deps -T -e DATABASE_URI -e RESTORE_CHECK_VERSION -e RESTORE_CHECK_PLAN -e NODE_ENV=production \
    migrate npx payload run scripts/restore-check.ts 2>&1)" || { printf '%s\n' "$out" | sed 's/^/  /'; return 1; }
  printf '%s\n' "$out" | grep '^restore-check:' | sed 's/^/  /' || true
  CHECK_RESULT="$(printf '%s\n' "$out" | grep -E '^RESTORE_CHECK_(OK|NONE)' | tail -n1)"
  [[ -n "$CHECK_RESULT" ]]
}

db_uri() {
  local base; base="$(env_get DATABASE_URI)"
  [[ "$base" =~ ^(postgres(ql)?://[^/]+)/$LIVE_DB(\?.*)?$ ]] \
    || die "DATABASE_URI in .env does not end in '/$LIVE_DB'; cannot point the check at '$1' safely"
  printf '%s/%s%s' "${BASH_REMATCH[1]}" "$1" "${BASH_REMATCH[3]}"
}

print_status() {
  if ! journal_open; then echo "restore-db: no restore in progress (journal: $JOURNAL)"; return 0; fi
  local k
  echo "restore-db: restore journal ($JOURNAL)"
  for k in $J_KEYS; do printf '  %-13s %s\n' "$k" "$(j_get "$k")"; done
  case "$(j_get state)" in
    staging|migrating|checking|checked)
      echo "next: --resume reverses it (the live database was not changed); then restore again." ;;
    approved|writers-stopped|swapped|starting)
      echo "next: --resume completes the restore you confirmed." ;;
    provisional)
      echo "next: sign in, open a known lesson and export it; then --confirm. Or --undo." ;;
    accepted)
      if [[ "$(j_get goBack)" == 1 ]]; then
        echo "next: this went back to the previous version. $(j_get previous) holds the newer version's database;"
        echo "      it cannot run on this version. --discard-previous drops it when it is no longer needed."
      else
        echo "next: --discard-previous drops $(j_get previous). Until then, --undo is still possible."
      fi ;;
    live-check-failed)
      if [[ "$(j_get goBack)" == 1 ]]; then
        echo "next: this went back to the previous version, and its check failed. Call ARES. --resume repeats the"
        echo "      start and the check; --undo cannot put the newer version's database back on this version."
      else
        echo "next: --undo puts the previous database back. --resume repeats the start and the check."
      fi ;;
    undo-approved|undo-services-stopped|undo-backed-up|undo-swapped)
      echo "next: --resume completes the undo you confirmed." ;;
    undone)
      echo "next: --discard-previous drops $(j_get undone), the restored database you undid." ;;
  esac
}

# ─── Forward restore, from the confirmation on (shared by a fresh run and --resume) ──────────────────

do_swap_and_start() {
  local incoming previous services set deadline
  incoming="$(j_get incoming)"; previous="$(j_get previous)"; services="$(j_get services)"

  if [[ "$(j_get state)" == approved ]]; then
    stop_writers "$services"
    set_state writers-stopped
  fi

  if [[ "$(j_get state)" == writers-stopped ]]; then
    set="$(db_set "$incoming" "$previous")"
    if [[ "$set" == "$LIVE_DB $incoming" ]]; then
      stop_writers ""   # a resumed run re-checks that nothing reconnected while it was away
      echo "restore-db: swapping '$incoming' in as '$LIVE_DB' (the current one becomes '$previous')"
      swap_databases "$previous" "$incoming"
    elif [[ "$set" == "$LIVE_DB $previous" ]]; then
      echo "restore-db: the catalog shows the swap already committed"
    else
      die "unexpected databases present ($set); expected '$LIVE_DB $incoming' or '$LIVE_DB $previous'. Not guessing — see docs/OPS.md."
    fi
    set_state swapped
  fi

  if [[ "$(j_get state)" == swapped || "$(j_get state)" == live-check-failed ]]; then
    allow_connections "$LIVE_DB"
    clear_export_cache
    set_state starting
  fi

  start_services "$services"
  if wait_for_app && run_check "$LIVE_DB" "$(j_get checkVersion)"; then
    # A go-back is unattended and its copy came from this very version: once the check passes there is
    # nothing for a person to confirm, so it is accepted at once. --undo is refused for it (below).
    if [[ "$(j_get goBack)" == 1 ]]; then
      set_state accepted
      echo "restore-db: went back. The newer version's database is kept as '$previous'."
      return
    fi
    if [[ -n "$(j_get browserId)" ]]; then
      deadline="$(undo_deadline)" || die 'could not set the undo deadline; run --resume'
      set_state provisional "undoUntil=$deadline"
      echo "restore-db: the restored database is live. Undo is available until $(j_get undoUntil)."
      notes_omission_notice "$(j_get backup)"
      return
    fi
    set_state provisional
    echo "restore-db: the restored database is live and PROVISIONAL. The previous database is kept as '$previous'."
    notes_omission_notice "$(j_get backup)"
    echo "restore-db: now sign in, open a known lesson, export it as DOCX and PDF, then run: scripts/restore-db.sh --confirm"
    echo "restore-db: if anything is wrong instead: scripts/restore-db.sh --undo"
  else
    set_state live-check-failed
    echo "restore-db: STARTUP CHECK FAILED against the live database. Nothing further was done." >&2
    # ⚑ Not for a go-back (review 2026-12-17): the database it replaced is the newer version's, which
    # this version cannot run, so --undo refuses it. Only ARES can judge what went wrong.
    if [[ "$(j_get goBack)" == 1 ]]; then
      echo "restore-db: this went back to the previous version. The newer version's database is kept as '$previous'," >&2
      echo "restore-db: but it cannot be put back on this version. Call ARES." >&2
    else
      echo "restore-db: the previous database is intact as '$previous'. To put it back: scripts/restore-db.sh --undo" >&2
      notes_omission_notice "$(j_get backup)" >&2
    fi
    echo "restore-db: to repeat the start and the check instead: scripts/restore-db.sh --resume" >&2
    exit 1
  fi
}

reverse_unconfirmed() {
  local incoming services
  incoming="$(j_get incoming)"; services="$(j_get services)"
  echo "restore-db: reversing the unconfirmed restore; the live database was not changed"
  if db_exists "$incoming"; then
    drop_restored_database "$incoming"
    echo "restore-db: dropped '$incoming'"
  fi
  close_journal reversed
  echo "restore-db: reversed. Restore again when ready."
}

# A staged copy that fails a check is reversed on the spot: nothing live was touched, so there is
# nothing to decide, and leaving the journal open would only block the next attempt.
fail_staged() {
  echo "restore-db: REFUSED — $*" >&2
  reverse_unconfirmed >&2
  exit 1
}

# ─── Undo ────────────────────────────────────────────────────────────────────────────────────────────

undo_destination_is_foreign() {
  local root="${1%/}" live_installation="$2" marker saved
  [[ -n "$root" ]] || return 1
  marker="$root/.lesson3-installation"
  if [[ "$(external_kind "$root")" == remote ]]; then
    saved="$(timeout -k 1s 10s rclone cat "$marker" --count 38 --drive-skip-shortcuts 2>/dev/null)" || return 1
  else
    [[ "$root" == /* && ! -L "$root" && -f "$marker" && ! -L "$marker" ]] || return 1
    saved="$(head -c 38 -- "$marker")" || return 1
  fi
  [[ "$saved" =~ $STORAGE_KEY_RE && "$saved" != "$live_installation" ]]
}

backup_before_undo() (
  local disk id installation separate='' folder key
  local -a backup=("$REPO_DIR/scripts/backup-db.sh" --label "premigrate-prerestore-undo-$(j_get id)")
  if [[ -n "$(j_get browserId)" ]]; then
    disk="$(destination_setting BACKUP_DISK_DIR /var/lib/lesson3-backups)"
    if [[ -z "$(env_get BACKUP_AGE_RECIPIENT_SCHOOL)" ]]; then
      # Like Back up now before setup, keep ARES-only copies out of the regular backup place.
      separate=before-setup
    else
      installation="$(offsite_sql "$LIVE_DB" "$DB_USER" 'SELECT installation_id FROM public.system_settings LIMIT 1;')" ||
        return 1
      [[ "$installation" =~ $STORAGE_KEY_RE ]] || return 1
      if undo_destination_is_foreign "$disk" "$installation" ||
         undo_destination_is_foreign "$BACKUP_RCLONE_REMOTE" "$installation"; then
        # The restored database has a different installation ID. Leave the existing backups alone.
        separate=restore-undo
      fi
    fi
  fi
  if [[ -n "$separate" ]]; then
    id="$(j_get id)"
    [[ "$id" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || return 1
    if [[ "$separate" == before-setup ]]; then
      folder="$disk/before-setup/undo-$id"
    else
      folder="$disk/restore-undo/$id"
    fi
    if ! { [[ "$disk" == /* && -d "$disk" && ! -L "$disk" && ! -L "$disk/$separate" &&
              ! -L "$folder" ]] &&
           (umask 077; mkdir -p -- "$folder") && [[ -w "$folder" && -x "$folder" ]]; }; then
      [[ "$separate" == before-setup && -n "$BACKUP_RCLONE_REMOTE" ]] || return 1
      # A missing USB is neutral to routine backups. Undo needs proof a copy was written.
      BACKUP_DISK_DIR='' "${backup[@]}" |
        awk '{print} $0 == "backup-db: OK" {copied=1} END {exit !copied}'
      return
    fi
    if [[ "$separate" == restore-undo ]]; then
      key="$disk/school-recovery-key.age"
      if [[ -f "$key" && ! -L "$key" ]]; then
        # Keep the configured locked key beside this copy for recovery and the key status check.
        # A hard link on the server disk publishes the whole file without replacing it on retry.
        [[ ! -L "$folder/school-recovery-key.age" ]] || return 1
        if [[ ! -e "$folder/school-recovery-key.age" ]]; then
          ln -T -- "$key" "$folder/school-recovery-key.age" || return 1
        fi
        [[ "$key" -ef "$folder/school-recovery-key.age" ]] && sync -f "$folder" || return 1
      fi
    fi
    export BACKUP_DISK_DIR="$folder" BACKUP_RCLONE_REMOTE=''
  fi
  "${backup[@]}"
)

do_undo_steps() {
  local previous undone services set state deadline
  previous="$(j_get previous)"; undone="$(j_get undone)"; services="$(j_get services)"

  state="$(j_get state)"
  if [[ "$state" == undo-approved ]]; then
    # ⚑ STOP THE APP BEFORE THE UNDO BACKUP, not after: a backup taken while the app still runs misses
    # whatever is saved between the dump and the stop, which is the very work this backup exists for.
    # shellcheck disable=SC2086
    [[ -z "$services" ]] || docker compose stop $services
    set_state undo-services-stopped; state=undo-services-stopped
  fi

  if [[ "$state" == undo-services-stopped ]]; then
    echo "restore-db: taking a backup of the current database before undoing (work saved since the restore)"
    if ! backup_before_undo; then
      start_services "$services"
      set_state "$(j_get undoFrom)"
      die "the pre-undo backup failed, so nothing was undone and the app was started again. Fix the backup destination, then run --undo again."
    fi
    set_state undo-backed-up; state=undo-backed-up
  fi

  if [[ "$state" == undo-backed-up ]]; then
    set="$(db_set "$previous" "$undone")"
    if [[ "$set" == "$LIVE_DB $previous" ]]; then
      stop_writers ""
      echo "restore-db: swapping '$previous' back in as '$LIVE_DB' (the restored one becomes '$undone')"
      swap_databases "$undone" "$previous"
    elif [[ "$set" == "$LIVE_DB $undone" ]]; then
      echo "restore-db: the catalog shows the undo swap already committed"
    else
      die "unexpected databases present ($set); expected '$LIVE_DB $previous' or '$LIVE_DB $undone'. Not guessing — see docs/OPS.md."
    fi
    set_state undo-swapped; state=undo-swapped
  fi

  if [[ "$state" == undo-swapped ]]; then
    allow_connections "$LIVE_DB"
    clear_export_cache
    start_services "$services"
    if wait_for_app; then
      echo "restore-db: the app answers on the previous database"
    else
      echo "restore-db: WARNING: the app did not answer within the wait; check 'docker compose logs app'" >&2
      [[ -z "$(j_get browserId)" ]] || exit 1
    fi
    if [[ -n "$(j_get browserId)" ]]; then
      deadline="$(undo_deadline)" || die 'could not set the retention deadline; run --resume'
      set_state undone "undoUntil=$deadline"
    else
      set_state undone
    fi
    echo "restore-db: UNDONE. The previous database is live again. The restored one is kept as '$undone';"
    echo "restore-db: work saved while it was live is in the premigrate-prerestore-undo backup just taken."
    echo "restore-db: when satisfied: scripts/restore-db.sh --discard-previous"
  fi
}

discard_previous() {
  local state browser_id expires target prefix id answer intended_oid present
  state="$(j_get state)"
  browser_id="$(j_get browserId)"
  if [[ -n "$OLDER_THAN" ]]; then
    # Only a checked browser replacement or a completed undo is eligible. A terminal restore
    # and a failed startup check always keep their safety copy until a person acts.
    [[ "$browser_id" =~ ^[0-9a-f]{32}$ ]] || return 0
    case "$state" in
      closed) close_journal closed; return 0 ;;
      provisional|accepted|undone) ;;
      *) return 0 ;;
    esac
    expires="$(deadline_epoch)" || die 'cannot read the undo deadline'
    (( $(date -u +%s) >= expires )) || return 0
  fi
  case "$state" in
    provisional)
      [[ -n "$OLDER_THAN" ]] ||
        die "run --confirm first, after you have signed in, opened a lesson and exported it"
      target="$(j_get previous)"; prefix=lesson3_before_restore_ ;;
    accepted) target="$(j_get previous)"; prefix=lesson3_before_restore_ ;;
    undone) target="$(j_get undone)"; prefix=lesson3_undone_ ;;
    *) die "nothing to discard (state: '$state'); see --status" ;;
  esac
  id="$(j_get id)"
  [[ "$id" =~ ^[A-Za-z0-9_]+$ && "$target" == "$prefix$id" && ${#target} -le 63 ]] ||
    die 'invalid database name in the restore journal'
  if [[ -z "$OLDER_THAN" ]]; then
    echo "restore-db: this permanently drops '$target'. It cannot be undone."
    printf 'Type the database name (%s) to continue: ' "$target"
    answer=""; read -r answer <&3 || true
    [[ "$answer" == "$target" ]] || die "not confirmed; nothing was dropped"
  fi
  # An unreachable server must not be mistaken for a database that was already dropped. For
  # unattended deletion, check the catalog identity and fence, not just a reused database name.
  if [[ -n "$OLDER_THAN" ]]; then
    if [[ "$state" == undone ]]; then intended_oid="$(j_get incomingOid)"
    else intended_oid="$(j_get previousOid)"; fi
    [[ "$intended_oid" =~ ^[1-9][0-9]{0,9}$ ]] || die 'missing database identity in the restore journal'
    present="$(psql_admin -c "SELECT oid::text || '|' || datallowconn::text FROM pg_database WHERE datname = '$target';")" ||
      die "could not check whether '$target' exists"
    [[ -z "$present" || "$present" == "$intended_oid|false" ]] ||
      die "database '$target' no longer matches the fenced copy in the restore journal"
  else
    present="$(psql_admin -c "SELECT 1 FROM pg_database WHERE datname = '$target';")" ||
      die "could not check whether '$target' exists"
  fi
  if [[ -n "$present" ]]; then
    drop_restored_database "$target" || die "could not drop $target"
  fi
  close_journal closed
  echo "restore-db: dropped '$target'. The restore journal is closed (kept under out/ops/restore-history/)."
}

discard_expired() {
  local receipt current prior=""
  current="$(j_get id)"
  case "$(j_get state)" in
    staging|migrating|checking|checked|reversed) prior="$(j_get supersedes)" ;;
  esac
  for receipt in "$RETAINED/"*.json; do
    [[ -f "$receipt" ]] || continue
    # A power cut may leave the same journal in both places. Only the active copy owns that step.
    [[ "$receipt" != "$RETAINED/$current.json" && "$receipt" != "$RETAINED/$prior.json" ]] || continue
    (
      JOURNAL="$receipt"
      [[ "$receipt" == "$RETAINED/$(j_get id).json" ]] || die "retained restore journal has the wrong name: $receipt"
      discard_previous
    )
  done
  if journal_open; then discard_previous; fi
}

# ─── Journal commands ────────────────────────────────────────────────────────────────────────────────

case "$MODE" in
  status) print_status; exit 0 ;;
  resume)
    take_lock
    journal_open || die "no restore in progress — nothing to resume"
    check_browser_journal
    case "$(j_get state)" in
      staging|migrating|checking|checked) reverse_unconfirmed ;;
      approved|writers-stopped|swapped|starting|live-check-failed) do_swap_and_start ;;
      undo-approved|undo-services-stopped|undo-backed-up|undo-swapped) do_undo_steps ;;
      reversed|closed) close_journal "$(j_get state)" ;;
      *) print_status ;;
    esac
    exit 0 ;;
  confirm)
    take_lock
    [[ "$(j_get state)" == provisional ]] \
      || die "--confirm needs a provisional restore (state: '$(j_get state)'); see --status"
    set_state accepted
    echo "restore-db: accepted. The previous database is still kept as '$(j_get previous)', and --undo"
    echo "restore-db: still works until you run --discard-previous."
    exit 0 ;;
  undo)
    take_lock
    check_browser_journal
    state="$(j_get state)"
    # ⚑ The database a go-back replaced belongs to the NEWER version: its migrations are ahead of the
    # software now installed, so putting it back would hand it to software that cannot run it.
    [[ "$(j_get goBack)" != 1 ]] ||
      die "this restore went back to the previous version; its database cannot run on this version. Update again instead."
    case "$state" in
      provisional|live-check-failed|accepted) ;;
      undo-*) die "an undo is already under way (state '$state'); run --resume" ;;
      *) die "--undo is possible after a swap and before --discard-previous (state: '${state:-none}')" ;;
    esac
    if [[ -n "$BROWSER_ID" && "$state" != live-check-failed ]]; then
      expires="$(deadline_epoch)" || die 'cannot read the undo deadline'
      (( $(date -u +%s) < expires )) || die 'the 30 days for undo have ended'
    fi
    previous="$(j_get previous)"
    echo "restore-db: UNDO puts '$previous' back as the live database."
    echo "restore-db: ⚠ WORK SAVED AFTER THE RESTORED DATABASE WENT LIVE WILL BE LOST BY UNDOING."
    echo "restore-db: Before undoing, this stops the app and takes a backup of the current database"
    echo "restore-db: (label premigrate-prerestore-undo-$(j_get id)), so that work is not lost silently."
    printf 'Type undo to continue: '
    answer=""; read -r answer <&3 || true
    [[ "$answer" == "undo" ]] || die "not confirmed; nothing was changed"
    services="$(j_get services)"; current="$(running_writers)"
    for s in $current; do [[ " $services " == *" $s "* ]] || services="${services:+$services }$s"; done
    set_state undo-approved "undoFrom=$state" "services=$services" \
      "undone=lesson3_undone_$(j_get id)"
    do_undo_steps
    exit 0 ;;
  discard-previous)
    if [[ -n "$OLDER_THAN" && ! -d "$RETAINED" ]] && ! journal_open; then exit 0; fi
    take_lock
    if [[ -n "$OLDER_THAN" ]]; then discard_expired; else discard_previous; fi
    exit 0 ;;
esac

# ─── Restore (drill, or the first half of a live replacement) ─────────────────────────────────────

# A go-back copy is not encrypted (it never leaves this server), so going back needs neither age nor
# the recovery key.
[[ "$GO_BACK" == 1 ]] || need age
[[ -z "$LOCAL_POOL" || -n "$LOCAL_FILE" ]] || die "--pool-dir requires --local-file"
# Only a remote-backed run needs rclone and a destination; --local-file needs neither.
if [[ "$OFFSITE" == 1 ]]; then
  offsite_activate && offsite_check_marker ||
    die 'cannot open this school’s off-site copies. Check the internet connection and the school’s backup setup'
  BACKUP_RCLONE_REMOTE="$OFFSITE_REMOTE"
fi
if [[ -z "$LOCAL_FILE" ]]; then
  need rclone
  [[ -n "${BACKUP_RCLONE_REMOTE:-}" ]] || die "BACKUP_RCLONE_REMOTE is not set (or use --local-file)"
fi

if [[ "$MODE" == "list" ]]; then
  echo "restore-db: backups under ${BACKUP_RCLONE_REMOTE}/${STREAM:-}"
  rclone lsl "${BACKUP_RCLONE_REMOTE%/}/${STREAM:+$STREAM/}" --include "*.dump.age" | sort
  exit 0
fi

[[ -n "$FROM" || -n "$LOCAL_FILE" ]] \
  || die "specify --from <stream/name.dump.age> (see --list), or --local-file <path>"
if [[ "$GO_BACK" == 0 ]]; then
  [[ -n "${AGE_IDENTITY:-}" ]] || die "AGE_IDENTITY must point to the age private key file (held off-box)"
  [[ -f "$AGE_IDENTITY" ]] || die "AGE_IDENTITY file not found: $AGE_IDENTITY"
fi
# Validate the target name as a plain Postgres identifier BEFORE it is interpolated into DROP/CREATE
# DATABASE (the name is quoted there, but rejecting anything but [A-Za-z_][A-Za-z0-9_]* closes the
# identifier-injection door entirely — operator-only, but this runs with DB-owner privileges).
[[ "$INTO" =~ ^[A-Za-z_][A-Za-z0-9_]{0,62}$ ]] || die "invalid target DB name: $INTO"
if [[ "$DISCARD_CHECK" == 1 ]]; then
  [[ "$INTO" == lesson3_restore_check && "$FORCE_PROD" == 0 ]] || die 'invalid browser check target'
  trap 'exit 143' TERM
fi
if [[ "$INTO" == "lesson3" && "$FORCE_PROD" -ne 1 ]]; then
  die "refusing to restore into live 'lesson3' without --force-prod (use a disposable target for drills)"
fi
# A drill drops and recreates its target, so it must never be pointed at a database a live
# replacement is holding.
[[ "$INTO" != lesson3_incoming_* && "$INTO" != lesson3_before_restore_* && "$INTO" != lesson3_undone_* ]] \
  || die "'$INTO' is a name the live-restore journal uses; choose another drill target"
# A drill takes the lock too: dropping its old copy checks every database for a shared folder, using
# the folders the journal recorded, which must not change under it during a live run.
take_lock
if [[ "$DISCARD_CHECK" == 1 ]]; then
  existing="$(psql_admin -c "SELECT datname FROM pg_database WHERE datname = 'lesson3_restore_check';")" \
    || die 'cannot check whether the test database exists'
  [[ -z "$existing" ]] || die 'the test database already exists; have a technician inspect it'
fi
LIVE=0; SUPERSEDES=""
if [[ "$INTO" == "$LIVE_DB" ]]; then
  LIVE=1
  [[ -z "$CHECK_PLAN" || "$CHECK_PLAN" =~ ^[1-9][0-9]*$ ]] || die "--check-plan must be a lesson plan id"
  if journal_open; then
    state="$(j_get state)"
    case "$state" in
      provisional|accepted|undone)
        if [[ -n "$BROWSER_ID" && "$(j_get browserId)" =~ ^[0-9a-f]{32}$ ]]; then
          SUPERSEDES="$(j_get id)"
          [[ "$SUPERSEDES" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || die 'invalid earlier restore journal id'
          deadline_epoch >/dev/null || die 'the earlier restore has no valid retention deadline'
        elif [[ "$GO_BACK" == 1 || ( "$state" == accepted && "$(j_get goBack)" == 1 ) ]]; then
          # Going back must not be blocked by an earlier restore that already finished (an earlier
          # go-back, say), and a finished go-back must not block a later restore of any kind: nobody
          # confirms a go-back, so nothing else would ever close it. Its journal is kept in
          # restore-retained/ and its fenced database (the newer version's) with it.
          SUPERSEDES="$(j_get id)"
          [[ "$SUPERSEDES" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || die 'invalid earlier restore journal id'
        fi ;;
    esac
    [[ -n "$SUPERSEDES" ]] ||
      die "a restore is already in progress (state '$state'). Run --status to see it."
  fi
fi

# Under the restore lock, which removed what an interrupted run left here (take_lock, scratch_dir).
TMP="$(scratch_dir)"
(umask 077 && mkdir -- "$TMP") || die "cannot make the temporary folder $TMP. Nothing was changed."
ENC="$TMP/backup.dump.age"; PLAIN="$TMP/backup.dump"; ARCHIVE=""; MANIFEST=""

SOURCE_LABEL="${LOCAL_FILE:-$FROM}"

# The backup's name carries the moment its data was taken; the live path needs it for the typed
# confirmation and to say plainly which work the restore leaves out.
if [[ "$LIVE" -eq 1 ]]; then
  BASE="$(basename "$SOURCE_LABEL")"
  [[ "$SOURCE_LABEL" =~ ^[A-Za-z0-9._/@+-]+$ ]] || die "the backup's name may contain only letters, digits and . _ / @ + -"
  [[ "$BASE" =~ -([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z ]] \
    || die "cannot read the backup's date from its name '$BASE'. Keep backup-db.sh's original file name (…-YYYYMMDDTHHMMSSZ….dump.age)."
  BACKUP_DATE="${BASH_REMATCH[1]}-${BASH_REMATCH[2]}-${BASH_REMATCH[3]}"
  BACKUP_TIME="${BASH_REMATCH[4]}:${BASH_REMATCH[5]} UTC"
  [[ -z "$BROWSER_ID" || "$TYPED_DATE" == "$BACKUP_DATE" ]] ||
    die "the date did not match; nothing was changed"
fi

notes_omission_notice "$SOURCE_LABEL"

if [[ -n "$LOCAL_FILE" ]]; then
  [[ -f "$LOCAL_FILE" ]] || die "--local-file does not exist: $LOCAL_FILE"
  echo "restore-db: using local file ${LOCAL_FILE}"
  # ⚑ POINT AT IT, DO NOT COPY IT. This used to `cp` the whole encrypted dump into $TMP for no reason:
  # nothing writes to $ENC, `age -d` only reads it, and the EXIT trap removes $TMP — never the caller's
  # file — so the copy bought a second multi-megabyte write and a way to run $TMP out of space.
  # ⚑ The DECRYPTED dump still lands in $TMP and is still removed by the trap; that is the part that
  # must not be left lying around.
  ENC="$LOCAL_FILE"
else
  echo "restore-db: fetching ${FROM}"
  rclone copyto "${BACKUP_RCLONE_REMOTE%/}/${FROM}" "$ENC" --no-traverse --drive-skip-shortcuts
fi

ENC_BYTES="$(wc -c <"$ENC" | tr -d '[:space:]')"
if [[ "$LIVE" -eq 1 || "$DISCARD_CHECK" == 1 ]]; then
  # The decrypted dump is the ciphertext's size less a few bytes of age framing.
  NEED_KB=$(( ENC_BYTES / 1024 + 65536 ))
  HAVE_KB="$(free_kb "$TMP")"
  [[ "$HAVE_KB" -ge "$NEED_KB" ]] \
    || die "not enough space for the decrypted backup in $TMP: need ${NEED_KB} KB, have ${HAVE_KB} KB. Set TMPDIR to a larger disk. Nothing was changed."
fi

# A school's password-locked key is itself an age file. Unlock it once in memory, so the
# same password opens the dump and every supporting file without one prompt per file.
# As with the backup's temporary key, never put its contents in a file, environment or trace.
unset UNLOCKED_IDENTITY
{ RESTORE_XTRACE="${-//[^x]/}"; set +x; } 2>/dev/null
if [[ "$GO_BACK" == 0 ]] && head -c 40 "$AGE_IDENTITY" | LC_ALL=C grep -aqE '^(age-encryption\.org/v1|-----BEGIN AGE ENCRYPTED FILE-----)'; then
  UNLOCKED_IDENTITY="$(age -d "$AGE_IDENTITY")" && [[ -n "$UNLOCKED_IDENTITY" ]] \
    || die 'the password did not unlock the recovery key. Nothing was changed.'
  export -n UNLOCKED_IDENTITY
fi
[[ -z "$RESTORE_XTRACE" ]] || set -x
age_decrypt() (
  set +x
  if [[ -n "${UNLOCKED_IDENTITY:-}" ]]; then
    age -d -i <(printf '%s\n' "$UNLOCKED_IDENTITY") "$@"
  else
    age -d -i "$AGE_IDENTITY" "$@"
  fi
)

if [[ "$GO_BACK" == 1 ]]; then
  # Read in place, like --local-file; the archive branch below unpacks the dump into $TMP and never
  # deletes the copy itself.
  PLAIN="$ENC"
else
  echo "restore-db: decrypting"
  if ! age_decrypt -o "$PLAIN" "$ENC"; then
    [[ "$LIVE" -eq 1 ]] \
      && die "the private key did not decrypt this backup (wrong key, or a damaged or truncated file). Nothing was changed."
    exit 1
  fi
fi

# Read the original raw dump, the old two-member tar, or the tar with a versioned manifest.
unset TAR_OPTIONS
if head -c 13 "$PLAIN" | cmp -s - <(printf database.dump); then
  need tar
  ARCHIVE="$PLAIN"
  PLAIN="$TMP/database.dump"
  MEMBERS="$(tar -tf "$ARCHIVE")" || die "could not read the backup archive. Nothing was changed."
  case "$MEMBERS" in
    "database.dump"$'\n'"$POOL_MANIFEST") MANIFEST="$TMP/$POOL_MANIFEST" ;;
    "database.dump"$'\n'"supporting-files.tar") ;;
    *) die "unrecognized backup archive format. Nothing was changed." ;;
  esac
  [[ "$GO_BACK" == 0 || -z "$MANIFEST" ]] || die 'the go-back copy is not in the go-back format. Nothing was changed.'
  HAVE_KB="$(free_kb "$TMP")"
  [[ "$HAVE_KB" =~ ^[0-9]+$ && "$HAVE_KB" -gt 65536 ]] \
    || die "not enough space to unpack the database dump in $TMP. Set TMPDIR to a larger disk."
  (ulimit -f "$((HAVE_KB - 65536))" && tar -xOf "$ARCHIVE" database.dump >"$PLAIN") \
    || die "could not extract the database dump from the backup. Nothing was changed."
  # ⚑ TEST-ONLY: a power cut once the dump is unpacked, before any journal (no EXIT trap runs).
  if [[ "${RESTORE_TEST_INTERRUPT_AFTER:-}" == unpacked ]]; then kill -KILL $$; fi
  if [[ -n "$MANIFEST" ]]; then
    tar -xOf "$ARCHIVE" "$POOL_MANIFEST" >"$MANIFEST" || die 'could not read the backup file list. Nothing was changed.'
    rm -f "$ARCHIVE"
  fi
fi

[[ "$GO_BACK" == 0 || -n "$ARCHIVE" ]] || die 'the go-back copy is not in the go-back format. Nothing was changed.'

# Stage and verify all pooled files before creating a target database or journal. A second stored
# name for the same hash gets a separate copy of the already verified bytes.
if [[ -n "$MANIFEST" ]]; then
  need sha256sum
  if [[ -n "$LOCAL_FILE" ]]; then
    POOL="${LOCAL_POOL:-$(dirname -- "$LOCAL_FILE")/../files}"
  else
    [[ "$FROM" =~ ^(daily|weekly|monthly|premigrate)/[^/]+$ ]] || die 'choose a backup in one of the destination’s backup streams'
    POOL="${BACKUP_RCLONE_REMOTE%/}/files"
  fi
  SUPPORT="$TMP/supporting-files"
  mkdir "$SUPPORT"
  declare -A pool_names=() pool_sizes=() pool_entries=()
  : >"$TMP/pool-names"
  : >"$TMP/checked-manifest"
  # Re-serialize the rows to reject malformed delimiters, NULs and missing final newlines.
  while IFS=$'\t' read -r name bytes hash; do
    [[ "$name" =~ $POOL_NAME_RE && "$bytes" =~ $POOL_SIZE_RE && "$hash" =~ $POOL_HASH_RE \
      && ! -v 'pool_entries[$name]' && "${pool_sizes[$hash]:-$bytes}" == "$bytes" ]] \
      || die 'invalid supporting files manifest. Nothing was changed.'
    pool_entries[$name]="$hash"
    pool_sizes[$hash]="$bytes"
    printf '%s\t%s\t%s\n' "$name" "$bytes" "$hash" >>"$TMP/checked-manifest"
    printf '%s\n' "$name" >>"$TMP/pool-names"
  done <"$MANIFEST"
  cmp -s "$TMP/checked-manifest" "$MANIFEST" || die 'invalid supporting files manifest. Nothing was changed.'
  LC_ALL=C sort -o "$TMP/pool-names" "$TMP/pool-names"

  decrypt_pool_entry() {
    if [[ -n "$LOCAL_FILE" ]]; then
      [[ -f "$POOL/$1.age" ]] && age_decrypt "$POOL/$1.age"
    else
      rclone cat "$POOL/$1.age" --drive-skip-shortcuts | age_decrypt
    fi
  }
  INVALID=0
  for name in "${!pool_entries[@]}"; do
    hash="${pool_entries[$name]}"
    bytes="${pool_sizes[$hash]}"
    entry="$SUPPORT/$name"
    if [[ ! -v 'pool_names[$hash]' || -n "${pool_names[$hash]}" ]]; then
      HAVE_KB="$(free_kb "$TMP")"
      [[ "$HAVE_KB" =~ ^[0-9]+$ && "$HAVE_KB" -gt "$((bytes / 1024 + 65536))" ]] \
        || die "not enough space for the decrypted supporting files in $TMP. Set TMPDIR to a larger disk. Nothing was changed."
    fi
    if [[ ! -v 'pool_names[$hash]' ]]; then
      # Bound the output even if the wrong object decrypts successfully. Leave rclone free to
      # update its own files, such as its authentication configuration.
      if decrypt_pool_entry "$hash" | head -c "$((bytes + 1))" >"$entry" \
        && [[ "$(wc -c <"$entry")" == "$bytes" && "$(sha256_file "$entry")" == "$hash" ]]; then
        pool_names[$hash]="$name"
      else
        pool_names[$hash]=''
        rm -f -- "$entry"
      fi
    elif [[ -n "${pool_names[$hash]}" ]]; then
      cp -- "$SUPPORT/${pool_names[$hash]}" "$entry" || die 'could not stage the supporting files. Nothing was changed.'
    fi
    if [[ -z "${pool_names[$hash]}" ]]; then
      printf 'restore-db: missing or wrong supporting file %s (%s)\n' "$name" "$hash" >&2
      INVALID=$((INVALID + 1))
    fi
  done
  [[ "$INVALID" -eq 0 ]] || die "$INVALID supporting file(s) missing or wrong. Nothing was changed."
fi
# The unlocked key is no longer needed once the archives and pool entries have been decrypted.
unset UNLOCKED_IDENTITY

if [[ "$LIVE" -eq 1 || "$DISCARD_CHECK" == 1 ]]; then
  echo "restore-db: preflight —"
  PLAIN_BYTES="$(wc -c <"$PLAIN" | tr -d '[:space:]')"
  docker compose exec -T postgres pg_restore -l <"$PLAIN" >/dev/null \
    || die "pg_restore does not accept the decrypted file as a database dump. Nothing was changed."
  echo "  backup decrypts and is a pg_dump archive (${PLAIN_BYTES} bytes)"

  # ⚑ SPACE FOR BOTH DATABASES. The live one already occupies its space; the volume must also hold the
  # incoming copy. Its size is not known until restored, so estimate it as the larger of the live
  # database and a multiple of the dump (a restore after mass deletion brings back MORE than is live),
  # plus 10 % and 256 MB. The multiple is an estimate, not a measurement of a large corpus: compressed
  # text typically expands several-fold on restore, plus indexes. The fixed headroom covers an empty
  # schema's own size (12 MB measured on 2026-10-21, where a one-plan database dumped to 146 KB).
  LIVE_BYTES="$(psql_admin -c "SELECT pg_database_size('$LIVE_DB');")"
  EST_BYTES=$(( PLAIN_BYTES * ${RESTORE_DUMP_EXPANSION:-8} ))
  (( LIVE_BYTES > EST_BYTES )) && EST_BYTES="$LIVE_BYTES"
  NEED_KB=$(( EST_BYTES / 1024 * 11 / 10 + 262144 ))
  HAVE_KB="$(docker compose exec -T postgres df -Pk /var/lib/postgresql/data | awk 'NR==2 {print $4}')"
  [[ "$HAVE_KB" =~ ^[0-9]+$ ]] || die "could not read free space on the database volume"
  [[ "$HAVE_KB" -ge "$NEED_KB" ]] \
    || die "not enough space on the database volume for a second copy: need ${NEED_KB} KB, have ${HAVE_KB} KB. Nothing was changed."
  echo "  database volume has room for the incoming copy (need ${NEED_KB} KB, have ${HAVE_KB} KB)"
fi

if [[ "$LIVE" -eq 1 ]]; then
  if [[ -f "$REPO_DIR/VERSION" ]]; then
    INSTALLED="$(tr -d '[:space:]' <"$REPO_DIR/VERSION")"
  else
    INSTALLED="$(git -C "$REPO_DIR" describe --tags --always --dirty 2>/dev/null || true)"
  fi
  [[ "$INSTALLED" =~ ^[A-Za-z0-9._+-]+$ ]] || die "cannot tell which Content Manager version is installed (no VERSION file, no git)"
  INSTALLED_MIGRATIONS="$(docker compose run --rm --no-deps -T -e RESTORE_CHECK_MODE=migrations \
    migrate npx payload run scripts/restore-check.ts 2>/dev/null | sed -n 's/^MIGRATION //p')" || true
  [[ -n "$INSTALLED_MIGRATIONS" ]] \
    || die "could not list the installed software's migrations from the migrate image. Nothing was changed."
  echo "  installed software: $INSTALLED ($(printf '%s\n' "$INSTALLED_MIGRATIONS" | wc -l | tr -d ' ') migrations)"

  # The live database's files folder, for when it is the fenced previous database (db_files_folder).
  # ⚑ A GO-BACK DOES NOT DEPEND ON THE NEWER SCHEMA (#848, review 2026-12-17). Going back, the live
  # database is the newer version's: its migrations may have changed how it records its files folder
  # (supporting_files_storage), in a way this older release cannot read. Refusing then would leave the
  # school with neither version, every retry stopping here. So the folder is recorded as unknown, which
  # db_files_folder and drop_restored_database already treat as "keep the files": the newer database is
  # kept (as previous), and its files stay where they are, untouched by this restore and by any later
  # --discard-previous. Every other restore still refuses: there the live database is this version's.
  if ! PREVIOUS_FOLDER="$(supporting_files_folder "$DB_USER" "$LIVE_DB")"; then
    [[ "$GO_BACK" == 1 ]] || die "could not find the live database's supporting files folder. Nothing was changed."
    echo "restore-db: the newer version's files folder cannot be read by this version; its database and files are kept as they are"
    PREVIOUS_FOLDER=' '
  fi
  PREVIOUS_OID=""
  if [[ -n "$BROWSER_ID" || "$GO_BACK" == 1 ]]; then
    PREVIOUS_OID="$(psql_admin -c "SELECT oid FROM pg_database WHERE datname = '$LIVE_DB';")"
    [[ "$PREVIOUS_OID" =~ ^[1-9][0-9]{0,9}$ ]] || die "cannot identify the live database; nothing was changed"
  fi
  ID="$(date -u +%Y%m%dT%H%M%SZ)"
  [[ "$ID" != "$SUPERSEDES" && ! -e "$RETAINED/$ID.json" && ! -e "$OPS_DIR/restore-history/restore-$ID.json" ]] ||
    die 'a restore already used this timestamp; try again'
  if [[ -n "$SUPERSEDES" ]]; then
    mkdir -p "$RETAINED"
    # Keep the current journal readable until its replacement is written atomically. A power
    # cut before that write leaves the active journal authoritative and retention skips the copy.
    if [[ ! "$JOURNAL" -ef "$RETAINED/$SUPERSEDES.json" ]]; then
      ln -f "$JOURNAL" "$RETAINED/$SUPERSEDES.json"
      sync -f "$OPS_DIR"
    fi
  fi
  INTO="lesson3_incoming_$ID"
  set_state staging "previousFolder=${PREVIOUS_FOLDER%% *}" "previousLegacy=${PREVIOUS_FOLDER#* }" "id=$ID" "backup=$SOURCE_LABEL" "backupDate=$BACKUP_DATE" "backupTime=$BACKUP_TIME" "browserId=$BROWSER_ID" \
    "incoming=$INTO" "previous=lesson3_before_restore_$ID" "previousOid=$PREVIOUS_OID" "installed=$INSTALLED" \
    "checkPlan=$CHECK_PLAN" "supersedes=$SUPERSEDES" "goBack=${GO_BACK_MARK}" "startedAt=$(now_utc)"
fi

# A failure from here to the confirmation leaves the live database untouched; on the live path it also
# drops the staged copy and closes the journal, so the next attempt starts clean.
restore_die() { [[ "$LIVE" -ne 1 ]] || fail_staged "$*"; die "$*"; }

echo "restore-db: (re)creating target DB '$INTO'"
if [[ "$DISCARD_CHECK" == 0 ]] && db_exists "$INTO"; then
  drop_restored_database "$INTO" || restore_die "could not remove the previous copy of '$INTO'."
fi
psql_admin -c "CREATE DATABASE \"$INTO\";" >/dev/null || restore_die "could not create '$INTO'."
CHECK_CREATED="$DISCARD_CHECK"

echo "restore-db: restoring into '$INTO'"
# Stream the plain dump into pg_restore running in the container.
docker compose exec -T postgres pg_restore -U "$DB_USER" -d "$INTO" --no-owner --clean --if-exists < "$PLAIN" \
  || restore_die "pg_restore reported errors restoring into '$INTO' (a truncated or incompatible backup?)."

echo "restore-db: restored ${SOURCE_LABEL} into '$INTO'"

psql_q() { docker compose exec -T postgres psql -U "$DB_USER" -d "$INTO" -tA -v ON_ERROR_STOP=1 -c "$1"; }

# ⚑ A RESTORED DATABASE ALWAYS GETS A FRESH STORAGE KEY, NEVER THE ONE ITS DUMP BROUGHT. The dump came
# from a database that may still be on this server (in a live restore, the live one), and a key names a
# folder: sharing it would let either database delete the other's files, and an undo would bring back
# the restored files instead of the previous ones. Why per database: app/src/lib/supportingFileStorage.ts.
# A backup from before storage keys has no table yet; it is created as the migration creates it, and the
# migration then keeps this key. No old folder is recorded (legacy_folder stays empty): this script
# unpacks the backup's files into the new key's folder itself. One statement list, so one transaction: the old key or the new one.
# The table is written out exactly as migration 20261129_120000_supporting_files_storage creates it;
# app/tests/unit/supportingFileStorage.spec.ts checks the two agree.
STORAGE_KEY_DDL='CREATE TABLE IF NOT EXISTS "supporting_files_storage" (
  "id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
  "storage_key" uuid NOT NULL,
  "legacy_folder" text,
  CONSTRAINT "supporting_files_storage_one_row" CHECK (id = 1)
);'
psql_q "$STORAGE_KEY_DDL
DELETE FROM supporting_files_storage;
INSERT INTO supporting_files_storage (id, storage_key) VALUES (1, gen_random_uuid());" >/dev/null \
  || restore_die "could not give '$INTO' its own supporting files storage key."
FOLDER="$(supporting_files_folder "$DB_USER" "$INTO")" \
  || restore_die "could not read the supporting files storage key of '$INTO'."
INCOMING_LEGACY="${FOLDER#* }"
FOLDER="${FOLDER%% *}"
[[ "$FOLDER" =~ $STORAGE_KEY_RE ]] || restore_die "'$INTO' has no supporting files storage key."
[[ "$LIVE" -ne 1 ]] || j_write "incomingFolder=$FOLDER" "incomingLegacy=$INCOMING_LEGACY"

# ⚑ THE VERIFICATION IS THE DRILL. Everything above only proves the bytes moved and pg_restore did not
# refuse them; these queries are the part that speaks to the corpus actually being there.
#
# ⚑ AND IT MUST BE ABLE TO FAIL. This block ended with `|| true`, so a verification query that errored
# — a missing table, a broken restore, a wrong database — still exited 0 and printed "OK" above it. A
# check that cannot fail is not a check, and this one guarded the only claim anybody cares about.
#
# ⚑ NOT JUST THE HEADLINE TABLES EITHER. `lesson_plans` and `lesson_bundle_versions` were the whole
# report, which cannot distinguish "the corpus came back" from "the two tables I happened to name came
# back". Roles, subject scoping, editing-access grants and the nested version content are the rest of
# what a school would lose, so they are counted too. This is still a representative check, not proof of
# every row — say so rather than implying otherwise.
# ⚑ THE TABLE LIST IS DERIVED, NOT HAND-MAINTAINED — and the hand-maintained version was ALREADY WRONG
# when this was written (2026-08-22). It named twelve tables and silently skipped `favorites`,
# `messages` and `edit_recovery`, which are registered collections holding real rows (1, 30 and 5 on the
# Rock). So the drill printed PASSED while never looking at three collections, and the write-up claimed
# "the corpus comes back". A list that must be edited in lockstep with `payload.config.ts` rots toward
# under-verification, and under-verification is the failure that looks like success.
#
# Asking the database instead means a new collection is covered the day it exists, with no script edit.
#
# ⚑ AND IT IS TWO ROUND TRIPS, NOT ONE PER TABLE. The previous shape spawned a `docker compose exec`
# per table; this asks for the table list once, then every count in a single query.
# ⚑ PRESENT IS A SCHEMA CHECK; NON-EMPTY IS A CONTENT CLAIM — and only `users` can make that claim for
# every installation (audit 2026-10-17). Every installation has at least one account: the first sign-up
# becomes its Site Administrator. Curriculum and lesson plans arrive later, so a backup taken before
# them is a real, recoverable backup with those tables empty — and the old rule, which required all
# five non-empty, told the operator "Do NOT treat this backup as recoverable" about it. So: all five
# must exist; `users` must have rows; an empty content table is reported as a NOTE that says what it
# means, rather than failed.
REQUIRED=(lesson_plans lesson_bundle_versions users subjects subject_grades)

echo "restore-db: verification —"
TABLES="$(psql_q "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename;")" \
  || restore_die "RESTORE DRILL FAILED — could not list tables in '$INTO'; the restore is not usable."
[[ -n "$TABLES" ]] || restore_die "RESTORE DRILL FAILED — '$INTO' has no public tables at all."

# One UNION ALL over every table, so the whole corpus is counted in a single query.
COUNT_SQL=""
while IFS= read -r t; do
  [[ -n "$t" ]] || continue
  [[ -n "$COUNT_SQL" ]] && COUNT_SQL+=" UNION ALL "
  COUNT_SQL+="SELECT '$t' AS t, count(*) AS n FROM \"$t\""
done <<< "$TABLES"

COUNTS="$(psql_q "SELECT t||' '||n FROM ($COUNT_SQL) x ORDER BY t;")" \
  || restore_die "RESTORE DRILL FAILED — counting rows in '$INTO' failed; the restore is not usable."

FAILED=0
NONEMPTY=0
while IFS=' ' read -r t n; do
  [[ -n "$t" ]] || continue
  [[ "$n" -gt 0 ]] && NONEMPTY=$((NONEMPTY + 1))
  printf '  %-52s %s\n' "$t" "$n"
done <<< "$COUNTS"

# The gate: the hand-picked tables must be PRESENT (a schema the app can run on), and `users` must have
# rows (every installation does). Everything else is reported, because zero is legitimate elsewhere.
EMPTY_CONTENT=()
for t in "${REQUIRED[@]}"; do
  n="$(printf '%s\n' "$COUNTS" | awk -v k="$t" '$1==k {print $2}')"
  if [[ -z "$n" ]]; then
    echo "  FAIL  $t — table absent from the restored database"; FAILED=1
  elif [[ "$n" -eq 0 && "$t" == users && "$GO_BACK" != 1 ]]; then
    echo "  FAIL  users = 0 — every installation has at least one account"; FAILED=1
  elif [[ "$n" -eq 0 && "$t" == users ]]; then
    # ⚑ A GO-BACK COPY MAY HOLD NO ACCOUNT (review 2026-12-16). It is this server's own database, taken
    # by the updater minutes before with the app stopped, not a backup of unknown origin; a commissioned
    # school server updated before its first administrator was created really has none. Refusing it
    # would leave that school with neither version.
    echo "  NOTE  users = 0 — the go-back copy was taken before the first administrator was created."
  elif [[ "$n" -eq 0 ]]; then
    EMPTY_CONTENT+=("$t")
  fi
done
if [[ "${#EMPTY_CONTENT[@]}" -gt 0 ]]; then
  echo "  NOTE  no rows in: ${EMPTY_CONTENT[*]}."
  echo "        That is expected for a new installation that had no curriculum or lesson plans when"
  echo "        this backup was taken. If it DID have them then, this backup does not contain them."
fi

if [[ "$FAILED" -ne 0 ]]; then
  [[ "$LIVE" -ne 1 ]] || fail_staged "the restored copy failed verification; the live database was not changed."
  die "RESTORE DRILL FAILED — decryption and pg_restore completed, but verification did not. Do NOT treat this backup as recoverable."
fi

FILE_COUNT="$(printf '%s\n' "$COUNTS" | awk '$1=="supporting_files" || $1=="recently_deleted_files" {n+=$2} END {print n+0}')"
FILE_QUERY="SELECT COALESCE(filename, '') FROM supporting_files ORDER BY filename;"
if grep -q '^recently_deleted_files ' <<< "$COUNTS"; then
  FILE_QUERY="SELECT COALESCE(filename, '') FROM supporting_files
    UNION ALL SELECT filename FROM recently_deleted_files ORDER BY 1;"
fi
if [[ "${FILE_COUNT:-0}" -gt 0 || -n "$MANIFEST" ]]; then
  [[ -n "$ARCHIVE" ]] || restore_die "the backup is missing the supporting files listed in the database."
  FILE_LIST="$TMP/supporting-files.list"
  : >"$FILE_LIST"
  if [[ "${FILE_COUNT:-0}" -gt 0 ]]; then
    psql_q "$FILE_QUERY" >"$FILE_LIST" \
      || restore_die "could not read the list of supporting files."
  fi
  if grep -qEv '^[[:alnum:]_][[:alnum:]_.-]*$' "$FILE_LIST"; then
    restore_die "the backup has an invalid supporting filename."
  fi
  if [[ -n "$MANIFEST" ]]; then
    [[ "$(wc -l <"$FILE_LIST")" == "${FILE_COUNT:-0}" ]] && LC_ALL=C sort "$FILE_LIST" | cmp -s - "$TMP/pool-names" \
      || restore_die "the supporting files manifest does not match the database."
    if [[ "${FILE_COUNT:-0}" -gt 0 ]]; then
      tar -cf - -C "$SUPPORT" . |
        supporting_files_volume "$FOLDER" 'umask 077; mkdir -p "$dir"; exec tar -xf - -C "$dir"' \
        || restore_die "could not restore the supporting files."
    fi
  else
    tar -xOf "$ARCHIVE" supporting-files.tar | LC_ALL=C tar -tvf - |
      awk 'NF != 6 || $1 !~ /^-/ { exit 1 } { print $6 }' | LC_ALL=C sort >"$TMP/archive-files.list" \
      || restore_die "could not read the supporting files archive."
    LC_ALL=C sort "$FILE_LIST" | cmp -s - "$TMP/archive-files.list" \
      || restore_die "the archived supporting files do not match the database."
    tar -xOf "$ARCHIVE" supporting-files.tar |
      supporting_files_volume "$FOLDER" 'umask 077; mkdir -p "$dir"; exec tar -xf - -C "$dir"' \
      || restore_die "could not restore the supporting files."
  fi
  echo "  restored ${FILE_COUNT:-0} supporting files"
fi

if [[ "$LIVE" -ne 1 ]]; then
  echo "restore-db: RESTORE DRILL PASSED — ${SOURCE_LABEL} decrypted, restored into '$INTO', and every"
  echo "restore-db: table in the restored database counted (${NONEMPTY} of them non-empty). This is a"
  echo "restore-db: whole-schema row-count check, not a row-by-row comparison against live."
  notes_omission_notice "$SOURCE_LABEL"
  exit 0
fi

# ─── Live replacement, continued: schema, migrate, check, confirm, swap ───────────────────────────

rm -f "$PLAIN"   # restored and counted; the decrypted dump has no further use

# ⚑ SCHEMA: THE BACKUP MUST BE THIS SOFTWARE'S PAST, NEVER ITS FUTURE. Its applied migrations must be
# exactly the first N of the installed list. A name the installed software does not know means the
# backup came from newer software — migrating cannot fix that and running on it would be undefined.
# (`dev` is the marker Payload's development push leaves; it is not a migration.)
echo "restore-db: schema check —"
BACKUP_MIGRATIONS="$(psql_q "SELECT name FROM payload_migrations WHERE name <> 'dev' ORDER BY id;")" \
  || fail_staged "the backup has no payload_migrations table; it is not a Content Manager database this software can run."
UNKNOWN=""; COUNT=0
# Give quiet grep its input directly. If it exits early in a pipeline, pipefail can report a false miss.
while IFS= read -r m; do
  [[ -n "$m" ]] || continue
  COUNT=$((COUNT + 1))
  grep -Fxq "$m" <<< "$INSTALLED_MIGRATIONS" || UNKNOWN+=" $m"
done <<< "$BACKUP_MIGRATIONS"
[[ -z "$UNKNOWN" ]] \
  || fail_staged "the backup is from NEWER software than is installed ($INSTALLED): it has migrations this software does not know:$UNKNOWN. Install the matching or a later release first. Nothing live was changed."
GAP=""
while IFS= read -r m; do
  [[ -n "$m" ]] || continue
  grep -Fxq "$m" <<< "$BACKUP_MIGRATIONS" || GAP+=" $m"
done < <(head -n "$COUNT" <<< "$INSTALLED_MIGRATIONS")
[[ -z "$GAP" ]] \
  || fail_staged "the backup's migrations are not a prefix of the installed ones (missing:$GAP). Not guessing; nothing live was changed."
PENDING=$(( $(printf '%s\n' "$INSTALLED_MIGRATIONS" | wc -l) - COUNT ))
echo "  backup has ${COUNT} of the installed migrations; ${PENDING} to apply"

set_state migrating
echo "restore-db: applying the installed migrations to '$INTO' only"
DATABASE_URI="$(db_uri "$INTO")" go_back_bounded "$(( $(start_seconds) * 2 ))" \
  docker compose run --rm --no-deps -T -e DATABASE_URI migrate npx payload migrate </dev/null \
  || fail_staged "migrating '$INTO' failed; the live database was not changed."

set_state checking
echo "restore-db: in-server check against '$INTO' (Local API read, DOCX, PDF) —"
go_back_bounded "$(start_seconds)" docker compose up -d gotenberg </dev/null >/dev/null \
  || fail_staged "the PDF converter did not start; the live database was not changed."
CHECK_RESULT=""
run_check "$INTO" "" \
  || fail_staged "the in-server check failed against '$INTO'; the live database was not changed."
CHECK_VERSION=""
[[ "$CHECK_RESULT" =~ version=([0-9]+) ]] && CHECK_VERSION="${BASH_REMATCH[1]}"
SERVICES="$(running_writers)"
INCOMING_OID=""
if [[ -n "$BROWSER_ID" || "$GO_BACK" == 1 ]]; then
  INCOMING_OID="$(psql_admin -c "SELECT oid FROM pg_database WHERE datname = '$INTO';")" ||
    fail_staged "cannot identify the backup copy; the live database was not changed."
  [[ "$INCOMING_OID" =~ ^[1-9][0-9]{0,9}$ ]] ||
    fail_staged "cannot identify the backup copy; the live database was not changed."
fi
set_state checked "checkVersion=$CHECK_VERSION" "services=$SERVICES" "incomingOid=$INCOMING_OID"

if [[ -n "$BROWSER_ID" ]]; then
  [[ "$(env_get BACKUP_BROWSER_CONTROL)" == 1 ]] ||
    fail_staged "browser restore was disabled while checking; the live database was not changed."
  set_state approved
  do_swap_and_start
  exit 0
fi
# The person who asked to go back confirmed it before the updater or go-back.sh called this.
if [[ "$GO_BACK" == 1 ]]; then
  set_state approved
  do_swap_and_start
  exit 0
fi

PREVIOUS="$(j_get previous)"
cat <<EOF

restore-db: READY TO REPLACE THE LIVE DATABASE
  backup     ${SOURCE_LABEL}
             its data is from ${BACKUP_DATE} ${BACKUP_TIME}
  checked    $( [[ -n "$CHECK_VERSION" ]] && echo "lesson-plan version $CHECK_VERSION read and rendered as DOCX and PDF" || echo "no lesson plans in this backup; nothing to render" )
  this will  1. stop: app${SERVICES:+ (running now: $SERVICES)}
             2. block connections to '$LIVE_DB' and end any that remain
             3. in one transaction, rename '$LIVE_DB' to '$PREVIOUS' and the checked copy to '$LIVE_DB'
             4. empty the export cache, start the app, and repeat the check
  Work saved after ${BACKUP_DATE} ${BACKUP_TIME} is not in this backup. The current database is kept as
  '$PREVIOUS'; --undo puts it back until you run --discard-previous.

EOF
notes_omission_notice "$SOURCE_LABEL"
printf "Type the backup's date (%s) to continue: " "$BACKUP_DATE"
answer=""; read -r answer <&3 || true
if [[ "$answer" != "$BACKUP_DATE" ]]; then
  echo
  echo "restore-db: not confirmed."
  reverse_unconfirmed
  exit 1
fi

set_state approved
do_swap_and_start
