#!/usr/bin/env bash
# One encrypted backup of Postgres and any supporting files, copied to the server disk and USB/cloud.
# Disk: BACKUP_DISK_DIR (default /var/lib/lesson3-backups; explicit empty disables it). The default
#   folder is skipped as "not set up" until it exists (see below).
# USB/cloud: BACKUP_RCLONE_REMOTE (optional). At least one destination is required.
# Records: out/ops/backup/<disk|usb|remote>/<stream>.json (v2); pre-3a files are moved there once.
# Usage: no label = daily; --label weekly|monthly|premigrate[-suffix]. See docs/OPS.md.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

source "$(dirname "${BASH_SOURCE[0]}")/lib/backup-common.sh"
DEFAULT_DISK_DIR=/var/lib/lesson3-backups
DISK_DIR="$(destination_setting BACKUP_DISK_DIR "$DEFAULT_DISK_DIR")"
REMOTE="$(destination_setting BACKUP_RCLONE_REMOTE '')"
BACKUP_AGE_RECIPIENT="$(env_get BACKUP_AGE_RECIPIENT)"
BACKUP_AGE_RECIPIENT_SCHOOL="$(env_get BACKUP_AGE_RECIPIENT_SCHOOL)"
HEALTHCHECK_BACKUP_URL="$(env_get HEALTHCHECK_BACKUP_URL)"
DB_NAME="$(env_get BACKUP_DB_NAME)"; DB_NAME="${DB_NAME:-lesson3}"
DB_USER="$(env_get BACKUP_DB_USER)"; DB_USER="${DB_USER:-lesson3}"
BACKUP_RECORD_DIR="$REPO_DIR/out/ops/backup"
# The default disk folder needs root to create, so a server set up before disk copies existed has none
# (2026-10-27: the Rock's deploy stopped on it). Until someone creates it (school setup does), skip the
# disk copy and let Manage say "None set up", rather than failing every backup. A folder someone chose,
# or one that has already held a successful disk backup, must still work: those stay errors.
if [[ "$DISK_DIR" == "$DEFAULT_DISK_DIR" && ! -e "$DISK_DIR" ]] \
  && ! grep -qs '"lastSuccess": {' "$BACKUP_RECORD_DIR"/disk/*.json; then
  echo "backup-db: no disk backup folder ($DISK_DIR) is set up yet; skipping the disk copy. See OPS.md, \"After a program update\"."
  DISK_DIR=""
fi
LOCK_WAIT="$(env_get BACKUP_LOCK_WAIT_SECONDS)"; LOCK_WAIT="${LOCK_WAIT:-3600}"
LABEL=""; [[ "${1:-}" != --label || -z "${2:-}" ]] || LABEL="$2"
STREAM=""; STAGE=setup; FAIL_REASON=""; LOCKED=0; RECORD_TMP=""; TMP=""
declare -A ROOTS DONE FDS MOUNTS
TARGETS=()
[[ -z "$DISK_DIR" ]] || { TARGETS+=(disk); ROOTS[disk]="$DISK_DIR"; }
if [[ -n "$REMOTE" ]]; then
  REMOTE_KIND="$(external_kind "$REMOTE")"
  TARGETS+=("$REMOTE_KIND"); ROOTS[$REMOTE_KIND]="$REMOTE"
fi

die() {
  FAIL_REASON="$*"
  local level=ERROR
  [[ "$STAGE" != prune ]] || level=WARN
  echo "backup-db: $level: $*" >&2
  exit 1
}
need() { command -v "$1" >/dev/null 2>&1 || die "'$1' not found on PATH — see docs/OPS.md setup"; }

ISO_RE='[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z'

previous_group() { # key — the previous record's JSON value for that group, or null
  local file="$RECORD_FILE" line
  line="$(grep -m1 -E "^  \"$1\": (null|\{.*\}|\[.*\]),?\$" "$file" 2>/dev/null || true)"
  line="${line#  \"$1\": }"; line="${line%,}"
  printf '%s' "${line:-null}"
}

write_record() { # success|failure|notConnected
  local now since history success attempt tmp_dir seq
  now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  # ⚑ ATTEMPT ORDER IS A NUMBER, NOT A TIME. Times are whole seconds, so a success and a failure can
  # share one, and the page must still know which came last (review 2026-10-21: a tie read as
  # "Succeeded" after a later failure). One counter for every stream, advanced only under the lock.
  seq="$(cat "$BACKUP_RECORD_DIR/.seq" 2>/dev/null || true)"
  [[ "$seq" =~ ^[0-9]{1,15}$ ]] || seq=0
  seq=$((seq + 1))
  printf '%s\n' "$seq" >"$BACKUP_RECORD_DIR/.seq.tmp" && mv -f "$BACKUP_RECORD_DIR/.seq.tmp" "$BACKUP_RECORD_DIR/.seq"
  since="$(grep -m1 -oE "\"recordingSince\": \"$ISO_RE\"" "$RECORD_FILE" 2>/dev/null \
    | grep -oE "$ISO_RE" || true)"
  since="${since:-$now}"
  history="$(previous_group history | grep -oE "$ISO_RE" || true)"
  success="$(previous_group lastSuccess)"
  if [[ "$1" == success ]]; then
    history="$(printf '%s\n%s\n' "$history" "$COVERS_UNTIL" | { grep -E "^$ISO_RE\$" || true; } | tail -n 31)"
    success="$(printf '{"seq": %s, "coversUntil": "%s", "completedAt": "%s", "filename": "%s", "encryptedBytes": %s, "destination": "%s"}' \
      "$seq" "$COVERS_UNTIL" "$now" "$(json_escape "$NAME" "backup filename")" "$SIZE" \
      "$(json_escape "$DEST_ROOT" "backup destination")")"
  fi
  attempt="$(printf '{"seq": %s, "at": "%s", "outcome": "%s"' "$seq" "$now" "$1")"
  if [[ "$1" == failure ]]; then
    attempt+=", \"stage\": \"$STAGE\", \"reason\": \"$(json_escape "$(printf '%s' "$2" | tr '\n\r\t' '   ' | cut -c1-300)" 'failure reason')\""
  elif [[ "$1" == notConnected ]]; then
    attempt+=', "reason": "The backup drive is not connected."'
  fi
  attempt+='}'
  history="$(printf '%s\n' "$history" | { grep -E "^$ISO_RE\$" || true; } | sed 's/.*/"&"/' | paste -sd, - | sed 's/,/, /g')"
  tmp_dir="${RECORD_FILE%/*}"
  mkdir -p "$tmp_dir"
  chmod 0755 "$tmp_dir"
  RECORD_TMP="$(mktemp "$tmp_dir/.$STREAM.XXXXXX")"
  printf '{\n  "version": 2,\n  "stream": "%s",\n  "recordingSince": "%s",\n  "lastSuccess": %s,\n  "lastAttempt": %s,\n  "history": [%s]\n}\n' \
    "$STREAM" "$since" "$success" "$attempt" "$history" >"$RECORD_TMP"
  chmod 0644 "$RECORD_TMP"
  mv -f "$RECORD_TMP" "$RECORD_FILE"
  RECORD_TMP=""
}

