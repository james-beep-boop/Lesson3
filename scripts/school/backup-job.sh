#!/usr/bin/env bash
# One request per socket connection. Only the records defined here reach the app.
{ set +xa; } 2>/dev/null
set -euo pipefail
trap '' PIPE
unset PASSWORD request AGE_OUTPUT
export LC_ALL=C
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/lib.sh
source "$script_dir/lib.sh"
# shellcheck source=scripts/lib/backup-common.sh
source "$script_dir/lib/backup-common.sh"
# shellcheck source=scripts/lib/backup-password.sh
source "$script_dir/lib/backup-password.sh"

reply() { printf '%s\t%s\n' "$1" "$2" || true; }
fail() { reply result "$1"; exit 1; }
[[ "$(env_get BACKUP_BROWSER_CONTROL)" == 1 ]] || fail refused

# Read to EOF after the app half-closes its socket. A NUL, limit hit, or timeout is an invalid frame.
read_status=0
IFS= read -r -d '' -n 2048 -t 5 request || read_status=$?
[[ "$read_status" == 1 ]] || fail refused
file_re='[a-zA-Z0-9_][a-zA-Z0-9_.+-]*-[0-9]{8}T[0-9]{6}Z(-[a-zA-Z0-9_.+-]+)?\.dump\.age'
id_re="^(disk|usb|remote)/(daily|weekly|monthly|premigrate)/($file_re)$"
case "$request" in
  $'backup-now\n') job=backup-now ;;
  $'list\n') job=list ;;
  'check '*$'\n'*$'\n')
    job=check
    id="${request%%$'\n'*}"; id="${id#check }"
    PASSWORD="${request#*$'\n'}"; PASSWORD="${PASSWORD%$'\n'}"
    [[ "${#id}" -le 275 && "$id" != *..* && "$id" =~ $id_re &&
      "${#PASSWORD}" -ge 1 && "${#PASSWORD}" -le 1024 && "$PASSWORD" != *[$'\001'-$'\037'$'\177']* ]] \
      || fail refused
    ;;
  *) fail refused ;;
esac
unset request
exec </dev/null

if [[ "$job" == backup-now ]]; then
  reply progress backup
  "$BASH" "$script_dir/backup-db.sh" --browser || fail backup-failed
  exit 0
fi

# The same lock used by backup-db.sh protects the list and the selected backup from retention.
record_dir="$REPO_DIR/out/ops/backup"
mkdir -p "$record_dir"
exec 8>"$record_dir/.lock"
flock -n 8 || fail busy
disk="$(destination_setting BACKUP_DISK_DIR /var/lib/lesson3-backups)"
external="$(destination_setting BACKUP_RCLONE_REMOTE '')"
declare -A places=()
if [[ "$disk" == /* && -d "$disk" && ! -L "$disk" ]]; then places[disk]="$disk"; fi
if [[ -n "$external" ]]; then
  if [[ "$(external_kind "$external")" == remote ]]; then
    places[remote]="$external"
  elif [[ "$external" == /* && -d "$external" && ! -L "$external" &&
          -f "$external/.lesson3-backup-volume" && ! -L "$external/.lesson3-backup-volume" ]]; then
    mounted="$(findmnt -T "$external" -n -o MAJ:MIN)" || fail list-failed
    boot="$(findmnt -T / -n -o MAJ:MIN)" || fail list-failed
    if [[ -n "$mounted" && "$mounted" != "$boot" ]]; then places[usb]="$external"; fi
  fi
fi

valid_name() { [[ "${#1}" -le 247 && "$1" != *..* && "$1" =~ ^$file_re$ ]]; }

list_stream() {
  local place="$1" root="$2" stream="$3" path size file rows status=0
  if [[ "$place" == remote ]]; then
    rows="$(timeout 10s rclone lsf "${root%/}/$stream" --files-only --max-depth 1 --drive-skip-shortcuts \
      --include '*.dump.age' --format sp --separator $'\t')" || status=$?
    # rclone returns 3 when this stream folder has never been written.
    if [[ "$status" == 3 ]]; then return 0; fi
    [[ "$status" == 0 ]] || return 1
    while IFS=$'\t' read -r size file; do
      if valid_name "$file" && [[ "$size" =~ $POSITIVE_INT_RE ]]; then
        printf '%s\t%s\n' "$file" "$size"
      fi
    done <<<"$rows"
  elif [[ ! -L "$root/$stream" ]]; then
    for path in "$root/$stream/"*.dump.age; do
      file="${path##*/}"
      if [[ ! -f "$path" || -L "$path" ]] || ! valid_name "$file"; then
        continue
      fi
      size="$(stat -c %s -- "$path")" || return 1
      if [[ "$size" =~ $POSITIVE_INT_RE ]]; then printf '%s\t%s\n' "$file" "$size"; fi
    done
  fi
}

if [[ "$job" == list ]]; then
  outcome=listed
  for place in disk usb remote; do
    [[ -v 'places[$place]' ]] || continue
    for stream in daily weekly monthly premigrate; do
      if ! rows="$(list_stream "$place" "${places[$place]}" "$stream")"; then
        [[ "$place" == remote ]] || fail list-failed
        outcome=list-partial
        break
      fi
      while IFS=$'\t' read -r file size; do
        if [[ -n "$file" ]]; then
          printf 'backup\t%s/%s/%s\t%s\n' "$place" "$stream" "$file" "$size" || true
        fi
      done <<<"$rows"
    done
  done
  reply result "$outcome"
  exit 0
fi

IFS=/ read -r place stream file <<<"$id"
[[ -v 'places[$place]' ]] || fail refused
root="${places[$place]}"
rows="$(list_stream "$place" "$root" "$stream")" || fail list-failed
found=0
while IFS=$'\t' read -r name _; do
  if [[ "$name" == "$file" ]]; then found=1; break; fi
done <<<"$rows"
[[ "$found" == 1 ]] || fail refused

reply progress check
if [[ "$place" == remote ]]; then
  tmp="$(mktemp -d)"
  trap 'rm -f -- "$tmp/key"; rmdir -- "$tmp"' EXIT
  key="$tmp/key"
  rclone cat "${root%/}/school-recovery-key.age" --count 8193 --drive-skip-shortcuts >"$key" || fail key-missing
  args=(--from "$stream/$file")
else
  # Anchor both the key and the archive to the same mounted directory during the drill.
  exec 7<"$root"
  root=/proc/self/fd/7
  [[ ! -L "$root/$stream" && -f "$root/$stream/$file" && ! -L "$root/$stream/$file" &&
    ! -L "$root/files" ]] || fail refused
  key="$root/school-recovery-key.age"
  args=(--local-file "$root/$stream/$file")
fi
[[ -f "$key" && ! -L "$key" && "$(stat -c %s -- "$key")" -le 8192 ]] || fail key-missing
head -c 40 "$key" | grep -aqE '^(age-encryption\.org/v1|-----BEGIN AGE ENCRYPTED FILE-----)' || fail key-missing

# The PTY is private. Tool output can include archive-supplied strings, so never forward or log it.
# Its idle deadline exceeds the socket service's total run deadline.
export AGE_IDENTITY="$key" BACKUP_PTY_IDLE_SECONDS=7500 BACKUP_PTY_SINGLE_PROMPT=1
with_backup_password "$BASH" "$script_dir/restore-db.sh" "${args[@]}" --into lesson3_restore_check --discard-check \
  || fail check-failed
unset PASSWORD AGE_OUTPUT
reply result checked
