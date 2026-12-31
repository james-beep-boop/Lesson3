#!/usr/bin/env bash
#
# Branch cover for restore-db.sh — the drill's VERIFICATION gate, and the live replacement's refusals,
# lock and journal decisions (design A1). The real script runs with docker/age/df stubbed in a
# throwaway repo, so no daemon, database or backup is touched; the stubbed `docker` answers the
# script's queries from fixtures and logs every call, so a case can assert what was (not) issued.
#
# The real-stack counterpart — renames, terminations, migrations, renders — is
# scripts/test-restore-db-stack.sh. This file is the fast one CI runs on every push.
#
# ⚑ WHY THE DRILL CASES EXIST (audit 2026-10-17). The gate required lesson plans, versions, subjects
# and grades to be non-empty, so a valid backup of a NEW installation — administrator accounts, no
# curriculum yet — restored cleanly and was then reported "Do NOT treat this backup as recoverable".
# The cases below pin the corrected rule: tables present, accounts non-empty, empty content a NOTE.
set -uo pipefail

RESTORE="${RESTORE_SH:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/restore-db.sh}"
pass=0 fail=0
SANDBOX=""

cleanup() { [[ -z "$SANDBOX" ]] || rm -rf "$SANDBOX"; }
trap cleanup EXIT

# The tables a current schema has that the gate looks at, plus one it only reports.
ALL_TABLES=$'lesson_bundle_versions\nlesson_plans\nmessages\nsubject_grades\nsubjects\nusers'
FULL_COUNTS=$'lesson_bundle_versions 9\nlesson_plans 3\nmessages 0\nsubject_grades 4\nsubjects 2\nusers 12'
NOTES_NOTICE='Notes for later are kept only at the school, so they are not in this copy.'
INSTALLED=$'20260608_024132_initial\n20260608_145602_lesson_entities\n20260608_224715_bundle_versioning'
# The storage key the stubbed database gives a database name (the same function is in the stub).
stub_key() { local n; n="$(printf '%s' "$1" | cksum | cut -d' ' -f1)"; printf '%08x-0000-4000-8000-%012x\n' "$n" "$n"; }

prepare_case() {
  cleanup
  SANDBOX="$(mktemp -d)"
  mkdir -p "$SANDBOX/home/bin" "$SANDBOX/repo/out/ops" "$SANDBOX/tmp"
  printf 'encrypted bytes' >"$SANDBOX/backup.dump.age"
  printf 'encrypted bytes' >"$SANDBOX/lesson3-20261020T030000Z.dump.age"
  printf 'AGE-SECRET-KEY-TEST' >"$SANDBOX/identity"
  printf 'v9.9.9\n' >"$SANDBOX/repo/VERSION"
  printf 'DATABASE_URI=postgres://lesson3:pw@postgres:5432/lesson3\n' >"$SANDBOX/repo/.env"
  : >"$SANDBOX/calls"

  # `docker …`: answer each query the script makes from the case's fixtures, log every call.
  cat >"$SANDBOX/home/bin/docker" <<'EOF'
#!/usr/bin/env bash
args="$*"
arg_db() { while [[ $# -gt 0 && "$1" != PGDATABASE=* ]]; do shift; done; printf '%s' "${1#PGDATABASE=}"; }
stub_key() { local n; n="$(printf '%s' "$1" | cksum | cut -d' ' -f1)"; printf '%08x-0000-4000-8000-%012x\n' "$n" "$n"; }
printf '%s\n' "$args" >>"$CALLS"
[[ "${SLOW:-}" == 1 ]] && sleep 0.3
case "$args" in
  *"features_online_school IS TRUE"*) printf '%s' "${OFFSITE_TEST_ID:-}"; exit 0 ;;
  *"SELECT installation_id FROM public.system_settings"*) cat "$BACKUP_REPO_DIR/installation-id" ;;
  # The supporting files folder probe (lib.sh; its SQL arrives on stdin). Every database has a key
  # derived from its name, unless it is in LEGACY_DBS (no key table, until this run creates it anew:
  # its OID, 12345, names the folder),
  # SHARED_DBS (all of them one key), UNSAFE_DBS (the key table is a view), TWO_KEY_DBS (two rows),
  # NO_KEY_DBS (an empty key table), BAD_LEGACY_DBS (an old folder that is not an OID) or UNREADABLE_DB
  # (the read fails). A key row is COPY text: the key, a tab, and the old folder recorded for the
  # databases in PENDING_DBS (PENDING_FOLDER) or \N.
  *"search_path=pg_catalog"*)
    cat >>"$CALLS"
    db="$(arg_db "$@")"
    [[ "$db" != "${UNREADABLE_DB:-}" ]] || { echo "ERROR: canceling statement due to lock timeout" >&2; exit 1; }
    legacy='\N'
    [[ " ${PENDING_DBS:-} " != *" $db "* ]] || legacy="$PENDING_FOLDER"
    [[ " ${BAD_LEGACY_DBS:-} " != *" $db "* ]] || legacy='../x'
    if [[ " ${UNSAFE_DBS:-} " == *" $db "* ]]; then echo 'unsafe|'
    elif [[ " ${LEGACY_DBS:-} " == *" $db "* ]] && ! grep -qF "CREATE DATABASE \"$db\"" "$CALLS"; then
      echo 'oid|12345'
    elif [[ " ${SHARED_DBS:-} " == *" $db "* ]]; then printf 'key|12345\n%s\t%s\n' "$SHARED_KEY" "$legacy"
    elif [[ " ${TWO_KEY_DBS:-} " == *" $db "* ]]; then
      printf 'key|12345\n%s\t%s\n%s\t%s\n' "$(stub_key "$db")" "$legacy" "$(stub_key x)" "$legacy"
    elif [[ " ${NO_KEY_DBS:-} " == *" $db "* ]]; then echo 'key|12345'
    else printf 'key|12345\n%s\t%s\n' "$(stub_key "$db")" "$legacy"; fi ;;
  # Every database: template0 (closed), template1, postgres, DBS and EXTRA_DBS (open unless in
  # BLOCKED_DBS), then RAW_DB_NAMES (separated by \x1f) as the catalog query lists them: a plain
  # identifier by name, anything else as `unsupported|`; then RAW_DB_LINES verbatim, a malformed list.
  # The database dropped last is gone, unless it is in REAPPEARED_DBS (another took its name since).
  *"ELSE 'unsupported|' END FROM pg_database"*)
    name="$(sed -n 's/.*DROP DATABASE "\([^"]*\)".*/\1/p' "$CALLS" | tail -n1)"
    [[ " ${REAPPEARED_DBS:-} " != *" $name "* ]] || name=""
    set -f
    echo 'false|template0'
    for n in template1 postgres $DBS ${EXTRA_DBS:-}; do
      [[ "$n" != "$name" && "$args" != *"datname <> '$n'"* ]] || continue
      [[ " ${BLOCKED_DBS:-} " == *" $n "* ]] && echo "false|$n" || echo "true|$n"
    done
    if [[ -n "${RAW_DB_NAMES:-}" ]]; then
      IFS=$'\x1f' read -r -d '' -a raws < <(printf '%s\0' "$RAW_DB_NAMES")
      for n in "${raws[@]}"; do
        [[ "$n" =~ ^[A-Za-z_][A-Za-z0-9_]{0,62}$ ]] && echo "true|$n" || echo 'unsupported|'
      done
    fi
    [[ -z "${RAW_DB_LINES:-}" ]] || printf '%s\n' "$RAW_DB_LINES" ;;
  *"SELECT datallowconn FROM"*)
    name="${args#*datname = \'}"; name="${name%%\'*}"
    [[ " ${BLOCKED_DBS:-} " == *" $name "* ]] && echo f || echo t ;;
  *"UNION ALL SELECT filename FROM recently_deleted_files"*) printf '%s\n' "${FILE_NAMES_FIXTURE:-held.pdf}" ;;
  *"FROM supporting_files ORDER BY filename"*) printf '%s\n' "${FILE_NAMES_FIXTURE:-worksheet.pdf}" ;;
  *"--entrypoint sh app -ec"*)
    while [[ "$1" != -ec ]]; do shift; done
    exec sh "$@" ;;
  *"FROM pg_database WHERE datname = '"*)
    [[ "${FAIL_CATALOG:-0}" != 1 ]] || exit 1
    name="${args#*datname = \'}"; name="${name%%\'*}"
    # `lesson3_incoming_*` in DBS stands for whichever timestamped copy the run creates.
    if [[ " $DBS " == *" $name "* || ( " $DBS " == *" lesson3_incoming_* "* && "$name" == lesson3_incoming_* ) ]]; then
      if [[ "$args" == *"datallowconn::text"* ]]; then echo "${CATALOG_IDENTITY:-12345|false}"
      elif [[ "$args" == *"SELECT oid FROM"* ]]; then echo "${CATALOG_IDENTITY%%|*}"
      else echo 1; fi
    fi ;;
  *"count(*) FROM pg_stat_activity"*) echo 0 ;;
  *"pg_tables"*) printf '%s\n' "$TABLES_FIXTURE" ;;
  *"UNION ALL"*|*"count(*) AS n"*)
    [[ "${FAIL_COUNT:-0}" == "1" ]] && { echo "ERROR: relation vanished" >&2; exit 1; }
    printf '%s\n' "$COUNTS_FIXTURE" ;;
  *"FROM payload_migrations"*) printf '%s\n' "$BACKUP_MIGRATIONS" ;;
  *"RESTORE_CHECK_MODE=migrations"*)
    if [[ -f "$BACKUP_REPO_DIR/migrations.txt" ]]; then
      sed 's/^/MIGRATION /' "$BACKUP_REPO_DIR/migrations.txt"
    else
      printf '%s\n' "$INSTALLED_FIXTURE" | sed 's/^/MIGRATION /'
    fi ;;
  *"restore-check.ts"*)
    [[ "${CHECK_FAILS:-0}" == "1" ]] && { echo "restore-check: FAILED — relation does not exist" >&2; exit 1; }
    echo "restore-check: rendered PDF"; echo "RESTORE_CHECK_OK version=7 plan=3 docx=10 pdf=20" ;;
  *"pg_database_size"*) echo "${LIVE_BYTES:-1000}" ;;
  *"df -Pk"*) printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/x 1 1 %s 1%% /\n' "${VOLUME_FREE_KB:-99999999}" ;;
  *"ps --services"*) echo app ;;
  *"--entrypoint sh app -c"*)
    # Execute the real cache helper, including its exit status. Only find's failure is injected,
    # so a trailing `true` in the production helper would mask it and fail the assertions below.
    while [[ "$1" != -c ]]; do shift; done
    sh -c "$2"
    exit $? ;;
  # A probe of the app that never answers (PROBE_HANGS=1).
  *"exec -T app node -e"*) [[ "${PROBE_HANGS:-0}" != 1 ]] || exec sleep 60 ;;
  # A migration that never ends (MIGRATE_HANGS=1).
  *"migrate npx payload migrate"*) [[ "${MIGRATE_HANGS:-0}" != 1 ]] || exec sleep 60; cat >>"$CALLS" ;;
  *"up -d"*)
    # A start of service UP_HANGS that never returns (Compose waiting on a migration that hangs, say).
    [[ -z "${UP_HANGS:-}" || "$args" != *"up -d $UP_HANGS"* ]] || exec sleep 60
    if [[ "${CHECK_CACHE_EMPTY:-0}" == 1 && -e "$ARTIFACT_CACHE_DIR/stale.bin" ]]; then
      echo "app startup attempted before cache invalidation" >&2; exit 1
    fi ;;
  # Everything else (CREATE/DROP, pg_restore, the swap's SQL on stdin): log the input too, so a case
  # can assert a rename was or was not issued.
  *) cat >>"$CALLS" ;;
esac
exit 0
EOF

  cat >"$SANDBOX/home/bin/rclone" <<'EOF'
#!/usr/bin/env bash
printf 'rclone %s\n' "$*" >>"$CALLS"
case "$1" in
  cat) cat "${2#fixture:}" ;;
  copyto) cp "${2#fixture:}" "$3" ;;
  *) exit 1 ;;
esac
EOF

  cat >"$SANDBOX/home/bin/age" <<'EOF'