select_destination() {
  KIND="$1"; DEST_ROOT="${ROOTS[$KIND]}"
  RECORD_FILE="$BACKUP_RECORD_DIR/$KIND/$STREAM.json"
}

# Best effort: a failure to record must never mask the failure being recorded.
record_failure() { # exit-status
  write_record failure "${FAIL_REASON:-stopped during $STAGE (exit $1)}" 2>/dev/null || true
}

cleanup() {
  local status=$?
  if [[ "$status" -ne 0 && "$LOCKED" -eq 1 && -n "$STREAM" ]]; then
    for target in "${TARGETS[@]}"; do
      [[ "${DONE[$target]:-0}" == 1 ]] && continue
      select_destination "$target"
      record_failure "$status"
    done
  fi
  [[ -z "$RECORD_TMP" ]] || rm -f "$RECORD_TMP"
  [[ -z "$TMP" ]] || rm -rf "$TMP"
}
trap cleanup EXIT

# A destination worker owns only its own record. Its error never prevents the other worker running.
destination_exit() {
  local status=$?
  [[ "$status" -eq 0 || "$STAGE" == done ]] || record_failure "$status"
  [[ -z "$RECORD_TMP" ]] || rm -f "$RECORD_TMP"
}

# Runs one destination's worker in its own subshell and leaves its status in RESULT. ⚑ Call it as a
# plain command, never as `isolated … || …`: bash ignores `set -e` throughout a `||` list, subshell
# included, so the worker would carry on past its first error.
isolated() { set +e; (set -e; "$@"); RESULT=$?; set -e; }

