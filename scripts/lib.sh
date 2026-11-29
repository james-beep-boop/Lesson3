#!/usr/bin/env bash
#
# Shared helpers for the Lesson3 ops scripts (backup-db.sh, restore-db.sh, deploy.sh, heartbeat.sh).
# SOURCED, not executed: `source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"`. Keeps the safety-critical
# .env parsing, the cron PATH, and the repo-root cd in ONE place.

# Cron runs with a minimal PATH; make user-local binaries (age, rclone) and common dirs reachable.
export PATH="$HOME/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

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
# supporting-files/<its OID>; the app moves that folder to the key's on its first start.
STORAGE_KEY_RE='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'

# Database names this tooling will put into SQL or a connection: a plain identifier, so a name read from
# pg_database can never be quoted SQL or a `key=value` connection string. Other names are refused.
PLAIN_DB_NAME_RE='^[A-Za-z_][A-Za-z0-9_]{0,62}$'

supporting_files_volume() { # folder (a storage key, or an OID from before storage keys), command, args…
  local folder="$1" command="$2"
  [[ "$folder" =~ $STORAGE_KEY_RE || "$folder" =~ ^[0-9]+$ ]] \
    || { echo "Invalid supporting files folder '$folder'" >&2; return 1; }
  docker compose run --rm --no-deps -T --entrypoint sh app -ec \
    'dir="${ARTIFACT_CACHE_DIR:-/var/cache/lesson3}/supporting-files/$1"; '"$command" sh "$folder" "${@:3}"
}

# Prints "<folder> <oid>" for database $2, connecting as user $1. The folder is the storage key, or the
# OID if the database has no supporting_files_storage table yet (a database from before storage keys).
# Fails rather than guess: no valid key, more than one, or a name that is not a plain table.
#
# ⚑ THIS MAY READ A DATABASE SOMEBODY ELSE OWNS (restore-db.sh checks every database for a shared folder),
# AS A SUPERUSER, SO IT MUST NOT RUN THEIR CODE. Their supporting_files_storage could be a view, or have
# row security, whose functions would run with our privileges; a search_path could put their objects
# before the system's. So: only pg_catalog is on the path; the table is locked first, so it cannot be
# swapped between the check and the read; and the key is read only from an ordinary table, without row
# security, whose storage_key is the built-in uuid type. Anything else is refused.
supporting_files_folder() { # db-user db-name
  local out line kind folder oid
  [[ "$2" =~ $PLAIN_DB_NAME_RE ]] || { echo "refusing to read database name '$2'" >&2; return 1; }
  out="$(docker compose exec -T -e PGOPTIONS='-c search_path=pg_catalog' postgres \
    psql -X -q -U "$1" -d "$2" -tA -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SELECT to_regclass('public.supporting_files_storage') IS NOT NULL AS has_table, oid AS db_oid
  FROM pg_database WHERE datname = current_database() \gset
\if :has_table
LOCK TABLE public.supporting_files_storage IN ACCESS SHARE MODE;
SELECT COALESCE(c.relkind = 'r' AND NOT c.relrowsecurity AND a.atttypid = 'uuid'::regtype, false) AS plain
  FROM pg_class c
  LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'storage_key' AND NOT a.attisdropped
  WHERE c.oid = to_regclass('public.supporting_files_storage') \gset
\if :plain
SELECT 'key|' || storage_key::text || '|' || :'db_oid' FROM public.supporting_files_storage;
\else
SELECT 'unsafe|';
\endif
\else
SELECT 'oid|' || :'db_oid' || '|' || :'db_oid';
\endif
COMMIT;
SQL
  )" || { echo "could not read the supporting files folder of database '$2'" >&2; return 1; }
  out="$(printf '%s\n' "$out" | grep -E '^(key|oid|unsafe)\|' || true)"
  line="${out%%$'\n'*}"
  [[ "$line" == "$out" ]] || { echo "database '$2' has more than one storage key" >&2; return 1; }
  IFS='|' read -r kind folder oid <<<"$line"
  case "$kind" in
    key) [[ "$folder" =~ $STORAGE_KEY_RE ]] ;;
    oid) [[ "$folder" =~ ^[0-9]+$ ]] ;;
    unsafe) echo "database '$2': supporting_files_storage is not a plain key table; not read" >&2; return 1 ;;
    *) false ;;
  esac && [[ "$oid" =~ ^[0-9]+$ ]] \
    || { echo "database '$2' has no valid supporting files storage key" >&2; return 1; }
  printf '%s %s' "$folder" "$oid"
}