#!/usr/bin/env bash
out=/dev/stdout id="" input=""
while [[ $# -gt 0 ]]; do
  [[ "$1" == "-o" ]] && { out="$2"; shift 2; continue; }
  [[ "$1" == "-i" ]] && { id="$2"; shift 2; continue; }
  [[ "$1" == "-d" ]] || input="$1"
  shift
done
grep -q WRONG "$id" 2>/dev/null && { echo "age: error: no identity matched any of the recipients" >&2; exit 1; }
if [[ -z "$input" ]]; then
  cat >"$out"
elif [[ "${input##*/}" =~ ^[0-9a-f]{64}\.age$ ]]; then
  cat "$input" >"$out"
elif [[ -n "${OFFSITE_TEST_ID:-}" ]]; then
  base64 -d "$input" >"$out"
elif [[ -n "${ARCHIVE_FIXTURE:-}" ]]; then
  cp "$ARCHIVE_FIXTURE" "$out"
else
  printf 'plain dump' >"$out"
fi
EOF

  # Free space for the decrypted dump, in KB, from the case.
  cat >"$SANDBOX/home/bin/df" <<'EOF'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/y 1 1 %s 1%% /tmp\n' "${TMP_FREE_KB:-99999999}"
EOF
  cat >"$SANDBOX/home/bin/find" <<'EOF'
#!/usr/bin/env bash
if [[ "$*" == *-delete* ]]; then
  case "${CACHE_DELETE_FAIL:-0}" in
    1) echo "find: injected cache deletion failure" >&2; exit 1 ;;
    silent) exit 0 ;; # BusyBox's -delete failure can retain the file while returning success.
  esac
fi
exec /usr/bin/find "$@"
EOF
  # The restore lock. The real one is exercised at the end, where the host has it.
  cat >"$SANDBOX/home/bin/flock" <<'EOF'
#!/usr/bin/env bash
echo "flock $*" >>"$CALLS"
[[ "${LOCK_HELD:-0}" == "1" ]] && exit 1
exit 0
EOF
  chmod +x "$SANDBOX/home/bin/docker" "$SANDBOX/home/bin/age" "$SANDBOX/home/bin/rclone" "$SANDBOX/home/bin/df" "$SANDBOX/home/bin/flock" "$SANDBOX/home/bin/find"
}

# run <stdin-answer> <args…>: run the real script against the stubs. Fixture env vars pass through.
run() {
  local answer="$1"; shift
  printf '%s\n' "$answer" >"$SANDBOX/answer"
  env -i HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" PATH="/usr/bin:/bin" CALLS="$SANDBOX/calls" TMPDIR="$SANDBOX/tmp" \
    AGE_IDENTITY="${IDENTITY:-$SANDBOX/identity}" TABLES_FIXTURE="${TABLES_FIXTURE:-$ALL_TABLES}" \
    OFFSITE_TEST_ID="${OFFSITE_TEST_ID:-}" \
    COUNTS_FIXTURE="${COUNTS_FIXTURE:-$FULL_COUNTS}" FAIL_COUNT="${FAIL_COUNT:-0}" \
    BACKUP_MIGRATIONS="${BACKUP_MIGRATIONS:-$INSTALLED}" INSTALLED_FIXTURE="$INSTALLED" DBS="${DBS:-lesson3}" \
    TMP_FREE_KB="${TMP_FREE_KB:-99999999}" VOLUME_FREE_KB="${VOLUME_FREE_KB:-99999999}" \
    LIVE_BYTES="${LIVE_BYTES:-1000}" CHECK_FAILS="${CHECK_FAILS:-0}" RESTORE_APP_WAIT_SECONDS=5 \
    LOCK_HELD="${LOCK_HELD:-0}" ARCHIVE_FIXTURE="${ARCHIVE_FIXTURE:-}" BACKUP_RCLONE_REMOTE="${BACKUP_RCLONE_REMOTE:-}" \
    BACKUP_BROWSER_CONTROL="${BACKUP_BROWSER_CONTROL:-0}" FAIL_CATALOG="${FAIL_CATALOG:-0}" \
    CATALOG_IDENTITY="${CATALOG_IDENTITY:-12345|false}" \
    FILE_NAMES_FIXTURE="${FILE_NAMES_FIXTURE:-}" \
    ARTIFACT_CACHE_DIR="$SANDBOX/cache" CACHE_DELETE_FAIL="${CACHE_DELETE_FAIL:-0}" \
    CHECK_CACHE_EMPTY="${CHECK_CACHE_EMPTY:-0}" SHARED_KEY="${SHARED_KEY:-}" LEGACY_DBS="${LEGACY_DBS:-}" \
    BLOCKED_DBS="${BLOCKED_DBS:-}" UNREADABLE_DB="${UNREADABLE_DB:-}" SHARED_DBS="${SHARED_DBS:-}" \
    UNSAFE_DBS="${UNSAFE_DBS:-}" EXTRA_DBS="${EXTRA_DBS:-}" RAW_DB_LINES="${RAW_DB_LINES:-}" \
    RAW_DB_NAMES="${RAW_DB_NAMES:-}" TWO_KEY_DBS="${TWO_KEY_DBS:-}" NO_KEY_DBS="${NO_KEY_DBS:-}" \
    PENDING_DBS="${PENDING_DBS:-}" PENDING_FOLDER="${PENDING_FOLDER:-}" BAD_LEGACY_DBS="${BAD_LEGACY_DBS:-}" \
    REAPPEARED_DBS="${REAPPEARED_DBS:-}" UP_HANGS="${UP_HANGS:-}" PROBE_HANGS="${PROBE_HANGS:-0}" \
    MIGRATE_HANGS="${MIGRATE_HANGS:-0}" \
    RESTORE_START_SECONDS="${RESTORE_START_SECONDS:-}" \
    RESTORE_TEST_INTERRUPT_AFTER="${RESTORE_TEST_INTERRUPT_AFTER:-}" RESTORE_LOCK_INHERITED="${RESTORE_LOCK_INHERITED:-}" \
    bash "$RESTORE" "$@" <"$SANDBOX/answer" >"$SANDBOX/output" 2>&1
  EXIT=$?
  OUTPUT="$(cat "$SANDBOX/output")"
  CALLED="$(cat "$SANDBOX/calls")"
}
# run_case <tables> <counts> [fail-count]: the drill, as before.
run_case() {
  TABLES_FIXTURE="$1" COUNTS_FIXTURE="$2" FAIL_COUNT="${3:-0}" \
    run "" --local-file "$SANDBOX/backup.dump.age" --into lesson3_restore_check
}
live() { run "$1" --local-file "$SANDBOX/lesson3-20261020T030000Z.dump.age" --into lesson3 --force-prod; }

# A journal in a given state, as the script writes it.
journal() { # state [extra key=value…]
  local f="$SANDBOX/repo/out/ops/restore-journal.json" k v kv
  {
    printf '{\n  "version": "1"'
    for k in id state backup backupDate backupTime browserId undoUntil incoming previous undone incomingOid previousOid installed checkPlan checkVersion services undoFrom incomingFolder incomingLegacy previousFolder previousLegacy supersedes goBack startedAt updatedAt; do
      case "$k" in
        id) v=20261021T000000Z ;; state) v="$1" ;; incoming) v=lesson3_incoming_20261021T000000Z ;;
        previous) v=lesson3_before_restore_20261021T000000Z ;; services) v=app ;; backupDate) v=2026-10-20 ;;
        *) v="" ;;
      esac
      for kv in "${@:2}"; do [[ "${kv%%=*}" == "$k" ]] && v="${kv#*=}"; done
      printf ',\n  "%s": "%s"' "$k" "$v"
    done
    printf '\n}\n'
  } >"$f"
}
jstate() { sed -n 's/^  "state": "\(.*\)",$/\1/p' "$SANDBOX/repo/out/ops/restore-journal.json" 2>/dev/null; }

# check <name> <command…>: the command's exit status is the verdict.
check() {
  local name="$1"; shift
  if "$@"; then
    pass=$((pass + 1)); echo "ok   $name"
  else
    fail=$((fail + 1)); echo "FAIL $name"; printf '%s\n' "$OUTPUT" | sed 's/^/     /'
  fi
}
has() { [[ "$OUTPUT" == *"$1"* ]]; }
lacks() { ! has "$1"; }
passed() { [[ "$EXIT" -eq 0 ]]; }
failed() { [[ "$EXIT" -ne 0 ]]; }
called() { [[ "$CALLED" == *"$1"* ]]; }
not_called() { ! called "$1"; }
no_journal() { [[ ! -f "$SANDBOX/repo/out/ops/restore-journal.json" ]]; }
state_is() { [[ "$(jstate)" == "$1" ]]; }

if [[ "${1:-}" == --offsite-store ]]; then
  set -e
  work="$2"
  id="$3"
  real_rclone="$(command -v rclone)"
  prepare_case
  ln -sf "$real_rclone" "$SANDBOX/home/bin/rclone"
  configs="$SANDBOX/home/.config/rclone/lesson3-offsite"
  mkdir -p -m 700 "$configs"
  install -m 600 "$work/rclone.conf" "$configs/$id.conf"
  name="$(cat "$work/backup-name")"
  EXIT=0
  OFFSITE_TEST_ID="$id" run '' --offsite --from "daily/$name" --discard-check || EXIT=$?
  check 'the chunked copy from the store passes the restore drill' passed
  check 'the downloaded archive reaches pg_restore' called 'PGDMP custom-format bytes'
  check 'the store copy reports that it omits Notes for later' has "$NOTES_NOTICE"
  [[ "$fail" == 0 ]]
  exit 0
fi

# ─── The drill's verification gate ──────────────────────────────────────────────────────────────────

# 1. A new installation: two administrator accounts, no curriculum or lesson plans yet.
prepare_case
run_case "$ALL_TABLES" $'lesson_bundle_versions 0\nlesson_plans 0\nmessages 0\nsubject_grades 0\nsubjects 0\nusers 2'
check "accounts-only backup passes" passed
check "accounts-only backup says PASSED" has 'RESTORE DRILL PASSED'
check "accounts-only backup notes the empty content tables" \
  has 'NOTE  no rows in: lesson_plans lesson_bundle_versions subjects subject_grades'
check "accounts-only backup is not called unrecoverable" lacks 'Do NOT treat'
check "a drill writes no journal" no_journal
check "a drill never renames a database" not_called 'RENAME TO'

# 2. An installation in use: everything has rows, and there is nothing to note.
prepare_case
run_case "$ALL_TABLES" "$FULL_COUNTS"
check "full backup passes" passed
check "full backup prints no NOTE" lacks 'NOTE'
check "full backup does not claim notes are missing" lacks "$NOTES_NOTICE"

for label in without-notes weekly-without-notes monthly-without-notes; do
  prepare_case
  marked="$SANDBOX/lesson3-20261020T030000Z-$label.dump.age"
  cp "$SANDBOX/backup.dump.age" "$marked"
  run '' --local-file "$marked"
  check "a downloaded $label copy restores" passed
  check "a downloaded $label copy reports the omission before restore" \
    has "$NOTES_NOTICE"$'\nrestore-db: using local file'
  check "a downloaded $label copy includes the omission in its result" \
    has "whole-schema row-count check, not a row-by-row comparison against live."$'\n'"$NOTES_NOTICE"
done

prepare_case
marked="$SANDBOX/lesson3-20261020T030000Z-without-notes.dump.age"
cp "$SANDBOX/backup.dump.age" "$marked"
DBS="lesson3 lesson3_incoming_*" run '2026-10-20' --local-file "$marked" --into lesson3 --force-prod
check "live restore of a downloaded off-site copy succeeds" passed
check "live confirmation mentions missing notes" has "$NOTES_NOTICE"$'\n'"Type the backup's date"
check "live result mentions missing notes" has "$NOTES_NOTICE"$'\nrestore-db: now sign in'

prepare_case
lookalike="$SANDBOX/lesson3-20261020T030000Z-premigrate-20261019T120000Z-without-notes.dump.age"
cp "$SANDBOX/backup.dump.age" "$lookalike"
run '' --local-file "$lookalike"
check "a premigrate label ending in without-notes still describes a full backup" lacks "$NOTES_NOTICE"