case "$LABEL" in
  '') STREAM=daily ;;
  weekly|monthly) STREAM="$LABEL" ;;
  premigrate*) STREAM=premigrate ;;
  *) die "unknown --label '$LABEL'. Valid: no --label at all (daily), weekly, monthly, or premigrate with an optional suffix (e.g. premigrate-\$SHA)" ;;
esac
need flock
positive_int BACKUP_LOCK_WAIT_SECONDS "$LOCK_WAIT"
mkdir -p "$BACKUP_RECORD_DIR"
# Only operational records are public to the read-only app mount, never backup archives.
chmod 0755 "$REPO_DIR/out/ops" "$BACKUP_RECORD_DIR"
exec 8>"$BACKUP_RECORD_DIR/.lock"
STAGE=lock
if ! flock -n 8; then
  echo "backup-db: another backup is running; waiting up to ${LOCK_WAIT}s for it to finish"
  flock -w "$LOCK_WAIT" 8 || die "another backup was still running after ${LOCK_WAIT}s"
fi
LOCKED=1; STAGE=setup
# Upgrade the compact groups emitted by the pre-3b writer, preserving success/history verbatim.
# Files already carrying lastAttempt are left alone. Malformed evidence stays unreadable.
upgrade_record() {
  local RECORD_FILE="$1" attempt group event at seq best_at='' best_seq='' outcome temporary line
  grep -q '^  "lastFailure": ' "$RECORD_FILE" || return 0
  grep -q '^  "lastAttempt": ' "$RECORD_FILE" && return 0
  attempt=null
  # Match the old reader's order: sequence when both exist, otherwise time; a time tie favours failure.
  for outcome in notConnected success failure; do
    case "$outcome" in
      notConnected) group=lastNotConnected ;;
      success) group=lastSuccess ;;
      failure) group=lastFailure ;;
    esac
    event="$(previous_group "$group")"
    [[ "$event" != null ]] || continue
    if [[ "$outcome" == success ]]; then
      at="$(grep -oE '\"completedAt\": \"'"$ISO_RE"'\"' <<<"$event" | grep -oE "$ISO_RE" || true)"
    else
      at="$(grep -oE '\"at\": \"'"$ISO_RE"'\"' <<<"$event" | grep -oE "$ISO_RE" || true)"
    fi
    [[ -n "$at" ]] || return 0
    seq="$(sed -nE 's/.*"seq": ([0-9]+).*/\1/p' <<<"$event")"
    [[ -z "$seq" || "$seq" =~ ^[1-9][0-9]{0,14}$ ]] || return 0
    if [[ -n "$best_at" ]]; then
      if [[ -n "$seq" && -n "$best_seq" ]]; then
        (( seq > best_seq )) || continue
      elif [[ "$at" < "$best_at" || ( "$at" == "$best_at" && "$outcome" != failure ) ]]; then
        continue
      fi
    fi
    best_at="$at"; best_seq="$seq"
    if [[ "$outcome" == success ]]; then
      attempt="{\"outcome\": \"success\", \"at\": \"$at\"${seq:+, \"seq\": $seq}}"
    else
      attempt="{\"outcome\": \"$outcome\", ${event#\{}"
    fi
  done
  temporary="$(mktemp "${RECORD_FILE%/*}/.upgrade.XXXXXX")"
  while IFS= read -r line; do
    case "$line" in
      '  "lastFailure": '*|'  "lastNotConnected": '*) continue ;;
    esac
    printf '%s\n' "$line"
    [[ "$line" != '{' ]] || printf '  "lastAttempt": %s,\n' "$attempt"
  done <"$RECORD_FILE" >"$temporary"
  chmod 0644 "$temporary"; sync -f "$temporary"
  mv -f "$temporary" "$RECORD_FILE"
}

# Move the old layout once, under the same lock as record writes. New evidence always wins;
# old duplicates are retained as an archive, never read as a fallback over a newer failure.
migrate_records() {
  local kind="${REMOTE_KIND:-}" file target directory
  if [[ -z "$kind" ]]; then
    kind=remote
    if grep -qE '"destination": "/' "$BACKUP_RECORD_DIR/"*.json "$REPO_DIR/out/ops/backup-status.json" 2>/dev/null; then kind=usb; fi
  fi
  for file in "$BACKUP_RECORD_DIR/"{daily,weekly,monthly,premigrate}.json "$REPO_DIR/out/ops/backup-status.json"; do
    [[ -f "$file" && ! -L "$file" ]] || continue
    directory="$BACKUP_RECORD_DIR/$kind"
    target="$directory/${file##*/}"
    if [[ -e "$target" ]]; then directory+='/pre3a'; target="$directory/${file##*/}"; fi
    mkdir -p "$directory"; chmod 0755 "$BACKUP_RECORD_DIR/$kind" "$directory"
    [[ ! -e "$target" ]] || die 'an archived pre-3a backup record already exists; not overwriting it'
    upgrade_record "$file"
    mv "$file" "$target"; chmod 0644 "$target"
  done
  # 3a already used destination folders. Upgrade those records before removing old-field readers.
  for file in "$BACKUP_RECORD_DIR/"{disk,usb,remote}/{daily,weekly,monthly,premigrate}.json; do
    [[ -f "$file" && ! -L "$file" ]] || continue
    upgrade_record "$file"
  done
}
migrate_records
[[ "${#TARGETS[@]}" -gt 0 ]] || die "no backup destination is set up: create the disk backup folder ($DEFAULT_DISK_DIR) or set BACKUP_RCLONE_REMOTE"
for target in "${TARGETS[@]}"; do reject_unsupported_json_controls "${ROOTS[$target]}" 'backup destination'; done
reject_unsupported_json_controls "$DB_NAME" BACKUP_DB_NAME
reject_unsupported_json_controls "$LABEL" --label
for tool in docker age age-keygen rclone cmp tar truncate; do need "$tool"; done
# The outer archive's layout is the one restore-db.sh reads; an operator's tar defaults (a format, compression)
# must not change it.
unset TAR_OPTIONS
[[ -n "$BACKUP_AGE_RECIPIENT" ]] || die 'BACKUP_AGE_RECIPIENT is not set'
AGE_RECIPIENT_ARGS=(-r "$BACKUP_AGE_RECIPIENT")
if [[ -n "$BACKUP_AGE_RECIPIENT_SCHOOL" ]]; then
  [[ "$BACKUP_AGE_RECIPIENT_SCHOOL" != "$BACKUP_AGE_RECIPIENT" ]] || die 'BACKUP_AGE_RECIPIENT_SCHOOL is the same key as BACKUP_AGE_RECIPIENT — that grants no independent recovery'
  AGE_RECIPIENT_ARGS+=(-r "$BACKUP_AGE_RECIPIENT_SCHOOL")
