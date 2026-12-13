#!/usr/bin/env bash
# One request per socket connection. Only the records defined here reach the app.
{ set +xa; } 2>/dev/null
set -euo pipefail
trap '' PIPE
unset PASSWORD CONFIRM request AGE_OUTPUT
export LC_ALL=C
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/lib.sh
source "$script_dir/lib.sh"
# shellcheck source=scripts/lib/backup-common.sh
source "$script_dir/lib/backup-common.sh"
# shellcheck source=scripts/lib/backup-password.sh
source "$script_dir/lib/backup-password.sh"
# shellcheck source=scripts/lib/backup-destinations.sh
source "$script_dir/lib/backup-destinations.sh"

reply() { printf '%s\t%s\n' "$1" "$2" || true; }
fail() { reply result "$1"; exit 1; }
[[ "$(env_get BACKUP_BROWSER_CONTROL)" == 1 ]] || fail refused

# Read to EOF after the app half-closes its socket. A NUL, limit hit, or timeout is an invalid frame.
# The longest valid frame is setup's: its command line and two passwords of up to 1024 bytes each.
read_status=0
IFS= read -r -d '' -n 4096 -t 5 request || read_status=$?
[[ "$read_status" == 1 ]] || fail refused
file_re='[a-zA-Z0-9_][a-zA-Z0-9_.+-]*-[0-9]{8}T[0-9]{6}Z(-[a-zA-Z0-9_.+-]+)?\.dump\.age'
id_re="^(disk|usb|remote)/(daily|weekly|monthly|premigrate)/($file_re)$"
secret_ok() { [[ "${#1}" -ge 1 && "${#1}" -le 1024 && "$1" != *[$'\001'-$'\037'$'\177']* ]]; }
case "$request" in
  $'backup-now\n') job=backup-now ;;
  $'list\n') job=list ;;
  $'setup-start\n') job=setup-start ;;
  $'usb-list\n') job=usb-list ;;
  $'sheet-shown\n') job=sheet-shown ;;
  'set-time '*$'\n')
    job=set-time
    at="${request#set-time }"; at="${at%$'\n'}"
    [[ "$at" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || fail refused
    ;;
  'setup '*$'\n'*$'\n'*$'\n')
    # A drive id from usb-list, "none" or "resume"; then the password and the copy typed back.
    job=setup
    choice="${request%%$'\n'*}"; choice="${choice#setup }"
    PASSWORD="${request#*$'\n'}"; CONFIRM="${PASSWORD#*$'\n'}"; CONFIRM="${CONFIRM%$'\n'}"
    PASSWORD="${PASSWORD%%$'\n'*}"
    if ! { [[ "$choice" =~ ^(none|resume|[0-9a-f]{16})$ ]] && secret_ok "$PASSWORD" && secret_ok "$CONFIRM"; }; then
      fail refused
    fi
    ;;
  'check '*$'\n'*$'\n')
    job=check
    id="${request%%$'\n'*}"; id="${id#check }"
    PASSWORD="${request#*$'\n'}"; PASSWORD="${PASSWORD%$'\n'}"
    if ! { [[ "${#id}" -le 275 && "$id" != *..* && "$id" =~ $id_re ]] && secret_ok "$PASSWORD"; }; then
      fail refused
    fi
    ;;
  *) fail refused ;;
esac
unset request
exec </dev/null

if [[ "$job" == backup-now ]]; then
  reply progress backup
  if [[ -z "$(env_get BACKUP_AGE_RECIPIENT_SCHOOL)" ]]; then
    # Before backup setup there is no school key, so this backup opens only with ARES's key. Its file
    # pool would belong to that key alone, and setup could then not use this backup place for the
    # school key. Keep these backups apart, on the disk only: setup and later backups never use them,
    # and ARES can still restore them.
    disk="$(destination_setting BACKUP_DISK_DIR /var/lib/lesson3-backups)"
    [[ "$disk" == /* && -d "$disk" ]] || fail backup-failed
    BACKUP_DISK_DIR="$disk/before-setup" BACKUP_RCLONE_REMOTE='' \
      "$BASH" "$script_dir/backup-db.sh" --browser || fail backup-failed
    exit 0
  fi
  "$BASH" "$script_dir/backup-db.sh" --browser || fail backup-failed
  exit 0
fi

# Setup shares the terminal script's code. It answers on fd 3 and holds the only copy of the socket,
# so the app sees the end of the job when setup sends its result.
setup_script=("$BASH" "$script_dir/setup-school-backups.sh")
case "$job" in
  setup-start) exec 3>&1 1>&2; exec "${setup_script[@]}" --status ;;
  set-time) exec 3>&1 1>&2; exec "${setup_script[@]}" --set-time "$at" ;;
  sheet-shown) exec 3>&1 1>&2; exec "${setup_script[@]}" --sheet-shown ;;
  usb-list)
    drives="$(usb_drives)" || fail usb-list-failed
    while IFS=$'\t' read -r drive free mount; do
      if [[ -n "$drive" ]]; then printf 'drive\t%s\t%s\t%s\n' "$drive" "$free" "$mount/lesson3-backups" || true; fi
    done <<<"$drives"
    reply result usb-listed
    exit 0 ;;
  setup)
    folder="$choice"
    if [[ "$choice" =~ ^[0-9a-f]{16}$ ]]; then
      # Only a drive that is still in the list now. The app never sends a path.
      drives="$(usb_drives)" || fail refused
      folder=''
      while IFS=$'\t' read -r drive _ mount; do
        if [[ "$drive" == "$choice" ]]; then folder="$mount/lesson3-backups"; fi
      done <<<"$drives"
      [[ -n "$folder" ]] || fail refused
    fi
    exec 3>&1 1>&2
    # printf is a builtin: the password goes through a pipe, never argv or the environment.
    exec "${setup_script[@]}" --browser "$folder" < <(printf '%s\n%s\n' "$PASSWORD" "$CONFIRM") ;;
esac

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
    mounted="$(findmnt -T "$external" -rn -o MAJ:MIN)" || fail list-failed
    boot="$(root_device)" || fail list-failed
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