# Supporting files must match the dump and are restored to the drill database's directory.
prepare_case
mkdir "$SANDBOX/archive"
printf 'plain dump' >"$SANDBOX/archive/database.dump"
printf 'a worksheet' >"$SANDBOX/archive/worksheet.pdf"
tar -cf "$SANDBOX/archive/supporting-files.tar" -C "$SANDBOX/archive" worksheet.pdf
tar -cf "$SANDBOX/combined.tar" -C "$SANDBOX/archive" database.dump supporting-files.tar
ARCHIVE_FIXTURE="$SANDBOX/combined.tar" \
  run_case "$ALL_TABLES"$'\nsupporting_files' "$FULL_COUNTS"$'\nsupporting_files 1'
check "the backup with a supporting file passes" passed
check "the drill restores the supporting file bytes into the copy's own key folder" \
  cmp -s "$SANDBOX/archive/worksheet.pdf" "$SANDBOX/cache/supporting-files/$(stub_key lesson3_restore_check)/worksheet.pdf"
check "the drill gives the copy a fresh storage key, not the one in the dump" \
  called 'DELETE FROM supporting_files_storage;
INSERT INTO supporting_files_storage (id, storage_key) VALUES (1, gen_random_uuid());'
check "a drill takes the restore lock" called 'flock -n 9'

mkdir -p "$SANDBOX/place/daily" "$SANDBOX/place/files"
POOL_BACKUP="$SANDBOX/place/daily/lesson3-20261020T030000Z.dump.age"
cp "$SANDBOX/backup.dump.age" "$POOL_BACKUP"
HASH="$(sha256sum <"$SANDBOX/archive/worksheet.pdf" | cut -d' ' -f1)"
printf 'worksheet.pdf\t11\t%s\n' "$HASH" >"$SANDBOX/archive/supporting-files-v1.tsv"
tar -cf "$SANDBOX/pooled.tar" -C "$SANDBOX/archive" database.dump supporting-files-v1.tsv
cp "$SANDBOX/archive/worksheet.pdf" "$SANDBOX/place/files/$HASH.age"
pooled() {
  ARCHIVE_FIXTURE="$SANDBOX/pooled.tar" TABLES_FIXTURE="$ALL_TABLES"$'\nsupporting_files' \
    COUNTS_FIXTURE="$FULL_COUNTS"$'\nsupporting_files 1' run "" "$@"
}
: >"$SANDBOX/calls"
pooled --local-file "$POOL_BACKUP" --into lesson3_restore_check
check "pooled backup restores from the files folder beside its stream" passed
check "pooled restore gives pg_restore the same database bytes" called 'plain dump'
check "pooled restore gives the database the same file bytes as the old format" \
  cmp -s "$SANDBOX/archive/worksheet.pdf" "$SANDBOX/cache/supporting-files/$(stub_key lesson3_restore_check)/worksheet.pdf"

BACKUP_RCLONE_REMOTE="fixture:$SANDBOX/place" pooled --from "daily/${POOL_BACKUP##*/}"
check "remote restore uses files from the same backup place" passed
check "remote restore reads the entry from the destination's files folder" called "rclone cat fixture:$SANDBOX/place/files/$HASH.age"

printf 'alias.pdf\t11\t%s\n' "$HASH" >>"$SANDBOX/archive/supporting-files-v1.tsv"
tar -cf "$SANDBOX/pooled.tar" -C "$SANDBOX/archive" database.dump supporting-files-v1.tsv
ARCHIVE_FIXTURE="$SANDBOX/pooled.tar" FILE_NAMES_FIXTURE=$'alias.pdf\nworksheet.pdf' \
  TABLES_FIXTURE="$ALL_TABLES"$'\nsupporting_files' COUNTS_FIXTURE="$FULL_COUNTS"$'\nsupporting_files 2' \
  run "" --local-file "$POOL_BACKUP"
check "same-content files restore under both names" passed
COPY_FILES="$SANDBOX/cache/supporting-files/$(stub_key lesson3_restore_check)"
check "the aliases have the same bytes" cmp -s "$COPY_FILES/worksheet.pdf" "$COPY_FILES/alias.pdf"
check "the aliases have independent inodes" test ! "$COPY_FILES/worksheet.pdf" -ef "$COPY_FILES/alias.pdf"
printf 'worksheet.pdf\t11\t%s\n' "$HASH" >"$SANDBOX/archive/supporting-files-v1.tsv"
tar -cf "$SANDBOX/pooled.tar" -C "$SANDBOX/archive" database.dump supporting-files-v1.tsv

mv "$SANDBOX/place/files" "$SANDBOX/another-pool"
pooled --local-file "$POOL_BACKUP" --pool-dir "$SANDBOX/another-pool"
check "an explicit pool folder works with a local backup" passed

for problem in missing wrong-size wrong-hash; do
  mkdir -p "$SANDBOX/place/files"
  case "$problem" in
    wrong-size) printf 'wrong length' >"$SANDBOX/place/files/$HASH.age" ;;
    wrong-hash) printf 'a workbook!' >"$SANDBOX/place/files/$HASH.age" ;;
  esac
  : >"$SANDBOX/calls"
  pooled --local-file "$POOL_BACKUP" --into lesson3 --force-prod
  check "$problem pool file refuses the live restore" failed
  check "$problem pool file is counted" has '1 supporting file(s) missing or wrong'
  check "$problem pool file is detected before a database command" not_called 'compose'
  check "$problem pool file leaves no journal" no_journal
  rm -f "$SANDBOX/place/files/$HASH.age"
done

for invalid_row in traversal duplicate conflicting-hash-size; do
  case "$invalid_row" in
    traversal) printf '../worksheet.pdf\t11\t%s\n' "$HASH" ;;
    duplicate) printf 'worksheet.pdf\t11\t%s\n' "$HASH" "$HASH" ;;
    conflicting-hash-size) printf 'worksheet.pdf\t11\t%s\nalias.pdf\t12\t%s\n' "$HASH" "$HASH" ;;
  esac >"$SANDBOX/archive/supporting-files-v1.tsv"
  tar -cf "$SANDBOX/pooled.tar" -C "$SANDBOX/archive" database.dump supporting-files-v1.tsv
  : >"$SANDBOX/calls"
  pooled --local-file "$POOL_BACKUP" --into lesson3 --force-prod
  check "manifest with $invalid_row is refused" failed
  check "manifest with $invalid_row leaves the database alone" not_called 'compose'
done

# A backup can have bytes only for a held file. Check both archive formats.
prepare_case
mkdir -p "$SANDBOX/archive" "$SANDBOX/place/daily" "$SANDBOX/place/files"
printf 'plain dump' >"$SANDBOX/archive/database.dump"
printf 'held worksheet' >"$SANDBOX/archive/held.pdf"
tar -cf "$SANDBOX/archive/supporting-files.tar" -C "$SANDBOX/archive" held.pdf
tar -cf "$SANDBOX/combined.tar" -C "$SANDBOX/archive" database.dump supporting-files.tar
ARCHIVE_FIXTURE="$SANDBOX/combined.tar" \
  run_case "$ALL_TABLES"$'\nsupporting_files\nrecently_deleted_files' "$FULL_COUNTS"$'\nsupporting_files 0\nrecently_deleted_files 1'
check "the older backup with only a held supporting file passes" passed
check "the older backup restores the held supporting file bytes" \
  cmp -s "$SANDBOX/archive/held.pdf" "$SANDBOX/cache/supporting-files/$(stub_key lesson3_restore_check)/held.pdf"

HASH="$(sha256sum <"$SANDBOX/archive/held.pdf" | cut -d' ' -f1)"
printf 'held.pdf\t14\t%s\n' "$HASH" >"$SANDBOX/archive/supporting-files-v1.tsv"
tar -cf "$SANDBOX/pooled.tar" -C "$SANDBOX/archive" database.dump supporting-files-v1.tsv
POOL_BACKUP="$SANDBOX/place/daily/lesson3-20261020T030000Z.dump.age"
cp "$SANDBOX/backup.dump.age" "$POOL_BACKUP"
cp "$SANDBOX/archive/held.pdf" "$SANDBOX/place/files/$HASH.age"
run_held_pool() {
  ARCHIVE_FIXTURE="$SANDBOX/pooled.tar" TABLES_FIXTURE="$ALL_TABLES"$'\nsupporting_files\nrecently_deleted_files' \
    COUNTS_FIXTURE="$FULL_COUNTS"$'\nsupporting_files 0\nrecently_deleted_files 1' \
    run "" --local-file "$POOL_BACKUP" --into lesson3_restore_check
}
run_held_pool
check "the pooled backup with only a held supporting file passes" passed
check "the pooled backup restores the held supporting file bytes" \
  cmp -s "$SANDBOX/archive/held.pdf" "$SANDBOX/cache/supporting-files/$(stub_key lesson3_restore_check)/held.pdf"
: >"$SANDBOX/archive/supporting-files-v1.tsv"
tar -cf "$SANDBOX/pooled.tar" -C "$SANDBOX/archive" database.dump supporting-files-v1.tsv
run_held_pool
check "a manifest missing the held file is refused" failed
check "the refusal identifies the mismatched manifest" has 'the supporting files manifest does not match the database'

# Re-running a drill removes the old copy's files, and only those.
prepare_case
FILES="$SANDBOX/cache/supporting-files"
mkdir -p "$FILES/$(stub_key lesson3_restore_check)" "$FILES/$(stub_key lesson3)"
printf 'old copy' >"$FILES/$(stub_key lesson3_restore_check)/old.pdf"
printf 'live' >"$FILES/$(stub_key lesson3)/live.pdf"
DBS="lesson3 lesson3_restore_check" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "a repeated drill passes" passed
check "a repeated drill removes the old copy's files" test ! -e "$FILES/$(stub_key lesson3_restore_check)"
check "a repeated drill leaves the live files alone" test -f "$FILES/$(stub_key lesson3)/live.pdf"

# A hand-made copy that kept the live key: dropping it must not delete the live files.
prepare_case
SHARED=11111111-2222-4333-8444-555555555555
mkdir -p "$SANDBOX/cache/supporting-files/$SHARED"
printf 'live' >"$SANDBOX/cache/supporting-files/$SHARED/live.pdf"
SHARED_KEY="$SHARED" SHARED_DBS="lesson3 lesson3_restore_check" DBS="lesson3 lesson3_restore_check" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "a drill over a copy sharing the live key passes" passed
check "a drill over a copy sharing the live key still drops the copy" called 'DROP DATABASE "lesson3_restore_check"'
check "a shared folder is kept" test -f "$SANDBOX/cache/supporting-files/$SHARED/live.pdf"
check "a kept shared folder is explained" has "uses the same folder"

prepare_case
run_case "$ALL_TABLES"$'\nsupporting_files' "$FULL_COUNTS"$'\nsupporting_files 1'
check "a dump missing the listed supporting files is refused" failed
check "the refusal names the missing files" has 'missing the supporting files'

# 3. No accounts at all: no installation backs up to this, so it is not recoverable.
prepare_case
run_case "$ALL_TABLES" $'lesson_bundle_versions 9\nlesson_plans 3\nmessages 0\nsubject_grades 4\nsubjects 2\nusers 0'
check "zero accounts fails" failed
check "zero accounts names users" has 'FAIL  users = 0'

# 4. A required table missing from the schema still fails, even with every other table populated.
prepare_case
run_case $'lesson_bundle_versions\nmessages\nsubject_grades\nsubjects\nusers' \
  $'lesson_bundle_versions 9\nmessages 0\nsubject_grades 4\nsubjects 2\nusers 12'
check "missing required table fails" failed
check "missing required table is named" has 'FAIL  lesson_plans — table absent'

# 5. A counting query that errors is a failed drill, never a silent pass.
prepare_case
run_case "$ALL_TABLES" "" 1
check "a failed count fails the drill" failed
check "a failed count says so" has 'counting rows'

# 6. A drill may not take a name the live journal uses.
prepare_case
run "" --local-file "$SANDBOX/backup.dump.age" --into lesson3_before_restore_20261021T000000Z
check "a drill into a journal name is refused" has 'live-restore journal uses'

# ─── Live replacement: refusals before anything live changes ────────────────────────────────────────