fi
TMP="$(mktemp -d)"
# Never invent an identity or infer it from a folder name. A failed read permits no destination write.
# BACKUP_DB_NAME reaches psql and pg_dump only as PGDATABASE: a database-name argument containing '='
# or starting with postgres:// is parsed as a connection string, so 'school=one' would fail or connect
# elsewhere. The folder probe (lib.sh supporting_files_folder) takes the name the same way.
INSTALLATION_ID="$(docker compose exec -T -e "PGDATABASE=$DB_NAME" postgres psql -X -U "$DB_USER" -tAc 'SELECT installation_id FROM system_settings LIMIT 1;')" \
  || die 'cannot read this installation ID from the database'
[[ "$INSTALLATION_ID" =~ ^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$ ]] \
  || die 'the database has no valid installation ID; not writing backups'
mkdir "$TMP/marker"
printf '%s\n' "$INSTALLATION_ID" >"$TMP/marker/.lesson3-installation"

retention() {
  KEEP_COUNT=0; KEEP_DAYS=0; LONG_DAYS=0
  local prefix=BACKUP key fallback
  if [[ "$KIND" == disk ]]; then
    prefix=BACKUP_DISK
    fallback=1
  elif [[ "$STREAM" == premigrate ]]; then
    KEEP_DAYS="$(env_get BACKUP_PREMIGRATE_RETENTION_DAYS)"; KEEP_DAYS="${KEEP_DAYS:-90}"
    positive_int 'retention-days for premigrate' "$KEEP_DAYS"
    return
  else
    case "$STREAM" in daily) fallback=7 ;; weekly|monthly) fallback=3 ;; esac
  fi
  key="${prefix}_${STREAM^^}_KEEP"
  KEEP_COUNT="$(env_get "$key")"; KEEP_COUNT="${KEEP_COUNT:-$fallback}"
  positive_int "keep-count for '$STREAM' ($key)" "$KEEP_COUNT"
  if [[ "$STREAM" == monthly ]]; then
    key="${prefix}_LONG_KEEP_DAYS"
    LONG_DAYS="$(env_get "$key")"; LONG_DAYS="${LONG_DAYS:-183}"
    [[ "$LONG_DAYS" == 0 ]] || positive_int "$key" "$LONG_DAYS"
  fi
}

