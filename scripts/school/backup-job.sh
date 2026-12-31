#!/usr/bin/env bash
# One request per socket connection. Only the records defined here reach the app.
{ set +xa; } 2>/dev/null
set -euo pipefail
trap '' PIPE
unset PASSWORD CONFIRM CODE request AGE_OUTPUT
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
# shellcheck source=scripts/lib/backup-offsite.sh
source "$script_dir/lib/backup-offsite.sh"

reply() { printf '%s\t%s\n' "$1" "$2" || true; }
# "busy" is an answer, not a fault: exit 0, so systemd does not list this request as a failed job.
end_failed() { if [[ "$1" == busy ]]; then exit 0; fi; exit 1; }
fail() { reply result "$1"; end_failed "$1"; }
[[ "$(env_get BACKUP_BROWSER_CONTROL)" == 1 ]] || fail refused

# Read to EOF after the app half-closes its socket. A NUL, limit hit, or timeout is an invalid frame.
# Restore frames include the authenticated actor supplied by the app, in hex so names stay one line.
read_status=0
IFS= read -r -d '' -n 4096 -t 5 request || read_status=$?
[[ "$read_status" == 1 ]] || fail refused
file_re='[a-zA-Z0-9_][a-zA-Z0-9_.+-]*-[0-9]{8}T[0-9]{6}Z(-[a-zA-Z0-9_.+-]+)?\.dump\.age'
id_re="^(disk|usb(-[0-9a-f]{16})?|remote|offsite)/(daily|weekly|monthly|premigrate)/($file_re)$"
valid_name() { [[ "${#1}" -le 247 && "$1" != *..* && "$1" =~ ^$file_re$ ]]; }
valid_id() { [[ "$1" =~ $id_re ]] && valid_name "${1##*/}"; }
secret_ok() { [[ "${#1}" -ge 1 && "${#1}" -le 1024 && "$1" != *[$'\001'-$'\037'$'\177']* ]]; }
case "$request" in
  $'backup-now\n') job=backup-now ;;
  $'list\n') job=list ;;
  $'status\n') job=status ;;
  $'offsite-copy\n') job=offsite-copy ;;
  'move-old '*$'\n')
    # The place, then the code that says which refusal the page showed (refusal_code in backup-db.sh).
    job=move-old
    header="${request%$'\n'}"
    [[ "$header" =~ ^move-old\ (disk|usb)\ ([0-9a-f]{64})$ ]] || fail refused
    place="${BASH_REMATCH[1]}"; code="${BASH_REMATCH[2]}" ;;
  $'offsite-enrol\n'*$'\n')
    job=offsite-enrol
    CODE="${request#*$'\n'}"; CODE="${CODE%$'\n'}"
    [[ "$CODE" =~ ^[A-Za-z0-9_-]{43}$ ]] || fail refused ;;
  'restore '*$'\n'*$'\n'*$'\n'|'undo '*$'\n'*$'\n'|'resume '*$'\n')
    header="${request%%$'\n'*}"
    IFS=' ' read -r job target run_id actor_id actor extra <<<"$header"
    # musl's regex engine limits counted repetitions to 255. Bound the hex length separately.
    [[ "$header" == "$job $target $run_id $actor_id $actor" && -z "$extra" &&
      "$run_id" =~ ^[0-9a-f]{32}$ && "$actor_id" =~ ^[1-9][0-9]{0,15}$ &&
      "${#actor}" -le 1024 && "$actor" =~ ^([0-9a-f]{2})+$ ]] || fail refused
    tail="${request#*$'\n'}"
    case "$job" in
      restore)
        id="$target"
        PASSWORD="${tail%%$'\n'*}"
        CONFIRM="${tail#*$'\n'}"; CONFIRM="${CONFIRM%$'\n'}"
        valid_id "$id" || fail refused
        secret_ok "$PASSWORD" || fail refused
        # Match the first timestamp, as restore-db.sh does. Later timestamps can be in a label.
        stamp_re='-([0-9]{4})([0-9]{2})([0-9]{2})T[0-9]{6}Z'
        [[ "${id##*/}" =~ $stamp_re ]] || fail refused
        [[ "$CONFIRM" == "${BASH_REMATCH[1]}-${BASH_REMATCH[2]}-${BASH_REMATCH[3]}" ]] || fail refused
        ;;
      undo|resume)
        [[ "$target" =~ ^[0-9a-f]{32}$ ]] || fail refused
        if [[ "$job" == undo ]]; then
          [[ "$tail" == $'undo\n' ]] || fail refused
        else
          [[ -z "$tail" ]] || fail refused
        fi
        ;;
    esac
    unset tail
    ;;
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
    header="${request%%$'\n'*}"
    [[ "$header" =~ ^setup\ (none|resume|[0-9a-f]{16})(\ (reuse|move))?$ ]] || fail refused
    choice="${BASH_REMATCH[1]}"; recovery="${BASH_REMATCH[3]}"
    PASSWORD="${request#*$'\n'}"; CONFIRM="${PASSWORD#*$'\n'}"; CONFIRM="${CONFIRM%$'\n'}"
    PASSWORD="${PASSWORD%%$'\n'*}"
    if ! { secret_ok "$PASSWORD" && secret_ok "$CONFIRM"; }; then
      fail refused
    fi
    ;;
  'check '*$'\n'*$'\n')
    job=check
    id="${request%%$'\n'*}"; id="${id#check }"
    PASSWORD="${request#*$'\n'}"; PASSWORD="${PASSWORD%$'\n'}"
    if ! { valid_id "$id" && secret_ok "$PASSWORD"; }; then
      fail refused
    fi
    ;;
  *) fail refused ;;