prepare_case
run "" --local-file "$SANDBOX/backup.dump.age" --into lesson3 --force-prod
check "a backup without its dated name is refused" has "cannot read the backup's date"
check "an undated backup is refused before decrypting" not_called 'pg_restore'

prepare_case
printf 'WRONG KEY' >"$SANDBOX/identity"
live ""
check "a key that does not decrypt is refused" failed
check "the wrong key is named" has 'did not decrypt'
check "the wrong key leaves no journal" no_journal
check "the wrong key creates no database" not_called 'CREATE DATABASE'

prepare_case
TMP_FREE_KB=10 live ""
check "no room for the decrypted dump is refused" has 'not enough space for the decrypted backup'
check "no tmp room is refused before decrypting" not_called 'pg_restore -l'

prepare_case
VOLUME_FREE_KB=10 live ""
check "no room on the database volume is refused" has 'not enough space on the database volume'
check "no volume room creates no database" not_called 'CREATE DATABASE'
check "no volume room leaves no journal" no_journal

prepare_case
LIVE_BYTES=900000000 VOLUME_FREE_KB=500000 live ""
check "the live database's size counts toward the space needed" has 'not enough space on the database volume'

prepare_case
BACKUP_MIGRATIONS=$'20260608_024132_initial\n29991231_000000_from_the_future' DBS="lesson3 lesson3_incoming_*" live ""
check "a backup from newer software is refused" has 'NEWER software'
check "the unknown migration is named" has '29991231_000000_from_the_future'
check "the newer backup is refused before migrating" not_called 'payload migrate'
check "the refused copy is dropped" called 'DROP DATABASE "lesson3_incoming_'
check "the refused restore closes its journal" no_journal
check "the refused restore never touches live" not_called 'ALLOW_CONNECTIONS false'

prepare_case
BACKUP_MIGRATIONS=$'20260608_024132_initial\n20260608_224715_bundle_versioning' live ""
check "a gap in the backup's migrations is refused" has 'not a prefix'

# Put the known migration first, with enough remaining data to exceed a pipe buffer.
# Quiet grep used to close the pipe on the first match, making printf fail under pipefail.
prepare_case
first_migration=${INSTALLED%%$'\n'*}
{
  printf '%s\n' "$first_migration"
  awk 'BEGIN { for (i = 1; i <= 65536; i++) printf "20261230_125412_test_migration_%05d\n", i }'
} >"$SANDBOX/repo/migrations.txt"
BACKUP_MIGRATIONS="$first_migration" live ""
check "a known migration is accepted even when the installed list exceeds a pipe buffer" \
  has 'backup has 1 of the installed migrations; 65536 to apply'
check "a long installed migration list does not break a pipe" lacks 'Broken pipe'

prepare_case
BACKUP_MIGRATIONS=$'20260608_024132_initial' live "2026-10-19"
check "an older backup's schema is accepted" has '1 of the installed migrations; 2 to apply'
check "migrate runs against the incoming database" called 'migrate npx payload migrate'
check "the check runs before the prompt" has 'rendered PDF'
check "the prompt names what will happen" has 'in one transaction, rename'
check "a wrong date is not a confirmation" has 'not confirmed'
check "declining never blocks live connections" not_called 'ALLOW_CONNECTIONS false'
check "declining never renames" not_called 'RENAME TO'
check "declining closes the journal" no_journal
HISTORY="$(cat "$SANDBOX"/repo/out/ops/restore-history/restore-*.json 2>/dev/null)"
check "the journal recorded the live database's folder, for when it is the fenced previous one" \
  grep -q "\"previousFolder\": \"$(stub_key lesson3)\"" <<<"$HISTORY"
check "the journal recorded the incoming copy's own folder" \
  grep -qE '"incomingFolder": "[0-9a-f]{8}-' <<<"$HISTORY"
check "the journal recorded that the live database has no unmoved old folder" \
  grep -q '"previousLegacy": "-"' <<<"$HISTORY"
check "the journal recorded that the incoming copy has no old folder" \
  grep -q '"incomingLegacy": "-"' <<<"$HISTORY"

prepare_case
journal provisional
live ""
check "a second restore is refused while one is open" has 'already in progress'

# ─── Journal commands and the resume decision table ─────────────────────────────────────────────────

for s in staging migrating checking checked; do
  prepare_case
  journal "$s"
  DBS="lesson3 lesson3_incoming_20261021T000000Z" run "" --resume
  check "resume from '$s' reverses" has 'reversing the unconfirmed restore'
  check "resume from '$s' drops the incoming copy" called 'DROP DATABASE "lesson3_incoming_20261021T000000Z"'
  check "resume from '$s' never renames" not_called 'RENAME TO'
  check "resume from '$s' closes the journal" no_journal
done

prepare_case
journal writers-stopped
DBS="lesson3 lesson3_incoming_20261021T000000Z" run "" --resume
check "resume before the swap committed swaps" called 'RENAME TO "lesson3_before_restore_20261021T000000Z"'
check "resume completes to provisional" state_is provisional
check "resume empties the export cache" called '--entrypoint sh app'

prepare_case
journal writers-stopped
DBS="lesson3 lesson3_before_restore_20261021T000000Z" run "" --resume
check "resume after the swap committed does not swap again" not_called 'RENAME TO'
check "it says the catalog shows the swap committed" has 'already committed'
check "and still completes" state_is provisional

prepare_case
journal writers-stopped
DBS="lesson3" run "" --resume
check "an unexpected set of databases is not guessed at" has 'Not guessing'
check "and nothing is renamed" not_called 'RENAME TO'

prepare_case
journal swapped
CHECK_FAILS=1 DBS="lesson3 lesson3_before_restore_20261021T000000Z" run "" --resume
check "a failed startup check exits non-zero" failed
check "a failed startup check offers --undo" has 'scripts/restore-db.sh --undo'
check "a failed startup check is recorded" state_is live-check-failed
check "a failed startup check undoes nothing on its own" not_called 'RENAME TO'
check "a failed startup check takes no backup on its own" not_called 'pg_dump'

prepare_case
journal provisional
run "" --discard-previous
check "--discard-previous before --confirm is refused" has 'run --confirm first'
run "" --confirm
check "--confirm accepts a provisional restore" state_is accepted
run "not-the-name" --discard-previous
check "--discard-previous needs the name typed" not_called 'DROP DATABASE'
DBS="lesson3 lesson3_before_restore_20261021T000000Z" run "lesson3_before_restore_20261021T000000Z" --discard-previous
check "--discard-previous drops the previous database" called 'DROP DATABASE "lesson3_before_restore_20261021T000000Z"'
check "--discard-previous closes the journal" no_journal

# A browser deadline survives restarts and is checked under the script's database swap lock.
BROWSER=1234567890abcdef1234567890abcdef
PREVIOUS=lesson3_before_restore_20261021T000000Z
future="$(date -u -d '1 day' +%FT%TZ)"
expired="$(date -u -d '1 day ago' +%FT%TZ)"
prepare_case
BACKUP_BROWSER_CONTROL=1 live "" # terminal mode still asks for the date
check "enabling the browser preserves terminal confirmation" has "Type the backup's date"
prepare_case
BACKUP_BROWSER_CONTROL=1 run "" --local-file "$SANDBOX/lesson3-20261020T030000Z.dump.age" \
  --into lesson3 --force-prod --browser-id "$BROWSER" --backup-date 2026-10-21
check "browser restore checks the date before doing database work" not_called 'CREATE DATABASE'
check "wrong browser date leaves no journal" no_journal

# Before school backup setup, undo still takes a safety backup before it swaps databases.
prepare_case
mkdir -p "$SANDBOX/repo/scripts" "$SANDBOX/disk"
printf 'BACKUP_DISK_DIR=%s\n' "$SANDBOX/disk" >>"$SANDBOX/repo/.env"
cat >"$SANDBOX/repo/scripts/backup-db.sh" <<'EOF'
#!/usr/bin/env bash
printf '%s|%s|%s\n' "$BACKUP_DISK_DIR" "${BACKUP_RCLONE_REMOTE-unset}" "$*" >>"$CALLS"
EOF
chmod +x "$SANDBOX/repo/scripts/backup-db.sh"
journal provisional browserId="$BROWSER" undoUntil="$future" previousOid=12345
BACKUP_BROWSER_CONTROL=1 RESTORE_TEST_INTERRUPT_AFTER=undo-backed-up run undo --undo --browser-id "$BROWSER"
check "undo before setup backed up to its own disk folder" called \
  "$SANDBOX/disk/before-setup/undo-20261021T000000Z||--label premigrate-prerestore-undo-20261021T000000Z"
check "undo before setup recorded the safety backup before the swap" state_is undo-backed-up
check "undo before setup did not swap before taking the safety backup" not_called 'RENAME TO'

for case_name in online usb offline blocked; do
  prepare_case
  mkdir -p "$SANDBOX/repo/scripts"
  disk="$SANDBOX/missing-disk"
  external="fixture:$SANDBOX/external"
  case "$case_name" in
    usb|offline) disk=''; external="$SANDBOX/usb" ;;
    blocked)
      disk="$SANDBOX/disk"; mkdir -p "$disk"
      touch "$disk/before-setup" ;;
  esac
  printf 'BACKUP_DISK_DIR=%s\n' "$disk" >>"$SANDBOX/repo/.env"
  cat >"$SANDBOX/repo/scripts/backup-db.sh" <<'EOF'
#!/usr/bin/env bash
printf '%s|%s|%s\n' "${BACKUP_DISK_DIR-unset}" "$BACKUP_RCLONE_REMOTE" "$*" >>"$CALLS"
if [[ "$BACKUP_RCLONE_REMOTE" == */usb && ! -d "$BACKUP_RCLONE_REMOTE" ]]; then
  echo 'backup-db: no connected destination; no backup written'
else
  echo 'backup-db: OK'
fi
EOF
  chmod +x "$SANDBOX/repo/scripts/backup-db.sh"
  if [[ "$case_name" == usb ]]; then mkdir -p "$external"; fi
  journal provisional browserId="$BROWSER" undoUntil="$future" previousOid=12345
  BACKUP_BROWSER_CONTROL=1 BACKUP_RCLONE_REMOTE="$external" RESTORE_TEST_INTERRUPT_AFTER=undo-backed-up \
    run undo --undo --browser-id "$BROWSER"
  check "undo without a usable disk ($case_name) tries the configured external place" called \
    "|$external|--label premigrate-prerestore-undo-20261021T000000Z"
  if [[ "$case_name" == offline ]]; then
    check "undo with a disconnected USB and no disk fails" has "the pre-undo backup failed"
    check "undo with no safety copy restores the journal state" state_is provisional
  else
    check "undo with a working $case_name fallback records the safety backup" state_is undo-backed-up
  fi
  check "undo without a usable disk ($case_name) does not swap before the safety backup" not_called 'RENAME TO'
done

replacement_id=11111111-1111-4111-8111-111111111111
restored_id=22222222-2222-4222-8222-222222222222
for destination in disk usb remote matching; do
  prepare_case
  disk="$SANDBOX/disk"
  external="$SANDBOX/external"
  mkdir -p "$SANDBOX/repo/scripts" "$disk" "$external"
  printf 'BACKUP_DISK_DIR=%s\nBACKUP_AGE_RECIPIENT_SCHOOL=age1school\n' "$disk" >>"$SANDBOX/repo/.env"
  printf '%s\n' "$restored_id" >"$SANDBOX/repo/installation-id"
  printf 'locked school key\n' >"$disk/school-recovery-key.age"
  printf '%s\n' "$restored_id" >"$disk/.lesson3-installation"
  printf '%s\n' "$restored_id" >"$external/.lesson3-installation"
  remote="$external"
  case "$destination" in
    disk) printf '%s\n' "$replacement_id" >"$disk/.lesson3-installation" ;;
    usb) printf '%s\n' "$replacement_id" >"$external/.lesson3-installation" ;;
    remote)
      printf '%s\n' "$replacement_id" >"$external/.lesson3-installation"
      remote="fixture:$external" ;;
  esac
  cat >"$SANDBOX/repo/scripts/backup-db.sh" <<'EOF'