not_connected() {
  echo 'backup-db: USB backup drive is not connected'
  write_record notConnected
  STAGE=done
  exit 10
}

source "$(dirname "${BASH_SOURCE[0]}")/lib/backup-destinations.sh"

prepare_destination() (
  select_destination "$1"; STAGE=setup; FAIL_REASON=''; trap destination_exit EXIT
  retention
  STAGE=destination
  WRITE_ROOT="$DEST_ROOT"; MOUNT_INFO=''
  [[ "$KIND" == remote ]] || open_local
  check_space
  claim_marker
  verify_mount
  printf '%s' "$MOUNT_INFO" >"$TMP/mount-$KIND"
  STAGE=done
)

READY=(); ANY_ERROR=0
for target in "${TARGETS[@]}"; do
  isolated prepare_destination "$target"; result=$RESULT
  if [[ "$result" -eq 0 ]]; then
    if [[ "$target" != remote ]]; then
      if ! exec {destination_fd}<"${ROOTS[$target]}"; then
        select_destination "$target"; STAGE=destination
        write_record failure 'cannot hold the backup directory open'; DONE[$target]=1; ANY_ERROR=1; continue
      fi
      FDS[$target]="$destination_fd"
    fi
    MOUNTS[$target]="$(cat "$TMP/mount-$target")"
    READY+=("$target")
  else
    DONE[$target]=1
    [[ "$result" -eq 10 ]] || ANY_ERROR=1
  fi
done
if [[ "${#READY[@]}" -eq 0 ]]; then
  [[ "$ANY_ERROR" -ne 0 ]] || echo 'backup-db: no connected destination; no backup written'
  exit "$ANY_ERROR"
fi

COVERS_UNTIL="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
TS="${COVERS_UNTIL//[-:]/}"
NAME="${DB_NAME}-${TS}${LABEL:+-$LABEL}.dump.age"
LOCAL="$TMP/$NAME"
# Bound the encrypted staging file too: the destination check alone cannot protect /tmp's disk.
# Bash's file-size limit is inherited by age and stops it before it consumes the free-space reserve.
STAGE=encrypt
TEMP_MARGIN="$DISK_RESERVE_BYTES"
if [[ -n "${FDS[disk]:-}" ]]; then
  TEMP_DEVICE="$(stat -c %d "$TMP")" || die 'cannot identify the staging filesystem'
  DISK_DEVICE="$(stat -Lc %d "/proc/self/fd/${FDS[disk]}")" || die 'cannot identify the disk backup filesystem'
  if [[ "$TEMP_DEVICE" == "$DISK_DEVICE" ]]; then
    DISK_MARGIN="$(space_margin disk)"
    if [[ "$DISK_MARGIN" =~ $POSITIVE_INT_RE ]]; then
      TEMP_MARGIN="$DISK_MARGIN"
    fi
  fi
fi
TEMP_RESERVE_KIB=$(( (TEMP_MARGIN + 1023) / 1024 ))
refresh_temp_limit() {
  TEMP_AVAILABLE="$(free_kb "$TMP")"
  [[ "$TEMP_AVAILABLE" =~ ^[0-9]+$ ]] || die 'cannot read staging disk space'
  (( TEMP_AVAILABLE > TEMP_RESERVE_KIB )) || die 'disk nearly full — no room to stage the backup'
  TEMP_LIMIT_KIB=$((TEMP_AVAILABLE - TEMP_RESERVE_KIB))
}

refresh_temp_limit
STAGE=dump
# ⚑ NO PLAINTEXT DUMP TOUCHES THE DISK (issue 533). pg_dump's output is encrypted as it is made, to a key
# that exists for this run only. The key's secret is held in a shell variable and handed to age through a
# pipe, never written to a file: after a crash or power cut the staged file is ciphertext nothing can open,
# and this host never needs the private key (it holds only the public recipients). The filenames and the
# archive are both read back from this one staged file, so they come from the same dump.
# ⚑ NOR IN A TRACE. `bash -x` would print the secret as it is assigned and each time it is handed to age, and a
# saved trace plus the staged file is the plaintext. Tracing is off while the key exists in a command line.
{ XTRACE="${-//[^x]/}"; set +x; } 2>/dev/null
STAGE_KEY="$(age-keygen 2>/dev/null)" && STAGE_RECIPIENT="$(printf '%s\n' "$STAGE_KEY" | age-keygen -y)" \
  && [[ "$STAGE_RECIPIENT" == age1* ]] || die "could not make the key for the staged dump — nothing uploaded"