esac
unset request
exec </dev/null

restore_script=("$BASH" "$script_dir/restore-db.sh")
# Status may connect while a job is running, including after the app process restarts.
# Keep the lock until the final receipt is durable. A power cut releases it automatically.
mkdir -p "$REPO_DIR/out/ops"
exec 6>>"$REPO_DIR/out/ops/.backup-browser.lock"
lock_status=0
flock -n -E 75 6 || lock_status=$?
case "$lock_status" in
  0) ;;
  75) fail busy ;;
  *) fail unavailable ;;
esac
if [[ "$job" == status ]]; then
  "${restore_script[@]}" --status >/dev/null 2>&1 || fail restore-failed
  reply result status-ready
  exit 0
fi

if [[ "$job" == offsite-enrol || "$job" == offsite-copy ]]; then
  id="$(offsite_online_id)" || fail offsite-offline
  disk="$(destination_setting BACKUP_DISK_DIR /var/lib/lesson3-backups)"
  key="$disk/school-recovery-key.age"
  [[ -n "$(env_get BACKUP_AGE_RECIPIENT)" && -n "$(env_get BACKUP_AGE_RECIPIENT_SCHOOL)" &&
     -f "$key" && ! -L "$key" ]] || fail offsite-setup
  if [[ "$job" == offsite-enrol ]]; then
    reply progress enrol
    enrolled="$(offsite_enrol < <(printf '%s\n' "$CODE"))" || fail offsite-config
    unset CODE
    [[ "$enrolled" == offsite-enrolled ]] || fail "$enrolled"
  fi
  offsite_config "$id" >/dev/null || fail offsite-config
  offsite_receipt "$id" || fail offsite-config
  reply progress backup
  status=0
  BACKUP_DB_NAME=lesson3 BACKUP_DB_USER=lesson3 "$BASH" "$script_dir/backup-db.sh" --offsite-now 3>&1 1>&2 ||
    status=$?
  case "$status" in
    0) reply result offsite-done; exit 0 ;;
    10) fail offsite-connection ;;
    12) fail offsite-quota ;;
    13) fail offsite-offline ;;
    *) fail offsite-failed ;;
  esac
fi

if [[ "$job" == restore || "$job" == undo || "$job" == resume ]]; then
  # PostgreSQL is about to be swapped. The app's job collection can disappear with it, and its
  # process will be stopped. Keep an audit on the host, using only the validated, non-secret fields.
  # The latest record is replaced atomically for the page; the log also keeps earlier attempts.
  audit_dir="$REPO_DIR/out/ops"
  mkdir -p "$audit_dir"
  audit_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  restore_result=restore-failed
  write_restore_record() {
    local result="$1" tmp
    tmp="$(mktemp "$audit_dir/.restore-browser-job.XXXXXX")" || return 1
    printf '{"id":"%s","job":"%s","target":"%s","actorId":%s,"actorHex":"%s","at":"%s","result":"%s"}\n' \
      "$run_id" "$job" "$target" "$actor_id" "$actor" "$audit_at" "$result" >"$tmp" &&
      cat "$tmp" >>"$audit_dir/restore-browser.log" &&
      chmod 0644 "$tmp" && mv -f "$tmp" "$audit_dir/restore-browser-job.json" && sync -f "$audit_dir"
  }
  # Capture allowlisted outcomes only, including early refusals after this validated request.
  fail() { restore_result="$1"; reply result "$1"; end_failed "$1"; }
  write_restore_record incomplete || fail restore-failed
  trap 'write_restore_record "$restore_result" || exit 1' EXIT
  if [[ "$job" != restore ]]; then
    # Do not take the backup lock here: undo makes a pre-undo backup under that lock.
    if [[ "$job" == undo ]]; then
      printf 'undo\n' | "${restore_script[@]}" --undo --browser-id "$target" >/dev/null 2>&1 ||
        fail restore-failed
    else
      "${restore_script[@]}" --resume --browser-id "$target" >/dev/null 2>&1 || fail restore-failed
    fi
    restore_result=restore-finished
    reply result "$restore_result"
    exit 0
  fi