#!/usr/bin/env bash
disk="${BACKUP_DISK_DIR:-$(sed -n 's/^BACKUP_DISK_DIR=//p' "$BACKUP_REPO_DIR/.env")}"
printf '%s|%s|%s\n' "$disk" "$BACKUP_RCLONE_REMOTE" "$*" >>"$CALLS"
for place in "$disk" "${BACKUP_RCLONE_REMOTE#fixture:}"; do
  [[ -n "$place" && -f "$place/.lesson3-installation" ]] || continue
  cmp -s "$place/.lesson3-installation" "$BACKUP_REPO_DIR/installation-id" || exit 1
done
EOF
  chmod +x "$SANDBOX/repo/scripts/backup-db.sh"
  journal provisional browserId="$BROWSER" undoUntil="$future" previousOid=12345
  BACKUP_BROWSER_CONTROL=1 BACKUP_RCLONE_REMOTE="$remote" RESTORE_TEST_INTERRUPT_AFTER=undo-backed-up \
    run undo --undo --browser-id "$BROWSER"
  check "configured undo ($destination) records the safety backup" state_is undo-backed-up
  check "configured undo ($destination) does not swap before the safety backup" not_called 'RENAME TO'
  if [[ "$destination" == matching ]]; then
    check "matching markers keep the configured destinations" called \
      "$disk|$remote|--label premigrate-prerestore-undo-20261021T000000Z"
  else
    safety="$disk/restore-undo/20261021T000000Z"
    check "foreign $destination marker keeps the safety backup on a separate disk path" called \
      "$safety||--label premigrate-prerestore-undo-20261021T000000Z"
    check "foreign $destination marker leaves the school key available to the safety backup" \
      cmp -s "$disk/school-recovery-key.age" "$safety/school-recovery-key.age"
  fi
done

second_restore() {
  BACKUP_BROWSER_CONTROL=1 run "" --local-file "$SANDBOX/lesson3-20261020T030000Z.dump.age" \
    --into lesson3 --force-prod --browser-id 22222222222222222222222222222222 --backup-date 2026-10-20
}

# Before approval, a failed replacement must return the original undo and its original deadline.
for s in provisional accepted undone; do
  prepare_case
  journal "$s" browserId="$BROWSER" undoUntil="$future" undone=lesson3_undone_20261021T000000Z
  old="$SANDBOX/repo/out/ops/restore-journal.json"
  cp "$old" "$SANDBOX/original-journal"
  CHECK_FAILS=1 second_restore
  check "another browser restore stages even after $s" called 'CREATE DATABASE "lesson3_incoming_'
  check "failed staging after $s restores the earlier journal verbatim" cmp -s "$old" "$SANDBOX/original-journal"
  check "failed staging after $s does not stop the application" not_called 'compose stop'
done

prepare_case
journal provisional browserId="$BROWSER" undoUntil="$expired" previousOid=12345
old="$SANDBOX/repo/out/ops/restore-journal.json"
retained="$SANDBOX/repo/out/ops/restore-retained/20261021T000000Z.json"
RESTORE_TEST_INTERRUPT_AFTER=staging second_restore
check "a power cut during staging saves the prior undo journal" test -f "$retained"
BACKUP_BROWSER_CONTROL=1 DBS="lesson3 $PREVIOUS" run "" --discard-previous --older-than 30d
check "retention protects the earlier copy while staging awaits recovery" not_called "DROP DATABASE \"$PREVIOUS\""
BACKUP_BROWSER_CONTROL=1 run "" --resume --browser-id 22222222222222222222222222222222
check "resume before approval reinstates the original undo" state_is provisional
check "resume after an interruption removes the redundant retained journal" test ! -e "$retained"
check "resume reinstates the original browser id" grep -qF "$BROWSER" "$old"

prepare_case
journal provisional
second_restore
check "a restore started from the terminal still blocks a browser replacement" has 'a restore is already in progress'
check "the browser does not overwrite a terminal journal" not_called 'CREATE DATABASE'

prepare_case
undone=lesson3_undone_20261021T000000Z
undone_key="$(stub_key "$undone")"
journal undone browserId="$BROWSER" undoUntil="$expired" incomingOid=12345 undone="$undone" \
  incomingFolder="$undone_key" incomingLegacy=-
retained="$SANDBOX/repo/out/ops/restore-retained"
mkdir -p "$SANDBOX/cache/supporting-files/$undone_key" "$SANDBOX/cache/supporting-files/$(stub_key lesson3)"
mkdir -p "$retained"
mv "$SANDBOX/repo/out/ops/restore-journal.json" "$retained/20261021T000000Z.json"
BACKUP_BROWSER_CONTROL=1 DBS="lesson3 $undone" CATALOG_IDENTITY='12346|false' \
  run "" --discard-previous --older-than 30d
check "retention refuses a different database at an earlier undo's name" failed
check "the earlier undo is kept after a catalog mismatch" test -f "$retained/20261021T000000Z.json"
check "retention drops nothing after a catalog mismatch" not_called 'DROP DATABASE'
BACKUP_BROWSER_CONTROL=1 DBS="lesson3 $undone" BLOCKED_DBS="$undone" run "" --discard-previous --older-than 30d
check "retention drops an expired earlier undo with no current journal" called "DROP DATABASE \"$undone\""
check "the expired earlier undo moves to history" test -f "$SANDBOX/repo/out/ops/restore-history/restore-20261021T000000Z.json"
check "retention removes the earlier copy's files" test ! -e "$SANDBOX/cache/supporting-files/$undone_key"
check "retention keeps the live database's files" test -d "$SANDBOX/cache/supporting-files/$(stub_key lesson3)"

for s in provisional accepted undone; do
  prepare_case
  journal "$s" browserId="$BROWSER" undoUntil="$future" undone=lesson3_undone_20261021T000000Z
  BACKUP_BROWSER_CONTROL=1 run "" --discard-previous --older-than 30d
  check "scheduled discard waits after $s" state_is "$s"
  check "scheduled discard never drops early after $s" not_called 'DROP DATABASE'
done

prepare_case
journal provisional browserId="$BROWSER" undoUntil="$expired" previousOid=12345
BACKUP_BROWSER_CONTROL=1 run undo --undo --browser-id 00000000000000000000000000000000
check "stale undo cannot replace a different restore" has 'the restore has changed'
BACKUP_BROWSER_CONTROL=1 run undo --undo --browser-id "$BROWSER"
check "browser undo refuses after the deadline" has '30 days for undo have ended'
check "both refused undo requests leave the app running" not_called 'compose stop'
BACKUP_BROWSER_CONTROL=0 run "" --discard-previous --older-than 30d
check "switch off preserves the previous data even after the deadline" state_is provisional
BACKUP_BROWSER_CONTROL=1 FAIL_CATALOG=1 run "" --discard-previous --older-than 30d
check "failed catalog query cannot close the journal" state_is provisional
check "failed catalog query is reported" failed
for catalog in '12346|false' '12345|true'; do
  BACKUP_BROWSER_CONTROL=1 DBS="lesson3 $PREVIOUS" CATALOG_IDENTITY="$catalog" run "" --discard-previous --older-than 30d
  check "scheduled discard refuses a changed catalog identity ($catalog)" has 'no longer matches the fenced copy'
  check "scheduled discard leaves a changed database alone ($catalog)" not_called 'DROP DATABASE'
done
BACKUP_BROWSER_CONTROL=1 DBS="lesson3 $PREVIOUS" run "" --discard-previous --older-than 30d
check "scheduled discard drops the expired previous database" called "DROP DATABASE \"$PREVIOUS\""
check "scheduled discard closes the journal" no_journal

for s in live-check-failed undo-swapped; do
  prepare_case
  journal "$s" browserId="$BROWSER" undoUntil="$expired"
  BACKUP_BROWSER_CONTROL=1 run "" --discard-previous --older-than 30d
  check "scheduled discard preserves a recovery in $s" state_is "$s"
  check "scheduled discard drops nothing in $s" not_called 'DROP DATABASE'
done

prepare_case
journal accepted undoUntil="$expired"
BACKUP_BROWSER_CONTROL=1 run "" --discard-previous --older-than 30d
check "scheduled discard leaves a terminal restore alone" state_is accepted

# The previous database refuses connections, and it is never reopened to be read: a run killed while it
# was open would leave it open with nothing to close it. The journal recorded its folder instead.
PREV=lesson3_before_restore_20261021T000000Z
discard_case() { # folder-of-previous, then journal key=value…
  prepare_case
  journal accepted "${@:2}"
  FILES="$SANDBOX/cache/supporting-files"
  mkdir -p "$FILES/$1" "$FILES/$(stub_key lesson3)"
  printf 'previous' >"$FILES/$1/old.pdf"
  printf 'live' >"$FILES/$(stub_key lesson3)/live.pdf"
}
discard_case "$(stub_key "$PREV")" "previousFolder=$(stub_key "$PREV")" previousLegacy=-
BLOCKED_DBS="$PREV" DBS="lesson3 $PREV" run "$PREV" --discard-previous
check "a fenced previous database is never reopened" not_called 'ALLOW_CONNECTIONS true'
check "a fenced previous database is never probed" not_called "PGDATABASE=$PREV"
check "--discard-previous removes the previous database's files (from the journal)" test ! -e "$FILES/$(stub_key "$PREV")"
check "--discard-previous keeps the live files" test -f "$FILES/$(stub_key lesson3)/live.pdf"

discard_case "$(stub_key "$PREV")"
BLOCKED_DBS="$PREV" DBS="lesson3 $PREV" run "$PREV" --discard-previous
check "a journal without the folder (older software) is not guessed at" not_called 'ALLOW_CONNECTIONS true'
check "a journal without the folder still drops the database" called "DROP DATABASE \"$PREV\""
check "a journal without the folder keeps the files" test -f "$FILES/$(stub_key "$PREV")/old.pdf"
check "a journal without the folder is explained" has 'its supporting files folder could not be read'

discard_case 12345
LEGACY_DBS="$PREV" DBS="lesson3 $PREV" run "$PREV" --discard-previous
check "a previous database from before storage keys loses its OID folder" test ! -e "$FILES/12345"
check "a previous database from before storage keys leaves the live files" test -f "$FILES/$(stub_key lesson3)/live.pdf"
# Another database whose recorded old folder (not yet moved by the app) is that same OID folder.
discard_case 12345
LEGACY_DBS="$PREV" PENDING_DBS=lesson3 PENDING_FOLDER=12345 DBS="lesson3 $PREV" run "$PREV" --discard-previous
check "an OID folder another database has yet to move is kept" test -f "$FILES/12345/old.pdf"
check "and the drop says which database still needs it" has "'lesson3' uses the same folder"

discard_case "$(stub_key "$PREV")"
UNREADABLE_DB=lesson3 DBS="lesson3 $PREV" run "$PREV" --discard-previous
check "an unreadable other database does not block the discard" called "DROP DATABASE \"$PREV\""
check "an unreadable other database keeps the files" test -f "$FILES/$(stub_key "$PREV")/old.pdf"
check "an unreadable other database is explained" has "the folder of 'lesson3' could not be read"
check "an unreadable other database still closes the journal" no_journal

discard_case "$(stub_key "$PREV")"
UNREADABLE_DB="$PREV" DBS="lesson3 $PREV" run "$PREV" --discard-previous
check "an unreadable previous database is still dropped" called "DROP DATABASE \"$PREV\""
check "an unreadable previous database keeps every folder" test -f "$FILES/$(stub_key "$PREV")/old.pdf"
check "an unreadable previous database is explained" has 'its supporting files folder could not be read'

# ─── Repeating a drill: which other databases can stop its old copy's files being removed ───────────
COPY=lesson3_restore_check
drill_case() { # then run_case with the caller's fixtures
  prepare_case
  FILES="$SANDBOX/cache/supporting-files"
  mkdir -p "$FILES/$(stub_key $COPY)"
  printf 'old copy' >"$FILES/$(stub_key $COPY)/old.pdf"
}
drill_case
DBS="lesson3 $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "template0 is never probed (PostgreSQL keeps it closed)" not_called 'PGDATABASE=template0'
check "template1 is checked like any database" called 'PGDATABASE=template1'