[[ -z "$XTRACE" ]] || set -x
STAGED="$TMP/dump.age"
(ulimit -f "$TEMP_LIMIT_KIB" && docker compose exec -T -e "PGDATABASE=$DB_NAME" postgres pg_dump -U "$DB_USER" -Fc \
  | age -r "$STAGE_RECIPIENT" -o "$STAGED") \
  || die "pg_dump failed — nothing uploaded"
# Decrypts the staged dump to a pipe. The identity comes through a file descriptor, never a file. A subshell, so
# turning tracing off here (see above) does not turn it off for the rest of the run.
staged_dump() ( set +x; age -d -i <(printf '%s\n' "$STAGE_KEY") "$STAGED" )

# The size in a tar header's size field (offset 124, 12 bytes). Octal digits, or from 8 GiB GNU tar's base-256:
# a first byte of 0x80, then the size in 11 big-endian bytes. Fails on anything else, and on a base-256 size too
# large for shell arithmetic (2^63 and more; no dump comes near). test-backup-status.sh checks it against real
# GNU tar headers.
tar_member_size() { # header-file
  local bytes byte size=0
  read -ra bytes <<<"$(od -An -v -tu1 -j124 -N12 "$1")"
  [[ "${#bytes[@]}" -eq 12 ]] || return 1
  if [[ "${bytes[0]}" == 128 ]]; then
    [[ "${bytes[1]}${bytes[2]}${bytes[3]}" == 000 && "${bytes[4]}" -lt 128 ]] || return 1
    for byte in "${bytes[@]:4}"; do size=$(( size * 256 + byte )); done
  else
    size="$(dd if="$1" bs=1 skip=124 count=12 2>/dev/null | tr -d '\0 ')"
    [[ "$size" =~ ^[0-7]+$ ]] || return 1
    size=$(( 8#$size ))
  fi
  printf '%s\n' "$size"
}

# Select the immutable filenames from the COPY section of this exact dump. A concurrent upload
# is outside the snapshot. If a concurrent removal makes a snapshot file unavailable, tar fails
# and we keep the last good backup. Older schemas may have neither COPY section.
# ⚑ THE LOOKUP READS THE WHOLE STREAM. pg_restore --table may stop once it has what it needs (a schema
# without the table: after the table of contents). Compose then closes its input, and the decrypt still
# writing would die of a broken pipe and fail a good backup. So the container drains what is left, and
# keeps pg_restore's own status.
FILE_LIST="$TMP/supporting-files.list"
staged_dump | docker compose exec -T postgres sh -c \
  'pg_restore --file=- --data-only --schema=public --table=supporting_files --table=recently_deleted_files; status=$?; cat >/dev/null; exit "$status"' |
  awk -F '\t' '
    /^COPY public\.(supporting_files|recently_deleted_files) \(/ {
      col = 0
      n = split($0, columns, /[(), ]+/)
      for (i = 3; i <= n; i++) if (columns[i] == "filename") col = i - 2
      if (!col) exit 1
      copying = 1
      next
    }
    $0 == "\\." { copying = 0 }
    copying {
      if ($col !~ /^[[:alnum:]_][[:alnum:]_.-]*$/) exit 1
      print $col
    }
  ' >"$FILE_LIST" || die "could not read supporting filenames from the dump — nothing uploaded"

if [[ -s "$FILE_LIST" ]]; then
  # The storage key's folder, or the OID's before the migration that adds keys (a premigrate backup).
  # ⚑ AND THE OLD FOLDER THE MIGRATION RECORDED, WHILE THE APP HAS NOT YET MOVED IT. The migration writes
  # the key, but only the app moves `<oid>` to `<key>`, on its next start. A deploy stopped between the
  # two must still pass its premigrate backup, or it could never get as far as starting the app that
  # finishes the move. This is the app's own rule (adoptLegacyFolder): the key's folder if it exists,
  # else the recorded old one. Never the current OID: it changes when the database moves.
  FOUND="$(supporting_files_folder "$DB_USER" "$DB_NAME")" \
    || die "could not locate the supporting files — nothing uploaded"
  read -r FOLDER LEGACY <<<"$FOUND"
  refresh_temp_limit
  (
    ulimit -f "$TEMP_LIMIT_KIB"
    # Only whitespace-free filenames reach this list. BusyBox tar builds need no -T support.
    supporting_files_volume "$FOLDER" \
      'if [ ! -d "$dir" ] && [ "$2" != - ]; then dir="${dir%/*}/$2"; fi; cd "$dir"; set -f; set -- $(cat); exec tar -cf - "$@"' \
      "$LEGACY"
  ) <"$FILE_LIST" >"$TMP/supporting-files.tar" || die "could not archive supporting files — nothing uploaded"
  # The outer tar's database.dump member gives its size before its bytes, so count the dump first. The
  # count reads the staged file, the same bytes the member then streams from.
  PLAIN_BYTES="$(staged_dump | wc -c | tr -d '[:space:]')" \
    || die "cannot read the staged dump — nothing uploaded"
  [[ "$PLAIN_BYTES" =~ ^[1-9][0-9]*$ ]] || die "the staged dump is empty — nothing uploaded"

  # The plaintext dump is the first member of the outer tar, the format restore-db.sh reads. tar writes the
  # member's header itself, from an empty sparse file of the same size, so the checksum is tar's own and no
  # dump byte is copied to disk. Stopping after 512 bytes ends tar with a broken pipe, so its status is not
  # checked; the block is. ⚑ IT MUST BE THE MEMBER'S OWN HEADER: a regular file named database.dump of exactly
  # this size (octal, or GNU base-256 from 8 GiB). Anything else, such as a PAX extended header
  # (TAR_OPTIONS=--format=posix, unset above) or a size the host's tar cannot write in one header, stops the
  # backup here instead of publishing an archive restore cannot read.
  mkdir "$TMP/header" && truncate -s "$PLAIN_BYTES" "$TMP/header/database.dump" \
    || die "could not prepare the archive header — nothing uploaded"
  tar -cf - -C "$TMP/header" database.dump 2>/dev/null | head -c 512 >"$TMP/header.bin" || true
  header_field() { dd if="$TMP/header.bin" bs=1 skip="$1" count="$2" 2>/dev/null | tr -d '\0 '; } # offset length
  HEADER_SIZE="$(tar_member_size "$TMP/header.bin")" || HEADER_SIZE=''
  [[ "$(wc -c <"$TMP/header.bin" | tr -d '[:space:]')" == 512 && "$(header_field 0 100)" == database.dump \
    && "$(header_field 156 1)" == 0 && "$HEADER_SIZE" == "$PLAIN_BYTES" ]] \
    || die "tar did not write a plain header for the database dump ($PLAIN_BYTES bytes) — nothing uploaded"
fi

# The member: the checked header, the dump streamed from the staged file, then zero padding to 512 bytes.
dump_member() {
  cat "$TMP/header.bin" || return 1
  staged_dump || return 1
  head -c "$(( (512 - PLAIN_BYTES % 512) % 512 ))" /dev/zero
}

# ⚑ Inside `backup_bytes | (…) || die`, bash ignores set -e, so every step here must return its own failure.
backup_bytes() {
  if [[ -s "$FILE_LIST" ]]; then
    dump_member || return 1
    tar -cf - -C "$TMP" supporting-files.tar || return 1
  else
    staged_dump || return 1
  fi
}

STAGE=encrypt
refresh_temp_limit
backup_bytes | (ulimit -f "$TEMP_LIMIT_KIB" && exec age "${AGE_RECIPIENT_ARGS[@]}" -o "$LOCAL") \
  || die "could not encrypt the backup — nothing uploaded"
rm -rf "$STAGED" "$TMP/supporting-files.tar" "$TMP/header" "$TMP/header.bin"
SIZE="$(wc -c <"$LOCAL" | tr -d '[:space:]')"
[[ "$SIZE" -gt 0 ]] || die 'encrypted dump is empty — nothing uploaded'

verify_destination() {
  verify_mount
  check_marker
  [[ "$KIND" == remote || ! -L "$WRITE_ROOT/$STREAM" ]] \
    || die 'backup stream directory must not be a symlink'
}

prune_destination() {
  STAGE=prune
  local stream_dir="${WRITE_ROOT%/}/$STREAM/" listing file stamp now epoch i remove long_copy='' saw_current=0
  local stamp_re='[0-9]{8}T[0-9]{6}Z' suffix_re="$STREAM"
  local -a age_filter=() files=() epochs=()
  [[ "$STREAM" != premigrate ]] || suffix_re='premigrate[^/]*'
  local name_re="^($stamp_re)(-$suffix_re)?\.dump\.age\$"
  (( KEEP_DAYS == 0 )) || age_filter=(--min-age "${KEEP_DAYS}d")
  verify_destination
  listing="$(rclone lsf "$stream_dir" --files-only --max-depth 1 --csv "${age_filter[@]}" | LC_ALL=C sort -u)" \
    || return 1
  # CSV quotes names with line breaks. Refuse a quoted listing before treating lines as paths.
  [[ "$listing" != *'"'* ]] || return 1
  while IFS= read -r file; do
    [[ "$file" == "$DB_NAME"-* && "${file#"$DB_NAME"-}" =~ $name_re ]] || continue
    stamp="${BASH_REMATCH[1]}"
    if [[ "$STREAM" == monthly ]]; then
      epoch="$(date -u -d "${stamp:0:4}-${stamp:4:2}-${stamp:6:5}:${stamp:11:2}:${stamp:13:2}Z" +%s)" \
        || return 1
      epochs+=("$epoch")
    fi
    files+=("$file")
    [[ "$file" != "$NAME" ]] || saw_current=1
  done <<<"$listing"

  # Count retention expects to see the copy just written. A partial listing must never drive it.
  (( KEEP_COUNT == 0 || saw_current )) || return 1
  remove=$(( ${#files[@]} - KEEP_COUNT ))
  if (( remove > 0 && LONG_DAYS > 0 )); then
    now="$(date -u -d "$COVERS_UNTIL" +%s)" || return 1
    # The list is oldest first. Round the age up so anything past the exact UTC cutoff expires.
    for ((i=0; i<remove; i++)); do
      if [[ "${files[i]}" != "$NAME" ]] && (( epochs[i] <= now && (now - epochs[i] + 86399) / 86400 <= LONG_DAYS )); then
        long_copy="${files[i]}"
        break
      fi
    done
  fi
  for ((i=0; i<remove; i++)); do
    file="${files[i]}"
    [[ "$file" != "$NAME" && "$file" != "$long_copy" ]] || continue
    verify_destination
    rclone deletefile "$stream_dir$file" || return 1
  done
}

copy_destination() (
  select_destination "$1"; STAGE=destination; FAIL_REASON=''; trap destination_exit EXIT
  umask 077
  WRITE_ROOT="$DEST_ROOT"; MOUNT_INFO="${MOUNTS[$KIND]}"
  [[ "$KIND" == remote ]] || WRITE_ROOT="/proc/self/fd/${FDS[$KIND]}"
  retention
  verify_destination
  check_space
  STAGE=upload
  rclone copyto "$LOCAL" "${WRITE_ROOT%/}/$STREAM/$NAME" --no-traverse || die 'backup copy failed'
  [[ "$KIND" == remote ]] || sync -f "$WRITE_ROOT" || die 'could not sync the backup copy'
  verify_destination
  echo "backup-db: uploaded ${DEST_ROOT%/}/$STREAM/$NAME"
  STAGE=record
  write_record success
  STAGE=done
  echo "backup-db: recorded success in $RECORD_FILE"
  # Pruning is best effort only after a durable success, and never on an unverified destination.
  (trap - EXIT; prune_destination) || echo 'backup-db: WARN prune step failed' >&2
)
SUCCESS_COUNT=0
for target in "${READY[@]}"; do
  isolated copy_destination "$target"; result=$RESULT
  DONE[$target]=1
  if [[ "$result" -eq 0 ]]; then SUCCESS_COUNT=$((SUCCESS_COUNT+1)); else ANY_ERROR=1; fi
done
# An absent USB never turns a disk success into a failure; actual errors remain visible to automation.
if [[ "$ANY_ERROR" -eq 0 && "$SUCCESS_COUNT" -gt 0 && "$STREAM" == daily && -n "$HEALTHCHECK_BACKUP_URL" ]]; then
  curl -fsS -m 15 --retry 3 "$HEALTHCHECK_BACKUP_URL" >/dev/null 2>&1 || echo 'backup-db: WARN heartbeat ping failed' >&2
fi
[[ "$ANY_ERROR" -ne 0 ]] || echo 'backup-db: OK'
exit "$ANY_ERROR"