fi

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

if [[ "$job" == move-old ]]; then
  # backup-db.sh checks everything itself, under the backup lock: which place, whose it is, and no backup running.
  status=0
  "$BASH" "$script_dir/backup-db.sh" --move-old "$place" "$code" 1>&2 || status=$?
  # Back up now keeps its backups in this folder until setup has made a school key (above). The code names one
  # folder, so only the refused one of the two can move.
  disk="$(destination_setting BACKUP_DISK_DIR /var/lib/lesson3-backups)/before-setup"
  if [[ "$status" == 14 && "$place" == disk && -z "$(env_get BACKUP_AGE_RECIPIENT_SCHOOL)" && -d "$disk" ]]; then
    status=0
    BACKUP_DISK_DIR="$disk" "$BASH" "$script_dir/backup-db.sh" --move-old disk "$code" 1>&2 || status=$?
  fi
  case "$status" in
    0) reply result moved; exit 0 ;;
    10) fail drive-missing ;;
    14) fail not-another ;;
    15) fail key-missing ;;
    16) fail move-by-hand ;;
    75) fail busy ;;
    *) fail move-failed ;;
  esac
fi

# Setup shares the terminal script's code. It answers on fd 3. systemd keeps its own copy of the socket
# until this service ends, so the app takes setup's result line as the end of the job.
setup_script=("$BASH" "$script_dir/setup-school-backups.sh")
case "$job" in
  setup-start) exec 3>&1 1>&2; exec "${setup_script[@]}" --status ;;
  set-time) exec 3>&1 1>&2; exec "${setup_script[@]}" --set-time "$at" ;;
  sheet-shown) exec 3>&1 1>&2; exec "${setup_script[@]}" --sheet-shown ;;
  usb-list)
    drives="$(usb_drives)" || fail usb-list-failed
    while IFS=$'\t' read -r drive free mount _; do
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
      while IFS=$'\t' read -r drive _ mount _; do
        if [[ "$drive" == "$choice" ]]; then folder="$mount/lesson3-backups"; fi
      done <<<"$drives"
      [[ -n "$folder" ]] || fail refused
    fi
    exec 3>&1 1>&2
    # printf is a builtin: the password goes through a pipe, never argv or the environment.
    exec "${setup_script[@]}" --browser "$folder" "$recovery" < <(printf '%s\n%s\n' "$PASSWORD" "$CONFIRM") ;;
esac

# The same lock used by backup-db.sh protects the list and the selected backup from retention.
record_dir="$REPO_DIR/out/ops/backup"
mkdir -p "$record_dir"
exec 8>"$record_dir/.lock"
lock_status=0
flock -n -E 75 8 || lock_status=$?
case "$lock_status" in
  0) ;;
  75) fail busy ;;
  *) fail list-failed ;;