# A previous database kept for undo, fenced, with the same key as the old copy (both hand-made from one).
drill_case
journal accepted "previousFolder=$(stub_key $COPY)" previousLegacy=-
BLOCKED_DBS="$PREV" DBS="lesson3 $PREV $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "a drill beside a fenced previous database passes" passed
check "a drill never reopens a fenced database" not_called 'ALLOW_CONNECTIONS true'
check "a folder the fenced previous database uses is kept" test -f "$FILES/$(stub_key $COPY)/old.pdf"
check "and the drill says which database uses it" has "'$PREV' uses the same folder"

# ⚑ A fenced database's unmoved old `<oid>` folder counts too (review 2026-11-29). After a cluster move
# the previous database can still record its former OID folder while another database here now has that
# OID, so dropping the other must keep the folder. The journal records it; without it, it is unknown.
oid_drill_case() { drill_case; mkdir -p "$FILES/12345"; printf 'fenced needs this' >"$FILES/12345/old.pdf"; }
oid_drill_case
journal accepted "previousFolder=$(stub_key $PREV)" previousLegacy=12345
LEGACY_DBS=$COPY BLOCKED_DBS="$PREV" DBS="lesson3 $PREV $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "fenced previous, unmoved OID folder: the drill passes" passed
check "fenced previous, unmoved OID folder: it is kept" test -f "$FILES/12345/old.pdf"
check "fenced previous, unmoved OID folder: explained" has "'$PREV' uses the same folder"
check "fenced previous, unmoved OID folder: never reopened" not_called 'ALLOW_CONNECTIONS true'
oid_drill_case
journal provisional undone=lesson3_undone_x "incomingFolder=$(stub_key x)" incomingLegacy=12345
LEGACY_DBS=$COPY BLOCKED_DBS=lesson3_undone_x DBS="lesson3 lesson3_undone_x $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "fenced undone, unmoved OID folder: it is kept" test -f "$FILES/12345/old.pdf"
check "fenced undone, unmoved OID folder: explained" has "'lesson3_undone_x' uses the same folder"
for missing in "" previousLegacy= previousLegacy=../x previousLegacy=12a; do
  oid_drill_case
  journal accepted "previousFolder=$(stub_key $PREV)" $missing
  LEGACY_DBS=$COPY BLOCKED_DBS="$PREV" DBS="lesson3 $PREV $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
  check "fenced previous, old folder [${missing:-absent}]: the drill passes" passed
  check "fenced previous, old folder [${missing:-absent}]: the OID folder is kept" test -f "$FILES/12345/old.pdf"
  check "fenced previous, old folder [${missing:-absent}]: explained" has "the folder of '$PREV' could not be read"
done
# The same journal with no old folder recorded lets the OID folder go: nothing else names it.
oid_drill_case
journal accepted "previousFolder=$(stub_key $PREV)" previousLegacy=-
LEGACY_DBS=$COPY BLOCKED_DBS="$PREV" DBS="lesson3 $PREV $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "fenced previous with no old folder: the dropped copy's OID folder is removed" test ! -e "$FILES/12345"

drill_case
BLOCKED_DBS=closed_db EXTRA_DBS=closed_db DBS="lesson3 $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "a fenced database the journal does not know is not reopened" not_called 'ALLOW_CONNECTIONS true'
check "so its folder is unknown, and the old copy's files are kept" test -f "$FILES/$(stub_key $COPY)/old.pdf"
check "a fenced unknown database is explained" has "the folder of 'closed_db' could not be read"

# A custom template cloned from the copy keeps its key, and so will every database made from it.
drill_case
SHARED_KEY="$(stub_key $COPY)" SHARED_DBS="tpl_copy $COPY" EXTRA_DBS=tpl_copy DBS="lesson3 $COPY" \
  run_case "$ALL_TABLES" "$FULL_COUNTS"
check "a template sharing the copy's key keeps its files" test -f "$FILES/$(stub_key $COPY)/old.pdf"
check "a template sharing the key is named" has "'tpl_copy' uses the same folder"
check "the shared-folder check lists templates too" not_called 'datistemplate'

# Names that are not plain identifiers never reach SQL or a connection string; the files are kept.
for raw in "true|x'; DROP DATABASE lesson3; --" 'true|host=evil dbname=lesson3' 'true|two words' \
  'second line of a name with a newline' 'false|we"ird'; do
  drill_case
  RAW_DB_LINES="$raw" DBS="lesson3 $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
  check "odd name [$raw]: the drill passes" passed
  check "odd name [$raw]: never probed" not_called "PGDATABASE=${raw#*|}"
  check "odd name [$raw]: never in SQL" not_called "DROP DATABASE lesson3;"
  check "odd name [$raw]: the old copy's files are kept" test -f "$FILES/$(stub_key $COPY)/old.pdf"
  check "odd name [$raw]: explained" has 'not a plain identifier'
done

# The catalog query itself refuses names that are not plain identifiers, so a name is never split
# across lines (review 2026-11-29: a clone named "<existing name><newline>" sharing the folder).
check "the catalog query lists only plain names" called "THEN datallowconn || '|' || datname ELSE 'unsupported|' END"
check "with the same pattern the script checks" called "WHEN datname ~ '^[A-Za-z_][A-Za-z0-9_]{0,62}\$'"
for raw in "$COPY"$'\n' 'lesson3'$'\n''lesson3' "lesson3"$'\r' 'lesson3|x' 'lesson3-school' 'naïve' \
  "$(printf 'a%.0s' {1..64})" ' lesson3'; do
  drill_case
  SHARED_KEY="$(stub_key $COPY)" SHARED_DBS="$COPY" RAW_DB_NAMES="$raw" DBS="lesson3 $COPY" \
    run_case "$ALL_TABLES" "$FULL_COUNTS"
  shown="$(printf '%q' "$raw")"
  check "unsupported name [$shown]: the drill passes" passed
  check "unsupported name [$shown]: never probed" not_called "PGDATABASE=$raw postgres"
  check "unsupported name [$shown]: the old copy's files are kept" test -f "$FILES/$(stub_key $COPY)/old.pdf"
  check "unsupported name [$shown]: explained" has 'not a plain identifier'
done
drill_case
RAW_DB_NAMES="plain_other" DBS="lesson3 $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "a plain extra name is probed" called 'PGDATABASE=plain_other'
check "and, not sharing, the old copy's files are removed" test ! -e "$FILES/$(stub_key $COPY)"

# The key is never SELECTed from somebody's table: the planner would evaluate their expression and
# partial indexes as us. It is COPYed out, a bare heap scan, after the table is checked to be plain heap.
drill_case
DBS="lesson3 $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "the probe reads the key with COPY" called 'COPY public.supporting_files_storage (storage_key, legacy_folder) TO STDOUT;'
check "the probe requires the built-in text type for the old folder" called "l.atttypid = 'text'::regtype"
check "the probe never SELECTs from the key table" not_called 'FROM public.supporting_files_storage'
check "the probe requires a heap table" called "c.relam = (SELECT oid FROM pg_am WHERE amname = 'heap')"
check "the probe passes the name as a literal (PGDATABASE)" called 'PGDATABASE=lesson3 postgres psql -X -q'
check "and never as -d, which psql would parse as a connection string" \
  bash -c '! grep -q -- "psql -X -q .* -d " <<<"$1"' _ "$CALLED"

# A key table with two keys, or none, names no folder: the files are kept.
drill_case
TWO_KEY_DBS=lesson3 DBS="lesson3 $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "two keys in another database: the drill passes" passed
check "two keys in another database: the files are kept" test -f "$FILES/$(stub_key $COPY)/old.pdf"
check "two keys in another database: explained" has "database 'lesson3' has more than one storage key"
drill_case
NO_KEY_DBS=lesson3 DBS="lesson3 $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "an empty key table in another database: the files are kept" test -f "$FILES/$(stub_key $COPY)/old.pdf"
check "an empty key table in another database: explained" has "database 'lesson3' has no valid supporting files storage key"

# An old folder that is not an OID names no folder anybody can vouch for: the files are kept.
drill_case
BAD_LEGACY_DBS=lesson3 DBS="lesson3 $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "an invalid old folder in another database: the files are kept" test -f "$FILES/$(stub_key $COPY)/old.pdf"
check "an invalid old folder in another database: explained" has "database 'lesson3' records an invalid old supporting files folder"

# Only the key's folder of a dropped database is removed; an old folder its app had not moved yet stays.
drill_case
mkdir -p "$FILES/12345"; printf 'not moved yet' >"$FILES/12345/old.pdf"
PENDING_DBS=$COPY PENDING_FOLDER=12345 DBS="lesson3 $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "a dropped copy with an unmoved old folder: the drill passes" passed
check "a dropped copy with an unmoved old folder: its key's folder is removed" test ! -e "$FILES/$(stub_key $COPY)"
check "a dropped copy with an unmoved old folder: the old folder is left" test -f "$FILES/12345/old.pdf"

# ⚑ Drop first, then check (review 2026-11-29): the copy's folder is read before the drop, but the other
# databases are listed only after it, so a clone made from the copy before the drop is in the list.
first_call() { grep -nF -- "$1" <<<"$CALLED" | head -n1 | cut -d: -f1; }
called_before() { local a b; a="$(first_call "$1")"; b="$(first_call "$2")"; [[ -n "$a" && -n "$b" && "$a" -lt "$b" ]]; }
drill_case
DBS="lesson3 $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "the copy's own folder is read before it is dropped" called_before "PGDATABASE=$COPY postgres" "DROP DATABASE \"$COPY\""
check "the other databases are listed only after the drop" called_before "DROP DATABASE \"$COPY\"" "ELSE 'unsupported|' END FROM pg_database"
check "and no name is left out of that list" called "ELSE 'unsupported|' END FROM pg_database;"
check "and probed only after the drop" called_before "DROP DATABASE \"$COPY\"" "PGDATABASE=lesson3 postgres"
# A copy sharing the key that was renamed to the dropped name after the drop is checked too (review
# 2026-11-29): the list leaves no name out, the dropped one's included.
drill_case
REAPPEARED_DBS=$COPY DBS="lesson3 $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "a database that took the dropped name: the drill passes" passed
check "a database that took the dropped name is probed after the drop" \
  bash -c 'sed -n "/DROP DATABASE \"$2\"/,/CREATE DATABASE/p" <<<"$1" | grep -q "PGDATABASE=$2 postgres"' _ "$CALLED" "$COPY"
check "a database that took the dropped name keeps the shared folder" test -f "$FILES/$(stub_key $COPY)/old.pdf"
check "a database that took the dropped name is named" has "'$COPY' uses the same folder"
# A clone created from the copy (it shares the key) is caught because it is listed after the drop.
drill_case
SHARED_KEY="$(stub_key $COPY)" SHARED_DBS="clone_of_copy $COPY" EXTRA_DBS=clone_of_copy DBS="lesson3 $COPY" \
  run_case "$ALL_TABLES" "$FULL_COUNTS"
check "a clone of the copy keeps its files" test -f "$FILES/$(stub_key $COPY)/old.pdf"
check "a clone of the copy is named" has "'clone_of_copy' uses the same folder"

# ⚑ The probe never waits forever on somebody's lock (review 2026-11-29): it holds the restore lock.
check "the probe bounds its lock wait" called "lock_timeout=10s"
check "the probe bounds each statement" called "statement_timeout=30s"
check "the probe bounds the connection" called "PGCONNECT_TIMEOUT=15"
drill_case
UNREADABLE_DB=lesson3 DBS="lesson3 $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "a probe that timed out on another database: the drill passes" passed
check "a probe that timed out on another database: the files are kept" test -f "$FILES/$(stub_key $COPY)/old.pdf"
check "a probe that timed out on another database: explained" has "the folder of 'lesson3' could not be read"

# A key table that is a view (or has row security) in somebody's database is never read through.
drill_case
UNSAFE_DBS=lesson3 DBS="lesson3 $COPY" run_case "$ALL_TABLES" "$FULL_COUNTS"
check "an unsafe key table is not trusted: the files are kept" test -f "$FILES/$(stub_key $COPY)/old.pdf"
check "an unsafe key table is explained" has "the folder of 'lesson3' could not be read"

prepare_case
run "" --undo
check "--undo with no restore is refused" has '--undo is possible after a swap'
journal accepted
run "no" --undo
check "--undo needs 'undo' typed" has 'nothing was changed'
check "an unconfirmed undo stops nothing" not_called 'stop app'
check "an unconfirmed undo leaves the state" state_is accepted

