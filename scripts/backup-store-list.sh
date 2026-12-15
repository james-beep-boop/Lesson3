#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
store="$root/deploy/backup-store"
compose=(docker compose --project-directory "$store" -f "$store/compose.yaml")
if [[ -f "$store/.env" ]]; then compose+=(--env-file "$store/.env"); fi
if [[ $# == 0 ]]; then
  exec "${compose[@]}" exec -T store node admin.mjs list
fi
if [[ $# != 2 || $1 != --remove || ! $2 =~ ^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$ ]]; then
  echo "Usage: $0 [--remove INSTALLATION_ID]" >&2
  exit 2
fi

printf 'This will remove all stored backups and the login for %s.\n' "$2" >&2
printf 'Type the school code to confirm: ' >&2
IFS= read -r school_code
printf '%s\n' "$school_code" | "${compose[@]}" exec -T store node admin.mjs remove "$2"
