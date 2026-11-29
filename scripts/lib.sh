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

supporting_files_volume() { # folder (a storage key, or an OID from before storage keys), shell command
  local folder="$1" command="$2"
  [[ "$folder" =~ $STORAGE_KEY_RE || "$folder" =~ ^[0-9]+$ ]] \
    || { echo "Invalid supporting files folder '$folder'" >&2; return 1; }
  docker compose run --rm --no-deps -T --entrypoint sh app -ec \
    'dir="${ARTIFACT_CACHE_DIR:-/var/cache/lesson3}/supporting-files/$1"; '"$command" sh "$folder"
}

# Prints the supporting files folder of database $2, connecting as user $1: its storage key, or its OID
# if it has no supporting_files_storage table yet (a database from before storage keys). Fails if the
# table is there without exactly one valid key, rather than guess a folder.
supporting_files_folder() { # db-user db-name
  local psql=(docker compose exec -T postgres psql -U "$1" -d "$2" -tA -v ON_ERROR_STOP=1 -c)
  local found key
  found="$("${psql[@]}" "SELECT to_regclass('public.supporting_files_storage') IS NOT NULL, oid
    FROM pg_database WHERE datname = current_database();")" || return 1
  case "$found" in
    't|'*)
      key="$("${psql[@]}" 'SELECT storage_key FROM supporting_files_storage;')" || return 1
      [[ "$key" =~ $STORAGE_KEY_RE ]] \
        || { echo "database '$2' has no valid supporting files storage key" >&2; return 1; }
      printf '%s' "$key" ;;
    'f|'*)
      [[ "${found#f|}" =~ ^[0-9]+$ ]] || return 1
      printf '%s' "${found#f|}" ;;
    *) echo "could not read the supporting files folder of database '$2'" >&2; return 1 ;;
  esac
}