prepare_case
journal undo-backed-up undone=lesson3_undone_20261021T000000Z undoFrom=accepted
DBS="lesson3 lesson3_before_restore_20261021T000000Z" run "" --resume
check "resume of an undo swaps back" called 'RENAME TO "lesson3_undone_20261021T000000Z"'
check "resume of an undo re-allows connections to the previous database" called 'ALTER DATABASE "lesson3" ALLOW_CONNECTIONS true'
check "resume of an undo ends undone" state_is undone

# Both swaps must stop before startup if the cache cannot be emptied. Retain a readable artifact,
# then repair the fault and prove --resume clears it without repeating the database swap.
for scenario in restore:1 undo:1 restore:silent undo:silent; do
  direction="${scenario%:*}"; cache_failure="${scenario#*:}"
  prepare_case
  mkdir -p "$SANDBOX/cache"
  printf 'retained readable artifact' >"$SANDBOX/cache/stale.bin"
  if [[ "$direction" == restore ]]; then
    journal writers-stopped
    before_dbs="lesson3 lesson3_incoming_20261021T000000Z"
    after_dbs="lesson3 lesson3_before_restore_20261021T000000Z"
    stopped_state=swapped; final_state=provisional
  else
    journal undo-backed-up undone=lesson3_undone_20261021T000000Z undoFrom=accepted
    before_dbs="lesson3 lesson3_before_restore_20261021T000000Z"
    after_dbs="lesson3 lesson3_undone_20261021T000000Z"
    stopped_state=undo-swapped; final_state=undone
  fi
  CACHE_DELETE_FAIL="$cache_failure" CHECK_CACHE_EMPTY=1 DBS="$before_dbs" run "" --resume
  check "[$direction] cache deletion failure exits non-zero" failed
  check "[$direction] cache failure is reported" has 'could not empty the export cache'
  check "[$direction] failed deletion retains the readable artifact" test -r "$SANDBOX/cache/stale.bin"
  check "[$direction] cache failure preserves the resumable state" state_is "$stopped_state"
  check "[$direction] cache failure never starts the app" not_called 'up -d'
  check "[$direction] cache failure never reaches an app health check" not_called 'fetch('
  : >"$SANDBOX/calls"
  CHECK_CACHE_EMPTY=1 DBS="$after_dbs" run "" --resume
  check "[$direction] resume after cache repair succeeds" passed
  check "[$direction] resume clears the retained artifact" test ! -e "$SANDBOX/cache/stale.bin"
  check "[$direction] resume starts the app after invalidation" called 'up -d app'
  check "[$direction] resume does not swap again" not_called 'RENAME TO'
  check "[$direction] resume reaches its final state" state_is "$final_state"
done

prepare_case
journal swapped
run "" --resume
check "a missing cache directory remains harmless" passed
check "a missing cache directory permits startup" state_is provisional

prepare_case
mkdir -p "$SANDBOX/cache"
journal swapped
run "" --resume
check "an empty cache directory remains harmless" passed
check "an empty cache directory permits startup" state_is provisional

prepare_case
journal provisional
LOCK_HELD=1 run "" --confirm
check "a held lock refuses a second runner" has "another restore-db.sh is running"
check "a refused runner changes nothing" state_is provisional
run "" --confirm
check "every journal command takes the lock" called 'flock -n 9'
check "and the command proceeds once it is free" state_is accepted

# ── The REAL lock (design review 2026-10-21) ─────────────────────────────────────────────────────────
#
# ⚑ THE STUB ABOVE PROVES THE SCRIPT ASKS; ONLY THE KERNEL'S LOCK PROVES TWO RUNS CANNOT BOTH ENTER. The
# directory-with-a-PID lock this replaced let a second run remove a just-created, still-empty lock as
# "stale" and enter alongside the first (reproduced in review). macOS has no `flock`; CI's Ubuntu runner
# and the probe tools image do.
REAL_FLOCK="$(PATH=/usr/bin:/bin:/usr/sbin:/sbin command -v flock || true)"
if [[ -z "$REAL_FLOCK" ]]; then
  echo "SKIP the real restore lock — this host has no flock (CI runs it; on a Mac run this in the probe tools image)"
else
  prepare_case
  rm -f "$SANDBOX/home/bin/flock"; ln -s "$REAL_FLOCK" "$SANDBOX/home/bin/flock"
  journal provisional
  LOCKFILE="$SANDBOX/repo/out/ops/.restore.lock"
  # One process holds it (the lock command's own fork would otherwise keep it after the kill below).
  ( exec 9>"$LOCKFILE"; "$REAL_FLOCK" 9; exec sleep 30 ) & HOLDER=$!
  sleep 0.5
  run "" --confirm
  check "real lock: a second runner is refused while the first holds it" has "another restore-db.sh is running"
  check "real lock: the refused runner changed nothing" state_is provisional
  kill -KILL "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null
  check "real lock: the lock file outlives its holder" test -e "$LOCKFILE"
  run "" --confirm
  check "real lock: a killed holder leaves nothing to clear" state_is accepted
  # A slow resume holds the lock while a confirm starts: the confirm must be refused BY THE LOCK. (Without
  # a lock it would also fail — the state is not provisional — but with a different message, which is
  # why the check is on the message.)
  prepare_case
  rm -f "$SANDBOX/home/bin/flock"; ln -s "$REAL_FLOCK" "$SANDBOX/home/bin/flock"
  journal writers-stopped
  printf '\n' >"$SANDBOX/answer"
  slow_run() { # output-file args…
    local out="$1"; shift
    env -i HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" PATH="/usr/bin:/bin" CALLS="$SANDBOX/calls" \
      DBS="lesson3 lesson3_incoming_20261021T000000Z" RESTORE_APP_WAIT_SECONDS=5 SLOW=1 \
      bash "$RESTORE" "$@" <"$SANDBOX/answer" >"$out" 2>&1
  }
  slow_run "$SANDBOX/o1" --resume & A=$!
  sleep 1
  slow_run "$SANDBOX/o2" --confirm; EB=$?
  wait "$A"; EA=$?
  OUTPUT="$(cat "$SANDBOX/o2")"
  check "real lock: the first run completes" test "$EA" -eq 0
  check "real lock: a run started meanwhile is refused" test "$EB" -ne 0
  check "real lock: the other is told why" has "another restore-db.sh is running"

  # ⚑ #848 (review 2026-12-15): an update or a go-back holds the lock for its whole run and hands it to the
  # restore that goes back (RESTORE_LOCK_INHERITED=1, descriptor 9). The restore uses that lock; any other
  # restore is refused meanwhile; and the variable alone, without the lock on descriptor 9, gets nothing.
  # inherited_run <file> args…: restore-db.sh with descriptor 9 open on <file> and locked, as update.sh runs it.
  inherited_run() {
    local target="$1"; shift
    exec 9>>"$target"
    "$REAL_FLOCK" -n 9 || { exec 9>&-; return 1; }
    RESTORE_LOCK_INHERITED=1 run "" "$@"
    exec 9>&-
  }
  prepare_case
  rm -f "$SANDBOX/home/bin/flock"; ln -s "$REAL_FLOCK" "$SANDBOX/home/bin/flock"
  journal provisional
  inherited_run "$SANDBOX/repo/out/ops/.restore.lock" --confirm
  check "inherited lock: the restore runs under the lock its caller holds" passed
  check "inherited lock: and does its work" state_is accepted
  prepare_case
  rm -f "$SANDBOX/home/bin/flock"; ln -s "$REAL_FLOCK" "$SANDBOX/home/bin/flock"
  journal provisional
  ( exec 9>"$SANDBOX/repo/out/ops/.restore.lock"; "$REAL_FLOCK" 9; exec sleep 30 ) & HOLDER=$!
  sleep 0.5
  run "" --confirm
  check "inherited lock: a restore started while an update holds the lock is refused" has "another restore-db.sh is running"
  inherited_run "$SANDBOX/not-the-lock" --confirm
  check "inherited lock: the variable without the lock on descriptor 9 is refused" has "missing the restore lock the update holds"
  check "inherited lock: and changes nothing" state_is provisional
  kill -KILL "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null
fi

# ─── Going back (#848): the previous release restores its own plain go-back copy ────────────────────
GO_BACK_COPY_NAME=lesson3-go-back-20261213T112850Z.tar
go_back_case() { # layout: go-back | raw | pooled
  prepare_case
  # Going back needs neither age nor the recovery key.
  rm "$SANDBOX/home/bin/age"
  mkdir -p "$SANDBOX/go-back/parts"
  printf 'plain dump' >"$SANDBOX/go-back/parts/database.dump"
  tar -cf "$SANDBOX/go-back/parts/supporting-files.tar" -T /dev/null
  printf '' >"$SANDBOX/go-back/parts/supporting-files-v1.tsv"
  COPY="$SANDBOX/go-back/$GO_BACK_COPY_NAME"
  case "$1" in
    go-back) tar -cf "$COPY" -C "$SANDBOX/go-back/parts" database.dump supporting-files.tar ;;
    raw) printf 'plain dump' >"$COPY" ;;
    pooled) tar -cf "$COPY" -C "$SANDBOX/go-back/parts" database.dump supporting-files-v1.tsv ;;
  esac
}
go_back() { IDENTITY="$SANDBOX/no-such-key" run "" --go-back "$COPY" "$@"; }

go_back_case go-back
run "" --can-go-back
check "--can-go-back says this release can go back" passed
check "--can-go-back touches nothing" test ! -s "$SANDBOX/calls"

for extra in '--into lesson3_restore_check' '--into lesson3' '--check-plan 5' '--resume'; do
  go_back_case go-back
  # shellcheck disable=SC2086
  go_back $extra
  check "--go-back refuses other options ($extra)" has 'takes only the go-back copy'
  check "--go-back with other options leaves no journal ($extra)" no_journal
done

for layout in raw pooled; do
  go_back_case "$layout"
  go_back
  check "a go-back copy in the $layout layout is refused" has 'not in the go-back format'
  check "the refused $layout copy creates no database" not_called 'CREATE DATABASE'
  check "the refused $layout copy leaves no journal" no_journal
done

go_back_case go-back
DBS="lesson3 lesson3_incoming_*" go_back
check "going back runs without age or the recovery key" passed
check "going back asks nobody" lacks "Type the backup's date"
check "going back checks the copy against the installed migrations" has 'backup has 3 of the installed migrations; 0 to apply'
check "going back swaps in the copy" called 'RENAME TO "lesson3_before_restore_'
check "going back is accepted once its check passes" state_is accepted
check "the journal marks it as a go-back" grep -q '"goBack": "1"' "$SANDBOX/repo/out/ops/restore-journal.json"
check "the journal names the copy" grep -qF "\"backup\": \"$COPY\"" "$SANDBOX/repo/out/ops/restore-journal.json"
check "going back keeps the newer database" has "The newer version's database is kept as"
check "going back leaves the copy itself alone" test -f "$COPY"
run "undo" --undo
check "--undo of a go-back is refused" has 'went back to the previous version'
check "--undo of a go-back renames nothing more" test "$(grep -c 'RENAME TO' "$SANDBOX/calls")" -eq 2
check "--undo of a go-back keeps the journal" state_is accepted
run "" --status
check "--status explains the go-back" has "holds the newer version's database"

# An earlier finished restore (an earlier go-back) does not block going back; it is kept.
for s in provisional accepted undone; do
  go_back_case go-back
  journal "$s" previousOid=12345
  DBS="lesson3 lesson3_incoming_*" go_back
  check "going back after a $s restore succeeds" state_is accepted
  check "the $s restore's journal is kept" test -f "$SANDBOX/repo/out/ops/restore-retained/20261021T000000Z.json"
done
go_back_case go-back
journal checked
go_back
check "going back during an unfinished restore is refused" has 'already in progress'
check "that refusal changes nothing" not_called 'CREATE DATABASE'

