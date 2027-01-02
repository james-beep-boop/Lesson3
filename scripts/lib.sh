#!/usr/bin/env bash
#
# Shared helpers for the Lesson3 ops scripts (backup-db.sh, restore-db.sh, deploy.sh, heartbeat.sh).
# SOURCED, not executed: `source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"`. Keeps the safety-critical
# .env parsing, the cron PATH, and the repo-root cd in ONE place.

# Cron runs with a minimal PATH; make user-local binaries (age, rclone) and common dirs reachable.
# ~/bin is added only when HOME is set: a service started without a user has no HOME, and an empty
# one would put /bin first.
export PATH="${HOME:+$HOME/bin:}/usr/local/bin:/usr/bin:/bin:$PATH"

# cd to the repo root (this file lives in scripts/, so the root is one level up). Overridable via
# BACKUP_REPO_DIR. Doing it here means every ops script reads `.env` and runs compose from the right cwd.
REPO_DIR="${BACKUP_REPO_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$REPO_DIR"

# Free space in KiB on the filesystem holding a path (backup-db.sh's space checks, restore-db.sh's staging).
free_kb() { df -Pk "$1" | awk 'NR==2 {print $4}'; }

# Read ONE key from .env WITHOUT sourcing it — a value with spaces or a stray word would otherwise be run
# as a shell command. Precedence: an already-set environment variable wins over the .env value;
# surrounding single/double quotes are stripped. Must be called from the repo root (lib.sh cd's there).
env_get() {
  local k="$1"; local v="${!k:-}"
  if [[ -z "$v" && -f .env ]]; then
    v="$(grep -E "^${k}=" .env | tail -n1 | cut -d= -f2-)"
    v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"
  fi
  printf '%s' "$v"
}

# The application and recovery tools use the same named volume. Each database's files are in
# supporting-files/<its storage key>, a random UUID kept in the database's one-row table
# supporting_files_storage, so the folder follows the database through a rename, a dump and a restore.
# Why one key per database, and what keeps two databases out of one folder: the ⚑ note in
# app/src/lib/supportingFileStorage.ts. A database from before storage keys still has its files in
# supporting-files/<its OID>; the migration records that folder and the app moves it to the key's.
STORAGE_KEY_RE='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'

# Database names restore-db.sh will put into SQL: a plain identifier, so a name read from pg_database can
# never be quoted SQL. It is checked inside the catalog query itself (restore-db.sh), so a name with a
# newline or other odd bytes never reaches a line-based list at all. Other names are refused.
PLAIN_DB_NAME_RE='^[A-Za-z_][A-Za-z0-9_]{0,62}$'

# ⚑ NEVER TRUST THE END OF THIS COMMAND'S OUTPUT (2027-01-02): Docker can drop the last part of it when the
# container stops, and still exit 0. Whoever reads a stream from here must check that it is complete
# (backup-db.sh compares every file's size and SHA-256), or have the container write a file instead
# (SUPPORTING_FILES_MOUNT, go-back-steps.sh).
unset SUPPORTING_FILES_MOUNT
supporting_files_volume() { # folder (a storage key, or an OID from before storage keys), command, args…
  local folder="$1" command="$2"
  local -a mount=()
  # A folder of root's for the container to write in, as root, at /lesson3-copy.
  [[ -z "${SUPPORTING_FILES_MOUNT:-}" ]] || mount=(--user 0:0 -v "$SUPPORTING_FILES_MOUNT:/lesson3-copy")
  [[ "$folder" =~ $STORAGE_KEY_RE || "$folder" =~ ^[0-9]+$ ]] \
    || { echo "Invalid supporting files folder '$folder'" >&2; return 1; }
  docker compose run --rm --no-deps -T "${mount[@]}" --entrypoint sh app -ec \
    'dir="${ARTIFACT_CACHE_DIR:-/var/cache/lesson3}/supporting-files/$1"; '"$command" sh "$folder" "${@:3}"
}

