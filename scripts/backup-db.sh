#!/usr/bin/env bash
# One encrypted Postgres backup and a shared encrypted file pool on each destination.
# Disk: BACKUP_DISK_DIR (default /var/lib/lesson3-backups; explicit empty disables it). The default
#   folder is skipped as "not set up" until it exists (see below).
# USB/cloud: BACKUP_RCLONE_REMOTE (optional). At least one destination is required.
# Records: out/ops/backup/<disk|usb|remote>/<stream>.json (v2); pre-3a files are moved there once.
# Managed Kenya Lessons copies use the same record format under backup/offsite/<installation-id>.
# Usage: no label = daily; --label weekly|monthly|premigrate[-suffix]; --if-due for the school timer.
# Classroom Navigator's newest backup goes to <disk|USB>/navigator/ after ours (never to a remote).
# --move-old disk|usb CODE makes no backup: it moves another installation's backups aside (see move_old).
# The host's copied-school socket uses --copied-school and expects a success receipt on stdout.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

source "$(dirname "${BASH_SOURCE[0]}")/lib/backup-common.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/backup-offsite.sh"
DEFAULT_DISK_DIR=/var/lib/lesson3-backups
DISK_DIR="$(destination_setting BACKUP_DISK_DIR "$DEFAULT_DISK_DIR")"
REMOTE="$(destination_setting BACKUP_RCLONE_REMOTE '')"
BACKUP_AGE_RECIPIENT="$(env_get BACKUP_AGE_RECIPIENT)"
BACKUP_AGE_RECIPIENT_SCHOOL="$(env_get BACKUP_AGE_RECIPIENT_SCHOOL)"
HEALTHCHECK_BACKUP_URL="$(env_get HEALTHCHECK_BACKUP_URL)"
DB_NAME="$(env_get BACKUP_DB_NAME)"; DB_NAME="${DB_NAME:-lesson3}"
DB_USER="$(env_get BACKUP_DB_USER)"; DB_USER="${DB_USER:-lesson3}"
BACKUP_RECORD_DIR="$REPO_DIR/out/ops/backup"
SCHOOL_SETUP_RECEIPT="$REPO_DIR/out/ops/backup-setup.json"
SCHOOL_KEY_RECORD="$BACKUP_RECORD_DIR/school-key.json"
COPIED_SCHOOL=0
BROWSER=0
BROWSER_USB=0
IF_DUE=0
DUE_CHILD=0
NAVIGATOR_DUE=0
OFFSITE=0
OFFSITE_REPORT=0
OFFSITE_RESULT=0
MOVE_OLD=''
SETUP_MOVE=0
unset SETUP_MOVE_CODE
DUMP_OPTIONS=()
case "${1:-}" in
  --browser)
    BROWSER=1
    exec 3>&1 1>&2
    if [[ -n "$REMOTE" && "$(external_kind "$REMOTE")" == usb ]]; then
      BROWSER_USB=1
    else
      REMOTE=''
    fi ;;
  --if-due) IF_DUE=1 ;;
  --due-label) DUE_CHILD=1 ;;
  --navigator-due) DUE_CHILD=1; NAVIGATOR_DUE=1 ;;
  --offsite-now|--offsite-due)
    OFFSITE=1
    DISK_DIR=''
    BACKUP_RCLONE_REMOTE="$OFFSITE_REMOTE"
    REMOTE="$BACKUP_RCLONE_REMOTE"
    if [[ "$1" == --offsite-due ]]; then DUE_CHILD=1; else OFFSITE_REPORT=1; fi
    ;;
  --move-old)
    MOVE_OLD="${2:-}"; MOVE_CODE="${3:-}"
    [[ ( "$MOVE_OLD" == disk || "$MOVE_OLD" == usb ) && "$MOVE_CODE" =~ ^[0-9a-f]{64}$ ]] || exit 14
    if [[ "${4:-}" == --setup ]]; then
      if [[ "$MOVE_OLD" == usb ]]; then
        [[ "$#" == 5 && "$5" =~ ^[a-f0-9-]{8,64}$ ]] || exit 14
      else
        [[ "$#" == 4 ]] || exit 14
      fi
      SETUP_MOVE=1; SETUP_VOLUME="${5:-}"
    fi ;;
  --copied-school)
  COPIED_SCHOOL=1
  # Keep ordinary progress and failure logs in the host journal. Only a receipt uses the socket.
  exec 3>&1 1>&2
  read -r -t 5 -n 128 EXPECTED_INSTALLATION EXPECTED_HARDWARE SNAPSHOT_ID extra || exit 1
  [[ "$EXPECTED_INSTALLATION" =~ $STORAGE_KEY_RE && "$SNAPSHOT_ID" =~ ^[0-9A-F]{8}-[0-9A-F]{8}-[0-9]+$ && -z "$extra" &&
    "$EXPECTED_HARDWARE" =~ ^(dmi:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|mac:[0-9a-f]{2}(:[0-9a-f]{2}){5})$ ]] || exit 1
  DUMP_OPTIONS=("--snapshot=$SNAPSHOT_ID")
  # The school app talks to Compose's fixed database. Scheduled backups may target a different one.
  DB_NAME=lesson3
  DB_USER=lesson3 ;;
esac
if [[ "$IF_DUE" == 1 && -z "$BACKUP_AGE_RECIPIENT" ]]; then exit 0; fi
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
if [[ "$DUE_CHILD" == 1 && "$NAVIGATOR_DUE" == 0 ]]; then
  case "${2:-}" in daily) ;; weekly|monthly) LABEL="$2" ;; *) exit 1 ;; esac
fi
if [[ "$COPIED_SCHOOL" == 1 ]]; then
  read -r request_id </proc/sys/kernel/random/uuid
  LABEL="premigrate-school-reset-$request_id"
fi
STREAM=""; STAGE=setup; FAIL_REASON=""; LOCKED=0; RECORD_TMP=""; TMP=""
declare -A ROOTS DONE FDS MOUNTS
TARGETS=()
[[ -z "$DISK_DIR" ]] || { TARGETS+=(disk); ROOTS[disk]="$DISK_DIR"; }
if [[ -n "$REMOTE" ]]; then
  REMOTE_KIND="$(external_kind "$REMOTE")"
  if [[ "$NAVIGATOR_DUE" == 0 || "$REMOTE_KIND" == usb ]]; then
    TARGETS+=("$REMOTE_KIND"); ROOTS[$REMOTE_KIND]="$REMOTE"
  fi
fi
if [[ -n "$MOVE_OLD" ]]; then
  [[ -v 'ROOTS[$MOVE_OLD]' ]] || exit 14
  TARGETS=("$MOVE_OLD")
  # A move is not a backup, so its failure never becomes a backup record: the refusal must stay on Manage.
  DONE[$MOVE_OLD]=1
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

# Replace RECORD_FILE with $1 in one step.
publish_record() {
  local tmp_dir="${RECORD_FILE%/*}"
  mkdir -p "$tmp_dir"
  chmod 0755 "$tmp_dir"
  RECORD_TMP="$(mktemp "$tmp_dir/.$STREAM.XXXXXX")"
  printf '%s\n' "$1" >"$RECORD_TMP"
  chmod 0644 "$RECORD_TMP"
  mv -f "$RECORD_TMP" "$RECORD_FILE"
  RECORD_TMP=""
}

# Manage reads at most 1024 characters of a reason (app/src/lib/backupStatus.ts); 1000 leaves a margin.
failure_reason() { json_escape "$(printf '%s' "$1" | tr '\n\r\t' '   ' | cut -c1-1000)" 'failure reason'; }

# ⚑ ATTEMPT ORDER IS A NUMBER, NOT A TIME. Times are whole seconds, so a success and a failure can
# share one, and the page must still know which came last (review 2026-10-21: a tie read as
# "Succeeded" after a later failure). One counter for every stream, advanced only under the lock.
# Leaves the next number in its caller's `seq`.
next_seq() {
  seq="$(cat "$BACKUP_RECORD_DIR/.seq" 2>/dev/null || true)"
  [[ "$seq" =~ ^[0-9]{1,15}$ ]] || seq=0
  seq=$((seq + 1))
  if printf '%s\n' "$seq" >"$BACKUP_RECORD_DIR/.seq.tmp"; then
    mv -f "$BACKUP_RECORD_DIR/.seq.tmp" "$BACKUP_RECORD_DIR/.seq"
  fi
}

write_record() { # success|failure|notConnected|notInstalled (the last only for Classroom Navigator)
  if [[ "$STREAM" == navigator ]]; then write_navigator_record "$@"; return; fi
  local now since history success attempt seq
  now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  next_seq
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
    attempt+=", \"stage\": \"$STAGE\", \"reason\": \"$(failure_reason "$2")\""
  elif [[ "$1" == notConnected ]]; then
    local reason='The backup drive is not connected.'
    [[ "$OFFSITE" == 0 ]] || reason="Couldn't reach kenyalessons.org."
    attempt+=", \"reason\": \"$reason\""
  fi
  attempt+='}'
  history="$(printf '%s\n' "$history" | { grep -E "^$ISO_RE\$" || true; } | sed 's/.*/"&"/' | paste -sd, - | sed 's/,/, /g')"
  publish_record "$(printf '{\n  "version": 2,\n  "stream": "%s",\n  "recordingSince": "%s",\n  "lastSuccess": %s,\n  "lastAttempt": %s,\n  "history": [%s]\n}' \
    "$STREAM" "$since" "$success" "$attempt" "$history")"
}

select_destination() {
  KIND="$1"; DEST_ROOT="${ROOTS[$KIND]}"
  RECORD_FILE="${OFFSITE_RECORD_DIR:-$BACKUP_RECORD_DIR/$KIND}/$STREAM.json"
}

# Best effort: a failure to record must never mask the failure being recorded.
record_failure() { # exit-status
  write_record failure "${FAIL_REASON:-stopped during $STAGE (exit $1)}" 2>/dev/null || true
}