# A finished go-back is never confirmed by anybody, so it must not block a later restore of any kind.
# The newer version's database it fenced is kept, with its journal, in restore-retained/.
for kind in terminal browser; do
  prepare_case
  journal accepted goBack=1 previousOid=12345
  cp "$SANDBOX/repo/out/ops/restore-journal.json" "$SANDBOX/go-back-journal"
  if [[ "$kind" == terminal ]]; then
    RESTORE_TEST_INTERRUPT_AFTER=staging live ""
  else
    RESTORE_TEST_INTERRUPT_AFTER=staging second_restore
  fi
  check "a $kind restore after a finished go-back is not refused" lacks 'already in progress'
  check "it supersedes the go-back's journal" grep -q '"supersedes": "20261021T000000Z"' "$SANDBOX/repo/out/ops/restore-journal.json"
  check "the go-back's journal is kept, word for word" cmp -s "$SANDBOX/go-back-journal" \
    "$SANDBOX/repo/out/ops/restore-retained/20261021T000000Z.json"
  check "the newer version's database stays" not_called 'DROP DATABASE "lesson3_before_restore_20261021T000000Z"'
done
# Only a finished go-back: an accepted restore from the terminal still waits for --discard-previous.
prepare_case
journal accepted
live ""
check "an accepted terminal restore (not a go-back) still blocks a new one" has 'already in progress'

# ⚑ R6 (review 2026-12-16): a go-back copy may hold no account at all, a commissioned school server updated
# before its first administrator was created. It is this server's own database, so going back goes on
# (a drill of such a backup still fails, above).
go_back_case go-back
COUNTS_FIXTURE=$'lesson_bundle_versions 0\nlesson_plans 0\nmessages 0\nsubject_grades 0\nsubjects 0\nusers 0' \
  DBS="lesson3 lesson3_incoming_*" go_back
check "going back to a copy with no account yet succeeds" state_is accepted
check "and says the copy was taken before the first administrator" has 'taken before the first administrator was created'
check "and does not fail it" lacks 'FAIL  users = 0'

# ⚑ R5 (review 2026-12-17): the newer version may have changed how its database records its files folder
# (a key table this older release cannot read). Going back must not depend on that schema: it goes on,
# keeps the newer database, and records its folder as unknown, so no later step deletes those files.
for layout in UNSAFE_DBS TWO_KEY_DBS NO_KEY_DBS BAD_LEGACY_DBS; do
  go_back_case go-back
  printf -v "$layout" '%s' lesson3
  DBS="lesson3 lesson3_incoming_*" go_back
  unset "$layout"
  check "going back from a newer files layout ($layout) succeeds" state_is accepted
  check "it says the newer files are kept ($layout)" has "its database and files are kept as they are"
  check "it records the newer folder as unknown ($layout)" grep -q '"previousFolder": ""' "$SANDBOX/repo/out/ops/restore-journal.json"
  # Later, the newer database (fenced since the swap) is discarded: its files must stay.
  previous_db="$(sed -n 's/^  "previous": "\(.*\)",$/\1/p' "$SANDBOX/repo/out/ops/restore-journal.json")"
  DBS="lesson3 $previous_db" BLOCKED_DBS="$previous_db" run "$previous_db" --discard-previous
  check "discarding the newer database later drops it ($layout)" called "DROP DATABASE \"$previous_db\""
  check "discarding the newer database later keeps its files ($layout)" has 'kept the supporting files of'
done
# Every other live restore still refuses a live database whose folder it cannot read.
prepare_case
UNSAFE_DBS=lesson3 live ""
check "a live restore (not a go-back) still refuses an unreadable live files folder" has "could not find the live database's supporting files folder"

# ⚑ R2 (review 2026-12-18): a power cut skips the EXIT trap and leaves the scratch folder with the unpacked
# dump in TMPDIR. The run that carries on (under the restore lock) removes it before making its own, so
# there is never a second copy beside it. Cut once the dump is unpacked (no journal yet), and once the
# copy is staging (the journal says --resume, which reverses it).
scratch_entries() { find "$SANDBOX/tmp" -mindepth 1 -maxdepth 1 | wc -l; }
scratch_holds_dump() { compgen -G "$SANDBOX/tmp/lesson3-restore-*/database.dump" >/dev/null; }
for cut in unpacked staging; do
  go_back_case go-back
  RESTORE_TEST_INTERRUPT_AFTER="$cut" DBS="lesson3 lesson3_incoming_*" go_back
  check "a go-back cut once $cut stops dead" test "$EXIT" -eq 137
  check "a go-back cut once $cut leaves its dump in one scratch folder" scratch_holds_dump
  check "a go-back cut once $cut leaves only that folder" test "$(scratch_entries)" -eq 1
  if [[ "$cut" == staging ]]; then
    run "" --resume
    check "--resume after a cut once $cut reverses it" passed
    check "--resume after a cut once $cut removes the scratch folder" test "$(scratch_entries)" -eq 0
    # Restore ids are to the second; after a real power cut the next one is always later.
    sleep 1
  fi
  DBS="lesson3 lesson3_incoming_*" go_back
  check "the same go-back after a cut once $cut succeeds" state_is accepted
  check "the same go-back after a cut once $cut leaves no scratch folder" test "$(scratch_entries)" -eq 0
done
# The fixed name is never followed: a symbolic link put there is removed, not what it points to.
go_back_case go-back
mkdir "$SANDBOX/elsewhere"
printf 'keep\n' >"$SANDBOX/elsewhere/keep"
ln -s "$SANDBOX/elsewhere" "$SANDBOX/tmp/lesson3-restore-$(cd "$SANDBOX/repo" && pwd -P | sha256sum | cut -c1-16)"
DBS="lesson3 lesson3_incoming_*" go_back
check "a go-back with a link at its scratch name succeeds" state_is accepted
check "it leaves what the link pointed to alone" test "$(ls -A "$SANDBOX/elsewhere")" == keep
check "it leaves no scratch folder or link" test "$(scratch_entries)" -eq 0
# A drill restore takes the same lock and reclaims the same way.
prepare_case
mkdir "$SANDBOX/tmp/lesson3-restore-$(cd "$SANDBOX/repo" && pwd -P | sha256sum | cut -c1-16)"
printf 'left by a cut' >"$SANDBOX/tmp/lesson3-restore-$(cd "$SANDBOX/repo" && pwd -P | sha256sum | cut -c1-16)/backup.dump"
run_case "$ALL_TABLES" "$FULL_COUNTS"
check "a drill after a cut restore succeeds" passed
check "a drill after a cut restore leaves no scratch folder" test "$(scratch_entries)" -eq 0

# ⚑ R4 (review 2026-12-17): nobody watches a go-back, so nothing in it waits for ever on a container.
# After the swap: a start of the app that never returns (Compose waiting on a migration that hangs), and a
# probe that never answers. Both fail in time, and --resume completes the go-back once they work.
for hang in UP_HANGS=app PROBE_HANGS=1; do
  go_back_case go-back
  started_at=$SECONDS
  printf -v "${hang%%=*}" '%s' "${hang#*=}"
  DBS="lesson3 lesson3_incoming_*" RESTORE_START_SECONDS=2 go_back
  unset "${hang%%=*}"
  check "a go-back whose start hangs ($hang) is given up on in time" test $((SECONDS - started_at)) -lt 45
  check "a go-back whose start hangs ($hang) fails" failed
  check "a go-back whose start hangs ($hang) has swapped and is not accepted" test "$(jstate)" != accepted
  if [[ "$hang" == PROBE_HANGS=1 ]]; then
    # ⚑ R6 (review 2026-12-17): its check failed after the swap. --undo refuses a go-back, so the
    # message must not offer it: it names ARES.
    check "a go-back whose check failed after the swap says to call ARES" has 'Call ARES.'
    check "a go-back whose check failed after the swap does not offer --undo" lacks 'To put it back: scripts/restore-db.sh --undo'
    run "" --status
    check "--status of that go-back says to call ARES" has 'Call ARES.'
    check "--status of that go-back does not offer --undo" lacks 'next: --undo puts the previous database back'
  fi
  run "" --resume
  check "--resume completes it once the start works ($hang)" state_is accepted
done
# Before the swap: migrating the staged copy, and starting the PDF converter for its check. Both fail in
# time, drop the staged copy and leave the live database as it was.
for hang in MIGRATE_HANGS=1 UP_HANGS=gotenberg; do
  go_back_case go-back
  started_at=$SECONDS
  printf -v "${hang%%=*}" '%s' "${hang#*=}"
  DBS="lesson3 lesson3_incoming_*" RESTORE_START_SECONDS=2 go_back
  unset "${hang%%=*}"
  check "a go-back whose staged step hangs ($hang) is given up on in time" test $((SECONDS - started_at)) -lt 45
  check "a go-back whose staged step hangs ($hang) fails" failed
  check "a go-back whose staged step hangs ($hang) swaps nothing" not_called 'RENAME TO'
  check "a go-back whose staged step hangs ($hang) says the live database was not changed" has 'the live database was not changed'
done

# ⚑ R2 (review 2026-12-16): the restore lock protects only a RUNNING update or go-back. One that a power
# cut stopped holds nothing, but its go-back copy would later replace whatever a restore puts live now,
# and the work saved after it. While such a record is open, every restore that takes the lock is refused.
# pending_update <phase> [go-back]: an unfinished update in that phase, with a go-back copy or without.
pending_update() {
  mkdir -p "$SANDBOX/repo/.update-pending"
  printf '%s\n' "$1" >"$SANDBOX/repo/.update-pending/phase"
  if [[ "${2:-}" == go-back ]]; then
    printf '%s\n' "/var/lib/lesson3-update/go-back/$GO_BACK_COPY_NAME" >"$SANDBOX/repo/.update-pending/go-back"
  fi
}
blocked_run() { # kind
  case "$1" in
    confirm) run "" --confirm ;;
    undo) run undo --undo ;;
    live) live "" ;;
    drill) run_case "$ALL_TABLES" "$FULL_COUNTS" ;;
    discard) run "" --discard-previous ;;
  esac
}
for pending in update-copied update-activating update-publishing update-going-back update-restoring update-restored go-back-pending; do
  for kind in confirm undo live drill discard; do
    prepare_case
    journal provisional
    case "$pending" in
      go-back-pending) mkdir "$SANDBOX/repo/.go-back-pending"; echo restoring >"$SANDBOX/repo/.go-back-pending/phase" ;;
      *) pending_update "${pending#update-}" go-back ;;
    esac
    cp "$SANDBOX/repo/out/ops/restore-journal.json" "$SANDBOX/journal-before"
    blocked_run "$kind"
    check "$kind during an unfinished $pending is refused" failed
    check "$kind during an unfinished $pending says to finish it first" has 'has not finished'
    check "$kind during an unfinished $pending changes nothing" cmp -s "$SANDBOX/journal-before" "$SANDBOX/repo/out/ops/restore-journal.json"
    check "$kind during an unfinished $pending touches no database" not_called 'RENAME TO'
    check "$kind during an unfinished $pending creates no database" not_called 'CREATE DATABASE'
  done
done
# Fail closed: an update record this login cannot read (root's alone on a school server) blocks too.
if [[ "$(id -u)" != 0 ]]; then
  prepare_case
  journal provisional
  pending_update copied go-back
  chmod 0000 "$SANDBOX/repo/.update-pending"
  run "" --confirm
  chmod 0755 "$SANDBOX/repo/.update-pending"
  check "a restore during an update it cannot read is refused" has 'has not finished'
  check "and changes nothing" state_is provisional
fi
# An update that can no longer go back by itself does not block: without a go-back copy (the restore a
# technician is told to make by hand), or once it is open to people.
for pending in activating-without-copy opening-with-copy; do
  prepare_case
  journal provisional
  if [[ "$pending" == activating-without-copy ]]; then pending_update activating; else pending_update opening go-back; fi
  run "" --confirm
  check "a restore during an update $pending goes on" state_is accepted
done
# The restore an update or a go-back runs itself, under the lock it hands down, goes on.
go_back_case go-back
pending_update restoring go-back
exec 9>>"$SANDBOX/repo/out/ops/.restore.lock"
RESTORE_LOCK_INHERITED=1 DBS="lesson3 lesson3_incoming_*" go_back
exec 9>&-
check "the go-back's own restore, under the inherited lock, goes on" state_is accepted

echo "restore-db: $pass passed, $fail failed"
[[ "$fail" -eq 0 ]]