esac
disk="$(destination_setting BACKUP_DISK_DIR /var/lib/lesson3-backups)"
external="$(destination_setting BACKUP_RCLONE_REMOTE '')"
declare -A places=()
declare -A usb_labels=() usb_mount_ids=()
list_places=(disk usb remote offsite)
usb_backup_folder() {
  [[ "$1" == /* && -d "$1" && ! -L "$1" &&
     -f "$1/.lesson3-backup-volume" && ! -L "$1/.lesson3-backup-volume" ]]
}
if [[ "$disk" == /* && -d "$disk" && ! -L "$disk" ]]; then places[disk]="$disk"; fi
if [[ -n "$external" ]]; then
  if [[ "$(external_kind "$external")" == remote ]]; then
    places[remote]="$external"
  elif usb_backup_folder "$external"; then
    mounted="$(findmnt -T "$external" -rn -o MAJ:MIN)" || fail list-failed
    boot="$(root_device)" || fail list-failed
    if [[ -n "$mounted" && "$mounted" != "$boot" ]]; then
      places[usb]="$external"
      usb_labels[usb]='USB drive'
    fi
  fi
fi
if offsite_has_config && offsite_id="$(offsite_online_id)" && offsite_config "$offsite_id" >/dev/null; then
  places[offsite]="$OFFSITE_REMOTE"
fi

if [[ "$job" == list || "${id:-}" == usb-* ]]; then
  drives="$(usb_drives)" || fail list-failed
  while IFS=$'\t' read -r drive _ mount mount_id; do
    [[ -n "$drive" ]] || continue
    folder="$mount/lesson3-backups"
    usb_backup_folder "$folder" || continue
    [[ "$(findmnt -T "$folder" -rn -o ID)" == "$mount_id" ]] || continue
    place="usb-$drive"
    places[$place]="$folder"
    usb_labels[$place]="${mount##*/}"
    usb_mount_ids[$place]="$mount_id"
    list_places+=("$place")
    # Prefer the drive ID where we have one, even if the configured path is another name for it.
    if [[ -v 'places[usb]' && "$folder" -ef "${places[usb]}" ]]; then unset 'places[usb]'; fi
  done <<<"$drives"
fi

usb_list_details() {
  local marker="$2/.lesson3-installation" stored origin=unknown
  if [[ "$installation" =~ $STORAGE_KEY_RE && -f "$marker" && ! -L "$marker" ]] &&
     stored="$(head -c 38 -- "$marker")" && [[ "$stored" =~ $STORAGE_KEY_RE ]] &&
     cmp -s "$marker" <(printf '%s\n' "$stored"); then
    if [[ "$stored" == "$installation" ]]; then origin=same; else origin=other; fi
  fi
  printf '\t%s\t%s' "${usb_labels[$1]}" "$origin"
}

list_stream() {
  local place="$1" root="$2" stream="$3" path size file rows status=0
  if [[ "$place" == remote || "$place" == offsite ]]; then
    local -a reader=(timeout 10s rclone)
    if [[ "$place" == offsite ]]; then
      local OFFSITE_RCLONE_LIMIT=8s
      offsite_activate || return 1
      reader=(rclone)
    fi
    rows="$("${reader[@]}" lsf "${root%/}/$stream" --files-only --max-depth 1 --drive-skip-shortcuts \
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
  installation=''
  if [[ -n "${usb_labels[*]:-}" ]]; then
    db_user="$(env_get BACKUP_DB_USER)"
    installation="$(timeout 5s docker compose exec -T postgres psql -X -U "${db_user:-lesson3}" -d lesson3 -tAc \
      'SELECT installation_id FROM system_settings LIMIT 1;' 2>/dev/null)" || installation=''
  fi
  for place in "${list_places[@]}"; do
    [[ -v 'places[$place]' ]] || continue
    if [[ "$place" == offsite ]] && ! (
      OFFSITE_RCLONE_LIMIT=8s
      offsite_activate && offsite_check_marker
    ); then
      # A new, empty destination can have no marker yet. Neither case should hide local copies.
      outcome=list-partial
      continue
    fi
    details=''
    if [[ "$place" == usb* ]]; then details="$(usb_list_details "$place" "${places[$place]}")"; fi
    for stream in daily weekly monthly premigrate; do
      if ! rows="$(list_stream "$place" "${places[$place]}" "$stream")"; then
        [[ "$place" == remote || "$place" == offsite ]] || fail list-failed
        outcome=list-partial
        break
      fi
      while IFS=$'\t' read -r file size; do
        if [[ -n "$file" ]]; then
          printf 'backup\t%s/%s/%s\t%s%s\n' "$place" "$stream" "$file" "$size" "$details" || true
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

if [[ "$job" == check ]]; then reply progress check; fi
if [[ "$place" == offsite ]]; then
  key="$disk/school-recovery-key.age"
  args=(--offsite --from "$stream/$file")
elif [[ "$place" == remote ]]; then
  tmp="$(mktemp -d)"
  if [[ "$job" == restore ]]; then
    trap 'rm -f -- "$tmp/key"; rmdir -- "$tmp"; write_restore_record "$restore_result" || exit 1' EXIT
  else
    trap 'rm -f -- "$tmp/key"; rmdir -- "$tmp"' EXIT
  fi
  key="$tmp/key"
  rclone cat "${root%/}/school-recovery-key.age" --count 8193 --drive-skip-shortcuts >"$key" || fail key-missing
  args=(--from "$stream/$file")
else
  # Anchor both the key and the archive to the same mounted directory during the drill.
  exec 7<"$root" || fail refused
  if [[ "$place" == usb-* ]]; then
    # Recheck after opening: an unplug or mount replacement must not redirect the restore.
    [[ ! -L "$root" && "$root" -ef /proc/self/fd/7 &&
       "$(findmnt -T "$root" -rn -o ID)" == "${usb_mount_ids[$place]}" ]] || fail refused
  fi
  if [[ "$place" == usb* ]]; then usb_backup_folder /proc/self/fd/7/. || fail refused; fi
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
if [[ "$job" == restore ]]; then
  with_backup_password "${restore_script[@]}" "${args[@]}" --into lesson3 --force-prod \
    --browser-id "$run_id" --backup-date "$CONFIRM" || fail restore-failed
  restore_result=restore-finished
  reply result "$restore_result"
else
  with_backup_password "${restore_script[@]}" "${args[@]}" --into lesson3_restore_check --discard-check \
    || fail check-failed
  reply result checked
fi
unset PASSWORD AGE_OUTPUT