cleanup() {
  local status=$?
  # The timer reports the combined exit status. Its children own all per-backup records.
  if [[ "$IF_DUE" == 0 && "$status" -ne 0 && "$LOCKED" -eq 1 && -n "$STREAM" ]]; then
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
  if [[ "$status" -ne 0 && "$STAGE" != done ]]; then
    if [[ "$OFFSITE" == 1 ]]; then
      if [[ "$(offsite_online_id)" != "$OFFSITE_ID" ]]; then
        FAIL_REASON='The off-site backup stopped when the school went Offline.'
        record_failure "$status"
        exit 13
      elif [[ "$(cat "$OFFSITE_ERROR_FILE" 2>/dev/null || true)" == quota ]]; then
        FAIL_REASON='Kenya Lessons has no room for this copy. Ask ARES for help.'
        record_failure "$status"
        exit 12
      elif [[ -s "$OFFSITE_ERROR_FILE" ]] || ! offsite_reachable; then
        write_record notConnected || true
        exit 10
      fi
    fi
    record_failure "$status"
  fi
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
if [[ "$NAVIGATOR_DUE" == 1 ]]; then STREAM=navigator; fi
need flock
positive_int BACKUP_LOCK_WAIT_SECONDS "$LOCK_WAIT"
if [[ "$COPIED_SCHOOL" == 1 ]]; then
  # Run as the backup operator so the socket cannot leave root-owned records behind for their cron.
  for directory in "$REPO_DIR/out/ops" "$BACKUP_RECORD_DIR"; do
    [[ ! -e "$directory" || -O "$directory" ]] || die 'run the backup service as the operator who owns the backup records'
  done
fi
mkdir -p "$BACKUP_RECORD_DIR"
# Only operational records are public to the read-only app mount, never backup archives.
chmod 0755 "$REPO_DIR/out/ops" "$BACKUP_RECORD_DIR"
STAGE=lock
if [[ "$DUE_CHILD" == 1 || "$SETUP_MOVE" == 1 ]]; then
  [[ /proc/self/fd/8 -ef "$BACKUP_RECORD_DIR/.lock" ]] && flock -n 8 || die 'missing scheduler lock'
else
  exec 8>"$BACKUP_RECORD_DIR/.lock"
  if ! flock -n 8; then
    if [[ "$IF_DUE" == 1 ]]; then exit 0; fi
    if [[ -n "$MOVE_OLD" ]]; then exit 75; fi
    if [[ "$BROWSER" == 1 ]]; then
      printf 'result\tbusy\n' >&3 || true
      exit 0
    fi
    echo "backup-db: another backup is running; waiting up to ${LOCK_WAIT}s for it to finish"
    flock -w "$LOCK_WAIT" 8 || die "another backup was still running after ${LOCK_WAIT}s"
  fi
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

school_is_setup() {
  [[ "$BACKUP_AGE_RECIPIENT_SCHOOL" =~ ^age1[a-z0-9]+$ ]] &&
    grep -qsF "\"recipient\":\"$BACKUP_AGE_RECIPIENT_SCHOOL\"" "$SCHOOL_SETUP_RECEIPT"
}

expected_school_key_hash() {
  local source="$SCHOOL_SETUP_RECEIPT"
  if ! grep -qsF '"keySha256"' "$source"; then
    source="$SCHOOL_KEY_RECORD"
    grep -qsF "\"recipient\":\"$BACKUP_AGE_RECIPIENT_SCHOOL\"" "$source" || return 0
  fi
  sed -nE 's/.*"keySha256":"([0-9a-f]{64})".*/\1/p' "$source"
}

school_key_hash() {
  local size
  [[ -f "$1" && ! -L "$1" ]] || return 1
  size="$(stat -c %s -- "$1")" || return 1
  [[ "$size" -ge 100 && "$size" -le 8192 ]] || return 1
  sha256_file "$1"
}

# For setup receipts that predate fingerprints. Age armor wraps base64 in BEGIN and END lines.
# The decoded payload needs at least a 16-byte nonce and a 16-byte authentication tag.
legacy_key_format() {
  [[ "$(head -n1 -- "$1")" == '-----BEGIN AGE ENCRYPTED FILE-----' &&
     "$(tail -n1 -- "$1")" == '-----END AGE ENCRYPTED FILE-----' ]] || return 1
  sed '1d;$d' "$1" | tr -d '\n' | base64 -d 2>/dev/null | perl -e '
    local $/;
    my $data = <STDIN> // "";
    exit($data =~ m{\Aage-encryption\.org/v1\n-> scrypt } && $data =~ /^--- [^\n]+\n.{32}/ms ? 0 : 1);
  '
}

# Manage can read these records, but cannot open the key on the host disk.
record_school_key() {
  school_is_setup || return 0
  local key="$DISK_DIR/school-recovery-key.age" expected observed enrolled=0
  local RECORD_FILE="$SCHOOL_KEY_RECORD" STREAM=school-key
  expected="$(expected_school_key_hash)"
  observed=''
  if [[ -n "$DISK_DIR" ]]; then observed="$(school_key_hash "$key")" || observed=''; fi
  if [[ -z "$expected" && -n "$observed" ]] && ! grep -qsF '"keySha256"' "$SCHOOL_SETUP_RECEIPT" &&
    legacy_key_format "$key" && [[ "$(school_key_hash "$key")" == "$observed" ]]; then
    expected="$observed"
    enrolled=1
  fi
  # An untrusted legacy key has no recorded fingerprint.
  [[ -n "$expected" ]] || observed=''
  expected="${expected:+\"$expected\"}"
  observed="${observed:+\"$observed\"}"
  publish_record "$(printf '{"recipient":"%s","keySha256":%s,"observedSha256":%s}' \
    "$BACKUP_AGE_RECIPIENT_SCHOOL" "${expected:-null}" "${observed:-null}")"
  if [[ "$enrolled" == 1 ]]; then sync -f "$BACKUP_RECORD_DIR"; fi
}

if [[ "$OFFSITE" == 1 ]]; then
  # Resolve the live school setting under the same lock as other backups, before any network I/O.
  if ! offsite_activate; then
    LOCKED=0
    [[ "$DUE_CHILD" == 1 ]] && exit 0
    exit 13
  fi
  OFFSITE_RECORD_DIR="$(offsite_record_dir "$OFFSITE_ID")"
  offsite_receipt "$OFFSITE_ID" || die 'cannot record off-site backup setup'
else
  migrate_records
  if [[ -z "$MOVE_OLD" && "$DUE_CHILD" == 0 ]]; then
    isolated record_school_key
    [[ "$RESULT" == 0 ]] || echo 'backup-db: WARN could not record the school key check' >&2
  fi
fi
if [[ "$IF_DUE" == 1 ]]; then
  # Compare calendar dates in the server's time zone. UTC arithmetic on those date strings keeps
  # the seven-day comparison independent of daylight-saving transitions.
  today="$(date +%F)"
  week_ago="$(date -u -d "$today 7 days ago" +%F)"
  stream_due() {
    local last="$2"
    case "$1" in
      daily) [[ "$last" != "$today" ]] ;;
      weekly) [[ -z "$last" || "$last" < "$week_ago" || "$last" == "$week_ago" ]] ;;
      monthly) [[ -z "$last" || "${last:0:7}" < "${today:0:7}" ]] ;;
    esac
  }
  status=0
  for stream in daily weekly monthly; do
    latest=''
    for target in "${TARGETS[@]}"; do
      RECORD_FILE="$BACKUP_RECORD_DIR/$target/$stream.json"
      success="$(previous_group lastSuccess)"
      if [[ "$success" =~ \"coversUntil\":\ \"($ISO_RE)\" ]]; then
        taken="${BASH_REMATCH[1]}"
        if [[ "$target" != remote ]]; then
          if [[ ! "$success" =~ \"filename\":\ \"([a-zA-Z0-9_.+-]+\.dump\.age)\" ]]; then continue; fi
          file="${ROOTS[$target]}/$stream/${BASH_REMATCH[1]}"
          [[ -f "$file" && ! -L "$file" ]] || continue
        fi
        day="$(date -d "$taken" +%F)" || continue
        if [[ "$day" > "$latest" ]]; then latest="$day"; fi
      fi
    done
    stream_due "$stream" "$latest" || continue
    "$BASH" "$REPO_DIR/scripts/backup-db.sh" --due-label "$stream" || status=1
  done
  # Navigator makes its own backups during the day, so look for a new one every time, also when none of
  # ours is due. Its result has its own record and never changes this run's exit status.
  "$BASH" "$REPO_DIR/scripts/backup-db.sh" --navigator-due || true
  # The local schedule uses its existing rules. Catch up the off-site destination independently,
  # even when disk and USB already have today's copy.
  if offsite_has_config &&
     id="$(offsite_online_id)" && offsite_config "$id" >/dev/null; then
    for stream in daily weekly monthly; do
      RECORD_FILE="$(offsite_record_dir "$id")/$stream.json"
      success="$(previous_group lastSuccess)"
      latest=''
      if [[ "$success" =~ \"coversUntil\":\ \"($ISO_RE)\" ]]; then
        latest="$(date -d "${BASH_REMATCH[1]}" +%F)" || latest=''
      fi
      stream_due "$stream" "$latest" || continue
      "$BASH" "$REPO_DIR/scripts/backup-db.sh" --offsite-due "$stream" || status=1
      # A closed connection or quota refusal affects every stream. Try again on the next timer tick.
      attempt="$(previous_group lastAttempt)"
      [[ "$attempt" != *'"outcome": "notConnected"'* && "$attempt" != *'"outcome": "failure"'* ]] || break
    done
  fi
  exit "$status"
fi

# ── Classroom Navigator's backup (issue 1331) ────────────────────────────────────────────────────────
# Navigator (another app on this server) writes its own backups to this folder and names the newest in
# latest.json. Copy that one, encrypted to our keys, to navigator/ on the disk and the USB drive.
# ⚑ LEARNERS' NAMES AND MARKS: never off-site and never to a `remote` destination.
# ⚑ ANOTHER APP'S FOLDER: read only, and nothing in it is trusted. latest.json is matched, never run; only
# an exact file name is accepted; links are refused; size and checksum are taken of the bytes given to age.
# ⚑ OUR OWN BACKUP NEVER DEPENDS ON IT. It runs after ours, in a subshell with its own record.
# Only the tests set BACKUP_NAVIGATOR_TEST_DIR and BACKUP_NAVIGATOR_TEST_SYS.
NAVIGATOR_DIR="${BACKUP_NAVIGATOR_TEST_DIR:-/var/lib/ares-cbe-backup}"
NAVIGATOR_SYS="${BACKUP_NAVIGATOR_TEST_SYS:-/sys}"
NAVIGATOR_NAME_RE='navigator-[0-9]{8}T[0-9]{6}Z\.tar\.gz'
NAVIGATOR_FILE='' NAVIGATOR_SIZE='' NAVIGATOR_HASH='' NAVIGATOR_CREATED='' NAVIGATOR_COPIED_AT=''
NAVIGATOR_NEWEST=null NAVIGATOR_PROBLEM='' NAVIGATOR_COPIES=() NAVIGATOR_KEPT=''

# False when Navigator is not on this server or has never made a backup. A folder we cannot look into
# counts as present: that is a failure to report, not a server without Navigator.
navigator_present() {
  [[ -e "$NAVIGATOR_DIR" || -L "$NAVIGATOR_DIR" ]] || return 1
  [[ ! -d "$NAVIGATOR_DIR" || ! -r "$NAVIGATOR_DIR" || ! -x "$NAVIGATOR_DIR" ||
    -e "$NAVIGATOR_DIR/latest.json" || -L "$NAVIGATOR_DIR/latest.json" ]]
}

write_navigator_record() { # success|failure|notConnected|notInstalled [reason]
  local now attempt success failure details copied_at seq
  now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  next_seq
  success="$(previous_group lastSuccess)"
  failure="$(previous_group lastFailure)"
  attempt="{\"seq\": $seq, \"at\": \"$now\", \"outcome\": \"$1\""
  if [[ "$1" == failure ]]; then
    details="\"stage\": \"$STAGE\", \"reason\": \"$(failure_reason "$2$NAVIGATOR_KEPT")\"}"
    attempt+=", $details"
    failure="{\"at\": \"$now\", $details"
  else
    attempt+='}'
  fi
  # A file that was already there keeps the time it was copied.
  if [[ "$1" == success ]] && [[ -n "$NAVIGATOR_COPIED_AT" || "$success" != *"\"$NAVIGATOR_FILE.age\""* ]]; then
    copied_at="${NAVIGATOR_COPIED_AT:-$(date -u -r "$WRITE_ROOT/navigator/$NAVIGATOR_FILE.age" +%Y-%m-%dT%H:%M:%SZ)}"
    success="$(printf '{"completedAt": "%s", "filename": "%s", "createdAt": "%s", "sizeBytes": %s, "destination": "%s"}' \
      "$copied_at" "$NAVIGATOR_FILE.age" "$NAVIGATOR_CREATED" "$NAVIGATOR_SIZE" \
      "$(json_escape "$DEST_ROOT" 'backup destination')")"
  fi
  publish_record "$(printf '{\n  "version": 1,\n  "stream": "navigator",\n  "lastSuccess": %s,\n  "lastAttempt": %s,\n  "lastFailure": %s,\n  "newest": %s\n}' \
    "$success" "$attempt" "$failure" "$NAVIGATOR_NEWEST")"
}

navigator_denied() {
  STAGE=access
  die "Content Manager's backup can't read Classroom Navigator's backups. Ask the ARES technician."
}

# Writes the file $1 from Navigator's folder to stdout, at most $2 bytes. With "exact", the file must have
# exactly $2 bytes and all of them must be written. Exit 2: missing or not an ordinary file, 3: may not be
# read, 4: another size, or the read stopped early.
# ⚑ ONE OPEN, THEN THE CHECKS, ON THAT DESCRIPTOR. Bash's own open follows links and waits for ever on a pipe,
# and a check before it can be out of date. Perl is in every Debian and Ubuntu base system (perl-base).
# shellcheck disable=SC2016 # Perl's variables, not the shell's.
NAVIGATOR_READER='
  use strict; use Fcntl; use Errno;
  my ($folder, $name, $left, $exact) = @ARGV;
  sub refuse { exit($!{EACCES} ? 3 : 2) }
  sysopen(my $dir, $folder, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_NONBLOCK) or refuse();
  sysopen(my $file, "/proc/self/fd/" . fileno($dir) . "/$name", O_RDONLY | O_NOFOLLOW | O_NONBLOCK) or refuse();
  my @stat = stat($file);
  exit 2 unless @stat && -f _;
  exit 4 if $exact && $stat[7] != $left;
  while ($left > 0) {
    my $read = sysread($file, my $bytes, $left < 65536 ? $left : 65536);
    exit 4 unless defined $read;
    last if $read == 0;
    for (my $done = 0; $done < $read;) {
      my $wrote = syswrite(STDOUT, $bytes, $read - $done, $done);
      exit 5 unless defined $wrote;
      $done += $wrote;
    }
    $left -= $read;
  }
  exit 4 if $exact && $left;
'
navigator_bytes() { perl -e "$NAVIGATOR_READER" "$NAVIGATOR_DIR" "$@"; }

# Reads latest.json: one flat object of strings, numbers, true, false or null. Anything else is refused.
# Needs LC_ALL=C, so every pattern sees the bytes as they are in the file.
read_navigator() {
  local raw="$TMP/navigator-latest" status=0 bytes rest key value ws=$'[ \t\n\r]*' plain=$'[^"\\\x01-\x1f]'
  local escape='\\(["\\/bfnrt]|u[0-9A-Fa-f]{4})' number='-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?'
  local file='' size='' hash='' created='' last_error=null string pair short
  local time_re='^"([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})(\.[0-9]+)?(Z|[+-][0-9]{2}:?[0-9]{2})"$'
  string="\"(($plain|$escape)*)\""
  pair="^$ws$string$ws:$ws($string|$number|true|false|null)$ws([,}])"
  # Up to 250 characters. One character is an escape, one ASCII byte, or the bytes of one UTF-8 character.
  short=$'^"([]-\x7f\x20\x21\x23-\x5b]|[\xc2-\xf4][\x80-\xbf]+|'"$escape"'){0,250}'
  NAVIGATOR_NEWEST=null NAVIGATOR_FILE='' NAVIGATOR_CREATED=''
  STAGE=source
  NAVIGATOR_PROBLEM="latest.json in Classroom Navigator's backup folder is missing or is not an ordinary file"
  navigator_bytes latest.json 8193 >"$raw" || status=$?
  [[ "$status" != 3 ]] || navigator_denied
  [[ "$status" == 0 ]] || return 1
  NAVIGATOR_PROBLEM="Classroom Navigator's latest.json cannot be understood"
  # Bash drops a NUL without saying so. Count the bytes in the file itself before the shell reads it.
  bytes="$(tr -d '\0' <"$raw" | wc -c)"
  [[ "$bytes" -le 8192 && "$bytes" == "$(wc -c <"$raw")" ]] || return 1
  iconv -f UTF-8 -t UTF-8 <"$raw" >/dev/null 2>&1 || return 1
  rest="$(<"$raw")"
  [[ "$rest" =~ ^$ws\{ ]] || return 1
  rest="${rest#*\{}"
  while :; do
    [[ "$rest" =~ $pair ]] || return 1
    key="${BASH_REMATCH[1]}"; value="${BASH_REMATCH[4]}"
    case "$key" in
      file) file="$value" ;;
      sizeBytes) size="$value" ;;
      sha256) hash="$value" ;;
      createdAt) created="$value" ;;
      lastError) last_error="$value" ;;
    esac
    rest="${rest:${#BASH_REMATCH[0]}}"
    [[ "${BASH_REMATCH[11]}" == , ]] || break
  done
  [[ "$rest" =~ ^$ws$ && ( "$last_error" == null || "$last_error" == \"* ) ]] || return 1
  # Kept as the JSON text it was, so it needs no second escaping, and cut to 250 characters.
  if [[ "$last_error" == '""' ]]; then
    last_error=null
  elif [[ "$last_error" =~ $short ]]; then
    last_error="${BASH_REMATCH[0]}\""
  fi
  if [[ "$created" =~ $time_re ]]; then
    NAVIGATOR_CREATED="$(date -u -d "${BASH_REMATCH[1]}${BASH_REMATCH[3]}" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null)" || NAVIGATOR_CREATED=''
  fi
  value=null
  if [[ -n "$NAVIGATOR_CREATED" ]]; then value="\"$NAVIGATOR_CREATED\""; fi
  NAVIGATOR_NEWEST="{\"createdAt\": $value, \"lastError\": $last_error}"
  NAVIGATOR_PROBLEM="Classroom Navigator's latest.json does not name a usable backup file"
  [[ -n "$NAVIGATOR_CREATED" && "$size" =~ $POSITIVE_INT_RE ]] || return 1
  NAVIGATOR_SIZE="$size"
  [[ "$hash" =~ ^\"([0-9a-f]{64})\"$ ]] || return 1
  NAVIGATOR_HASH="${BASH_REMATCH[1]}"
  [[ "$file" =~ ^\"($NAVIGATOR_NAME_RE)\"$ ]] || return 1
  NAVIGATOR_FILE="${BASH_REMATCH[1]}"
}

# True when the disk $1 is attached to this server; $2 is lsblk's transport for it. ⚑ ONLY WHAT IS KNOWN TO BE
# LOCAL PASSES: a network disk of a kind not listed here, or one lsblk cannot name, is refused.
navigator_local_disk() {
  local disk="$NAVIGATOR_SYS/class/block/$1" path transport local_paths=0
  case "$1:$2" in
    nvme*)
      # lsblk says "nvme" from the disk's name alone, also for one on another server. The controller knows:
      # pcie, or tcp, rdma, fc or loop. A disk with more than one path has a controller for each.
      for path in "$disk/device/transport" "$disk"/device/nvme*/transport; do
        [[ -e "$path" ]] || continue
        transport="$(cat "$path")" || return 1
        [[ "$transport" == pcie ]] || return 1
        local_paths=$((local_paths + 1))
      done
      (( local_paths > 0 )) ;;
    # Older versions of lsblk give no transport for a memory card, eMMC or a virtual machine's disk.
    mmcblk*|vd[a-z]*|*:sata|*:ata|*:sas|*:spi) return 0 ;;
    *:usb)
      # A USB drive of another computer, attached over the network (USB/IP), hangs on this virtual controller.
      path="$(readlink -e "$disk")" || return 1
      [[ "$path" != */vhci_hcd* ]] ;;
    *) return 1 ;;
  esac
}

# ⚑ "disk" AND "usb" ARE ONLY WHAT THE SETTINGS SAY. A shared folder on the network can be mounted at either
# path, or at navigator/ itself. Ask the kernel what is really there, and go on only for a disk in or on this
# server, and for the USB destination only a USB drive. Every disk under the folder must pass (LVM and RAID have
# several), and none may be a loop device: its file can be anywhere.
# Out of scope (owner, 2026-12-27): Btrfs or ZFS spread over several disks, of which findmnt names only one. Every
# school server is made from the same single-disk image.
local_storage() { # folder — if false, STORAGE_PROBLEM says why
  local folder="$1" device layers='' name type transport disks=0 safe=1
  STORAGE_PROBLEM="not a disk in this server"
  [[ "$KIND" != usb ]] || STORAGE_PROBLEM="not a USB drive"
  need findmnt; need lsblk
  device="$(findmnt -T "$folder" -rn --nofsroot -o SOURCE)" || device=''
  if [[ "$device" =~ ^/dev/[a-zA-Z0-9._/-]+$ ]]; then
    layers="$(lsblk -snro KNAME,TYPE,TRAN -- "$device" 2>/dev/null)" || layers=''
  fi
  while read -r name type transport; do
    case "$type" in
      disk)
        disks=$((disks + 1))
        if [[ "$KIND" == usb && "$transport" != usb ]] || ! navigator_local_disk "$name" "$transport"; then safe=0; fi ;;
      loop) safe=0 ;;
    esac
  done <<<"$layers"
  (( disks > 0 && safe ))
}
check_navigator_storage() {
  local folder="${DEST_ROOT%/}/navigator"
  [[ -d "$folder" ]] || folder="$DEST_ROOT"
  local_storage "$folder" \
    || die "the backup folder is $STORAGE_PROBLEM, so Classroom Navigator's backup was not copied there"
}

# The names of our copies in navigator/, oldest first, in NAVIGATOR_COPIES. Other names are never ours.
list_navigator() {
  local path name
  NAVIGATOR_COPIES=()
  for path in "$WRITE_ROOT/navigator"/navigator-*; do
    name="${path##*/}"
    if [[ "$name" =~ ^$NAVIGATOR_NAME_RE\.age$ && -f "$path" && ! -L "$path" ]]; then NAVIGATOR_COPIES+=("$name"); fi
  done
}

# True when the file $1 has the bytes we wrote for the copy named $2: its checksum is the one in the file beside it,
# which is made from age's output while the copy is written. ⚑ NEVER MAKE THAT FILE FROM A COPY ALREADY THERE: it would only
# record the damage. A copy without one (made by v1.28) is not verified, and is made again.
# Only the copy of Navigator's newest file is checked. Reading all the older ones on every run would cost several
# seconds each time on a USB drive; age itself finds any damage when one is unlocked.
navigator_verified() {
  local copy="$1" hash
  [[ -f "$copy" && ! -L "$copy" && -f "$copy.sha256" && ! -L "$copy.sha256" ]] || return 1
  [[ "$(stat -c %s -- "$copy")" -gt "$NAVIGATOR_SIZE" ]] || return 1
  hash="$(sha256_file "$copy")" || return 1
  printf '%s  %s\n' "$hash" "$2" | cmp -s - "$copy.sha256"
}

# Returns 1 only when Navigator's file is the problem, so the caller may read latest.json again.
# ⚑ Its callers test its status, which turns `set -e` off in here: every step handles its own failure.
store_navigator() { # copies to keep
  local folder="$WRITE_ROOT/navigator" name="$NAVIGATOR_FILE.age" incoming hash_fd hash_pid hashed=0 newer=0 copy keep="$1"
  local -a status
  incoming="$folder/.incoming"
  NAVIGATOR_KEPT=''
  STAGE=destination
  verify_destination
  check_navigator_storage
  rm -f -- "$incoming" "$incoming.sha256" || die 'cannot remove an interrupted copy'
  if [[ -e "$folder/$name" || -L "$folder/$name" ]]; then
    [[ -f "$folder/$name" && ! -L "$folder/$name" ]] || die "the copy already in navigator/ is not an ordinary file: $name"
  fi
  list_navigator
  for copy in "${NAVIGATOR_COPIES[@]}"; do
    if [[ "$copy" > "$name" ]]; then newer=$((newer + 1)); fi
  done
  # Pruning also runs when there is nothing to copy, and before the space check: a lower BACKUP_NAVIGATOR_KEEP must
  # free its space now, on a full disk too, and a cleanup that was cut short must finish.
  if (( newer < $1 )) && navigator_verified "$folder/$name" "$name"; then
    prune_navigator "$keep" || prune_navigator_warning
    return 0
  fi
  # ⚑ A copy we cannot trust must not push out an older good one: until it is replaced, it does not count.
  if [[ -e "$folder/$name" ]] && (( newer < $1 )); then keep=$((keep + 1)); fi
  prune_navigator "$keep" || prune_navigator_warning
  # An older file than all the copies we keep would push out a newer one, or be deleted at once. Say so instead.
  (( newer < $1 )) || die "$NAVIGATOR_FILE is older than the copies already kept, so it was not copied"
  # From here every failure leaves the old copy where it is, and its record says so.
  if [[ -e "$folder/$name" ]]; then
    NAVIGATOR_KEPT=". The copy already kept, $name, could not be verified or replaced"
  fi
  mkdir -p -- "$folder" || die 'cannot make the navigator folder'
  # Measured in navigator/ itself, which can be a disk of its own. age adds a header under 4 KiB and 16 bytes for
  # each 64 KiB.
  check_space $((NAVIGATOR_SIZE + NAVIGATOR_SIZE / 4096 + 4096)) "$folder"
  STAGE=encrypt
  exec {hash_fd}> >(sha256sum >"$TMP/navigator-hash")
  hash_pid=$!
  # The reader counts the bytes it sends, and the checksum is of that same stream. The second checksum is of what age
  # wrote, before it reaches the drive, so a drive that spoils the copy cannot spoil its checksum too.
  navigator_bytes "$NAVIGATOR_FILE" "$NAVIGATOR_SIZE" exact | tee "/dev/fd/$hash_fd" |
    age "${AGE_RECIPIENT_ARGS[@]}" | tee -- "$incoming" | sha256sum >"$TMP/navigator-copy-hash"
  status=("${PIPESTATUS[@]}")
  exec {hash_fd}>&-
  wait "$hash_pid" || hashed=1
  case "${status[0]}" in
    2|3|4)
      rm -f -- "$incoming"
      STAGE=source
      [[ "${status[0]}" != 3 ]] || navigator_denied
      NAVIGATOR_PROBLEM="$NAVIGATOR_FILE in Classroom Navigator's backup folder is missing or is not an ordinary file"
      [[ "${status[0]}" == 2 ]] || NAVIGATOR_PROBLEM="$NAVIGATOR_FILE does not have the size in Classroom Navigator's latest.json"
      return 1 ;;
  esac
  if [[ "${status[*]}" != '0 0 0 0 0' || "$hashed" != 0 ]]; then
    rm -f -- "$incoming"
    die "could not encrypt Classroom Navigator's backup"
  fi
  if [[ "$(cut -d' ' -f1 "$TMP/navigator-hash")" != "$NAVIGATOR_HASH" ]]; then
    rm -f -- "$incoming"
    STAGE=source
    NAVIGATOR_PROBLEM="$NAVIGATOR_FILE does not match the checksum in Classroom Navigator's latest.json"
    return 1
  fi
  STAGE=upload
  # In the format of sha256sum, so a technician can check a copy with sha256sum -c.
  if ! { printf '%s  %s\n' "$(cut -d' ' -f1 "$TMP/navigator-copy-hash")" "$name" >"$incoming.sha256" &&
    sync -f "$incoming"; }; then
    rm -f -- "$incoming" "$incoming.sha256"
    die "could not write Classroom Navigator's backup"
  fi
  # ⚑ READ IT BACK BEFORE IT REPLACES ANYTHING. A drive can spoil bytes and report no error, and the old copy may still
  # be a good one. dd first drops the file from memory, so the bytes come from the drive; where that is not
  # possible, the check still runs on what memory has.
  dd if="$incoming" iflag=nocache count=0 status=none 2>/dev/null || true
  if ! navigator_verified "$incoming" "$name"; then
    rm -f -- "$incoming" "$incoming.sha256"
    die "the new copy of Classroom Navigator's backup was damaged while it was written, so it was not used"
  fi
  verify_destination
  check_navigator_storage
  # ⚑ THE CHECKSUM FIRST, THEN THE COPY. Each takes its name in one step, and an old copy stays until the new one
  # replaces it. Stopped in between, the two do not match, so the next run makes the copy again.
  if ! { mv -f -T -- "$incoming.sha256" "$folder/$name.sha256" && mv -f -T -- "$incoming" "$folder/$name"; }; then
    rm -f -- "$incoming" "$incoming.sha256"
    die "could not save Classroom Navigator's backup"
  fi
  NAVIGATOR_KEPT=''
  sync -f "$folder" || die "could not sync Classroom Navigator's backup"
  NAVIGATOR_COPIED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}

# Keeps the newest $1 copies by the time in their names, and no checksum file without its copy. store_navigator
# makes sure a new one is among them.
prune_navigator() {
  local i remove path name
  list_navigator
  remove=$(( ${#NAVIGATOR_COPIES[@]} - $1 ))
  for ((i=0; i<remove; i++)); do
    verify_destination
    rm -f -- "${WRITE_ROOT:?}/navigator/${NAVIGATOR_COPIES[i]:?}" || return 1
  done
  # A link with such a name goes too; rm removes the link itself, never what it points to. A folder is not ours.
  for path in "$WRITE_ROOT/navigator"/navigator-*.sha256; do
    name="${path##*/}"
    [[ "$name" =~ ^$NAVIGATOR_NAME_RE\.age\.sha256$ && ! -e "${path%.sha256}" ]] || continue
    [[ -L "$path" || ! -d "$path" ]] || continue
    verify_destination
    rm -f -- "$path" || return 1
  done
}

prune_navigator_warning() { echo "backup-db: WARN could not remove Classroom Navigator's oldest copies" >&2; }

copy_navigator() (
  STREAM=navigator; select_destination "$1"; STAGE=setup; FAIL_REASON=''; trap destination_exit EXIT
  [[ "$KIND" == disk || "$KIND" == usb ]] || die "Classroom Navigator's backup only goes to the server disk or a USB drive"
  if ! navigator_present; then
    write_record notInstalled
    STAGE=done
    exit 0
  fi
  umask 077
  export LC_ALL=C
  need perl; need iconv
  keep="$(env_get BACKUP_NAVIGATOR_KEEP)"; keep="${keep:-7}"
  positive_int BACKUP_NAVIGATOR_KEEP "$keep"
  # Navigator may replace its files while we read them, so a problem with them gets one more try.
  read_navigator || read_navigator || die "$NAVIGATOR_PROBLEM"
  STAGE=destination
  open_local
  store_navigator "$keep" || { read_navigator && store_navigator "$keep"; } || die "$NAVIGATOR_PROBLEM"
  STAGE=record
  write_record success
  STAGE=done
  [[ -n "$NAVIGATOR_COPIED_AT" ]] || exit 0
  echo "backup-db: copied Classroom Navigator's backup to ${DEST_ROOT%/}/navigator/$NAVIGATOR_FILE.age"
  prune_navigator "$keep" || prune_navigator_warning
)

copy_navigator_everywhere() {
  local target
  for target in "${TARGETS[@]}"; do
    [[ "$target" != remote ]] || continue
    isolated copy_navigator "$target"
  done
}

if [[ "$NAVIGATOR_DUE" == 1 ]]; then
  [[ "${#TARGETS[@]}" -gt 0 ]] || exit 0
  # Without Navigator there is nothing to ask the database for.
  if ! navigator_present; then copy_navigator_everywhere; exit 0; fi
fi

[[ "${#TARGETS[@]}" -gt 0 ]] || die "no backup destination is set up: create the disk backup folder ($DEFAULT_DISK_DIR) or set BACKUP_RCLONE_REMOTE"
for target in "${TARGETS[@]}"; do reject_unsupported_json_controls "${ROOTS[$target]}" 'backup destination'; done
reject_unsupported_json_controls "$DB_NAME" BACKUP_DB_NAME
reject_unsupported_json_controls "$LABEL" --label
for part in "$DB_NAME" "$LABEL"; do
  [[ "$part" != */* && "$part" != *$'\n'* && "$part" != *$'\r'* && "$part" != *$'\t'* ]] \
    || die 'the database name and backup label must fit on one line and cannot contain a slash or tab'
done
for tool in docker age age-keygen rclone cmp tar truncate sha256sum sync; do need "$tool"; done
# The outer archive's layout is the one restore-db.sh reads; an operator's tar defaults (a format, compression)
# must not change it.
unset TAR_OPTIONS
[[ -n "$BACKUP_AGE_RECIPIENT" ]] || die 'BACKUP_AGE_RECIPIENT is not set'
[[ "$OFFSITE" == 0 || -n "$BACKUP_AGE_RECIPIENT_SCHOOL" ]] ||
  die 'the school recovery recipient is missing; not writing the off-site copy'
AGE_RECIPIENT_ARGS=(-r "$BACKUP_AGE_RECIPIENT")
if [[ -n "$BACKUP_AGE_RECIPIENT_SCHOOL" ]]; then
  [[ "$BACKUP_AGE_RECIPIENT_SCHOOL" != "$BACKUP_AGE_RECIPIENT" ]] || die 'BACKUP_AGE_RECIPIENT_SCHOOL is the same key as BACKUP_AGE_RECIPIENT — that grants no independent recovery'
  AGE_RECIPIENT_ARGS+=(-r "$BACKUP_AGE_RECIPIENT_SCHOOL")
fi
TMP="$(mktemp -d)"
OFFSITE_ERROR_FILE="$TMP/offsite-error"
# Never invent an identity or infer it from a folder name. A failed read permits no destination write.
# BACKUP_DB_NAME reaches psql and pg_dump only as PGDATABASE: a database-name argument containing '='
# or starting with postgres:// is parsed as a connection string, so 'school=one' would fail or connect
# elsewhere. The folder probe (lib.sh supporting_files_folder) takes the name the same way.
INSTALLATION_ID="$(docker compose exec -T -e "PGDATABASE=$DB_NAME" postgres psql -X -U "$DB_USER" -tAc 'SELECT installation_id FROM system_settings LIMIT 1;')" \
  || die 'cannot read this installation ID from the database'
[[ "$INSTALLATION_ID" =~ ^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$ ]] \
  || die 'the database has no valid installation ID; not writing backups'
[[ "$OFFSITE" == 0 || "${INSTALLATION_ID,,}" == "$OFFSITE_ID" ]] ||
  die 'the installation changed; not writing the off-site copy'
if [[ "$OFFSITE" == 1 ]]; then INSTALLATION_ID="$OFFSITE_ID"; fi
if [[ "$COPIED_SCHOOL" == 1 ]]; then
  pending="$(docker compose exec -T -e "PGDATABASE=$DB_NAME" postgres psql -X -U "$DB_USER" -tAc \
    "SELECT installation_id || ' ' || copied_hardware_id FROM system_settings WHERE copied_hardware_id IS NOT NULL;")" \
    || die 'cannot check the pending copied school'
  [[ "$INSTALLATION_ID" == "$EXPECTED_INSTALLATION" && "$pending" == "$EXPECTED_INSTALLATION $EXPECTED_HARDWARE" ]] \
    || die 'the pending copied school does not match the backup request'
fi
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

verify_destination() {
  verify_mount
  [[ "$KIND" == remote || "$DEST_ROOT" -ef "$WRITE_ROOT" ]] || die 'the local backup directory changed during backup'
  check_marker
  [[ "$KIND" == remote || ! -L "$WRITE_ROOT/$STREAM" ]] \
    || die 'backup stream directory must not be a symlink'
}

discard_incomplete_pool_copy() {
  local pool="$WRITE_ROOT/files" incoming="$WRITE_ROOT/files/.lesson3-incoming"
  [[ ! -L "$pool" && ! -L "$incoming" ]] || die 'the file pool and its temporary folder must not be symlinks'
  [[ -e "$incoming" ]] || return 0
  [[ -d "$incoming" ]] || die 'the temporary file pool path is not a directory'
  verify_destination
  # Reclaim space before checking the reserve. These files were never published to the pool.
  rm -rf --one-file-system -- "$incoming" || die 'could not remove an interrupted file pool copy'
}

if [[ "$NAVIGATOR_DUE" == 1 ]]; then copy_navigator_everywhere; exit 0; fi

# rename(2) and nothing else. mv would copy and then delete when the two names are on different disks.
rename_only() { perl -e 'rename($ARGV[0], $ARGV[1]) or die "rename: $!\n"' "$1" "$2"; }

# The code Manage sends for a refused place. It stands for the folder and the installation ID the refusal named, so
# a page about one drive can never move another. app/src/lib/backupStatus.ts makes it from the refusal's text.
refusal_code() {
  if [[ -n "${3-}" ]]; then printf '%s\n%s\n%s\n' "$1" "$2" "$3"
  else printf '%s\n%s\n' "$1" "$2"; fi | sha256sum | cut -d' ' -f1
} # folder installation-id [USB-volume-id]

# The installation ID in a marker. Fails for a damaged one, which may be this installation's own.
marker_id() {
  local id
  [[ -f "$1" && ! -L "$1" ]] || return 1
  id="$(head -c 80 -- "$1" | tr -d '\0')"
  [[ "$id" =~ ^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$ ]] && printf '%s' "$id"
}

# Copies one small file under a new random name, checks it, then gives it its real name. mktemp never opens a
# file or link that is already there, so nothing prepared on a drive can send the copy somewhere else.
copy_checked() { # from to
  local temporary
  temporary="$(mktemp "${2%/*}/.lesson3-copy.XXXXXX")" || return 1
  if cp -- "$1" "$temporary" && sync -f "$temporary" && cmp -s -- "$1" "$temporary" && rename_only "$temporary" "$2"; then
    return 0
  fi
  rm -f -- "$temporary"
  return 1
}

# Only the fingerprint trusted at setup (or recorded by the first backup for an older receipt) passes.
locked_key() {
  local expected
  expected="$(expected_school_key_hash)" || return 1
  [[ "$expected" =~ $POOL_HASH_RE && "$(school_key_hash "$1")" == "$expected" ]]
}

# Finds the dated folder in $holder that belongs to this request, by the marker copy named $1.
# Setup moves share the installation ID, so they also match a flag unique to this move. Sets $archive.
# With a second argument, the moved marker for an ordinary move must still have its in-progress flag.
find_archive() {
  local path id
  for path in "$holder/$prefix"[0-9]*; do
    [[ "${path#"$holder/$prefix"}" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]+)?$ && -d "$path" && ! -L "$path" ]] || continue
    [[ "$1" == .lesson3-installation || ( ! -e "$path/.lesson3-installation" && ! -L "$path/.lesson3-installation" ) ]] || continue
    id="$(marker_id "$path/$1")" || continue
    if [[ "$SETUP_MOVE" == 1 ]]; then
      [[ "$id" == "$INSTALLATION_ID" && "$(marker_id "$path/$move_flag")" == "$id" ]] || continue
    else
      [[ "$(refusal_code "$DEST_ROOT" "$id" "$volume")" == "$MOVE_CODE" ]] || continue
      [[ -z "${2:-}" || "$(marker_id "$path/$move_flag")" == "$id" ]] || continue
    fi
    archive="$path"
    return 0
  done
  return 1
}

same_disk() { [[ "$(stat -Lc %d -- "$1/.")" == "$(stat -Lc %d -- "$WRITE_ROOT/.")" ]]; }
by_hand() { echo "backup-db: ERROR: $* Nothing was moved; see OPS.md, \"A reused backup folder\"." >&2; exit 16; }

# Manage's "Move old backups aside" (issue 1384). Moves everything in a place marked for another installation into
# a dated folder beside it on the same disk, so the next backup can claim the place. Exit 0: moved, 10: the USB
# drive is not connected, 14: not the refused place, 15: the school's locked key could not be verified, 16: a technician has
# to do it, 75: a backup is running, anything else: stopped, and the next try carries on.
# ⚑ NOTHING IS DELETED, AND THE MARKER GOES LAST. The marker (or setup's guard) blocks backups, so a move that
# stopped half way is safe, and the next try carries on in the same folder. Without it a backup would adopt
# whatever is left as this installation's own, and prune it.
move_old() {
  select_destination "$1"; STAGE=destination
  need perl; need find
  not_connected() { exit 10; }
  umask 077
  # open_local would make a missing disk folder.
  [[ "$KIND" == usb || -d "$DEST_ROOT" ]] || exit 14
  open_local
  local marker="$WRITE_ROOT/.lesson3-installation" key="$DISK_DIR/school-recovery-key.age"
  local stored='' holder prefix archive='' dated number=1 name have_key=0 volume='' own_marker=0
  local move_flag=.lesson3-moving setup_guard="$WRITE_ROOT/.lesson3-setup-moving"
  local -a kept=() skip=() entries=()
  local_storage "$DEST_ROOT" || by_hand "the backup folder $DEST_ROOT is $STORAGE_PROBLEM."
  if [[ "$KIND" == usb ]]; then volume="$(usb_volume_id "$DEST_ROOT")" || exit 14; fi
  if [[ -e "$marker" || -L "$marker" ]]; then
    stored="$(marker_id "$marker")" || exit 14
    if [[ "${stored,,}" == "${INSTALLATION_ID,,}" ]]; then own_marker=1
    else [[ "$(refusal_code "$DEST_ROOT" "$stored" "$volume")" == "$MOVE_CODE" ]] || exit 14; fi
  fi
  if [[ "$SETUP_MOVE" == 1 ]]; then
    [[ "$volume" == "$SETUP_VOLUME" && ( -z "$stored" || "$own_marker" == 1 ) ]] || exit 14
    move_flag=".lesson3-setup-move-$MOVE_CODE"
    printf '%s\n' "$MOVE_CODE" >"$TMP/setup-move-code"
    if [[ -e "$setup_guard" || -L "$setup_guard" ]]; then
      [[ -f "$setup_guard" && ! -L "$setup_guard" ]] &&
        cmp -s -- "$setup_guard" "$TMP/setup-move-code" || exit 14
    fi
  else
    check_setup_move
  fi
  # ⚑ BESIDE THE PLACE, NEVER INSIDE IT. The backup login cannot write in /var/lib, so there
  # install-services.sh makes /var/lib/lesson3-backups-old for it. ⚑ Not a StateDirectory= of the service,
  # which systemd mounts separately: see lesson3-backup-jobs@.service.
  name="$(basename -- "$DEST_ROOT")"
  holder="$WRITE_ROOT/.."; prefix="$name-old-"
  if [[ ! -w "$holder" ]] || ! same_disk "$holder"; then
    holder="$WRITE_ROOT/../$name-old"; prefix=''
    if [[ ! -d "$holder" || -L "$holder" || ! -w "$holder" ]] || ! same_disk "$holder"; then
      [[ -n "$stored" && ( "$own_marker" == 0 || "$SETUP_MOVE" == 1 ) ]] || exit 14
      by_hand "this login needs the folder $DEST_ROOT-old, on the same disk, to move the old backups into."
    fi
  fi
  if [[ "$SETUP_MOVE" == 1 ]] && find_archive .lesson3-installation; then
    finish_move
    echo "backup-db: already moved the old backups from $DEST_ROOT into $(readlink -f -- "$archive")"
    return
  fi
  if [[ "$SETUP_MOVE" == 0 && ( -z "$stored" || "$own_marker" == 1 ) ]]; then
    # A backup can already have claimed the place. Finish only the matching unfinished move.
    if find_archive .lesson3-installation moving; then
      finish_move
    else
      [[ -z "$stored" ]] && find_archive .lesson3-installation || exit 14
    fi
    echo "backup-db: already moved the old backups from $DEST_ROOT into $(readlink -f -- "$archive")"
    return
  fi

  # New backups are made for the school key in the settings. After setup its locked copy must lie beside them, or
  # the school cannot open them with its password. Check before anything moves.
  [[ -n "$stored" ]] || exit 14
  if [[ "$SETUP_MOVE" == 1 ]]; then
    # The installation marker matches during a restored school's move. Refuse ordinary writes
    # until the last rename is durable, even if power is lost and the backup lock is released.
    if [[ ! -e "$setup_guard" ]]; then
      if [[ "$KIND" == disk ]]; then
        # The upgrade can leave an ARES-only pool at the school destination. Only that pool
        # can be moved automatically. A retry with the guard can already have moved files/.
        local stamp="$WRITE_ROOT/files/.recipients"
        [[ -n "$BACKUP_AGE_RECIPIENT" && ! -L "$WRITE_ROOT/files" && -f "$stamp" && ! -L "$stamp" ]] &&
          cmp -s -- "$stamp" <(pool_recipient_stamp "$BACKUP_AGE_RECIPIENT" '') || exit 14
      fi
      copy_checked "$TMP/setup-move-code" "$setup_guard" || die 'could not protect the old backups during the move'
      sync -f "$WRITE_ROOT"
    fi
    skip+=(! -name .lesson3-setup-moving)
  elif school_is_setup; then
    if [[ -n "$DISK_DIR" ]] && locked_key "$key"; then have_key=1
    else
      echo "backup-db: ERROR: the school's locked key ($key) is missing or damaged, so nothing was moved" >&2
      exit 15
    fi
  elif [[ -n "$BACKUP_AGE_RECIPIENT_SCHOOL" && -n "$DISK_DIR" && ( -e "$key" || -L "$key" ) ]]; then
    # Interrupted setup may need the key to resume. Leave both places alone until it can be verified.
    echo "backup-db: ERROR: the school's locked key ($key) has no matching setup receipt, so nothing was moved" >&2
    exit 15
  fi

  if ! find_archive "$move_flag"; then
    dated="$prefix$(date +%F)"; name="$dated"
    until mkdir -- "$holder/$name" 2>/dev/null; do
      [[ -e "$holder/$name" || -L "$holder/$name" ]] || die 'could not make the folder for the old backups'
      number=$((number + 1)); name="$dated-$number"
    done
    archive="$holder/$name"
    copy_checked "$marker" "$archive/$move_flag" || die 'could not mark the folder for the old backups'
    sync -f "$archive"
  fi

  # Two files are needed in both folders: a drive without its sentinel is refused, and on the server's disk the
  # key is this school's own. The key on a drive is the other server's: it goes with the old backups.
  if [[ "$KIND" == usb ]]; then kept+=(.lesson3-backup-volume)
  elif [[ "$SETUP_MOVE" == 1 ]]; then
    # The ARES-only backups need none of setup's key files. Leave the active key, all staged
    # or preserved keys, the setup lock and the separate before-setup backup place in use.
    skip+=(! -name school-recovery-key.age ! -name '.school-recovery-key.*'
      ! -name .lesson3-school-key.lock ! -name before-setup)
  elif [[ "$have_key" == 1 ]]; then kept+=(school-recovery-key.age); fi
  for name in "${kept[@]}"; do
    if [[ -e "$archive/$name" || -L "$archive/$name" ]]; then
      if [[ ! -f "$archive/$name" || -L "$archive/$name" ]] || ! cmp -s -- "$WRITE_ROOT/$name" "$archive/$name"; then
        die "the old backups already hold another $name; nothing was replaced"
      fi
    else
      copy_checked "$WRITE_ROOT/$name" "$archive/$name" || die "could not copy $name to the old backups"
    fi
  done
  # An earlier try may have put this school's key on the drive already.
  if [[ "$KIND" == usb && "$have_key" == 1 && -f "$archive/school-recovery-key.age" ]] &&
    cmp -s -- "$key" "$WRITE_ROOT/school-recovery-key.age"; then kept+=(school-recovery-key.age); fi
  for name in .lesson3-installation "${kept[@]}"; do skip+=(! -name "$name"); done
  # find reports a folder it cannot read; a shell pattern would only look empty.
  old_entries() { find "$WRITE_ROOT/" -mindepth 1 -maxdepth 1 "${skip[@]}" -print0 >"$TMP/old-entries"; }
  old_entries || die 'could not list the old backups'
  mapfile -d '' -t entries <"$TMP/old-entries"
  for name in "${entries[@]}"; do
    name="${name##*/}"
    [[ ! -e "$archive/$name" && ! -L "$archive/$name" ]] || die "the old backups already hold $name; nothing was replaced"
    rename_only "$WRITE_ROOT/$name" "$archive/$name" || die "could not move $name"
  done
  if ! old_entries || [[ -s "$TMP/old-entries" ]]; then die 'some old backups are still in the backup folder'; fi
  if [[ "$KIND" == usb && "$have_key" == 1 && ! -e "$WRITE_ROOT/school-recovery-key.age" ]]; then
    copy_checked "$key" "$WRITE_ROOT/school-recovery-key.age" || die 'could not copy the school key to the USB drive'
  fi
  sync -f "$WRITE_ROOT" || die 'could not sync the old backups'
  verify_mount
  [[ "$DEST_ROOT" -ef "$WRITE_ROOT" ]] || die 'the local backup directory changed during the move'
  [[ ! -e "$archive/.lesson3-installation" && ! -L "$archive/.lesson3-installation" ]] \
    || die 'the old backups already hold an installation marker; nothing was replaced'
  isolated reset_records
  [[ "$RESULT" == 0 ]] || die 'could not reset the backup records before moving the installation marker'
  sync -f "$BACKUP_RECORD_DIR" || die 'could not sync the reset backup records'
  rename_only "$marker" "$archive/.lesson3-installation" || die 'could not move the installation marker'
  finish_move
  echo "backup-db: the old backups from $DEST_ROOT are in the folder $(readlink -f -- "$archive")"
}

# The place is free and a backup may have run. Only clean up the archive flag.
finish_move() {
  sync -f "$WRITE_ROOT" || die 'could not sync the moved installation marker'
  # Setup clears its guard once the new locked key and its recipient have been saved.
  if [[ "$SETUP_MOVE" == 0 ]]; then
    rm -f -- "$archive/$move_flag" || die 'could not finish the folder of the old backups'
  fi
}

# The records describe backups that are no longer in this place, so Manage must not go on calling it up to date.
# Without a last success every routine backup is due again.
reset_records() {
  local now
  now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  for STREAM in daily weekly monthly premigrate; do
    RECORD_FILE="$BACKUP_RECORD_DIR/$KIND/$STREAM.json"
    [[ -f "$RECORD_FILE" ]] || continue
    publish_record "$(printf '{\n  "version": 2,\n  "stream": "%s",\n  "recordingSince": "%s",\n  "lastSuccess": null,\n  "lastAttempt": null,\n  "history": []\n}' \
      "$STREAM" "$now")"
  done
  rm -f -- "$BACKUP_RECORD_DIR/$KIND/"{navigator,backup-status}.json
}
if [[ -n "$MOVE_OLD" ]]; then move_old "$MOVE_OLD"; exit 0; fi

prepare_destination() (
  select_destination "$1"; STAGE=setup; FAIL_REASON=''; trap destination_exit EXIT
  retention
  STAGE=destination
  WRITE_ROOT="$DEST_ROOT"; MOUNT_INFO=''
  if [[ "$KIND" != remote ]]; then
    open_local
    discard_incomplete_pool_copy
  fi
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
    [[ "$OFFSITE" == 0 ]] || OFFSITE_RESULT="$result"
    [[ "$result" -eq 10 ]] || ANY_ERROR=1
  fi
done
if [[ "${#READY[@]}" -eq 0 ]]; then
  [[ "$OFFSITE_REPORT" == 0 ]] || exit "$OFFSITE_RESULT"
  [[ "$BROWSER" == 0 ]] || die 'no backup destination is connected'
  [[ "$COPIED_SCHOOL" == 0 ]] || die 'no connected destination for the copied school backup'
  [[ "$ANY_ERROR" -ne 0 ]] || echo 'backup-db: no connected destination; no backup written'
  exit "$ANY_ERROR"
fi

COVERS_UNTIL="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
TS="${COVERS_UNTIL//[-:]/}"
SCOPE_SUFFIX=""
if [[ "$OFFSITE" == 1 ]]; then
  # Notes can contain learners' names. Keep the schema, but omit data from the whole collection,
  # including future child tables and Payload's underscore-prefixed version tables.
  DUMP_OPTIONS+=( '--exclude-table-data=*.feedback_notes*' '--exclude-table-data=*._feedback_notes*' )
  SCOPE_SUFFIX="$WITHOUT_NOTES_SUFFIX"
fi
NAME="${DB_NAME}-${TS}${LABEL:+-$LABEL}${SCOPE_SUFFIX}.dump.age"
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
(ulimit -f "$TEMP_LIMIT_KIB" && docker compose exec -T -e "PGDATABASE=$DB_NAME" postgres pg_dump -U "$DB_USER" -Fc "${DUMP_OPTIONS[@]}" \
  | age -r "$STAGE_RECIPIENT" -o "$STAGED") \
  || die "pg_dump failed — nothing uploaded"
# Decrypts the staged dump to a pipe. The identity comes through a file descriptor, never a file. A subshell, so
# turning tracing off here (see above) does not turn it off for the rest of the run.
staged_dump() ( set +x; age -d -i <(printf '%s\n' "$STAGE_KEY") "$STAGED" )
# Read to its end before anything relies on it: Docker can drop the last part of a command's output and
# still report success (the note above supporting_files_volume in lib.sh).
staged_dump | docker compose exec -T postgres sh -c 'pg_restore --file=/dev/null; status=$?; cat >/dev/null; exit "$status"' \
  || die "the database dump is not complete — nothing uploaded"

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

MANIFEST="$TMP/$POOL_MANIFEST"
: >"$MANIFEST"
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
  VOLUME_CD='if [ ! -d "$dir" ] && [ "$2" != - ]; then dir="${dir%/*}/$2"; fi; cd "$dir"'
  # ⚑ THE CONTAINER STAYS UNTIL EVERYTHING IS READ. Its last output can be lost when it stops (see lib.sh), and
  # a school with many files could then never finish a backup. An empty line ends the names; the container
  # then waits for its input to close, which happens once this side has every line (or the output ended).
  mkfifo "$TMP/all-read" && exec {all_read}<>"$TMP/all-read" || die "could not prepare reading the supporting files"
  { cat "$FILE_LIST" && echo && read -r _ <&"$all_read"; } | supporting_files_volume "$FOLDER" "$VOLUME_CD"'
    while IFS= read -r name && [ -n "$name" ]; do
      [ -f "./$name" ] && [ ! -L "./$name" ] || { echo "Missing regular file: $name" >&2; exit 1; }
      bytes="$(stat -c %s "./$name")"
      hash="$(sha256sum <"./$name")"
      printf "%s\t%s\t%s\n" "$name" "$bytes" "${hash%% *}"
    done
    cat >/dev/null' "$LEGACY" | { head -n "$(wc -l <"$FILE_LIST")"; echo >&"$all_read"; } >"$MANIFEST" || die "could not read supporting files — nothing uploaded"
fi
# One name per row, one staged object per hash. Different names can have identical content.
declare -A PLAIN_SIZES=() SEEN_NAMES=()
while IFS=$'\t' read -r file bytes hash; do
  [[ "$file" =~ $POOL_NAME_RE && "$bytes" =~ $POOL_SIZE_RE && "$hash" =~ $POOL_HASH_RE \
    && ! -v 'SEEN_NAMES[$file]' && "${PLAIN_SIZES[$hash]:-$bytes}" == "$bytes" ]] \
    || die 'invalid supporting files manifest — nothing uploaded'
  SEEN_NAMES[$file]=1
  PLAIN_SIZES[$hash]="$bytes"
done <"$MANIFEST"
cmp -s "$FILE_LIST" <(cut -f1 "$MANIFEST") || die 'incomplete supporting files manifest — nothing uploaded'
SIDECAR="$TMP/$NAME.files"
cut -f3 "$MANIFEST" | LC_ALL=C sort -u >"$SIDECAR"
SIDECAR_CHECKSUM="$TMP/$NAME.files.sha256"
SIDECAR_HASH="$(sha256_file "$SIDECAR")"
printf '%s\n' "$SIDECAR_HASH" >"$SIDECAR_CHECKSUM"
RECIPIENT_STAMP="$TMP/.recipients"
pool_recipient_stamp "$BACKUP_AGE_RECIPIENT" "$BACKUP_AGE_RECIPIENT_SCHOOL" >"$RECIPIENT_STAMP"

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

# The member: the checked header, the dump streamed from the staged file, then zero padding to 512 bytes.
dump_member() {
  cat "$TMP/header.bin" || return 1
  staged_dump || return 1
  head -c "$(( (512 - PLAIN_BYTES % 512) % 512 ))" /dev/zero
}

# ⚑ Inside `backup_bytes | (…) || die`, bash ignores set -e, so every step here must return its own failure.
backup_bytes() {
  dump_member || return 1
  tar -cf - -C "$TMP" "$POOL_MANIFEST" || return 1
}

STAGE=encrypt
refresh_temp_limit
backup_bytes | (ulimit -f "$TEMP_LIMIT_KIB" && exec age "${AGE_RECIPIENT_ARGS[@]}" -o "$LOCAL") \
  || die "could not encrypt the backup — nothing uploaded"
rm -rf "$STAGED" "$TMP/header" "$TMP/header.bin"
SIZE="$(wc -c <"$LOCAL" | tr -d '[:space:]')"
[[ "$SIZE" -gt 0 ]] || die 'encrypted dump is empty — nothing uploaded'

# An empty age v1 encryption gives the header for these recipients, the payload nonce and
# the first 16-byte tag. A nonempty payload adds its own bytes and a tag per extra 64 KiB chunk.
# See https://age-encryption.org/v1. Check new ciphertext against this length before publishing it.
declare -A CIPHER_SIZES=()
if [[ "${#PLAIN_SIZES[@]}" -gt 0 ]]; then
  age "${AGE_RECIPIENT_ARGS[@]}" -o "$TMP/pool-size-probe.age" </dev/null \
    || die 'could not determine the encrypted sizes for the file pool'
  empty_bytes="$(wc -c <"$TMP/pool-size-probe.age")"
  [[ "$empty_bytes" =~ $POOL_SIZE_RE && "$empty_bytes" -gt 16 ]] || die 'invalid age file pool size probe'
  for hash in "${!PLAIN_SIZES[@]}"; do
    bytes="${PLAIN_SIZES[$hash]}"
    extra_chunks=$(( bytes == 0 ? 0 : (bytes - 1) / 65536 ))
    CIPHER_SIZES[$hash]=$((empty_bytes + bytes + extra_chunks * 16))
  done
fi

# List the root so missing stream and pool folders are normal. A failed or ambiguous listing is
# never taken as an empty one. On Drive, ignore shortcuts instead of following them outside the root.
list_destination() {
  local listing line path bytes dir
  INVENTORY=()
  if [[ "$KIND" != remote ]]; then
    for dir in files daily weekly monthly premigrate; do
      [[ ! -L "$WRITE_ROOT/$dir" ]] || return 1
    done
  fi
  listing="$(rclone lsf "$WRITE_ROOT" -R --max-depth 2 --files-only --format sp --separator $'\t' \
    --drive-skip-shortcuts --include '/files/*' --include '/daily/*' --include '/weekly/*' \
    --include '/monthly/*' --include '/premigrate/*')" || return 1
  [[ -n "$listing" ]] || return 0
  while IFS= read -r line; do
    bytes="${line%%$'\t'*}"; path="${line#*$'\t'}"
    [[ "$bytes" =~ $POOL_SIZE_RE && "$path" == */?* && "${path#*/}" != */* \
      && "$path" != *$'\t'* && "$path" != *$'\r'* && ! -v 'INVENTORY[$path]' ]] || return 1
    INVENTORY[$path]="$bytes"
  done <<<"$listing"
}

# Read just the missing files from the volume, in manifest order. Rehash the bytes fed to age:
# a file removed or altered between the manifest scan and this read must fail the destination.
encrypt_missing() {
  local file bytes hash hash_fd hash_pid status
  while IFS=$'\t' read -r file bytes hash; do
    refresh_temp_limit
    exec {hash_fd}> >(sha256sum >"$WORK/hash")
    hash_pid=$!
    status=0
    head -c "$bytes" <&5 | tee "/dev/fd/$hash_fd" |
      (ulimit -f "$TEMP_LIMIT_KIB" && age "${AGE_RECIPIENT_ARGS[@]}" -o "$WORK/files/$hash.age") || status=1
    exec {hash_fd}>&-
    wait "$hash_pid" || return 1
    [[ "$status" == 0 && "$(cut -d' ' -f1 "$WORK/hash")" == "$hash" ]] || return 1
    if [[ "$(wc -c <"$WORK/files/$hash.age")" != "${CIPHER_SIZES[$hash]}" ]]; then
      echo "backup-db: age produced an unexpected ciphertext length for pool file $hash" >&2
      return 1
    fi
  done <"$WORK/missing"  # read metadata on stdin; the raw byte stream arrives on fd 5
  echo >&"$all_read"
  [[ "$(head -c 1 <&5 | wc -c)" == 0 ]]
}

stage_pool() {
  local file bytes hash path stored
  declare -A selected=()
  : >"$WORK/missing"
  while IFS=$'\t' read -r file bytes hash; do
    path="files/$hash.age"
    stored="${INVENTORY[$path]:-}"
    [[ "$stored" != "${CIPHER_SIZES[$hash]}" && ! -v 'selected[$hash]' ]] || continue
    if [[ -n "$stored" ]]; then
      echo "backup-db: repairing pool file $hash ($stored bytes, expected ${CIPHER_SIZES[$hash]})"
    fi
    printf '%s\t%s\t%s\n' "$file" "$bytes" "$hash" >>"$WORK/missing"
    selected[$hash]=1
  done <"$MANIFEST"
  [[ -s "$WORK/missing" ]] || return 0
  mkdir "$WORK/files"
  # As for the manifest: the container stays until every byte is read.
  { cut -f1 "$WORK/missing" && echo && read -r _ <&"$all_read"; } | supporting_files_volume "$FOLDER" "$VOLUME_CD"'
    while IFS= read -r name && [ -n "$name" ]; do
      [ -f "./$name" ] && [ ! -L "./$name" ] || exit 1
      cat "./$name"
    done
    cat >/dev/null' "$LEGACY" | { encrypt_missing 5<&0 || { echo >&"$all_read"; false; }; } || die 'could not encrypt the supporting files listed in the dump'
}

# First setup may be using an older pool. Before repairing truncated objects, keep their bytes
# outside the active pool under a fresh name. An interrupted preservation leaves the original in
# place. A completed repair keeps the hash name every old archive already refers to.
preserve_setup_repairs() {
  local staged path id=''
  for staged in "$WORK/files/"*.age; do
    path="files/${staged##*/}"
    [[ -v 'INVENTORY[$path]' ]] || continue
    if [[ -z "$id" ]]; then read -r id </proc/sys/kernel/random/uuid || return 1; fi
    rclone copyto "$WRITE_ROOT/$path" "$WRITE_ROOT/files/.lesson3-damaged-$id/${staged##*/}" \
      --no-traverse --drive-skip-shortcuts --checksum || return 1
  done
  if [[ -n "$id" && "$KIND" != remote ]]; then sync -f "$WRITE_ROOT"; fi
}

# A pool is encrypted to one set of recipients. Reusing an entry after a key change would make
# the new backup appear to work but fail to restore with the new key (or the old backup with its key).
check_pool_recipients() {
  local path
  if [[ -v 'INVENTORY[files/.recipients]' ]]; then
    rclone cat "$WRITE_ROOT/files/.recipients" --count 8192 >"$WORK/recipients" \
      && cmp -s "$RECIPIENT_STAMP" "$WORK/recipients" \
      || die 'file pool recovery keys differ or cannot be read; use a new backup folder for changed keys'
  else
    for path in "${!INVENTORY[@]}"; do
      [[ "$path" != files/*.age ]] || die 'file pool recovery keys cannot be verified; keep this folder and use a new backup folder'
    done
  fi
}

check_pool_sizes() {
  local hash path
  for hash in "${!CIPHER_SIZES[@]}"; do
    path="files/$hash.age"
    [[ -v 'INVENTORY[$path]' ]] || die "backup pool is missing $hash"
    [[ "${INVENTORY[$path]}" == "${CIPHER_SIZES[$hash]}" ]] || die "backup pool copy has the wrong size for $hash"
  done
}

copy_pool() {
  local source="$1" pool="$WRITE_ROOT/files" incoming="$WRITE_ROOT/files/.lesson3-incoming" file
  local -a staged=()
  shift
  if [[ "$KIND" == remote ]]; then
    # Sequential writes within each object keep interrupted direct-write remotes from reaching
    # the expected length by writing the final chunk first. Files can still transfer in parallel.
    rclone copy "$source" "$pool" --drive-skip-shortcuts --multi-thread-streams 0 "$@"
    return
  fi
  # Older rclone versions write local transfers directly to the target. Keep those writes out of
  # the pool until their bytes are verified and flushed. A rename on the same filesystem publishes
  # each object atomically, including replacements used by older backups and the recipient record.
  [[ ! -L "$pool" ]] && mkdir -p "$pool" && mkdir "$incoming" || return 1
  rclone copy "$source" "$incoming" --checksum || return 1
  for file in "$source/"*.age "$source/.recipients"; do
    [[ -f "$file" ]] || continue
    cmp -s "$file" "$incoming/${file##*/}" || return 1
    staged+=("${file##*/}")
  done
  sync -f "$incoming" || return 1
  verify_destination
  for file in "${staged[@]}"; do
    mv -fT -- "$incoming/$file" "$pool/$file" || return 1
  done
  rmdir "$incoming" && sync -f "$pool"
}

prune_backups() {
  STAGE=prune
  local stream_dir="${WRITE_ROOT%/}/$STREAM/" listing file stamp now epoch i remove long_copy='' saw_current=0
  local stamp_re='[0-9]{8}T[0-9]{6}Z' suffix_re="$STREAM" scope_re=''
  local -a age_filter=() files=() epochs=()
  [[ "$STREAM" != premigrate ]] || suffix_re='premigrate[^/]*'
  # Off-site retention counts both marked copies and those made before notes were excluded.
  [[ "$OFFSITE" == 0 ]] || scope_re="($WITHOUT_NOTES_SUFFIX)?"
  local name_re="^($stamp_re)(-$suffix_re)?$scope_re\.dump\.age\$"
  (( KEEP_DAYS == 0 )) || age_filter=(--min-age "${KEEP_DAYS}d")
  verify_destination
  listing="$(rclone lsf "$stream_dir" --files-only --max-depth 1 --csv --drive-skip-shortcuts "${age_filter[@]}" | LC_ALL=C sort -u)" \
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

prune_pool() {
  local path hash sidefile checksum
  local -a objects=() backups=() digests=()
  declare -A referenced=()
  list_destination || return 1
  [[ -v 'INVENTORY[$STREAM/$NAME]' ]] || return 1
  for path in "${!INVENTORY[@]}"; do
    hash="${path#files/}"; hash="${hash%.age}"
    if [[ "$path" == files/*.age && "$hash" =~ $POOL_HASH_RE ]]; then
      objects+=("$hash")
    fi
  done
  # Take the union over all four streams and every database name in this installation. With the
  # same backup names in both formats, an archive without verifiable metadata could be pooled.
  if [[ "${#objects[@]}" -gt 0 ]]; then
    : >"$WORK/sidecars" || return 1
    for path in "${!INVENTORY[@]}"; do
      [[ "$path" != files/* && "$path" == *.dump.age ]] || continue
      if [[ ! -v 'INVENTORY[$path.files]' || ! -v 'INVENTORY[$path.files.sha256]' ]]; then
        echo "backup-db: WARN no complete file list for $path" >&2
        return 1
      fi
      printf '%s\n' "$path.files" "$path.files.sha256" >>"$WORK/sidecars" || return 1
      backups+=("$path")
    done
    rclone copy "$WRITE_ROOT" "$WORK/sidecars-read" --files-from-raw "$WORK/sidecars" --drive-skip-shortcuts || return 1
    for path in "${backups[@]}"; do
      sidefile="$WORK/sidecars-read/$path.files"
      mapfile -t digests <"$sidefile" || return 1
      [[ "${INVENTORY[$path.files]}" == "$((65 * ${#digests[@]}))" ]] || return 1
      # Check the bytes represented by the actual list used below, including its line endings.
      checksum="$(printf '%s' "${digests[@]/%/$'\n'}" | sha256sum)" || return 1
      cmp -s "$sidefile.sha256" <(printf '%s\n' "${checksum%% *}") || return 1
      for hash in "${digests[@]}"; do
        [[ "$hash" =~ $POOL_HASH_RE ]] || return 1
        # If a retained backup is already incomplete, keep everything else for recovery.
        [[ -v 'INVENTORY[files/$hash.age]' ]] || return 1
        referenced[$hash]=1
      done
    done
  fi
  : >"$WORK/prune" || return 1
  for hash in "${objects[@]}"; do
    [[ -v 'referenced[$hash]' ]] || printf 'files/%s.age\n' "$hash" >>"$WORK/prune" || return 1
  done
  for path in "${!INVENTORY[@]}"; do
    [[ "$path" != files/* && ( "$path" == *.dump.age.files || "$path" == *.dump.age.files.sha256 ) ]] || continue
    [[ -v 'INVENTORY[${path%.files*}]' ]] || printf '%s\n' "$path" >>"$WORK/prune" || return 1
  done
  [[ -s "$WORK/prune" ]] || return 0
  verify_destination
  rclone delete "$WRITE_ROOT" --files-from-raw "$WORK/prune" --drive-skip-shortcuts
}

copy_destination() (
  select_destination "$1"; STAGE=destination; FAIL_REASON=''; trap destination_exit EXIT
  umask 077
  WRITE_ROOT="$DEST_ROOT"; MOUNT_INFO="${MOUNTS[$KIND]}"
  [[ "$KIND" == remote ]] || WRITE_ROOT="/proc/self/fd/${FDS[$KIND]}"
  WORK="$TMP/copy-$KIND"
  mkdir "$WORK"
  declare -A INVENTORY=()
  retention
  verify_destination
  list_destination || die 'could not list backup destination safely'
  if [[ -v 'INVENTORY[$STREAM/$NAME]' || -v 'INVENTORY[$STREAM/$NAME.files]' || -v 'INVENTORY[$STREAM/$NAME.files.sha256]' ]]; then
    die 'a backup already has this name; retry to get a new timestamp'
  fi
  if [[ "${#PLAIN_SIZES[@]}" -gt 0 ]]; then check_pool_recipients; fi
  STAGE=encrypt
  stage_pool
  local archive="$WRITE_ROOT/$STREAM/$NAME" added staged path
  added=$((SIZE + $(wc -c <"$SIDECAR") + $(wc -c <"$SIDECAR_CHECKSUM")))
  if [[ -d "$WORK/files" ]]; then
    for staged in "$WORK/files/"*.age; do
      added=$((added + $(wc -c <"$staged")))
      if [[ "${BACKUP_SETUP_FIRST:-0}" == 1 ]]; then
        path="files/${staged##*/}"
        added=$((added + ${INVENTORY[$path]:-0}))
      fi
    done
    if [[ ! -v 'INVENTORY[files/.recipients]' ]]; then added=$((added + $(wc -c <"$RECIPIENT_STAMP"))); fi
  fi
  verify_destination
  check_space "$added"
  STAGE=upload
  if [[ "$OFFSITE_REPORT" == 1 ]]; then
    OFFSITE_TOTAL="$added"
    OFFSITE_SENT=0
    printf 'transfer\t%s\t0\t0\n' "$OFFSITE_TOTAL" >&3 || true
  fi
  if [[ ! -v 'INVENTORY[files/.recipients]' && ! -d "$WORK/files" ]]; then
    rclone mkdir "$WRITE_ROOT/files" || die 'could not create the backup file pool'
  fi
  if [[ -d "$WORK/files" ]]; then
    if [[ "${BACKUP_SETUP_FIRST:-0}" == 1 ]]; then
      preserve_setup_repairs || die 'could not preserve the damaged file pool copies before repairing them'
    fi
    if [[ ! -v 'INVENTORY[files/.recipients]' ]]; then
      mkdir "$WORK/key"
      cp "$RECIPIENT_STAMP" "$WORK/key/.recipients"
      copy_pool "$WORK/key" --immutable --checksum \
        || die 'could not record the file pool recovery keys'
      if [[ "$OFFSITE_REPORT" == 1 ]]; then OFFSITE_SENT="$(wc -c <"$RECIPIENT_STAMP")"; fi
      verify_destination
    fi
    # stage_pool selected missing or wrong-length entries. Force their transfer so an old object's
    # timestamps can never suppress repair. A failed replacement leaves the backup unrecorded.
    copy_pool "$WORK/files" --ignore-times || die 'backup file pool copy failed'
    if [[ "$OFFSITE_REPORT" == 1 ]]; then OFFSITE_SENT=$((added - SIZE - $(wc -c <"$SIDECAR") - $(wc -c <"$SIDECAR_CHECKSUM"))); fi
    verify_destination
    list_destination || die 'could not verify backup file pool copy'
    check_pool_recipients
    [[ "$KIND" == remote ]] || sync -f "$WRITE_ROOT"
  fi
  check_pool_sizes
  rclone copyto "$LOCAL" "$archive" --no-traverse --drive-skip-shortcuts || die 'backup copy failed'
  if [[ "$OFFSITE_REPORT" == 1 ]]; then OFFSITE_SENT=$((OFFSITE_SENT + SIZE)); fi
  verify_destination
  rclone copyto "$SIDECAR" "$archive.files" --no-traverse --drive-skip-shortcuts || die 'backup file list copy failed'
  if [[ "$OFFSITE_REPORT" == 1 ]]; then OFFSITE_SENT=$((OFFSITE_SENT + $(wc -c <"$SIDECAR"))); fi
  rclone copyto "$SIDECAR_CHECKSUM" "$archive.files.sha256" --no-traverse --drive-skip-shortcuts || die 'backup file list checksum copy failed'
  verify_destination
  list_destination || die 'could not verify backup copy'
  check_pool_sizes
  for path in "$STREAM/$NAME" "$STREAM/$NAME.files" "$STREAM/$NAME.files.sha256"; do
    [[ "${INVENTORY[$path]:--1}" == "$(wc -c <"$TMP/${path#*/}")" ]] || die 'backup copy has the wrong size or is missing'
  done
  if [[ "$BROWSER_USB" == 1 && "$KIND" == usb ]]; then
    printf 'progress\tverify\n' >&3 || true
    local source written
    for path in "$NAME" "$NAME.files" "$NAME.files.sha256"; do
      [[ -f "$WRITE_ROOT/$STREAM/$path" && ! -L "$WRITE_ROOT/$STREAM/$path" ]] \
        || die 'USB backup file is missing or unsafe'
      source="$(sha256_file "$TMP/$path")" && written="$(sha256_file "$WRITE_ROOT/$STREAM/$path")" \
        && [[ "$source" == "$written" ]] || die 'USB backup checksum does not match'
    done
  fi
  [[ "$KIND" == remote ]] || sync -f "$WRITE_ROOT" || die 'could not sync the backup copy and its file lists'
  verify_destination
  echo "backup-db: uploaded ${DEST_ROOT%/}/$STREAM/$NAME ($added new bytes including the pool and file list)"
  STAGE=record
  write_record success
  STAGE=done
  echo "backup-db: recorded success in $RECORD_FILE"
  # Both pruning steps run under the backup lock, after a durable success. The pool uses
  # a fresh inventory after retention. A failed prune cannot replace the success record.
  if [[ "${BACKUP_SETUP_FIRST:-0}" == 1 ]]; then
    return 0
  fi
  if (trap - EXIT; prune_backups); then
    (trap - EXIT; STAGE=prune; verify_destination; prune_pool) \
      || echo 'backup-db: WARN keeping the file pool because remaining backups could not be checked' >&2
  else
    echo 'backup-db: WARN prune step failed' >&2
  fi
)
SUCCESS_COUNT=0
for target in "${READY[@]}"; do
  isolated copy_destination "$target"; result=$RESULT
  rm -rf "$TMP/copy-$target"
  DONE[$target]=1
  [[ "$OFFSITE" == 0 ]] || OFFSITE_RESULT="$result"
  if [[ "$result" -eq 0 ]]; then SUCCESS_COUNT=$((SUCCESS_COUNT+1)); else ANY_ERROR=1; fi
done
if [[ "$OFFSITE" == 1 ]]; then
  if [[ "$OFFSITE_REPORT" == 1 ]]; then exit "$OFFSITE_RESULT"; fi
  [[ "$OFFSITE_RESULT" != 10 && "$OFFSITE_RESULT" != 13 ]] || exit 0
fi
# An absent USB never turns a disk success into a failure; actual errors remain visible to automation.
if [[ "$ANY_ERROR" -eq 0 && "$SUCCESS_COUNT" -gt 0 && "$STREAM" == daily && -n "$HEALTHCHECK_BACKUP_URL" ]]; then
  curl -fsS -m 15 --retry 3 "$HEALTHCHECK_BACKUP_URL" >/dev/null 2>&1 || echo 'backup-db: WARN heartbeat ping failed' >&2
fi
[[ "$ANY_ERROR" -ne 0 ]] || echo 'backup-db: OK'
if [[ "$COPIED_SCHOOL" == 1 && "$ANY_ERROR" == 0 && "$SUCCESS_COUNT" -gt 0 ]]; then
  sync -f "$BACKUP_RECORD_DIR" || die 'could not sync the copied school backup record'
  printf 'backup-complete\n' >&3
fi
# After our own records and receipt, and before the USB drive is unmounted. ANY_ERROR stays as it was.
# Not for the backup restore-db.sh takes before an undo: a restore of ours never touches navigator/.
if [[ "$OFFSITE" == 0 && "$DUE_CHILD" == 0 && "${BACKUP_SETUP_FIRST:-0}" == 0 &&
  "$LABEL" != premigrate-prerestore-undo-* ]]; then
  copy_navigator_everywhere
fi
if [[ "$BROWSER" == 1 && "$ANY_ERROR" == 0 ]]; then
  if [[ "$BROWSER_USB" == 1 ]]; then
    [[ -n "${FDS[usb]:-}" ]] || die 'the configured USB backup drive is not connected'
    select_destination usb
    MOUNT_INFO="${MOUNTS[usb]}"
    verify_mount
    device="$(findmnt -T "$DEST_ROOT" -n --nofsroot -o SOURCE)" || die 'cannot identify the USB device'
    [[ "$device" =~ ^/dev/[a-zA-Z0-9._/-]+$ ]] || die 'invalid USB device'
    # Unmount only the verified filesystem. UDisks checks for other users of the drive before
    # powering it off. The backup lock stays held until both steps succeed.
    [[ "$(lsblk -snro TYPE,TRAN -- "$device")" =~ (^|$'\n')disk\ usb($|$'\n') ]] || die 'destination is not a USB drive'
    verify_mount
    usb_fd="${FDS[usb]}"
    exec {usb_fd}<&-
    printf 'progress\tremove\n' >&3 || true
    udisksctl unmount -b "$device" --no-user-interaction \
      && udisksctl power-off -b "$device" --no-user-interaction || die 'could not safely remove the USB drive'
    printf 'result\tusb\n' >&3 || true
  else
    [[ "$SUCCESS_COUNT" -gt 0 ]] || die 'no disk backup was written'
    printf 'result\tdisk\n' >&3 || true
  fi
fi
# Existing cron schedules call the script directly for their routine streams. They keep the
# local copy first too. The hourly timer uses its own per-destination due check above.
if [[ "$OFFSITE" == 0 && "$DUE_CHILD" == 0 && "$BROWSER" == 0 && "$STREAM" != premigrate &&
      "${BACKUP_SKIP_OFFSITE:-0}" != 1 ]] &&
   offsite_has_config; then
  "$BASH" "$REPO_DIR/scripts/backup-db.sh" --offsite-due "$STREAM" || ANY_ERROR=1
fi
exit "$ANY_ERROR"