# Prints "<folder> <legacy>" for database $2, connecting as user $1. The folder is the storage key, or
# the OID if the database has no supporting_files_storage table yet (a database from before storage
# keys). <legacy> is the old `<oid>` folder the migration recorded while the app has not yet moved it
# (its files are there until then), else `-`. Fails rather than guess: no valid key, more than one, an
# old folder that is not an OID, or a key table that is not a plain table.
# The name is a literal database name (PGDATABASE, never parsed as a connection string) and appears in
# no SQL, so any name works, such as an operator's BACKUP_DB_NAME=lesson3-school.
#
# ⚑ THIS MAY READ A DATABASE SOMEBODY ELSE OWNS (restore-db.sh checks every database for a shared folder),
# AS A SUPERUSER, SO IT MUST RUN NONE OF THEIR CODE. A SELECT would: their supporting_files_storage could
# be a view or have row security, and even a plain table's expression or partial indexes are evaluated
# by the planner. So the key is never SELECTed. It is read with `COPY <table> (…) TO STDOUT`, which
# PostgreSQL runs as a bare heap scan (no planner, no indexes, no rules, no triggers), printing the
# values with the built-in uuid and text output functions. That holds only for an ordinary heap table
# without row security whose storage_key is the built-in uuid type and legacy_folder the built-in text
# type, so those are checked first, with the table locked so it cannot be swapped between the check and
# the read; anything else is refused. Only pg_catalog is on the search path, so nothing of theirs can
# stand in for a system name.
#
# ⚑ AND IT MUST NOT WAIT FOREVER. Somebody's open transaction can hold a lock on their table, and
# restore-db.sh probes while it holds the restore lock, so an endless wait would block every restore
# command, --resume included. lock_timeout and statement_timeout bound the read, PGCONNECT_TIMEOUT the
# connection; a probe that times out fails, and restore-db.sh then keeps the files it could not vouch for.
supporting_files_folder() { # db-user db-name
  local out kinds kind oid rows key legacy
  [[ -n "$2" ]] || { echo "no database name given" >&2; return 1; }
  out="$(docker compose exec -T \
    -e PGOPTIONS='-c search_path=pg_catalog -c lock_timeout=10s -c statement_timeout=30s' \
    -e PGCONNECT_TIMEOUT=15 -e "PGDATABASE=$2" postgres \
    psql -X -q -U "$1" -tA -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SELECT to_regclass('public.supporting_files_storage') IS NOT NULL AS has_table, oid AS db_oid
  FROM pg_database WHERE datname = current_database() \gset
\if :has_table
LOCK TABLE public.supporting_files_storage IN ACCESS SHARE MODE;
SELECT COALESCE(c.relkind = 'r' AND c.relam = (SELECT oid FROM pg_am WHERE amname = 'heap')
    AND NOT c.relrowsecurity AND a.atttypid = 'uuid'::regtype AND l.atttypid = 'text'::regtype, false) AS plain
  FROM pg_class c
  LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'storage_key' AND NOT a.attisdropped
  LEFT JOIN pg_attribute l ON l.attrelid = c.oid AND l.attname = 'legacy_folder' AND NOT l.attisdropped
  WHERE c.oid = to_regclass('public.supporting_files_storage') \gset
\if :plain
SELECT 'key|' || :'db_oid';
COPY public.supporting_files_storage (storage_key, legacy_folder) TO STDOUT;
\else
SELECT 'unsafe|';
\endif
\else
SELECT 'oid|' || :'db_oid';
\endif
COMMIT;
SQL
  )" || { echo "could not read the supporting files folder of database '$2'" >&2; return 1; }
  kinds="$(printf '%s\n' "$out" | grep -E '^(key|oid|unsafe)\|' || true)"
  # COPY's text format: the key, a tab, then the old folder or \N for none.
  rows="$(printf '%s\n' "$out" | grep -E "${STORAGE_KEY_RE%\$}"$'\t' || true)"
  [[ "$kinds" != *$'\n'* ]] || { echo "database '$2': unexpected answer from the folder probe" >&2; return 1; }
  IFS='|' read -r kind oid <<<"$kinds"
  case "$kind" in
    key)
      [[ -n "$rows" ]] || { echo "database '$2' has no valid supporting files storage key" >&2; return 1; }
      [[ "$rows" != *$'\n'* ]] || { echo "database '$2' has more than one storage key" >&2; return 1; }
      key="${rows%%$'\t'*}"; legacy="${rows#*$'\t'}"
      [[ "$legacy" != '\N' ]] || legacy=-
      [[ "$legacy" == - || "$legacy" =~ ^[0-9]+$ ]] \
        || { echo "database '$2' records an invalid old supporting files folder" >&2; return 1; }
      ;;
    oid) key="$oid"; legacy=- ;;
    unsafe) echo "database '$2': supporting_files_storage is not a plain key table; not read" >&2; return 1 ;;
    *) echo "database '$2' has no valid supporting files storage key" >&2; return 1 ;;
  esac
  [[ "$key" =~ $STORAGE_KEY_RE || ( "$kind" == oid && "$key" =~ ^[0-9]+$ ) ]] \
    || { echo "database '$2' has no valid supporting files storage key" >&2; return 1; }
  printf '%s %s' "$key" "$legacy"
}
