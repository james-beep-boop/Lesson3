#!/usr/bin/env bash
#
# Branch cover for backup-db.sh's destination safety and per-stream record contract (version 2, design
# A2/Part 3a: `out/ops/backup/<destination>/<stream>.json` — last success with `coversUntil`, last failure with its stage,
# the last 31 `coversUntil` values). The real backup
# script runs with docker/age/rclone stubbed, in a throwaway repo, so no daemon, database or remote is
# touched. The backup-store CI job also runs the move-aside cases with a key made by real age.
# This pins the two deployment shapes SPEC §11 permits:
#   * configured rclone remote (today Google Drive) — no local sentinel;
#   * absolute local path (rotated USB drive) — non-root mount + sentinel required BEFORE pg_dump.
set -uo pipefail
# Cron may run with a private umask; the app must still be able to read operational records.
umask 077

BACKUP="${BACKUP_SH:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/backup-db.sh}"
pass=0 fail=0
# What the pg_dump stub prints (then DUMP_EXTRA filler bytes). Sizes in the cases are derived from its length.
DUMP_PREFIX='PGDMP custom-format bytes'
SANDBOX=""
FOREIGN_ID=22222222-2222-2222-2222-222222222222
THIS_ID=11111111-1111-1111-1111-111111111111
printf -v ORPHAN '%064d' 7

cleanup() { [[ -z "$SANDBOX" ]] || rm -rf "$SANDBOX"; }
trap cleanup EXIT

# Adds a disk to the sandbox's /sys: its name, its place under devices/, then controller=transport for NVMe. One
# controller holds the disk's folder itself; more than one (multipath) are listed in a subsystem folder.
sys_disk() {
  local name="$1" place="$SANDBOX/sys/devices/$2" controller device
  shift 2
  mkdir -p "$place" "$SANDBOX/sys/class/block"
  ln -sfn "$place" "$SANDBOX/sys/class/block/$name"
  [[ $# -gt 0 ]] || return 0
  device="${place%/*}"
  for controller; do
    [[ $# == 1 ]] || device="${place%/*}/${controller%=*}"
    mkdir -p "$device"
    printf '%s\n' "${controller#*=}" >"$device/transport"
  done
  ln -sfn "${place%/*}" "$place/device"
}

prepare_case() {
  cleanup
  SANDBOX="$(mktemp -d)"
  mkdir -p "$SANDBOX/home/bin" "$SANDBOX/repo" "$SANDBOX/tmp"
  : >"$SANDBOX/calls"

  cat >"$SANDBOX/home/bin/docker" <<EOF
#!/usr/bin/env bash
echo "docker \$*" >>"$SANDBOX/calls"
# Like libpq, which parses a database-name argument holding '=' as connection options: psql and
# pg_dump must get the database only from PGDATABASE, so no name is ever read as a connection string.
if [[ "\$1 \$2" == "compose exec" && " \$* " =~ " postgres "(psql|pg_dump)" " && " \$* " != *" PGDATABASE="* ]]; then
  echo "stub: \${BASH_REMATCH[1]} was not given the database as PGDATABASE" >&2; exit 2
fi
# The filename lookup runs what the container would run, with a pg_restore that stops early (below).
if [[ "\$1 \$2" == "compose exec" && " \$* " == *" pg_restore "* ]]; then
  while [[ "\$1" != postgres ]]; do shift; done; shift
  PATH="$SANDBOX/container-bin:\$PATH" exec "\$@"
fi
# The supporting files folder probe (lib.sh): the storage key and the old folder the migration recorded
# (LEGACY_FOLDER, else \N), or the OID before the migration that adds keys. Its SQL arrives on stdin.
# The database's current OID is 12345.
if [[ " \$* " == *"search_path=pg_catalog"* ]]; then
  cat >/dev/null
  if [[ "\${NO_KEY_TABLE:-0}" == 1 ]]; then echo 'oid|12345'
  else printf 'key|12345\n%s\t%s\n' 0b0c0d0e-1111-4222-8333-444455556666 "\${LEGACY_FOLDER:-\\N}"; fi
  exit 0
fi
# The archive step runs for real, against a sandbox folder standing in for the app's volume.
if [[ "\$1 \$2" == "compose run" ]]; then
  while [[ "\$1" != -ec ]]; do shift; done
  if [[ -n "\${CHANGE_FILE:-}" && "\$*" == *'cat "./\$name"'* ]]; then
    printf '%s' 'a mutation!' >"$SANDBOX/cache/supporting-files/0b0c0d0e-1111-4222-8333-444455556666/worksheet.pdf"
  fi
  ARTIFACT_CACHE_DIR="$SANDBOX/cache" exec sh "\$@"
fi
if [[ " \$* " == *"features_online_school IS TRUE"* ]]; then
  [[ "\${TEST_ONLINE:-0}" == 1 ]] || exit 0
  if [[ " \$* " == *json_build_object* ]]; then
    printf '{"installationId":"%s","schoolName":"Test School","schoolCode":"ARES-S0133"}\\n' "\$TEST_INSTALLATION_ID"
  else
    printf '%s\\n' "\$TEST_INSTALLATION_ID"
  fi
  exit 0
fi
if [[ " \$* " == *" copied_hardware_id "* ]]; then printf '%s' "\${COPIED_SCHOOL_ROW:-}"; exit 0; fi
if [[ " \$* " == *" psql "* ]]; then printf '%s\n' "\${TEST_INSTALLATION_ID-11111111-1111-1111-1111-111111111111}"; exit 0; fi
if [[ "\$1 \$2" == "compose exec" ]]; then
  [[ "\${FAIL_DUMP:-}" == "1" ]] && { echo "pg_dump: error: connection refused" >&2; exit 3; }
  printf '%s' '$DUMP_PREFIX'
  # DUMP_EXTRA adds that many bytes, so a case can choose the dump's size.
  [[ "\${DUMP_EXTRA:-0}" -eq 0 ]] || head -c "\$DUMP_EXTRA" /dev/zero | tr '\0' x
fi
EOF

  # ⚑ LIKE pg_restore --table, IT STOPS EARLY: it reads the start of the dump and exits, leaving the rest of its
  # input unread, as the real one may once it has the table of contents. A lookup that does not drain the
  # stream then breaks the decrypt's pipe on any dump larger than the pipe buffers. FAIL_RESTORE=1 fails it.
  mkdir -p "$SANDBOX/container-bin"
  cat >"$SANDBOX/container-bin/pg_restore" <<EOF
#!/usr/bin/env bash
# The check of the whole dump (--file=/dev/null) reads to the end. CUT_DUMP=1: that end is missing.
if [[ " \$* " == *" --file=/dev/null "* ]]; then
  cat >/dev/null
  [[ "\${CUT_DUMP:-0}" != 1 ]] || { echo 'pg_restore: error: could not read from input file: end of file' >&2; exit 1; }
  exit 0
fi
head -c 64 >/dev/null
[[ "\${FAIL_RESTORE:-0}" != 1 ]] || { echo 'pg_restore: error: corrupt archive' >&2; exit 1; }
[[ ! -f "$SANDBOX/upload-list" ]] || cat "$SANDBOX/upload-list"
EOF
  chmod +x "$SANDBOX/container-bin/pg_restore"

  # The age stand-in uses base64 for dumps and models age's binary lengths for pool files. ⚑ THE PLAINTEXT PROBE
  # (issue 533): before every age call, no file under the temp folder may start with the dump's magic or
  # hold the run's key. AGE_PLAINTEXT=1 writes its input unencrypted, to show the probe catches a plain dump.
  # Its record is in plaintext-seen. FAIL_AGE=1 fails only the final encryption (the real recipient).
# FAIL_DECRYPT=N makes the Nth decrypt of the run write the first 10 bytes and then fail, like a read or
# authentication error part way through.
  cat >"$SANDBOX/home/bin/age" <<EOF
#!/usr/bin/env bash
echo "age \$*" >>"$SANDBOX/calls"
while IFS= read -r file; do
  if [[ "\$(head -c 5 "\$file")" == PGDMP ]] || grep -q AGE-SECRET-KEY "\$file"; then
    echo "\$file" >>"$SANDBOX/plaintext-seen"
  fi
done < <(find "$SANDBOX/tmp" -type f 2>/dev/null)
[[ "\${FAIL_AGE:-}" == "1" && "\$1" != -d && " \$* " != *" age1ephemeralstub "* ]] && { cat >/dev/null; exit 4; }
# Only Classroom Navigator's file is encrypted to stdout.
navigator=0; [[ " \$* " == *" -d "* || " \$* " == *" -o "* ]] || navigator=1
if [[ "\${FAIL_NAVIGATOR_AGE:-}" == 1 && "\$navigator" == 1 ]]; then head -c 5; exit 4; fi
if [[ -n "\${SHRINK_NAVIGATOR:-}" && "\$navigator" == 1 ]]; then
  truncate -s 2M "$SANDBOX/navigator/\$SHRINK_NAVIGATOR"
fi
decrypt=0; recipients=0; out=""; input=""
while [[ \$# -gt 0 ]]; do
  case "\$1" in
    -d) decrypt=1; shift ;;
    -i) shift 2 ;;
    -r) recipients=\$((recipients + 1)); shift 2 ;;
    -o) out="\$2"; shift 2 ;;
    *) input="\$1"; shift ;;
  esac
done
if [[ "\$decrypt" == 1 ]]; then
  echo x >>"$SANDBOX/decrypts"
  if [[ "\$(wc -l <"$SANDBOX/decrypts")" -eq "\${FAIL_DECRYPT:-0}" ]]; then
    base64 -d "\$input" | head -c 10; echo 'age: error: chunk authentication failed' >&2; exit 5
  fi
  base64 -d "\$input"
elif [[ "\${AGE_PLAINTEXT:-0}" == 1 ]]; then cat >"\$out"
elif [[ "\$out" == */files/*.age || "\$out" == */pool-size-probe.age ]]; then
  header=\$((86 + 98 * recipients))
  head -c "\$header" /dev/zero | tr '\\0' 'X' >"\$out"
  tr '\\000-\\376\\377' '\\001-\\377\\000' >>"\$out"
  bytes=\$((\$(wc -c <"\$out") - header))
  chunks=\$((bytes / 65536))
  if (( bytes == 0 || bytes % 65536 != 0 )); then chunks=\$((chunks + 1)); fi
  head -c "\$((16 * chunks))" /dev/zero >>"\$out"
elif [[ -z "\$out" ]]; then
  # Like the real age, never the same bytes twice: a longer tail of empty lines, which base64 -d ignores.
  base64; head -c "\$(wc -l <"$SANDBOX/calls")" /dev/zero | tr '\\0' '\\n'
else base64 >"\$out"; fi
EOF

  # The run's key stand-in. Its secret goes to stdout (the script keeps it in a variable); -y prints the public half.
  cat >"$SANDBOX/home/bin/age-keygen" <<EOF
#!/usr/bin/env bash
echo "age-keygen \$*" >>"$SANDBOX/calls"
if [[ "\$1" == -y ]]; then cat >/dev/null; echo age1ephemeralstub; exit 0; fi
echo 'AGE-SECRET-KEY-1STUBSTUB'
echo 'Public key: age1ephemeralstub' >&2
EOF

  cat >"$SANDBOX/home/bin/rclone" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
s="$HOME/.."
echo "rclone $*" >>"$s/calls"
local_path() {
  if [[ "$1" == drive:* ]]; then printf '%s/cloud/%s' "$s" "${1#drive:}"; else printf '%s' "$1"; fi
}
cmd="$1"; src="$(local_path "$2")"; dst="$(local_path "${3:-}")"
case "$cmd" in
  mkdir) mkdir -p "$src" ;;
  lsf)
    if [[ " $* " == *".lesson3-installation"* ]]; then
      [[ ! -f "$src/.lesson3-installation" ]] || echo '.lesson3-installation'
    elif [[ " $* " == *" --format sp "* ]]; then
      for dir in files daily weekly monthly premigrate; do
        for file in "$src/$dir/"* "$src/$dir/.recipients"; do
          [[ -f "$file" && ! -L "$file" ]] || continue
          printf '%s\t%s/%s\n' "$(wc -c <"$file")" "$dir" "${file##*/}"
        done
      done
    else
      fault="$(cat "$s/prune-fault" 2>/dev/null || true)"
      cutoff=''
      while [[ $# -gt 0 ]]; do
        if [[ "$1" == --min-age ]]; then
          if [[ -f "$s/clock" ]]; then now="$(date -u -d "$(cat "$s/clock")" +%s)"
          else now="$(date -u +%s)"; fi
          cutoff=$((now - ${2%d} * 86400))
          shift
        fi
        shift
      done
      for file in "$src/"*.dump.age; do
        [[ -f "$file" ]] || continue
        [[ -z "$cutoff" || "$(stat -c %Y "$file")" -le "$cutoff" ]] || continue
        printf '%s\n' "${file##*/}"
      done
      [[ "$fault" != listing ]] || exit 9
      if [[ "$fault" == marker && "$src" == /proc/self/fd/* ]]; then
        stream_dir="${src%/}"
        printf '22222222-2222-2222-2222-222222222222\n' >"${stream_dir%/*}/.lesson3-installation"
      fi
    fi ;;
  cat) cat "$src" ;;
  copy)
    if [[ " $* " == *" --files-from-raw "* ]]; then
      while [[ "$1" != --files-from-raw ]]; do shift; done
      while IFS= read -r path; do
        [[ "${FAIL_READ_SIDECAR:-}" != "$path" ]] || exit 9
        mkdir -p "$dst/${path%/*}"
        cp "$src/$path" "$dst/$path"
      done <"$2"
    elif [[ " $* " == *".lesson3-installation"* ]]; then
      cp "$src/.lesson3-installation" "$dst/.lesson3-installation"
    else
      mkdir -p "$dst"
      for file in "$src/"*.age "$src/.recipients"; do
        [[ -f "$file" ]] || continue
        if [[ "${file##*/}" == *.age ]]; then
          case "${FAIL_POOL:-}" in
            error) exit 9 ;;
            missing) continue ;;
            short) printf 'short' >"$dst/${file##*/}"; continue ;;
            interrupted) head -c -1 "$file" >"$dst/${file##*/}"; exit 9 ;;
            wrong-bytes)
              cp "$file" "$dst/${file##*/}"
              printf '?' | dd of="$dst/${file##*/}" conv=notrunc status=none
              continue ;;
          esac
          printf '%s\n' "${file##*/}" >>"$s/pool-uploads"
        fi
        if [[ " $* " == *" --immutable "* && -f "$dst/${file##*/}" ]]; then
          cmp -s "$file" "$dst/${file##*/}" || exit 9
        fi
        cp "$file" "$dst/${file##*/}"
      done
    fi ;;
  copyto)
    case "${FAIL_COPY:-}" in
      1) exit 9 ;;
      disk) [[ "$3" != /proc/self/fd/* ]] || exit 9 ;;
      remote) [[ "$3" != drive:* ]] || exit 9 ;;
      sidecar) [[ "$3" != *.files ]] || exit 9 ;;
      checksum) [[ "$3" != *.files.sha256 ]] || exit 9 ;;
      /*) [[ "$dst" != *.dump.age || ! "${dst%/*}" -ef "$FAIL_COPY" ]] || exit 9 ;;
    esac
    mkdir -p "${dst%/*}"
    cp "$src" "$dst"
    if [[ -n "${CORRUPT_BROWSER_COPY:-}" && "$dst" == *"$CORRUPT_BROWSER_COPY" ]]; then
      printf '?' | dd of="$dst" bs=1 count=1 conv=notrunc status=none
    fi
    [[ ! -f "$s/copy-mtime" ]] || touch -r "$s/copy-mtime" "$dst"
    [[ "$dst" != *.dump.age ]] || cp "$src" "$s/uploaded-backup"
    ;;
  deletefile)
    [[ "$(cat "$s/prune-fault" 2>/dev/null || true)" != delete ]] || exit 9
    rm -f "$src" ;;
  delete)
    while [[ "$1" != --files-from-raw ]]; do shift; done
    while IFS= read -r path; do rm -f "$src/$path"; done <"$2"
    ;;
esac
exit 0
EOF
  : >"$SANDBOX/pool-uploads"

  cat >"$SANDBOX/home/bin/date" <<EOF
#!/usr/bin/env bash
if [[ "\$*" == '+%F' && -f "$SANDBOX/clock" ]]; then
  exec /usr/bin/date -d "\$(cat "$SANDBOX/clock")" +%F
fi
if [[ "\$*" == '-u +%Y-%m-%dT%H:%M:%SZ' ]]; then
  if [[ -f "$SANDBOX/clock" ]]; then cat "$SANDBOX/clock"; exit; fi
  if [[ -n "\${FIXED_BACKUP_TIME:-}" ]]; then
    ts="\$FIXED_BACKUP_TIME"
    printf '%s-%s-%sT%s:%s:%sZ\n' "\${ts:0:4}" "\${ts:4:2}" "\${ts:6:2}" "\${ts:9:2}" "\${ts:11:2}" "\${ts:13:2}"
    exit
  fi
  n=0; [[ ! -f "$SANDBOX/timestamps" ]] || read -r n <"$SANDBOX/timestamps"
  printf '%s\n' "\$((n + 1))" >"$SANDBOX/timestamps"
  epoch="\$(/usr/bin/date -u -d '2026-12-09T10:00:00Z' +%s)"
  exec /usr/bin/date -u -d "@\$((epoch + n))" "\$2"
fi
exec /usr/bin/date "\$@"
EOF
  cat >"$SANDBOX/home/bin/sync" <<EOF
#!/usr/bin/env bash
if [[ "\$2" == /proc/self/fd/* ]]; then
  echo "sync \$*" >>"$SANDBOX/calls"
  [[ ! -f "$SANDBOX/fail-sync" ]]
else exec /usr/bin/sync "\$@"; fi
EOF
  # Most cases test policy with plenty of room. The space cases supply their own df.
  cat >"$SANDBOX/home/bin/df" <<'EOF'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/test 12582912 0 12582912 0%% /\n'
EOF

  cat >"$SANDBOX/home/bin/findmnt" <<EOF
#!/usr/bin/env bash
# What is mounted at a backup folder: "device<TAB>path" lines in mounted, the last match wins.
if [[ " \$* " == *" --nofsroot "* ]]; then
  source=/dev/test-disk; [[ "\$2" != "$SANDBOX/usb"* ]] || source=/dev/test-usb
  while IFS=\$'\t' read -r device path; do
    [[ "\$2" != "\$path"* ]] || source="\$device"
  done < <(cat "$SANDBOX/mounted" 2>/dev/null)
  printf '%s\n' "\$source"
elif [[ " \$* " == *" -o TARGET "* ]]; then
  printf '%s\n' "$SANDBOX/usb"
elif [[ " \$* " == *" -T / "* ]]; then
  printf '%s\n' "8:1"
else
  printf '%s\n' "$SANDBOX/usb /dev/test-usb ext4 8:17"
fi
EOF
  # KNAME,TYPE,TRAN of a device and everything under it, as lsblk -s prints them. /dev/test-layers is what a case
  # wrote to layers. Like the real one, it calls every NVMe disk "nvme": only sysfs knows which are remote.
  cat >"$SANDBOX/home/bin/lsblk" <<EOF
#!/usr/bin/env bash
case "\${*: -1}" in
  /dev/test-usb) layers=\$'sdb1 part \nsdb disk usb' ;;
  /dev/test-disk) layers=\$'dm-0 lvm \nnvme0n1p2 part nvme\nnvme0n1 disk nvme' ;;
  /dev/test-layers) layers="\$(cat "$SANDBOX/layers")" ;;
  *) exit 32 ;;
esac
if [[ "\$*" == *UUID* ]]; then
  if [[ "\${*: -1}" == /dev/test-usb ]]; then cat "$SANDBOX/usb-uuid"; else echo 87654321-4321-4321-4321-cba987654321; fi
  exit
fi
if [[ "\$*" == *KNAME* ]]; then printf '%s\n' "\$layers"; else cut -d' ' -f2- <<<"\$layers"; fi
EOF
  sys_disk sdb pci0000:00/usb1/sdb
  sys_disk nvme0n1 pci0000:00/nvme/nvme0/nvme0n1 nvme0=pcie
  # The lock is exercised for real in the concurrency case at the end; here it always succeeds unless
  # a case asks for "another backup is running".
  cat >"$SANDBOX/home/bin/flock" <<EOF
#!/usr/bin/env bash
echo "flock \$*" >>"$SANDBOX/calls"
[[ "\${LOCK_HELD:-}" == "1" ]] && exit 1
exit 0
EOF
  chmod +x "$SANDBOX/home/bin/docker" "$SANDBOX/home/bin/age" "$SANDBOX/home/bin/age-keygen" \
    "$SANDBOX/home/bin/rclone" "$SANDBOX/home/bin/findmnt" "$SANDBOX/home/bin/lsblk" "$SANDBOX/home/bin/flock" \
    "$SANDBOX/home/bin/date" "$SANDBOX/home/bin/sync" "$SANDBOX/home/bin/df"
}

run_case() {
  env -i TMPDIR="$SANDBOX/tmp" BACKUP_DISK_DIR="" HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" \
    BACKUP_AGE_RECIPIENT="${RECIPIENT-age1testrecipient}" BACKUP_RCLONE_REMOTE="$1" BACKUP_SETUP_FIRST="${BACKUP_SETUP_FIRST:-0}" \
    FAIL_COPY="${2:-0}" BACKUP_DB_NAME="${3:-}" PATH="$SANDBOX/home/bin:/usr/bin:/bin" \
    FAIL_DUMP="${FAIL_DUMP:-0}" FAIL_AGE="${FAIL_AGE:-0}" AGE_PLAINTEXT="${AGE_PLAINTEXT:-0}" DUMP_EXTRA="${DUMP_EXTRA:-0}" LOCK_HELD="${LOCK_HELD:-0}" \
    NO_KEY_TABLE="${NO_KEY_TABLE:-0}" LEGACY_FOLDER="${LEGACY_FOLDER:-}" \
    FAIL_DECRYPT="${FAIL_DECRYPT:-0}" FAIL_RESTORE="${FAIL_RESTORE:-0}" CUT_DUMP="${CUT_DUMP:-0}" FAIL_POOL="${FAIL_POOL:-}" \
    CHANGE_FILE="${CHANGE_FILE:-}" FAIL_READ_SIDECAR="${FAIL_READ_SIDECAR:-}" FIXED_BACKUP_TIME="${FIXED_BACKUP_TIME:-}" \
    BACKUP_MONTHLY_KEEP="${BACKUP_MONTHLY_KEEP:-}" BACKUP_LONG_KEEP_DAYS="${BACKUP_LONG_KEEP_DAYS:-}" \
    ${TAR_OPTIONS:+TAR_OPTIONS="$TAR_OPTIONS"} \
    bash ${TRACE:+-x} "$BACKUP" --label "${4:-premigrate-test}" >"$SANDBOX/output" 2>&1
  EXIT=$?
  CALLS="$(cat "$SANDBOX/calls")"
  OUTPUT="$(cat "$SANDBOX/output")"
  STATUS="$SANDBOX/repo/out/ops/backup/remote/premigrate.json"
  [[ "$1" != /* ]] || STATUS="$SANDBOX/repo/out/ops/backup/usb/premigrate.json"
}

# Same as run_case, but with the school's second recipient set — so the two-recipient cases can assert
# what reaches `age` without changing the signature every other case uses.
run_case_with_school() {
  env -i TMPDIR="$SANDBOX/tmp" BACKUP_DISK_DIR="" HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" \
    BACKUP_AGE_RECIPIENT="age1testrecipient" BACKUP_AGE_RECIPIENT_SCHOOL="$2" \
    BACKUP_RCLONE_REMOTE="$1" PATH="$SANDBOX/home/bin:/usr/bin:/bin" \
    bash "$BACKUP" --label "premigrate-test" >"$SANDBOX/output" 2>&1
  EXIT=$?
  CALLS="$(cat "$SANDBOX/calls")"
  OUTPUT="$(cat "$SANDBOX/output")"
  STATUS="$SANDBOX/repo/out/ops/backup/remote/premigrate.json"
  [[ "$1" != /* ]] || STATUS="$SANDBOX/repo/out/ops/backup/usb/premigrate.json"
}

# Record helpers: one group per line, as backup-db.sh writes it.
group() { grep -m1 "^  \"$1\": " "$STATUS" 2>/dev/null; }
no_success() { [[ "$(group lastSuccess)" == '  "lastSuccess": null,' ]]; }
failed_at() { group lastAttempt | grep -Fq "\"stage\": \"$1\""; }
ok() { "$@" && echo 0 || echo 1; }
# Read back the stand-in's decrypted archive and its members, or the payload of a one-recipient object.
uploaded_backup() { base64 -d "$SANDBOX/uploaded-backup"; }
uploaded_member() { uploaded_backup | tar -xOf - "$1"; }
pool_bytes() {
  dd if="$1" bs=64K iflag=skip_bytes,count_bytes skip=184 count="$2" status=none |
    tr '\001-\377\000' '\000-\376\377'
}
uploaded_support() { # name
  local bytes digest
  read -r bytes digest < <(uploaded_member supporting-files-v1.tsv | awk -F '\t' -v name="$1" '$1 == name { print $2, $3 }')
  pool_bytes "$SANDBOX/cloud/lesson3-backups/files/$digest.age" "$bytes"
}
archive_uploads() { awk '/^rclone copyto / && /[.]dump[.]age --no-traverse/ {n++} END {print n+0}' "$SANDBOX/calls"; }
archive_names() { find "$1" -maxdepth 1 -type f -name '*.dump.age' -printf '%f\n' | LC_ALL=C sort; }
stored_bytes() {
  find "$1" -type f ! -name .lesson3-installation -printf '%s\n' |
    awk '{total += $1} END {printf "%.0f\n", total}'
}
ISO='[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z'

check() {
  if [[ "$3" == "0" ]]; then
    printf '  ok   %s\n' "$1"; pass=$((pass+1))
  else
    printf '  FAIL %s — %s\n' "$1" "$2"
    printf '       exit=%s\n       calls:\n%s\n       output:\n%s\n' "$EXIT" "$CALLS" "$OUTPUT"
    fail=$((fail+1))
  fi
}

# Classroom Navigator's backup (issue 1331): a scratch folder stands in for /var/lib/ares-cbe-backup.
prepare_navigator() {
  prepare_case
  USB="$SANDBOX/usb/lesson3-backups"
  mkdir -p "$SANDBOX/navigator" "$USB"
  : >"$USB/.lesson3-backup-volume"
}
# Makes a Navigator backup and names it in latest.json. Extra JSON fields can follow the stamp.
navigator_backup() { # stamp [extra-json]
  local file="navigator-$1.tar.gz" ts="$1"
  printf 'learners and marks %s\0\377' "$1" >"$SANDBOX/navigator/$file"
  navigator_latest "$file" "${ts:0:4}-${ts:4:2}-${ts:6:2}T${ts:9:2}:${ts:11:2}:${ts:13:2}Z" "${2:-}"
}
navigator_latest() { # file created-at [extra-json]
  printf '{\n  "createdAt": "%s",\n  "file": "%s",\n  "schemaVersion": 12,\n  "sha256": "%s",\n  "sizeBytes": %s%s\n}\n' \
    "$2" "$1" "$(sha256sum <"$SANDBOX/navigator/$1" | cut -d' ' -f1)" "$(stat -c %s "$SANDBOX/navigator/$1")" "${3:-}" \
    >"$SANDBOX/navigator/latest.json"
}
run_navigator() { # backup-db.sh arguments
  env -i TZ=UTC TMPDIR="$SANDBOX/tmp" HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" \
    PATH="$SANDBOX/home/bin:/usr/bin:/bin" BACKUP_DISK_DIR="$SANDBOX/disk" BACKUP_RCLONE_REMOTE="${NAV_REMOTE-$USB}" \
    BACKUP_AGE_RECIPIENT="${NAV_ARES:-age1ares}" BACKUP_AGE_RECIPIENT_SCHOOL="${NAV_SCHOOL:-age1school}" BACKUP_NAVIGATOR_KEEP="${NAV_KEEP:-}" \
    BACKUP_NAVIGATOR_TEST_DIR="$SANDBOX/navigator" BACKUP_NAVIGATOR_TEST_SYS="$SANDBOX/sys" TEST_ONLINE="${TEST_ONLINE:-0}" \
    FAIL_NAVIGATOR_AGE="${FAIL_NAVIGATOR_AGE:-}" SHRINK_NAVIGATOR="${SHRINK_NAVIGATOR:-}" \
    TEST_INSTALLATION_ID=11111111-1111-1111-1111-111111111111 \
    timeout 60 bash "$BACKUP" "$@" >"$SANDBOX/receipt" 2>"$SANDBOX/output"
  EXIT=$?; CALLS="$(cat "$SANDBOX/calls")"; OUTPUT="$(cat "$SANDBOX/output" "$SANDBOX/receipt")"
}
nav_record() { jq -er "$2" "$SANDBOX/repo/out/ops/backup/$1/navigator.json" 2>/dev/null; } # destination jq-filter
nav_encryptions() { grep -c '^age -r age1ares -r age1school$' "$SANDBOX/calls"; }
nav_pair() { # folder copy — the copy is there and the checksum file beside it is right, as a technician checks it
  (cd "$1/navigator" 2>/dev/null && [[ -f "$2" && "$(wc -l <"$2.sha256")" == 1 ]] && sha256sum --status --strict -c "$2.sha256") 2>/dev/null
}
# Everything in navigator/. A copy and its right checksum file show as the copy alone; a checksum file that is
# wrong, or has no copy, shows by its own name.
nav_names() {
  local name
  find "$1/navigator" -mindepth 1 -printf '%f\n' 2>/dev/null | LC_ALL=C sort | while IFS= read -r name; do
    [[ "$name" == *.sha256 ]] && nav_pair "$1" "${name%.sha256}" || printf '%s\n' "$name"
  done | paste -sd' ' -
}
own_success() { # destinations — our own daily backup is there and is the last thing its record says
  local kind root
  for kind in "$@"; do
    root="$SANDBOX/disk"; [[ "$kind" == disk ]] || root="$USB"
    jq -e '.lastAttempt.outcome == "success"' "$SANDBOX/repo/out/ops/backup/$kind/daily.json" >/dev/null || return 1
    compgen -G "$root/daily/*.dump.age" >/dev/null || return 1
  done
}

# Used by the store CI job, which has Docker. $2 is an image with the real age. backup-db.sh encrypts
# Classroom Navigator's file to a school key locked with a password, as setup locks it, and OPS.md's command
# gets the same bytes back with that password only. Generate a real locked key for the move-aside
# cases in the same container.
if [[ "${1:-}" == --navigator-round-trip ]]; then
  set -e
  tools="$2"
  real_docker="$(command -v docker)"
  scripts="$(dirname "$BACKUP")"
  password='four-paper-words-here'
  prepare_navigator
  mkdir "$SANDBOX/keys" "$SANDBOX/unlocked"
  in_tools() {
    "$real_docker" run --rm -i --network none --user "$(id -u):$(id -g)" -e HOME=/tmp \
      -v "$SANDBOX:$SANDBOX" -v "$scripts:/scripts:ro" "$tools" "$@"
  }
  # shellcheck disable=SC2016 # Expanded by the shell in the container.
  in_tools bash -euo pipefail -c '
    cd "$1"; umask 077
    for name in ares school; do age-keygen -o "$name" 2>/dev/null; age-keygen -y "$name" >"$name.pub"; done
    source /scripts/lib/backup-password.sh
    PASSWORD="$2"
    with_backup_password age -p -a -o school-recovery-key.age school
    with_backup_password bash -o pipefail -c "age-keygen 2>/dev/null | age -p -a -o move-recovery-key.age"
  ' _ "$SANDBOX/keys" "$password"
  cat >"$SANDBOX/home/bin/age-real" <<EOF
#!/usr/bin/env bash
if [[ " \$* " != *" -d "* && " \$* " != *" -o "* ]]; then
  exec "$real_docker" run --rm -i --network none "$tools" age "\$@"
fi
exec "$SANDBOX/home/bin/age-stub" "\$@"
EOF
  chmod +x "$SANDBOX/home/bin/age-real"
  mv "$SANDBOX/home/bin/age" "$SANDBOX/home/bin/age-stub"
  mv "$SANDBOX/home/bin/age-real" "$SANDBOX/home/bin/age"
  # Several of age's 64 KiB chunks, so a damaged copy gives some plaintext before age finds the damage.
  copy=navigator-20261209T100000Z.tar.gz
  head -c 200000 /dev/urandom >"$SANDBOX/navigator/$copy"
  navigator_latest "$copy" 2026-12-09T10:00:00Z
  NAV_ARES="$(cat "$SANDBOX/keys/ares.pub")" NAV_SCHOOL="$(cat "$SANDBOX/keys/school.pub")" run_navigator
  if [[ "$EXIT" != 0 || "$(nav_names "$SANDBOX/disk") $(nav_names "$USB")" != "$copy.age $copy.age" ]]; then
    printf '%s\n' "$OUTPUT" "$(nav_record disk .)" >&2
    exit 1
  fi
  cp "$SANDBOX/keys/school-recovery-key.age" "$USB/"
  head -c -1 "$USB/navigator/$copy.age" >"$USB/navigator/${copy/09T/10T}.age"
  unlock() { # password, file
    in_tools bash /scripts/lib/backup-password.sh unlock-navigator "$USB" "$2" "$SANDBOX/unlocked" <<<"$1"
  }
  for attempt in "wrong-paper-words-here|$copy.age" "$password|${copy/09T/10T}.age"; do
    if unlock "${attempt%%|*}" "${attempt#*|}"; then echo "Unlocked: $attempt" >&2; exit 1; fi
    [[ -z "$(ls -A "$SANDBOX/unlocked")" ]] || { echo "Plaintext was left behind: $attempt" >&2; exit 1; }
  done
  unlock "$password" "$copy.age"
  cmp "$SANDBOX/navigator/$copy" "$SANDBOX/unlocked/$copy"
  in_tools age -d -i "$SANDBOX/keys/ares" "$SANDBOX/disk/navigator/$copy.age" | cmp - "$SANDBOX/navigator/$copy"
  echo "Classroom Navigator round trip passed."
  BACKUP_SH="$BACKUP" bash "${BASH_SOURCE[0]}" --move-aside \
    "$SANDBOX/keys/move-recovery-key.age" "$SANDBOX/keys/school-recovery-key.age"
  exit 0
fi

# Exercise the host socket command with the same archive and status checks as the ordinary script.
# No receipt means the app must keep the school locked, including when an unplugged USB is normally
# treated as a harmless skip.
copied_school='11111111-1111-1111-1111-111111111111 mac:02:00:00:00:00:02'
snapshot_id=00000001-00000002-1
run_copied_school() {
  env -i TMPDIR="$SANDBOX/tmp" BACKUP_DISK_DIR="" HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" \
    BACKUP_AGE_RECIPIENT=age1testrecipient BACKUP_RCLONE_REMOTE="$1" \
    COPIED_SCHOOL_ROW="$2" FAIL_DUMP="${3:-0}" PATH="$SANDBOX/home/bin:/usr/bin:/bin" \
    bash "$BACKUP" --copied-school >"$SANDBOX/receipt" 2>"$SANDBOX/output" <<<"$copied_school ${4-$snapshot_id}"
  EXIT=$?
  CALLS="$(cat "$SANDBOX/calls")"
  OUTPUT="$(cat "$SANDBOX/output")"
}

if [[ "${1:-}" == --offsite-enrol-test ]]; then
  set -e
  prepare_case
  school_id=11111111-1111-1111-1111-111111111111
  code="$(printf 'c%.0s' {1..43})"
  password="$(printf 'q%.0s' {1..43})"
  login="$(printf 'a%.0s' {1..32})"
  printf 'BACKUP_RCLONE_REMOTE=existing:place\n' >"$SANDBOX/repo/.env"
  cp "$SANDBOX/repo/.env" "$SANDBOX/settings"
  cat >"$SANDBOX/home/bin/curl" <<'EOF'
#!/usr/bin/env bash
set -eu
IFS= read -r header
[[ "$header" == 'header = "Authorization: Bearer '* && "$*" != *"$TEST_CODE"* ]]
[[ "$(cat /dev/fd/7)" == *'"schoolCode":"ARES-S0133"'* ]]
case "$TEST_HTTP" in
  disconnected) exit 7 ;;
  201) printf '%s\t%s\t/dav/%s/' "$TEST_LOGIN" "$TEST_PASS" "$TEST_INSTALLATION_ID" ;;
  *) printf 'remote response must never be logged: %s' "$TEST_PASS" ;;
esac
printf '\n%s' "$TEST_HTTP"
EOF
  cat >"$SANDBOX/home/bin/rclone" <<'EOF'
#!/usr/bin/env bash
case "$*" in
  'help backend chunker') exit 0 ;;
  '--config /dev/null obscure -')
    IFS= read -r secret
    [[ "$secret" == "$TEST_PASS" ]] || exit 1
    printf 'anObscuredPassword\n' ;;
  *) exit 1 ;;
esac
EOF
  chmod +x "$SANDBOX/home/bin/"{curl,rclone}
  config="$SANDBOX/home/.config/rclone/lesson3-offsite/$school_id.conf"
  for scenario in disconnected:connection 409:conflict 507:quota 403:code 201:enrolled; do
    status="${scenario%:*}"
    expected="${scenario#*:}"
    HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" TEST_ONLINE=1 \
      TEST_INSTALLATION_ID="$school_id" TEST_HTTP="$status" TEST_LOGIN="$login" TEST_PASS="$password" TEST_CODE="$code" \
      bash -x -c 'source "$1/lib.sh"; source "$1/lib/backup-offsite.sh"; offsite_enrol' _ "$(dirname "$BACKUP")" \
      <<<"$code" >"$SANDBOX/receipt" 2>"$SANDBOX/output"
    grep -qxF "offsite-$expected" "$SANDBOX/receipt"
    cmp "$SANDBOX/settings" "$SANDBOX/repo/.env"
    if grep -rFq -e "$login" -e "$password" -e "$code" \
      "$SANDBOX/receipt" "$SANDBOX/output" "$SANDBOX/calls" "$SANDBOX/repo"; then exit 1; fi
    if [[ "$status" != 201 ]]; then [[ ! -e "$config" ]]; fi
  done
  [[ "$(stat -c '%a %h' "$config")" == '600 1' ]]
  grep -qxF "user = $login" "$config"
  grep -qxF 'pass = anObscuredPassword' "$config"
  echo 'Off-site enrolment privacy and refusal tests passed.'
  exit 0
fi

# Used by the store CI job with its real WebDAV listener. Postgres and age stay the same
# deterministic fixtures as the rest of this test. The credential is passed on stdin.
if [[ "${1:-}" == --offsite-store ]]; then
  set -e
  work="$2"
  store_port="$3"
  store_folder="$4"
  school_id="${store_folder##*/}"
  IFS= read -r enrolment_code
  here="$(dirname "$BACKUP")"
  real_rclone="$(command -v rclone)"
  prepare_case
  ln -sf "$real_rclone" "$SANDBOX/home/bin/rclone"
  mkdir "$SANDBOX/disk"
  printf '%s\n' '-----BEGIN AGE ENCRYPTED FILE-----' >"$SANDBOX/disk/school-recovery-key.age"
  printf 'BACKUP_RCLONE_REMOTE=%s\n' "$SANDBOX/usb" >"$SANDBOX/repo/.env"
  cp "$SANDBOX/repo/.env" "$SANDBOX/settings"
  navigator_file=navigator-20261209T100000Z.tar.gz
  mkdir "$SANDBOX/navigator"
  printf 'learners and marks' >"$SANDBOX/navigator/$navigator_file"
  printf '{"createdAt": "2026-12-09T10:00:00Z", "file": "%s", "schemaVersion": 1, "sha256": "%s", "sizeBytes": 18}\n' \
    "$navigator_file" "$(sha256sum <"$SANDBOX/navigator/$navigator_file" | cut -d' ' -f1)" >"$SANDBOX/navigator/latest.json"
  school() {
    env -i TZ=UTC HOME="$SANDBOX/home" PATH="$SANDBOX/home/bin:/usr/bin:/bin" TMPDIR="$SANDBOX/tmp" \
      BACKUP_REPO_DIR="$SANDBOX/repo" TEST_INSTALLATION_ID="$school_id" TEST_ONLINE="${online:-1}" \
      BACKUP_DISK_DIR="$SANDBOX/disk" BACKUP_RCLONE_REMOTE="${usb:-}" \
      BACKUP_BROWSER_CONTROL=1 BACKUP_OFFSITE_TEST_PORT="${port:-$store_port}" \
      BACKUP_NAVIGATOR_TEST_DIR="$SANDBOX/navigator" BACKUP_NAVIGATOR_TEST_SYS="$SANDBOX/sys" \
      BACKUP_AGE_RECIPIENT=age1ares BACKUP_AGE_RECIPIENT_SCHOOL="${school_recipient-age1school}" DUMP_EXTRA="${dump_extra:-0}" \
      bash "$@" >"$SANDBOX/receipt" 2>"$SANDBOX/output"
  }
  enroll() { school -x "$here/school/backup-job.sh" < <(printf 'offsite-enrol\n%s\n' "$1"); }
  config="$SANDBOX/home/.config/rclone/lesson3-offsite/$school_id.conf"
  record="$SANDBOX/repo/out/ops/backup/offsite/$school_id/daily.json"
  code_wrong="$(printf 'z%.0s' {1..43})"
  if online=0 enroll "$enrolment_code"; then exit 1; fi
  grep -qx $'result\toffsite-offline' "$SANDBOX/receipt"
  if enroll "$code_wrong"; then exit 1; fi
  grep -qx $'result\toffsite-code' "$SANDBOX/receipt"
  [[ ! -e "$config" ]]
  dump_extra=70000000 enroll "$enrolment_code"
  grep -qx $'result\toffsite-done' "$SANDBOX/receipt"
  grep -Eqs '^transfer[[:space:]][0-9]+[[:space:]]0[[:space:]]0$' "$SANDBOX/receipt"
  [[ "$(stat -c '%a %h' "$config")" == '600 1' && "$(stat -c '%a' "${config%/*}")" == 700 ]]
  grep -qx 'chunk_size = 90000000B' "$config"
  cmp "$SANDBOX/settings" "$SANDBOX/repo/.env"
  username="$(sed -n 's/^user = //p' "$config")"
  obscured="$(sed -n 's/^pass = //p' "$config")"
  if grep -rFq -e "$username" -e "$obscured" -e "$enrolment_code" \
    "$SANDBOX/receipt" "$SANDBOX/output" "$SANDBOX/calls" "$SANDBOX/repo"; then
    echo 'Off-site credentials escaped the config' >&2
    exit 1
  fi
  jq -e '.lastAttempt.outcome == "success" and .lastSuccess.destination == "kenya-lessons:"' "$record" >/dev/null
  jq -er '.lastSuccess.filename' "$record" >"$work/backup-name"
  install -m 600 "$config" "$work/rclone.conf"
  [[ -f "$store_folder/daily/$(cat "$work/backup-name").rclone_chunk.001" ]]

  cp "$config" "$SANDBOX/config"
  mv "$config" "$SANDBOX/held-config"
  if enroll "$enrolment_code"; then exit 1; fi
  grep -qx $'result\toffsite-conflict' "$SANDBOX/receipt"
  [[ ! -e "$config" ]]
  mv "$SANDBOX/held-config" "$config"

  # A normal schedule still writes disk and USB copies with the network down. The off-site
  # attempt gets its own evidence and leaves the last good copy in place.
  mkdir -p "$SANDBOX/usb"
  : >"$SANDBOX/usb/.lesson3-backup-volume"
  mkdir -p "$SANDBOX/repo/scripts/lib"
  cp "$BACKUP" "$here/lib.sh" "$SANDBOX/repo/scripts/"
  cp "$here/lib/"backup-{common,destinations,offsite}.sh "$SANDBOX/repo/scripts/lib/"
  sed -i 's@http://127\.0\.0\.1:[0-9]*@http://127.0.0.1:1@' "$config"
  port=1 usb="$SANDBOX/usb" school "$BACKUP"
  # Classroom Navigator's file holds learners' names and marks: on the disk and the USB drive only.
  for root in "$SANDBOX/disk" "$SANDBOX/usb"; do
    base64 -d "$root/navigator/$navigator_file.age" | cmp - "$SANDBOX/navigator/$navigator_file"
  done
  jq -e --arg copy "$(cat "$work/backup-name")" \
    '.lastAttempt.outcome == "notConnected" and .lastSuccess.filename == $copy' "$record" >/dev/null
  jq -e '.lastAttempt.outcome == "success"' "$SANDBOX/repo/out/ops/backup/usb/daily.json" >/dev/null
  jq -e '.lastAttempt.outcome == "success"' "$SANDBOX/repo/out/ops/backup/disk/daily.json" >/dev/null
  cp "$SANDBOX/config" "$config"

  # A folder belonging to another installation is never written or pruned.
  find "$store_folder" -type f -printf '%P\n' | sort >"$work/before-refusal"
  marker="$store_folder/.lesson3-installation"
  printf '%s\n' '55555555-5555-5555-5555-555555555555' >"$marker"
  if school "$here/school/backup-job.sh" <<<offsite-copy; then exit 1; fi
  grep -qx $'result\toffsite-failed' "$SANDBOX/receipt"
  grep -Fq 'belongs to another installation' "$SANDBOX/output"
  find "$store_folder" -type f -printf '%P\n' | sort | cmp "$work/before-refusal" -
  grep -qx '55555555-5555-5555-5555-555555555555' "$marker"
  printf '%s\n' "$school_id" >"$marker"

  # Eight older daily copies plus the first one. The same retention code keeps seven,
  # including the newly written copy. Keep the first chunked copy for the restore test.
  seed_old() {
    local stream="$1" offset stamp name current
    shift
    current="$(cat "$work/backup-name")"
    mkdir -p "$store_folder/$stream"
    for offset in "$@"; do
      stamp="$(date -u -d "2026-12-09 09:00:00Z $offset day ago" +%Y%m%dT%H%M%SZ)"
      name="lesson3-$stamp.dump.age"
      printf 'old fixture' >"$store_folder/$stream/$name"
      cp "$store_folder/daily/$current.files" "$store_folder/$stream/$name.files"
      cp "$store_folder/daily/$current.files.sha256" "$store_folder/$stream/$name.files.sha256"
    done
  }
  seed_old daily {1..8}
  school "$here/school/backup-job.sh" <<<offsite-copy
  grep -qx $'result\toffsite-done' "$SANDBOX/receipt"
  [[ "$(find "$store_folder/daily" -name '*.dump.age' | wc -l)" == 7 ]]

  seed_old weekly 7 14 21 28
  seed_old monthly 20 60 120 170 200
  printf '2026-12-09T11:00:00Z\n' >"$SANDBOX/clock"
  school "$BACKUP" --if-due
  [[ "$(find "$store_folder/weekly" -name '*.dump.age' | wc -l)" == 3 ]]
  [[ "$(find "$store_folder/monthly" -name '*.dump.age' | wc -l)" == 4 ]]
  stamp="$(date -u -d '2026-12-09 09:00:00Z 170 day ago' +%Y%m%dT%H%M%SZ)"
  [[ -f "$store_folder/monthly/lesson3-$stamp.dump.age" ]]

  truncate -s 350000000 "$store_folder/quota-fixture"
  printf '2026-12-09T12:00:00Z\n' >"$SANDBOX/clock"
  if school "$here/school/backup-job.sh" <<<offsite-copy; then exit 1; fi
  grep -qx $'result\toffsite-quota' "$SANDBOX/receipt"
  rm -- "$store_folder/quota-fixture"
  school "$here/school/backup-job.sh" <<<list
  grep -q "^backup[[:space:]]offsite/daily/$(cat "$work/backup-name")[[:space:]]" "$SANDBOX/receipt"
  find "$store_folder" -type f -printf '%P\n' | sort >"$work/online-files"
  if school_recipient='' school "$BACKUP" --offsite-now; then exit 1; fi
  grep -Fq 'the school recovery recipient is missing' "$SANDBOX/output"
  online=0 school "$BACKUP" --if-due
  online=0 school "$here/school/backup-job.sh" <<<list
  if grep -q 'offsite/' "$SANDBOX/receipt"; then exit 1; fi
  find "$store_folder" -type f -printf '%P\n' | sort | cmp "$work/online-files" -
  # Many off-site runs later, the store has never seen it and no off-site record names it.
  if [[ -n "$(find "$store_folder" "$SANDBOX/repo/out/ops/backup/offsite" -iname '*navigator*')" ]]; then
    echo "Classroom Navigator's backup reached the off-site store" >&2
    exit 1
  fi
  echo 'Managed off-site backup passed.'
  exit 0
fi

# The default branch tests need no real age. The backup-store job supplies the key for --move-aside.
if [[ "${1:-}" != --move-aside ]]; then
echo "backup-db.sh destination + status contract:"

prepare_case
run_copied_school drive:lesson3-backups "$copied_school"
check 'copied school gets a receipt and its own pre-change record' 'expected a verified backup' \
  "$([[ "$EXIT" == 0 && "$(cat "$SANDBOX/receipt")" == backup-complete ]] &&
    grep -q "pg_dump .*--snapshot=$snapshot_id" "$SANDBOX/calls" &&
    grep -qE '"lastSuccess": .*premigrate-school-reset-.*\.dump\.age' "$SANDBOX/repo/out/ops/backup/remote/premigrate.json" &&
    echo 0 || echo 1)"

for pending in '' '11111111-1111-1111-1111-111111111111 mac:02:00:00:00:00:03' \
  '11111111-1111-1111-1111-111111111112 mac:02:00:00:00:00:02'; do
  prepare_case
  run_copied_school drive:lesson3-backups "$pending"
  check 'no receipt when the pending school does not match' 'expected refusal before the dump' \
    "$([[ "$EXIT" != 0 && ! -s "$SANDBOX/receipt" && "$CALLS" != *pg_dump* ]] && echo 0 || echo 1)"
done

for bad_snapshot in '' '00000001/00000002' '00000001-00000002-1 extra'; do
  prepare_case
  run_copied_school drive:lesson3-backups "$copied_school" 0 "$bad_snapshot"
  check 'no receipt without a valid snapshot ID' 'expected refusal before the dump' \
    "$([[ "$EXIT" != 0 && ! -s "$SANDBOX/receipt" && "$CALLS" != *pg_dump* ]] && echo 0 || echo 1)"
done

prepare_case
run_copied_school drive:lesson3-backups "$copied_school" 1
check 'failed copied school backup gives no receipt' 'expected dump failure' \
  "$([[ "$EXIT" != 0 && ! -s "$SANDBOX/receipt" ]] && echo 0 || echo 1)"

prepare_case
run_copied_school "$SANDBOX/missing-usb" "$copied_school"
check 'unplugged USB alone gives no copied school receipt' 'expected missing destination failure' \
  "$([[ "$EXIT" != 0 && ! -s "$SANDBOX/receipt" && "$CALLS" != *pg_dump* ]] && echo 0 || echo 1)"

# 1. A configured remote is the online/Google Drive path. It needs no host sentinel.
prepare_case
run_case "drive:lesson3-backups"
check "configured remote succeeds" "expected zero exit" "$([[ $EXIT -eq 0 ]] && echo 0 || echo 1)"
check "success writes this stream's record" "expected $STATUS" "$([[ -f "$STATUS" ]] && echo 0 || echo 1)"
check "record names the actual remote" "expected destination in JSON" \
  "$(group lastSuccess | grep -Fq '"destination": "drive:lesson3-backups"' && echo 0 || echo 1)"
check "record is the premigration stream's" "expected stream in JSON" \
  "$(grep -Fq '"stream": "premigrate"' "$STATUS" && echo 0 || echo 1)"
check "record uses the v2 contract" "expected version 2" \
  "$(grep -Fq '"version": 2' "$STATUS" && echo 0 || echo 1)"
check "record says what the data covers" "expected coversUntil, a seconds-precision ISO UTC time" \
  "$(group lastSuccess | grep -Eq "\"coversUntil\": \"$ISO\"" && echo 0 || echo 1)"
check "record has a UTC completion time" "expected seconds-precision ISO UTC time" \
  "$(group lastSuccess | grep -Eq "\"completedAt\": \"$ISO\"" && echo 0 || echo 1)"
check "record names the uploaded artifact" "expected encrypted backup filename" \
  "$(group lastSuccess | grep -Eq '"filename": "lesson3-[0-9]{8}T[0-9]{6}Z-premigrate-test\.dump\.age"' && echo 0 || echo 1)"
check "record reports a positive encrypted size" "expected positive integer byte count" \
  "$(group lastSuccess | grep -Eq '"encryptedBytes": [1-9][0-9]*' && echo 0 || echo 1)"
check "record starts the history with this backup" "expected one coversUntil in history" \
  "$([[ "$(group history | grep -oE "$ISO" | wc -l | tr -d ' ')" == 1 ]] && echo 0 || echo 1)"
check "record notes when recording began" "expected recordingSince" \
  "$(grep -Eq "\"recordingSince\": \"$ISO\"" "$STATUS" && echo 0 || echo 1)"
check "status mount is readable by the app under a private umask" "expected traversable ops directory" \
  "$([[ $(ls -ld "$SANDBOX/repo/out/ops") == drwxr-xr-x* ]] && echo 0 || echo 1)"
check "a success records its outcome" "expected lastAttempt success" \
  "$(group lastAttempt | grep -q '"outcome": "success"' && echo 0 || echo 1)"
check "record follows upload" "expected uploaded log before recorded log" \
  "$(awk '/backup-db: uploaded/{u=NR} /backup-db: recorded success/{r=NR} END{exit !(u && r && u < r)}' "$SANDBOX/output" && echo 0 || echo 1)"
check "atomic temp is gone" "expected no partial record file" \
  "$(compgen -G "$SANDBOX/repo/out/ops/backup/.premigrate.*" >/dev/null && echo 1 || echo 0)"
check "the version 1 file is no longer written" "backup-status.json must not appear" \
  "$([[ ! -e "$SANDBOX/repo/out/ops/backup-status.json" ]] && echo 0 || echo 1)"
check "the run took the lock" "flock must run" "$([[ "$CALLS" == *"flock -n 8"* ]] && echo 0 || echo 1)"

# 2. A missing/unmounted removable drive is neutral and never writes onto the root disk.
prepare_case
USB="$SANDBOX/usb/lesson3-backups"
run_case "$USB"
check "missing USB is neutral" "expected zero exit" "$([[ $EXIT -eq 0 ]] && echo 0 || echo 1)"
check "missing USB skips pg_dump" "pg_dump must not run" \
  "$([[ "$CALLS" != *"pg_dump "* ]] && echo 0 || echo 1)"
check "missing USB records no success" "lastSuccess must stay null" "$(ok no_success)"
check "missing USB is recorded as a neutral outcome" "lastAttempt must be set" "$(group lastAttempt | grep -q '"seq":' && echo 0 || echo 1)"
check "missing USB reason is not connected" "reason must say not connected" \
  "$(group lastAttempt | grep -q 'not connected' && echo 0 || echo 1)"

prepare_case
run_case "relative/lesson3-backups"
check "relative local path fails" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "relative path fails before pg_dump" "docker must not run" \
  "$([[ "$CALLS" != *"pg_dump "* ]] && echo 0 || echo 1)"

prepare_case
run_case "$SANDBOX/usb/path:with-colon"
check "absolute path with colon stays local" "expected not connected" \
  "$([[ $EXIT -eq 0 && "$OUTPUT" == *"not connected"* ]] && echo 0 || echo 1)"
check "absent absolute colon path skips pg_dump" "pg_dump must not run" \
  "$([[ "$CALLS" != *"pg_dump "* ]] && echo 0 || echo 1)"

prepare_case
run_case $'drive:lesson3-\bbackups'
check "unsupported JSON control fails" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "unsupported control fails before pg_dump" "docker must not run" \
  "$([[ "$CALLS" != *"pg_dump "* ]] && echo 0 || echo 1)"

prepare_case
run_case "drive:lesson3-backups" 0 $'lesson3-\bunsafe'
check "DB-name JSON control fails" "expected named validation error" \
  "$([[ $EXIT -ne 0 && "$OUTPUT" == *"BACKUP_DB_NAME"* ]] && echo 0 || echo 1)"
check "DB-name control fails before pg_dump" "docker must not run" \
  "$([[ "$CALLS" != *"pg_dump "* ]] && echo 0 || echo 1)"

prepare_case
run_case "drive:lesson3-backups" 0 "" $'premigrate-\bunsafe'
check "label JSON control fails" "expected named validation error" \
  "$([[ $EXIT -ne 0 && "$OUTPUT" == *"--label"* ]] && echo 0 || echo 1)"
check "label control fails before pg_dump" "docker must not run" \
  "$([[ "$CALLS" != *"pg_dump "* ]] && echo 0 || echo 1)"

prepare_case
USB="$SANDBOX/usb/lesson3-backups"
mkdir -p "$USB"; : >"$SANDBOX/not-a-volume"
ln -s "$SANDBOX/not-a-volume" "$USB/.lesson3-backup-volume"
run_case "$USB"
check "symlink USB sentinel fails" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "symlink sentinel fails before pg_dump" "docker must not run" \
  "$([[ "$CALLS" != *"pg_dump "* ]] && echo 0 || echo 1)"

prepare_case
USB="$SANDBOX/usb/lesson3-backups"
mkdir -p "$USB"; : >"$USB/.lesson3-backup-volume"
cat >"$SANDBOX/home/bin/findmnt" <<'EOF'
#!/usr/bin/env bash
if [[ " $* " == *" -o TARGET "* ]]; then printf '/\n'; else printf '/ /dev/root ext4 8:1\n'; fi
EOF
chmod +x "$SANDBOX/home/bin/findmnt"
run_case "$USB"
check "root-filesystem destination fails" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "root destination fails before pg_dump" "docker must not run" \
  "$([[ "$CALLS" != *"pg_dump "* ]] && echo 0 || echo 1)"

prepare_case
USB="$SANDBOX/usb/lesson3-backups"
mkdir -p "$USB"; : >"$USB/.lesson3-backup-volume"
cat >"$SANDBOX/home/bin/findmnt" <<EOF
#!/usr/bin/env bash
if [[ " \$* " == *" -o TARGET "* ]]; then
  printf '%s\n' "$SANDBOX/usb"
elif [[ " \$* " == *" -T / "* ]]; then
  printf '%s\n' "8:1"
else
  printf '%s\n' "$SANDBOX/usb /dev/root-bind ext4 8:1"
fi
EOF
chmod +x "$SANDBOX/home/bin/findmnt"
run_case "$USB"
check "root-backed bind mount fails" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "root-backed bind fails before pg_dump" "docker must not run" \
  "$([[ "$CALLS" != *"pg_dump "* ]] && echo 0 || echo 1)"

# 3. A mounted/identified USB drive uses the same encrypted rclone path and writes the same evidence.
prepare_case
USB="$SANDBOX/usb/lesson3-backups"
mkdir -p "$USB"; : >"$USB/.lesson3-backup-volume"
run_case "$USB"
check "identified USB succeeds" "expected zero exit" "$([[ $EXIT -eq 0 ]] && echo 0 || echo 1)"
check "USB destination is recorded" "expected local destination in JSON" \
  "$(grep -Fq "\"destination\": \"$USB\"" "$STATUS" && echo 0 || echo 1)"

# 4. The filesystem identity is captured before the dump and checked again immediately before upload.
prepare_case
USB="$SANDBOX/usb/lesson3-backups"
mkdir -p "$USB"; : >"$USB/.lesson3-backup-volume"; : >"$SANDBOX/findmnt-count"
cat >"$SANDBOX/home/bin/findmnt" <<EOF
#!/usr/bin/env bash
if [[ " \$* " == *" -o TARGET "* ]]; then printf '%s\n' "$SANDBOX/usb"; exit 0; fi
if [[ " \$* " == *" -T / "* ]]; then printf '%s\n' "8:1"; exit 0; fi
n=0; [[ ! -s "$SANDBOX/findmnt-count" ]] || n=\$(cat "$SANDBOX/findmnt-count")
n=\$((n + 1)); printf '%s\n' "\$n" >"$SANDBOX/findmnt-count"
if [[ \$n -eq 1 ]]; then
  printf '%s\n' "$SANDBOX/usb /dev/test-usb ext4 8:17"
else
  printf '%s\n' "$SANDBOX/usb /dev/changed-usb ext4 8:18"
fi
EOF
chmod +x "$SANDBOX/home/bin/findmnt"
run_case "$USB"
check "changed USB identity fails" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "changed USB is not uploaded" "rclone copyto must not run" \
  "$([[ "$CALLS" != *"rclone copyto"* ]] && echo 0 || echo 1)"

# 5. The same identity is checked after copyto and before the success record advances.
prepare_case
USB="$SANDBOX/usb/lesson3-backups"
mkdir -p "$USB"; : >"$USB/.lesson3-backup-volume"
cat >"$SANDBOX/home/bin/rclone" <<EOF
#!/usr/bin/env bash
echo "rclone \$*" >>"$SANDBOX/calls"
[[ "\$1" == "copyto" ]] && : >"$SANDBOX/upload-finished"
exit 0
EOF
cat >"$SANDBOX/home/bin/findmnt" <<EOF
#!/usr/bin/env bash
if [[ " \$* " == *" -o TARGET "* ]]; then printf '%s\n' "$SANDBOX/usb"; exit 0; fi
if [[ " \$* " == *" -T / "* ]]; then printf '%s\n' "8:1"; exit 0; fi
if [[ -e "$SANDBOX/upload-finished" ]]; then
  printf '%s\n' "$SANDBOX/usb /dev/changed-usb ext4 8:18"
else
  printf '%s\n' "$SANDBOX/usb /dev/test-usb ext4 8:17"
fi
EOF
chmod +x "$SANDBOX/home/bin/rclone" "$SANDBOX/home/bin/findmnt"
run_case "$USB"
check "post-upload mount change fails" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "post-upload check follows copyto" "rclone copyto must run first" \
  "$([[ "$CALLS" == *"rclone copyto"* ]] && echo 0 || echo 1)"
check "post-upload change records no success" "lastSuccess must stay null" "$(ok no_success)"
check "post-upload change is an upload failure" "lastFailure stage must be upload" "$(ok failed_at upload)"

# 6. An upload failure must keep the previous success exactly, and add the failure beside it.
prepare_case
mkdir -p "$SANDBOX/repo/out/ops/backup"
cat >"$SANDBOX/repo/out/ops/backup/premigrate.json" <<'JSON'
{
  "version": 2,
  "stream": "premigrate",
  "recordingSince": "2026-10-01T02:00:00Z",
  "lastSuccess": {"coversUntil": "2026-10-20T02:00:00Z", "completedAt": "2026-10-20T02:01:00Z", "filename": "previous \"good\".dump.age", "encryptedBytes": 7, "destination": "drive:lesson3-backups"},
  "lastFailure": null,
  "history": ["2026-10-19T02:00:00Z", "2026-10-20T02:00:00Z"]
}
JSON
OLD_SUCCESS="$(grep '"lastSuccess"' "$SANDBOX/repo/out/ops/backup/premigrate.json")"
run_case "drive:lesson3-backups" 1
check "failed upload exits non-zero" "expected rclone failure" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "failed upload keeps the previous success verbatim" "lastSuccess line must be byte-identical" \
  "$([[ "$(group lastSuccess)" == "$OLD_SUCCESS" ]] && echo 0 || echo 1)"
check "failed upload records an upload failure" "lastFailure stage must be upload" "$(ok failed_at upload)"
check "failed upload keeps the history" "two entries must remain" \
  "$([[ "$(group history)" == '  "history": ["2026-10-19T02:00:00Z", "2026-10-20T02:00:00Z"]' ]] && echo 0 || echo 1)"
check "failed upload keeps when recording began" "recordingSince must not move" \
  "$(grep -Fq '"recordingSince": "2026-10-01T02:00:00Z"' "$STATUS" && echo 0 || echo 1)"
OLD_FAILURE="$(group lastAttempt)"

# 6b. The next success keeps that failure line (the reader compares times) and extends the history.
run_case "drive:lesson3-backups"
check "a later success replaces the failed last attempt" "lastAttempt outcome must be success" \
  "$(group lastAttempt | grep -q '"outcome": "success"' && echo 0 || echo 1)"
check "a later success appends to the history" "three entries expected" \
  "$([[ "$(group history | grep -oE "$ISO" | wc -l | tr -d ' ')" == 3 ]] && echo 0 || echo 1)"

# 6c. The history keeps the newest 31.
prepare_case
mkdir -p "$SANDBOX/repo/out/ops/backup"
H="$(for d in $(seq -w 1 31); do printf '"2026-08-%sT02:00:00Z", ' "$d"; done)"
printf '{\n  "version": 2,\n  "stream": "premigrate",\n  "recordingSince": "2026-08-01T02:00:00Z",\n  "lastSuccess": null,\n  "lastFailure": null,\n  "history": [%s]\n}\n' \
  "${H%, }" >"$SANDBOX/repo/out/ops/backup/premigrate.json"
run_case "drive:lesson3-backups"
check "history is capped at 31" "31 entries expected" \
  "$([[ "$(group history | grep -oE "$ISO" | wc -l | tr -d ' ')" == 31 ]] && echo 0 || echo 1)"
check "the oldest entry is the one dropped" "2026-08-01 must be gone, 2026-08-02 kept" \
  "$(group history | grep -q '2026-08-01T' && echo 1 || { group history | grep -q '2026-08-02T' && echo 0 || echo 1; })"

# 6d. Each stage that can fail is named in the record.
prepare_case
FAIL_DUMP=1 run_case "drive:lesson3-backups"
check "a pg_dump failure is recorded as dump" "lastFailure stage must be dump" "$(ok failed_at dump)"
check "a pg_dump failure uploads nothing" "rclone copyto must not run" \
  "$([[ "$CALLS" != *"rclone copyto"* ]] && echo 0 || echo 1)"
prepare_case
FAIL_AGE=1 run_case "drive:lesson3-backups"
check "an encryption failure is recorded as encrypt" "lastFailure stage must be encrypt" "$(ok failed_at encrypt)"
prepare_case
LOCK_HELD=1 run_case "drive:lesson3-backups"
check "a lock never freed fails the run" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "a run without the lock writes no record" "the holder owns the record" "$([[ ! -e "$STATUS" ]] && echo 0 || echo 1)"
check "a held lock waits before giving up" "flock -w must run" "$([[ "$CALLS" == *"flock -w"* ]] && echo 0 || echo 1)"
check "a held lock dumps nothing" "docker must not run" "$([[ "$CALLS" != *"pg_dump "* ]] && echo 0 || echo 1)"

# The encrypted manifest ties file bytes in the pool to their database snapshot.
prepare_case
KEY_FILES="$SANDBOX/cache/supporting-files/0b0c0d0e-1111-4222-8333-444455556666"
mkdir -p "$KEY_FILES" "$SANDBOX/cache/supporting-files/12345"
printf '%s' 'a worksheet' >"$KEY_FILES/worksheet.pdf"
printf '%s' 'an old-layout worksheet' >"$SANDBOX/cache/supporting-files/12345/worksheet.pdf"
printf '%s\n' 'COPY public.supporting_files (id, title, filename) FROM stdin;' \
  $'1\tWorksheet\tworksheet.pdf' '\.' >"$SANDBOX/upload-list"
run_case "drive:lesson3-backups"
check "supporting file backup succeeds" "expected a successful run" "$(ok test "$EXIT" -eq 0)"
check "supporting file bytes are archived from the storage key's folder" "expected the uploaded worksheet bytes" \
  "$(ok test "$(uploaded_support worksheet.pdf)" = 'a worksheet')"
rm "$KEY_FILES/worksheet.pdf"
run_case "drive:lesson3-backups"
check "a missing supporting file fails the backup" "expected a failed dump stage" "$(ok failed_at dump)"
check "a missing supporting file uploads nothing" "expected no upload during this run" \
  "$([[ "$(archive_uploads)" == 1 ]] && echo 0 || echo 1)"
printf '%s' 'a worksheet' >"$KEY_FILES/worksheet.pdf"
# The held file's COPY section has a different layout. Its immutable name comes from the same dump.
prepare_case
KEY_FILES="$SANDBOX/cache/supporting-files/0b0c0d0e-1111-4222-8333-444455556666"
mkdir -p "$KEY_FILES"
printf '%s' 'held worksheet' >"$KEY_FILES/held.pdf"
printf '%s\n' 'COPY public.recently_deleted_files (filename, item_id) FROM stdin;' \
  $'held.pdf\t10101010-2222-4333-8888-444444444444' '\.' >"$SANDBOX/upload-list"
run_case "drive:lesson3-backups"
check "a held file alone is archived" "expected the held worksheet bytes" \
  "$(ok test "$(uploaded_support held.pdf)" = 'held worksheet')"
rm "$KEY_FILES/held.pdf"
run_case "drive:lesson3-backups"
check "a missing held file fails the backup" "expected a failed dump stage" "$(ok failed_at dump)"

prepare_case
KEY_FILES="$SANDBOX/cache/supporting-files/0b0c0d0e-1111-4222-8333-444455556666"
mkdir -p "$KEY_FILES"
printf '%s' 'a worksheet' >"$KEY_FILES/worksheet.pdf"
printf '%s\n' 'COPY public.supporting_files (id, title, filename) FROM stdin;' \
  $'1\tWorksheet\tworksheet.pdf' '\.' >"$SANDBOX/upload-list"
# An operator's database name need not be a plain identifier. Every call that connects to it (the
# installation ID read, the folder probe, pg_dump) takes it as a literal PGDATABASE, and none also
# names it on the command line, where '=' would make libpq read it as connection options.
for name in lesson3-school 'lesson3 school' 'school=one' 'dbname=lesson3' 'host=elsewhere port=1'; do
  rm -f "$SANDBOX/uploaded-backup"
  : >"$SANDBOX/calls"
  run_case "drive:lesson3-backups" 0 "$name"
  check "BACKUP_DB_NAME [$name] with supporting files succeeds" "expected a successful run" "$(ok test "$EXIT" -eq 0)"
  check "BACKUP_DB_NAME [$name]: the installation ID is read by literal name" "expected one exact psql call" \
    "$(ok grep -qFx "docker compose exec -T -e PGDATABASE=$name postgres psql -X -U lesson3 -tAc SELECT installation_id FROM system_settings LIMIT 1;" "$SANDBOX/calls")"
  check "BACKUP_DB_NAME [$name]: the folder probe uses the literal name" "expected one exact probe call" \
    "$(ok grep -qFx "docker compose exec -T -e PGOPTIONS=-c search_path=pg_catalog -c lock_timeout=10s -c statement_timeout=30s -e PGCONNECT_TIMEOUT=15 -e PGDATABASE=$name postgres psql -X -q -U lesson3 -tA -v ON_ERROR_STOP=1" "$SANDBOX/calls")"
  check "BACKUP_DB_NAME [$name]: pg_dump dumps the literal name" "expected one exact pg_dump call" \
    "$(ok grep -qFx "docker compose exec -T -e PGDATABASE=$name postgres pg_dump -U lesson3 -Fc" "$SANDBOX/calls")"
  check "BACKUP_DB_NAME [$name] archives its files" "expected the uploaded worksheet bytes" \
    "$(ok test "$(uploaded_support worksheet.pdf)" = 'a worksheet')"
done
# No plaintext dump is ever a file (issue 533). The probe runs before every age call, so a clean run shows it
# at each of them. The negative control below shows the probe does see a plaintext file.
prepare_case
KEY_FILES="$SANDBOX/cache/supporting-files/0b0c0d0e-1111-4222-8333-444455556666"
mkdir -p "$KEY_FILES"; printf '%s' 'a worksheet' >"$KEY_FILES/worksheet.pdf"
printf '%s\n' 'COPY public.supporting_files (id, title, filename) FROM stdin;' \
  $'1\tWorksheet\tworksheet.pdf' '\.' >"$SANDBOX/upload-list"
run_case "drive:lesson3-backups"
check "with files: the backup succeeds" "expected a successful run" "$(ok test "$EXIT" -eq 0)"
check "with files: no age call finds a plaintext dump or key as a file" "expected plaintext-seen to stay empty" \
  "$(ok test ! -s "$SANDBOX/plaintext-seen")"
check "with files: the dump is staged under the run's own key" "expected an age call to the staging key" \
  "$(ok grep -q '^age -r age1ephemeralstub -o ' "$SANDBOX/calls")"
check "with files: the outer tar's database member is the exact dump" "expected the dump's bytes" \
  "$(ok test "$(uploaded_member database.dump)" = 'PGDMP custom-format bytes')"
prepare_case
run_case "drive:lesson3-backups"
check "without files: the backup succeeds" "expected a successful run" "$(ok test "$EXIT" -eq 0)"
check "without files: the versioned manifest is empty" "expected no supporting files" \
  "$(ok test -z "$(uploaded_member supporting-files-v1.tsv)")"
check "without files: the outer tar contains the dump" "expected the dump's bytes" \
  "$(ok test "$(uploaded_member database.dump)" = 'PGDMP custom-format bytes')"
check "without files: no age call finds a plaintext dump or key as a file" "expected plaintext-seen to stay empty" \
  "$(ok test ! -s "$SANDBOX/plaintext-seen")"
prepare_case
AGE_PLAINTEXT=1 run_case "drive:lesson3-backups"
check "the probe catches a plaintext dump on disk (negative control)" "expected a plaintext file to be recorded" \
  "$(ok test -s "$SANDBOX/plaintext-seen")"

# One supporting file, and the dump's row for it.
with_one_file() {
  KEY_FILES="$SANDBOX/cache/supporting-files/0b0c0d0e-1111-4222-8333-444455556666"
  mkdir -p "$KEY_FILES"; printf '%s' 'a worksheet' >"$KEY_FILES/worksheet.pdf"
  printf '%s\n' 'COPY public.supporting_files (id, title, filename) FROM stdin;' \
    $'1\tWorksheet\tworksheet.pdf' '\.' >"$SANDBOX/upload-list"
}
expected_dump() { printf '%s' "$DUMP_PREFIX"; head -c "$1" /dev/zero | tr '\0' x; } # extra-bytes
no_upload() { [[ "$CALLS" != *"rclone copyto"* ]]; }

# Exercise deduplication and pruning with the real Bash pipeline and disk-backed destination stub.
prepare_case; with_one_file
DEST="$SANDBOX/cloud/lesson3-backups"
head -c 4194304 /dev/zero >"$KEY_FILES/worksheet.pdf"
H1="$(sha256sum <"$KEY_FILES/worksheet.pdf" | cut -d' ' -f1)"
run_case "drive:lesson3-backups" 0 "" premigrate-pool
check 'first backup uploads one pool object' 'expected exactly one object' "$(ok test "$(wc -l <"$SANDBOX/pool-uploads")" -eq 1)"
check 'the pool contains the bytes named by the manifest hash' 'expected the fixture bytes' \
  "$(ok cmp -s "$KEY_FILES/worksheet.pdf" <(pool_bytes "$DEST/files/$H1.age" 4194304))"
PRE="$(find "$DEST/premigrate" -name '*.dump.age' -print)"
check 'the sidecar contains only needed hashes' 'expected the one digest' "$(ok test "$(cat "$PRE.files")" = "$H1")"
FIRST_BYTES="$(stored_bytes "$DEST")"
run_case "drive:lesson3-backups" 0 "" weekly
check 'an unchanged backup uploads no pool entries' 'the first upload is still the only one' \
  "$(ok test "$(wc -l <"$SANDBOX/pool-uploads")" -eq 1)"
SECOND_BYTES="$(($(stored_bytes "$DEST") - FIRST_BYTES))"
check 'the second backup reports the observed growth in stored bytes' 'expected an exact match' \
  "$(ok test "$SECOND_BYTES" = "$(sed -nE 's/.* \(([0-9]+) new bytes.*/\1/p' "$SANDBOX/output")")"
printf '  4 MiB fixture with test encryption, bytes added at one destination: first %s, second %s\n' "$FIRST_BYTES" "$SECOND_BYTES"
check 'the second backup only adds the archive and its metadata' 'expected savings of at least the supporting file' \
  "$(ok test "$((FIRST_BYTES - SECOND_BYTES))" -ge 4194304)"
printf '%s' 'a second worksheet' >"$KEY_FILES/second.pdf"
cp "$KEY_FILES/worksheet.pdf" "$KEY_FILES/another-name.pdf"
sed -i '/^1/i 2\tWorksheet\tsecond.pdf\n3\tWorksheet\tanother-name.pdf' "$SANDBOX/upload-list"
H2="$(sha256sum <"$KEY_FILES/second.pdf" | cut -d' ' -f1)"
run_case "drive:lesson3-backups" 0 "" monthly
check 'one new file and a new name for old bytes upload exactly one object' 'expected the new digest' \
  "$(ok test "$(cat "$SANDBOX/pool-uploads")" = "$H1.age"$'\n'"$H2.age")"
check 'the manifest still lists both names for shared bytes' 'expected both records' \
  "$(ok test "$(uploaded_member supporting-files-v1.tsv | grep -c "$H1")" -eq 2)"

# Once a routine backup ages out, a premigrate backup can still be the last reference to a file.
rm "$DEST/weekly/"*
OLD_MONTHLY="$(find "$DEST/monthly" -name '*.dump.age' -print)"
rm "$SANDBOX/upload-list"
printf 'unreferenced' >"$DEST/files/$ORPHAN.age"
BACKUP_MONTHLY_KEEP=1 BACKUP_LONG_KEEP_DAYS=0 run_case "drive:lesson3-backups" 0 "" monthly
check 'retention removes the expired archive and its metadata before pool pruning' 'expected all three expired files gone' \
  "$([[ ! -e "$OLD_MONTHLY" && ! -e "$OLD_MONTHLY.files" && ! -e "$OLD_MONTHLY.files.sha256" ]] && echo 0 || echo 1)"
check 'pruning deletes an unreferenced object' 'expected the orphan to be gone' "$(ok test ! -e "$DEST/files/$ORPHAN.age")"
check 'pruning keeps a file required by a premigrate backup alone' 'expected the first file' "$(ok test -f "$DEST/files/$H1.age")"
check 'pruning removes the second object after its last backup is gone' 'expected the second object to be gone' \
  "$(ok test ! -e "$DEST/files/$H2.age")"

for fault in missing unreadable truncated; do
  printf 'unreferenced' >"$DEST/files/$ORPHAN.age"
  case "$fault" in
    missing) mv "$PRE.files" "$SANDBOX/good-sidecar" ;;
    unreadable) FAIL_READ_SIDECAR="premigrate/${PRE##*/}.files" ;;
    truncated) : >"$PRE.files" ;;
  esac
  run_case "drive:lesson3-backups" 0 "" monthly
  check "$fault sidecar stops pool pruning and warns" 'expected the orphan and a warning' \
    "$([[ -f "$DEST/files/$ORPHAN.age" && "$OUTPUT" == *'WARN keeping the file pool'* ]] && echo 0 || echo 1)"
  case "$fault" in
    missing) mv "$SANDBOX/good-sidecar" "$PRE.files" ;;
    unreadable) unset FAIL_READ_SIDECAR ;;
    truncated) printf '%s\n' "$H1" >"$PRE.files" ;;
  esac
done

for fault in error missing short; do
  prepare_case; with_one_file
  FAIL_POOL=$fault run_case "drive:lesson3-backups"
  check "$fault pool upload records no success and never uploads the archive" 'expected upload failure first' \
    "$([[ "$EXIT" -ne 0 ]] && no_success && no_upload && failed_at upload && echo 0 || echo 1)"
done

# A retry repairs wrong-length final names left by a direct-write backend, including a ciphertext
# that lost only its last byte. Every retained backup still refers to the same plaintext hash.
prepare_case; with_one_file
run_case "drive:lesson3-backups"
OBJECT="$SANDBOX/cloud/lesson3-backups/files/$(sha256sum <"$KEY_FILES/worksheet.pdf" | cut -d' ' -f1).age"
cp "$OBJECT" "$SANDBOX/complete"
SIZE="$(wc -c <"$OBJECT")"
for size in 0 5 "$((SIZE - 1))" "$((SIZE + 1))"; do
  truncate -s "$size" "$OBJECT"
  run_case "drive:lesson3-backups"
  check "remote object of $size bytes is replaced before success" 'expected the correct ciphertext' \
    "$([[ "$EXIT" -eq 0 ]] && cmp -s "$OBJECT" "$SANDBOX/complete" && echo 0 || echo 1)"
done
check 'remote retries transfer each damaged object exactly once' 'expected an original and four repairs' \
  "$(ok test "$(wc -l <"$SANDBOX/pool-uploads")" -eq 5)"

for kind in remote usb; do
  prepare_case; with_one_file
  if [[ "$kind" == remote ]]; then
    root="$SANDBOX/cloud/lesson3-backups"; destination=drive:lesson3-backups
  else
    root="$SANDBOX/usb/backups"; destination="$root"
    mkdir -p "$root"; touch "$root/.lesson3-backup-volume"
  fi
  run_case "$destination"
  object="$(sha256sum <"$KEY_FILES/worksheet.pdf" | cut -d' ' -f1).age"
  cp "$root/files/$object" "$SANDBOX/complete"
  truncate -s -1 "$root/files/$object"
  cp "$root/files/$object" "$SANDBOX/damaged"
  BACKUP_SETUP_FIRST=1 run_case "$destination"
  copies=("$root/files"/.lesson3-damaged-*/"$object")
  check "setup repairs a truncated $kind pool object and keeps the old bytes" 'expected a complete object and one saved copy' \
    "$([[ "$EXIT" == 0 && "${#copies[@]}" == 1 ]] && cmp -s "$root/files/$object" "$SANDBOX/complete" &&
      cmp -s "${copies[0]}" "$SANDBOX/damaged" && echo 0 || echo 1)"
done

prepare_case; with_one_file
USB="$SANDBOX/usb/backups"
mkdir -p "$USB"; touch "$USB/.lesson3-backup-volume"
HASH="$(sha256sum <"$KEY_FILES/worksheet.pdf" | cut -d' ' -f1)"
OBJECT="$USB/files/$HASH.age"
INCOMING="$USB/files/.lesson3-incoming"
FAIL_POOL=interrupted run_case "$USB"
check 'an interrupted USB transfer leaves only an unpublished temporary file' 'expected a failed upload with no final name' \
  "$([[ "$EXIT" -ne 0 && -f "$INCOMING/$HASH.age" && ! -e "$OBJECT" ]] && no_success && no_upload && echo 0 || echo 1)"
cat >"$SANDBOX/home/bin/df" <<'EOF'
#!/usr/bin/env bash
if [[ "$2" == /proc/self/fd/* && -d "$2/files/.lesson3-incoming" ]]; then
  printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/test 1 1 0 100%% /\n'
else exec /usr/bin/df "$@"; fi
EOF
chmod +x "$SANDBOX/home/bin/df"
run_case "$USB"
check 'the USB retry reclaims the temporary space before checking the reserve' 'expected a successful retry' \
  "$([[ "$EXIT" -eq 0 && ! -e "$INCOMING" ]] && cmp -s "$KEY_FILES/worksheet.pdf" <(pool_bytes "$OBJECT" 11) && echo 0 || echo 1)"
truncate -s -1 "$OBJECT"
cp "$OBJECT" "$SANDBOX/damaged"
LAST_SUCCESS="$(group lastSuccess)"
FAIL_POOL=wrong-bytes run_case "$USB"
check 'a same-length bad transfer cannot replace an existing USB object' 'expected upload failure without changing the final name or success' \
  "$([[ "$EXIT" -ne 0 && "$(group lastSuccess)" == "$LAST_SUCCESS" ]] && cmp -s "$OBJECT" "$SANDBOX/damaged" && echo 0 || echo 1)"
cat >"$SANDBOX/home/bin/sync" <<'EOF'
#!/usr/bin/env bash
[[ "$2" != */.lesson3-incoming ]] || exit 9
exec /usr/bin/sync "$@"
EOF
chmod +x "$SANDBOX/home/bin/sync"
run_case "$USB"
check 'a failed USB flush cannot publish the replacement' 'expected upload failure with only a staged replacement' \
  "$([[ "$EXIT" -ne 0 && "$(group lastSuccess)" == "$LAST_SUCCESS" && -f "$INCOMING/$HASH.age" ]] \
    && cmp -s "$OBJECT" "$SANDBOX/damaged" && echo 0 || echo 1)"
rm "$SANDBOX/home/bin/sync"
run_case "$USB"
check 'a complete replacement repairs the USB object on retry' 'expected matching bytes under the original name' \
  "$([[ "$EXIT" -eq 0 && ! -e "$INCOMING" ]] && cmp -s "$KEY_FILES/worksheet.pdf" <(pool_bytes "$OBJECT" 11) && echo 0 || echo 1)"

for fault in sidecar checksum; do
  prepare_case; with_one_file
  run_case "drive:lesson3-backups" "$fault"
  check "$fault upload failure records no success" 'expected a failed upload' \
    "$([[ "$EXIT" -ne 0 ]] && no_success && failed_at upload && echo 0 || echo 1)"
done
prepare_case; with_one_file
CHANGE_FILE=1 run_case "drive:lesson3-backups"
check 'a file changed between scan and encryption cannot be published under the old hash' 'expected no uploads' \
  "$([[ "$EXIT" -ne 0 && ! -s "$SANDBOX/pool-uploads" ]] && no_upload && echo 0 || echo 1)"

prepare_case; with_one_file
FIXED_BACKUP_TIME=20261209T100030Z run_case "drive:lesson3-backups"
ORIGINAL="$(sha256sum <"$SANDBOX/uploaded-backup")"
FIXED_BACKUP_TIME=20261209T100030Z DUMP_EXTRA=512 run_case "drive:lesson3-backups"
check 'a same-name retry preserves the earlier archive' 'expected collision to fail before overwrite' \
  "$([[ "$EXIT" -ne 0 && "$(sha256sum <"$SANDBOX/uploaded-backup")" == "$ORIGINAL" ]] && echo 0 || echo 1)"
# Reusing the original objects with a changed school key would make the backup fail on a school restore.
run_case_with_school "drive:lesson3-backups" "age1schoolkey"
check 'a changed recovery key requires a new backup folder' 'expected a clear failure' \
  "$([[ "$EXIT" -ne 0 && "$OUTPUT" == *'use a new backup folder'* ]] && echo 0 || echo 1)"

prepare_case; with_one_file
for size in 0 65535 65536 65537; do
  head -c "$size" /dev/zero >"$KEY_FILES/$size.pdf"
  sed -i "/^1/i 2\tWorksheet\t$size.pdf" "$SANDBOX/upload-list"
done
run_case "drive:lesson3-backups"
check 'one stream handles empty files and files around the age chunk boundary' 'expected a successful backup' "$(ok test "$EXIT" -eq 0)"
for size in 0 65535 65536 65537; do
  check "pool payload of $size bytes is exact" 'expected the complete file' \
    "$(ok cmp -s "$KEY_FILES/$size.pdf" <(uploaded_support "$size.pdf"))"
done

# The dump is streamed into the outer tar behind a header tar writes for it. Sizes that fill whole 512-byte
# blocks (512, 1024: no padding) and ones that do not (511, 513, 1326: padded) must all leave the whole dump in
# its member, and the supporting-files member after it intact.
for total in 511 512 513 1024 1326; do
  extra=$((total - ${#DUMP_PREFIX}))
  prepare_case; with_one_file
  DUMP_EXTRA=$extra run_case "drive:lesson3-backups"
  check "a $total-byte dump: the backup succeeds" "expected a successful run" "$(ok test "$EXIT" -eq 0)"
  check "a $total-byte dump: the database member is the whole dump" "expected every dump byte" \
    "$(ok cmp -s <(uploaded_member database.dump) <(expected_dump "$extra"))"
  check "a $total-byte dump: the supporting-files member after it is intact" "expected the worksheet bytes" \
    "$(ok test "$(uploaded_support worksheet.pdf)" = 'a worksheet')"
done

# The filename lookup's pg_restore may stop reading once it has the table of contents (a schema from before
# the file store has no table to find). On a dump far larger than the pipe buffers, the rest of the stream must
# still be drained, or the decrypt dies of a broken pipe and a good backup fails.
BIG=1048576
prepare_case
DUMP_EXTRA=$BIG run_case "drive:lesson3-backups"
check "a large dump whose lookup stops early: the backup succeeds" "expected a successful run" "$(ok test "$EXIT" -eq 0)"
check "a large dump whose lookup stops early: the upload is the whole dump" "expected every dump byte" \
  "$(ok cmp -s <(uploaded_member database.dump) <(expected_dump "$BIG"))"
prepare_case; with_one_file
DUMP_EXTRA=$BIG run_case "drive:lesson3-backups"
check "a large dump with files whose lookup stops early: the backup succeeds" "expected a successful run" \
  "$(ok test "$EXIT" -eq 0)"
check "a large dump with files: the database member is the whole dump" "expected every dump byte" \
  "$(ok cmp -s <(uploaded_member database.dump) <(expected_dump "$BIG"))"
# Docker can drop the end of pg_dump's output and report success (2027-01-02).
prepare_case; with_one_file
CUT_DUMP=1 run_case "drive:lesson3-backups"
check "a dump cut short fails the backup" "lastFailure stage must be dump" "$(ok failed_at dump)"
check "a dump cut short uploads nothing" "rclone copyto must not run" "$(ok no_upload)"
# The drain keeps pg_restore's own status: a lookup that fails still fails the backup.
prepare_case
DUMP_EXTRA=$BIG FAIL_RESTORE=1 run_case "drive:lesson3-backups"
check "a failed filename lookup fails the backup" "lastFailure stage must be dump" "$(ok failed_at dump)"
check "a failed filename lookup uploads nothing" "rclone copyto must not run" "$(ok no_upload)"

# An operator's tar defaults never reach the archive. Without the unset, --format=posix puts a PAX header
# where the member's header belongs, and --gzip compresses the pieces.
for options in --format=posix --gzip; do
  prepare_case; with_one_file
  TAR_OPTIONS=$options run_case "drive:lesson3-backups"
  check "TAR_OPTIONS=$options: the backup succeeds" "expected a successful run" "$(ok test "$EXIT" -eq 0)"
  check "TAR_OPTIONS=$options: the database member is the whole dump" "expected every dump byte" \
    "$(ok cmp -s <(uploaded_member database.dump) <(expected_dump 0))"
  check "TAR_OPTIONS=$options: the supporting-files member is intact" "expected the worksheet bytes" \
    "$(ok test "$(uploaded_support worksheet.pdf)" = 'a worksheet')"
done
# A tar that still writes something other than the member's own header first (here a PAX header) stops the
# backup before anything is uploaded.
prepare_case; with_one_file
printf '#!/usr/bin/env bash\nexec %q --format=posix "$@"\n' "$(command -v tar)" >"$SANDBOX/home/bin/tar"
chmod +x "$SANDBOX/home/bin/tar"
run_case "drive:lesson3-backups"
check "a header that is not the dump's own fails the backup" "lastFailure stage must be dump" "$(ok failed_at dump)"
check "a header that is not the dump's own is named" "expected the header error" \
  "$(ok grep -q 'tar did not write a plain header for the database dump' "$SANDBOX/output")"
check "a header that is not the dump's own uploads nothing" "rclone copyto must not run" "$(ok no_upload)"

# The header's size field, read by backup-db.sh's own tar_member_size, from real tar headers of sparse files
# (no bytes written): octal up to 8 GiB - 1, GNU base-256 from 8 GiB. A dump at that size could not run through
# the stubs, so the function is taken out of the script and run on its own.
eval "$(sed -n '/^tar_member_size() {/,/^}/p' "$BACKUP")"
prepare_case
mkdir -p "$SANDBOX/sizes"
for size in 1 511 512 8589934591 8589934592 9663676416 1099511627776; do
  rm -f "$SANDBOX/sizes/database.dump"
  truncate -s "$size" "$SANDBOX/sizes/database.dump"
  tar -cf - -C "$SANDBOX/sizes" database.dump 2>/dev/null | head -c 512 >"$SANDBOX/header.bin"
  check "a header for $size bytes gives that size" "expected $size, got '$(tar_member_size "$SANDBOX/header.bin")'" \
    "$(ok test "$(tar_member_size "$SANDBOX/header.bin")" = "$size")"
done
# And it refuses what is not a size: no digits, a negative base-256 value, one too large for the shell.
size_field() { { head -c 124 /dev/zero; printf "$1"; head -c 400 /dev/zero; } >"$SANDBOX/header.bin"; }
for field in 'abcdefghijk\0' '\377\377\377\377\377\377\377\377\377\377\377\377' '\200\0\0\1\0\0\0\0\0\0\0\0'; do
  size_field "$field"
  check "a size field of '$field' is refused" "expected a failure" \
    "$(tar_member_size "$SANDBOX/header.bin" >/dev/null && echo 1 || echo 0)"
done

# `bash -x` must never print the run's key: a saved trace and the staged file left by a power cut would be
# the plaintext.
prepare_case; with_one_file
TRACE=1 run_case "drive:lesson3-backups"
check "a traced run succeeds" "expected a successful run" "$(ok test "$EXIT" -eq 0)"
check "a traced run is traced" "expected xtrace lines in the output" "$(ok grep -q '^+' "$SANDBOX/output")"
check "a traced run never shows the run's key" "AGE-SECRET-KEY must not be in the trace" \
  "$(ok test "$(grep -c AGE-SECRET-KEY "$SANDBOX/output")" -eq 0)"

# A decrypt of the staged dump that fails part way. In the final assembly, age would happily encrypt the
# prefix it got, so the producer's status is all that stops a partial backup. With files the decrypts are
# the check of the whole dump (1), the lookup (2), the size (3) and the archive (4), including an empty manifest.
for failing in 'files 1 dump' 'files 2 dump' 'files 3 dump' 'files 4 encrypt' \
  'none 1 dump' 'none 2 dump' 'none 3 dump' 'none 4 encrypt'; do
  read -r files nth stage <<<"$failing"
  prepare_case; [[ "$files" == none ]] || with_one_file
  FAIL_DECRYPT=$nth run_case "drive:lesson3-backups"
  check "decrypt $nth fails ($files): the backup fails at $stage" "lastFailure stage must be $stage" \
    "$(ok failed_at "$stage")"
  check "decrypt $nth fails ($files): nothing is uploaded" "rclone copyto must not run" "$(ok no_upload)"
  check "decrypt $nth fails ($files): no success is recorded" "lastSuccess must stay null" "$(ok no_success)"
done

# A premigrate backup runs before the migration that adds storage keys: the files are still under the OID.
prepare_case
mkdir -p "$SANDBOX/cache/supporting-files/12345"
printf '%s' 'an old-layout worksheet' >"$SANDBOX/cache/supporting-files/12345/worksheet.pdf"
printf '%s\n' 'COPY public.supporting_files (id, title, filename) FROM stdin;' \
  $'1\tWorksheet\tworksheet.pdf' '\.' >"$SANDBOX/upload-list"
NO_KEY_TABLE=1 run_case "drive:lesson3-backups"
check "a database without storage keys is backed up from its OID folder" "expected the old-layout bytes" \
  "$(ok test "$(uploaded_support worksheet.pdf)" = 'an old-layout worksheet')"
# A deploy stopped after `migrate` wrote the key but before the app moved the folder: the retried
# deploy's premigrate backup must find the files in the old folder the migration recorded, or it can
# never start the app.
rm -f "$SANDBOX/uploaded-backup"
LEGACY_FOLDER=12345 run_case "drive:lesson3-backups"
check "a key whose folder the app has not made yet is backed up from the recorded OID folder" \
  "expected the old-layout bytes" \
  "$(ok test "$(uploaded_support worksheet.pdf)" = 'an old-layout worksheet')"
# With no old folder recorded, the current OID's folder is never used, even when it exists.
run_case "drive:lesson3-backups"
check "an unrecorded OID folder is not used" "expected a failed dump stage" "$(ok failed_at dump)"
# The database moved (a new cluster gives it a new OID, 12345) before the app ran: the files are in the
# folder recorded under the old OID, and a leftover folder named by the new OID is somebody else's.
mkdir -p "$SANDBOX/cache/supporting-files/23456"
printf '%s' 'the moved database worksheet' >"$SANDBOX/cache/supporting-files/23456/worksheet.pdf"
rm -f "$SANDBOX/uploaded-backup"
LEGACY_FOLDER=23456 run_case "drive:lesson3-backups"
check "a moved database is backed up from its recorded folder, not its new OID's" "expected the recorded folder's bytes" \
  "$(ok test "$(uploaded_support worksheet.pdf)" = 'the moved database worksheet')"
rm -r "$SANDBOX/cache/supporting-files/12345" "$SANDBOX/cache/supporting-files/23456"
LEGACY_FOLDER=12345 run_case "drive:lesson3-backups"
check "files in neither folder fail the backup" "expected a failed dump stage" "$(ok failed_at dump)"

# 6e. A setup failure is recorded — but only once the lock is held, never before (review 2026-10-21).
prepare_case
RECIPIENT="" run_case "drive:lesson3-backups"
check "a missing recipient fails the run" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "a missing recipient is recorded as setup" "lastFailure stage must be setup" "$(ok failed_at setup)"
check "it is recorded only after the lock was taken" "flock must come before the record" \
  "$([[ "$CALLS" == *"flock -n 8"* ]] && echo 0 || echo 1)"
prepare_case
LOCK_HELD=1 RECIPIENT="" run_case "drive:lesson3-backups"
check "a failure without the lock writes nothing" "no record may appear" "$([[ ! -e "$STATUS" ]] && echo 0 || echo 1)"

# 6e'. A bad retention setting is recorded too: the check runs after the lock (review 2026-10-22).
prepare_case
env -i TMPDIR="$SANDBOX/tmp" BACKUP_DISK_DIR="" HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" BACKUP_AGE_RECIPIENT="age1testrecipient" \
  BACKUP_RCLONE_REMOTE="drive:lesson3-backups" BACKUP_WEEKLY_KEEP=0 PATH="$SANDBOX/home/bin:/usr/bin:/bin" \
  bash "$BACKUP" --label weekly >"$SANDBOX/output" 2>&1
EXIT=$?; CALLS="$(cat "$SANDBOX/calls")"; OUTPUT="$(cat "$SANDBOX/output")"
STATUS="$SANDBOX/repo/out/ops/backup/remote/weekly.json"
check "a bad retention setting fails the run" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "a bad retention setting is recorded as setup" "lastFailure stage must be setup" "$(ok failed_at setup)"
check "the record names the setting" "reason must mention keep-count" \
  "$(group lastAttempt | grep -q 'keep-count' && echo 0 || echo 1)"
check "a bad retention setting dumps nothing" "docker must not run" "$([[ "$CALLS" != *"pg_dump "* ]] && echo 0 || echo 1)"

# 6f. Attempts are ordered by a number, not a time: whole seconds can tie (review 2026-10-21).
prepare_case
run_case "drive:lesson3-backups"
run_case "drive:lesson3-backups" 1
check "a success carries its attempt number" "seq 1 on the first success" \
  "$(group lastSuccess | grep -Fq '"seq": 1,' && echo 0 || echo 1)"
check "the next attempt's number is higher" "seq 2 on the failure that followed" \
  "$(group lastAttempt | grep -Fq '"seq": 2,' && echo 0 || echo 1)"
run_case "drive:lesson3-backups" 0 "" "weekly"
check "one counter serves every stream" "the weekly success is attempt 3" \
  "$(grep -Fq '"seq": 3,' "$SANDBOX/repo/out/ops/backup/remote/weekly.json" && echo 0 || echo 1)"

# ── Two recipients (SPEC §11: an offline school must be able to recover without ARES) ──────────────
#
# ⚑ THE POINT IS WHAT REACHES `age`. The stub logs its argv, so these assert the actual recipient flags
# rather than that the script merely exited 0 — a second recipient silently dropped would leave every
# backup unrecoverable by the school while looking perfectly healthy, which is exactly the class of
# failure that only shows up during a recovery.
prepare_case
with_one_file
USB="$SANDBOX/usb"; mkdir -p "$USB"; : >"$USB/.lesson3-backup-volume"
run_case_with_school "$USB" "age1schoolkey"
check "two recipients: succeeds" "expected exit 0" "$([[ $EXIT -eq 0 ]] && echo 0 || echo 1)"
check "two recipients: ARES key passed to age" "-r age1testrecipient must appear" \
  "$(grep -q -- "-r age1testrecipient" <<<"$CALLS" && echo 0 || echo 1)"
check "two recipients: school key passed to age" "-r age1schoolkey must appear" \
  "$(grep -q -- "-r age1schoolkey" <<<"$CALLS" && echo 0 || echo 1)"
check "two recipients: the individual file is encrypted to both keys too" "expected both keys on the pool encryption" \
  "$(ok grep -qE '^age -r age1testrecipient -r age1schoolkey -o .*/files/[0-9a-f]{64}\.age$' "$SANDBOX/calls")"

prepare_case
USB="$SANDBOX/usb"; mkdir -p "$USB"; : >"$USB/.lesson3-backup-volume"
run_case_with_school "$USB" "age1testrecipient"
check "duplicate recipient refused" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "duplicate recipient uploads nothing" "rclone must not run" \
  "$(grep -q "^rclone copyto" <<<"$CALLS" && echo 1 || echo 0)"

prepare_case
USB="$SANDBOX/usb"; mkdir -p "$USB"; : >"$USB/.lesson3-backup-volume"
run_case_with_school "$USB" ""
check "one recipient still works" "expected exit 0" "$([[ $EXIT -eq 0 ]] && echo 0 || echo 1)"
check "one recipient passes exactly one -r" "only the ARES key" \
  "$([[ "$(grep -o -- "-r " <<<"$(grep '^age -r age1testrecipient' <<<"$CALLS")" | wc -l | tr -d ' ')" == "1" ]] && echo 0 || echo 1)"

# ── The --label error message (it cost the operator a run on 2026-08-22) ──────────────────────────
#
# ⚑ ASSERTING THE MESSAGE'S CONTENT, not just the refusal. The old text said
# "(use weekly | monthly | premigrate)" and omitted both that NO label means daily and that premigrate
# takes a suffix — so it named the valid inputs incorrectly, which is worse than naming none. These
# cases pin each of the four forms it now advertises, and the last one proves the suffix form the
# message promises is genuinely accepted rather than just documented.
prepare_case
USB="$SANDBOX/usb"; mkdir -p "$USB"; : >"$USB/.lesson3-backup-volume"
run_case "$USB" 0 "" "manual-bad"
check "bad label refused" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
for form in daily weekly monthly premigrate; do
  check "bad-label message names '$form'" "message must list every valid form" \
    "$(grep -qi "$form" <<<"$OUTPUT" && echo 0 || echo 1)"
done
check "bad label uploads nothing" "rclone must not run" \
  "$(grep -q "^rclone copyto" <<<"$CALLS" && echo 1 || echo 0)"

prepare_case
USB="$SANDBOX/usb"; mkdir -p "$USB"; : >"$USB/.lesson3-backup-volume"
run_case "$USB" 0 "" "premigrate-two-recipient-check"
check "premigrate accepts a suffix" "expected exit 0" "$([[ $EXIT -eq 0 ]] && echo 0 || echo 1)"
check "suffixed premigrate records the premigrate stream" "stream must be premigrate" \
  "$(grep -q '"stream": "premigrate"' "$STATUS" && echo 0 || echo 1)"

# A bad label is not a stream, so it writes no record at all.
prepare_case
run_case "drive:lesson3-backups" 0 "" "manual-bad"
check "an unknown label writes no record" "no file under out/ops/backup" \
  "$([[ -z "$(ls "$SANDBOX/repo/out/ops/backup" 2>/dev/null)" ]] && echo 0 || echo 1)"

# ── Two runs at once, with the REAL lock ───────────────────────────────────────────────────────────
#
# ⚑ THE STUBBED flock ABOVE PROVES THE SCRIPT ASKS FOR THE LOCK; ONLY THE REAL ONE PROVES IT HOLDS. Two
# runs start together while the first is still dumping: the second must wait, both must succeed, and
# both must survive in the records — same stream (no lost update to its history) and different streams.
# macOS has no `flock`; CI's Ubuntu runner does, and on a Mac this file runs in the probe tools image
# (`scripts/lib/restore-probe-tools.Dockerfile`), which has it.
REAL_FLOCK="$(PATH=/usr/bin:/bin:/usr/sbin:/sbin command -v flock || true)"
if [[ -z "$REAL_FLOCK" ]]; then
  echo "  SKIP two runs at once — this host has no flock (CI runs it; on a Mac run this in the probe tools image)"
else
  prepare_case
  rm -f "$SANDBOX/home/bin/flock"
  ln -s "$REAL_FLOCK" "$SANDBOX/home/bin/flock"
  # The first run holds the lock while its dump takes two seconds.
  cat >"$SANDBOX/home/bin/docker" <<EOF
#!/usr/bin/env bash
echo "docker \$*" >>"$SANDBOX/calls"
if [[ " \$* " == *" psql "* ]]; then printf '11111111-1111-1111-1111-111111111111\n'; exit 0; fi
if [[ " \$* " == *" pg_restore "* ]]; then cat >/dev/null; exit 0; fi
if [[ "\$1 \$2" == "compose exec" ]]; then
  [[ -e "$SANDBOX/dumping" ]] && echo "OVERLAP" >>"$SANDBOX/calls"
  : >"$SANDBOX/dumping"; sleep 2; rm -f "$SANDBOX/dumping"
  printf 'postgres custom-format bytes'
fi
EOF
  chmod +x "$SANDBOX/home/bin/docker"
  concurrent() { # label output-file
    env -i TMPDIR="$SANDBOX/tmp" BACKUP_DISK_DIR="" HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" BACKUP_AGE_RECIPIENT="age1testrecipient" \
      BACKUP_RCLONE_REMOTE="drive:lesson3-backups" PATH="$SANDBOX/home/bin:/usr/bin:/bin" \
      bash "$BACKUP" --label "$1" >"$2" 2>&1
  }
  concurrent premigrate-first "$SANDBOX/out1" & P1=$!
  sleep 0.5
  concurrent premigrate-second "$SANDBOX/out2" & P2=$!
  concurrent weekly "$SANDBOX/out3" & P3=$!
  wait "$P1"; E1=$?; wait "$P2"; E2=$?; wait "$P3"; E3=$?
  OUTPUT="$(cat "$SANDBOX/out1" "$SANDBOX/out2" "$SANDBOX/out3")"; CALLS="$(cat "$SANDBOX/calls")"; EXIT="$E1/$E2/$E3"
  STATUS="$SANDBOX/repo/out/ops/backup/remote/premigrate.json"
  check "two at once: every run succeeds" "expected all exits 0" "$([[ "$EXIT" == 0/0/0 ]] && echo 0 || echo 1)"
  check "two at once: a later run waited for the lock" "expected the waiting message" \
    "$(grep -q "another backup is running; waiting" "$SANDBOX/out2" "$SANDBOX/out3" && echo 0 || echo 1)"
  check "two at once: the same stream kept both" "premigrate history must hold two entries" \
    "$([[ "$(group history | grep -oE "$ISO" | wc -l | tr -d ' ')" == 2 ]] && echo 0 || echo 1)"
  check "two at once: the other stream's record survives" "weekly.json must have a success" \
    "$(grep -q '"lastSuccess": {' "$SANDBOX/repo/out/ops/backup/remote/weekly.json" && echo 0 || echo 1)"
  check "two at once: all three dumps ran" "three pg_dump calls expected" \
    "$([[ "$(grep -c '^docker compose exec.*pg_dump' <<<"$CALLS")" == 3 ]] && echo 0 || echo 1)"
  check "two at once: the dumps never overlapped" "no dump may start while another runs" \
    "$([[ "$CALLS" != *OVERLAP* ]] && echo 0 || echo 1)"

  # A run that FAILS while another is succeeding must not undo that success (review 2026-10-21: an
  # early validation failure wrote its record before taking the lock, and a history of two became one).
  prepare_case
  rm -f "$SANDBOX/home/bin/flock"; ln -s "$REAL_FLOCK" "$SANDBOX/home/bin/flock"
  cat >"$SANDBOX/home/bin/docker" <<EOF
#!/usr/bin/env bash
echo "docker \$*" >>"$SANDBOX/calls"
if [[ " \$* " == *" psql "* ]]; then printf '11111111-1111-1111-1111-111111111111\n'; exit 0; fi
if [[ " \$* " == *" pg_restore "* ]]; then cat >/dev/null; exit 0; fi
if [[ "\$1 \$2" == "compose exec" ]]; then sleep 2; printf 'PGDMP custom-format bytes'; fi
EOF
  chmod +x "$SANDBOX/home/bin/docker"
  mkdir -p "$SANDBOX/repo/out/ops/backup"
  printf '{\n  "version": 2,\n  "stream": "premigrate",\n  "recordingSince": "2026-10-01T02:00:00Z",\n  "lastSuccess": null,\n  "lastFailure": null,\n  "history": ["2026-10-20T02:00:00Z"]\n}\n' \
    >"$SANDBOX/repo/out/ops/backup/premigrate.json"
  concurrent premigrate-succeeds "$SANDBOX/out1" & P1=$!
  sleep 0.5
  env -i TMPDIR="$SANDBOX/tmp" BACKUP_DISK_DIR="" HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" BACKUP_AGE_RECIPIENT="" \
    BACKUP_RCLONE_REMOTE="drive:lesson3-backups" PATH="$SANDBOX/home/bin:/usr/bin:/bin" \
    bash "$BACKUP" --label premigrate-fails >"$SANDBOX/out2" 2>&1; E2=$?
  wait "$P1"; E1=$?
  OUTPUT="$(cat "$SANDBOX/out1" "$SANDBOX/out2")"; CALLS="$(cat "$SANDBOX/calls")"; EXIT="$E1/$E2"
  STATUS="$SANDBOX/repo/out/ops/backup/remote/premigrate.json"
  check "fail during success: the success succeeds and the failure fails" "expected 0/1" \
    "$([[ "$EXIT" == 0/1 ]] && echo 0 || echo 1)"
  check "fail during success: the history keeps both entries" "two entries expected" \
    "$([[ "$(group history | grep -oE "$ISO" | wc -l | tr -d ' ')" == 2 ]] && echo 0 || echo 1)"
  check "fail during success: the success is kept" "lastSuccess must be set" \
    "$(group lastSuccess | grep -q '"seq": 1,' && echo 0 || echo 1)"
  check "fail during success: the failure is recorded after it" "the failure must be attempt 2" \
    "$(group lastAttempt | grep -q '"seq": 2,' && echo 0 || echo 1)"
fi

# Part 3a: destinations are independent, while dump and encryption happen once.
run_dual() {
  local stream="${TEST_LABEL:-daily}"
  env -i TMPDIR="$SANDBOX/tmp" HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" \
    BACKUP_DISK_DIR="${TEST_DISK_DIR:-$SANDBOX/disk}" BACKUP_RCLONE_REMOTE="$1" \
    BACKUP_AGE_RECIPIENT=age1testrecipient PATH="$SANDBOX/home/bin:/usr/bin:/bin" \
    BACKUP_DISK_MIN_FREE_BYTES="${TEST_MARGIN:-}" FAIL_COPY="${TEST_COPY_FAILURE:-0}" \
    TEST_INSTALLATION_ID="${TEST_ID-11111111-1111-1111-1111-111111111111}" \
    bash "$BACKUP" ${TEST_LABEL:+--label "$TEST_LABEL"} >"$SANDBOX/output" 2>&1
  EXIT=$?; CALLS="$(cat "$SANDBOX/calls")"; OUTPUT="$(cat "$SANDBOX/output")"
  STATUS="$SANDBOX/repo/out/ops/backup/disk/${stream%%-*}.json"
}
prepare_case
run_dual 'drive:backups'
check 'disk and cloud both succeed' 'expected zero exit' "$([[ $EXIT -eq 0 ]] && echo 0 || echo 1)"
check 'two destinations use one pg_dump' 'expected one dump' "$([[ $(grep -c 'docker .*pg_dump' "$SANDBOX/calls") == 1 ]] && echo 0 || echo 1)"
check 'two destinations use one encryption' 'expected one age call' "$([[ $(grep -c '^age -r age1testrecipient' "$SANDBOX/calls") == 1 ]] && echo 0 || echo 1)"
check 'two destinations receive the same encrypted source' 'expected one source and two copies' \
  "$(awk '/^rclone copyto / && /[.]dump[.]age --no-traverse/{sources[$3]=1; n++} END{exit !(length(sources)==1 && n==2)}' "$SANDBOX/calls" && echo 0 || echo 1)"
check 'disk has its own success record' 'expected daily disk evidence' "$(group lastSuccess | grep -q '"seq":' && echo 0 || echo 1)"
check 'cloud has its own success record' 'expected daily cloud evidence' "$(grep -q '"lastSuccess": {"seq":' "$SANDBOX/repo/out/ops/backup/remote/daily.json" && echo 0 || echo 1)"
check 'disk marker contains the database identity' 'expected UUID' "$([[ $(cat "$SANDBOX/disk/.lesson3-installation") == 11111111-1111-1111-1111-111111111111 ]] && echo 0 || echo 1)"
check 'disk copied through its held directory' 'expected an actual encrypted file' "$(compgen -G "$SANDBOX/disk/daily/*.dump.age" >/dev/null && echo 0 || echo 1)"

prepare_case
run_dual "$SANDBOX/absent-usb"
check 'unplugged USB does not fail disk backup' 'expected zero exit' "$([[ $EXIT -eq 0 ]] && echo 0 || echo 1)"
check 'disk succeeds with unplugged USB' 'expected disk success' "$(group lastSuccess | grep -q '"seq":' && echo 0 || echo 1)"
check 'unplugged USB has a neutral record' 'expected notConnected and no failure' \
  "$(grep -q '"outcome": "notConnected"' "$SANDBOX/repo/out/ops/backup/usb/daily.json" && echo 0 || echo 1)"
check 'unplugged USB folder is not created' 'expected no directory on root filesystem' "$([[ ! -e "$SANDBOX/absent-usb" ]] && echo 0 || echo 1)"

prepare_case
mkdir -p "$SANDBOX/disk/daily" "$SANDBOX/disk/files/.lesson3-incoming"
printf '22222222-2222-2222-2222-222222222222\n' >"$SANDBOX/disk/.lesson3-installation"
printf 'old backup' >"$SANDBOX/disk/daily/lesson3-20200101T000000Z.dump.age"
printf 'foreign data' >"$SANDBOX/disk/files/$ORPHAN.age"
printf 'foreign temporary copy' >"$SANDBOX/disk/files/.lesson3-incoming/$ORPHAN.age"
run_dual 'drive:backups'
check 'foreign disk marker fails the run' 'expected nonzero after trying cloud' "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check 'foreign disk marker is not overwritten' 'expected foreign identity' "$([[ $(cat "$SANDBOX/disk/.lesson3-installation") == 22222222-2222-2222-2222-222222222222 ]] && echo 0 || echo 1)"
check 'foreign disk backups are untouched' 'expected only the original file' "$([[ $(ls "$SANDBOX/disk/daily" | wc -l) == 1 ]] && echo 0 || echo 1)"
check 'foreign disk does not prevent cloud backup' 'expected cloud success' "$(grep -q '"lastSuccess": {"seq":' "$SANDBOX/repo/out/ops/backup/remote/daily.json" && echo 0 || echo 1)"
check 'foreign disk is never pruned' 'expected no delete calls' "$([[ "$CALLS" != *'rclone delete'* ]] && echo 0 || echo 1)"
check 'foreign installation pool is untouched' 'expected its own file bytes' \
  "$(ok test "$(cat "$SANDBOX/disk/files/$ORPHAN.age")" = 'foreign data')"
check 'retry cleanup cannot remove a foreign installation’s temporary copy' 'expected its temporary file' \
  "$(ok test -f "$SANDBOX/disk/files/.lesson3-incoming/$ORPHAN.age")"

prepare_case
mkdir -p "$SANDBOX/cloud/backups"
printf '22222222-2222-2222-2222-222222222222\n' >"$SANDBOX/cloud/backups/.lesson3-installation"
run_dual 'drive:backups'
check 'foreign cloud fails after disk succeeds' 'expected nonzero and disk success' "$([[ $EXIT -ne 0 ]] && group lastSuccess | grep -q '"seq":' && echo 0 || echo 1)"
check 'foreign cloud is never written or pruned' 'expected only disk copy' "$([[ $(archive_uploads) == 1 && "$CALLS" != *'rclone delete'* ]] && echo 0 || echo 1)"

# ── The installation-marker refusal names the folder and the setting to change ────────────────────
#
# The refusal is unchanged (nonzero exit, no write, no prune). What changed is its text, which is also the
# Manage status record's reason. These cases pin the whole text, so a shortened or truncated message fails.
prepare_case
mkdir -p "$SANDBOX/cloud/backups"
printf '%s\n' "$FOREIGN_ID" >"$SANDBOX/cloud/backups/.lesson3-installation"
run_case 'drive:backups'
check 'foreign remote folder: refused with nonzero exit' 'expected nonzero exit' "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check 'foreign remote folder: the message names the remote and BACKUP_RCLONE_REMOTE' \
  'expected the full message in the status record' \
  "$(grep -qF "\"reason\": \"Backup folder drive:backups belongs to another installation (its ID $FOREIGN_ID, this site's $THIS_ID). Use a new folder (change BACKUP_RCLONE_REMOTE in .env), or move the old backups and the .lesson3-installation file out of the folder. Then run again.\"" "$STATUS" && echo 0 || echo 1)"
check 'foreign remote folder: marker is not overwritten' 'expected the foreign identity' \
  "$(ok test "$(cat "$SANDBOX/cloud/backups/.lesson3-installation")" = "$FOREIGN_ID")"
check 'foreign remote folder: no archive is written or pruned' 'expected no archive upload and no delete' \
  "$([[ $(archive_uploads) == 0 && "$CALLS" != *'rclone delete'* ]] && echo 0 || echo 1)"

prepare_case
mkdir -p "$SANDBOX/disk/daily"
printf '%s\n' "$FOREIGN_ID" >"$SANDBOX/disk/.lesson3-installation"
printf 'old backup' >"$SANDBOX/disk/daily/lesson3-20200101T000000Z.dump.age"
run_dual ''
check 'foreign disk folder: refused with nonzero exit' 'expected nonzero exit' "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check 'foreign disk folder: the message names the folder and BACKUP_DISK_DIR' \
  'expected the full message in the status record' \
  "$(grep -qF "\"reason\": \"Backup folder $SANDBOX/disk belongs to another installation (its ID $FOREIGN_ID, this site's $THIS_ID). Use a new folder (change BACKUP_DISK_DIR in .env), or move the old backups and the .lesson3-installation file out of the folder. Then run again.\"" "$STATUS" && echo 0 || echo 1)"
check 'foreign disk folder: marker is not overwritten' 'expected the foreign identity' \
  "$(ok test "$(cat "$SANDBOX/disk/.lesson3-installation")" = "$FOREIGN_ID")"
check 'foreign disk folder: no archive is written or pruned' 'expected only the original backup' \
  "$(ok test "$(ls "$SANDBOX/disk/daily" | wc -l)" = 1)"

prepare_case
mkdir -p "$SANDBOX/disk"
printf 'not an installation ID\n' >"$SANDBOX/disk/.lesson3-installation"
run_dual ''
check 'unreadable disk marker: refused with nonzero exit' 'expected nonzero exit' "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check 'unreadable disk marker: the message says the marker is unreadable and names the setting' \
  'expected the unreadable-marker message in the status record' \
  "$(grep -qF "\"reason\": \"Backup folder $SANDBOX/disk belongs to another installation (its marker is unreadable, this site's ID is $THIS_ID). Use a new folder (change BACKUP_DISK_DIR in .env), or move the old backups and the .lesson3-installation file out of the folder. Then run again.\"" "$STATUS" && echo 0 || echo 1)"

prepare_case
mkdir -p "$SANDBOX/disk/daily"
printf 'old backup' >"$SANDBOX/disk/daily/lesson3-20200101T000000Z.dump.age"
printf 'BACKUP_DISK_DAILY_KEEP=7\n' >"$SANDBOX/repo/.env"
run_dual ''
check 'unmarked old disk is adopted' 'expected success and installation marker' "$([[ $EXIT -eq 0 && -f "$SANDBOX/disk/.lesson3-installation" ]] && echo 0 || echo 1)"
check 'adoption preserves existing backups within retention' 'expected original backup' "$([[ -f "$SANDBOX/disk/daily/lesson3-20200101T000000Z.dump.age" ]] && echo 0 || echo 1)"

# A long folder or remote is shortened in the middle (over 160 characters), so the setting and the fix at the
# end still fit in the status record's reason. The shortened name is what the message shows.
prepare_case
LONG_DISK="$SANDBOX/$(printf 'a%.0s' $(seq 1 200))/disk"
mkdir -p "$LONG_DISK"
printf '%s\n' "$FOREIGN_ID" >"$LONG_DISK/.lesson3-installation"
TEST_DISK_DIR="$LONG_DISK" run_dual ''
SHORT_DISK="${LONG_DISK:0:100}...${LONG_DISK: -50}"
check 'long disk folder: refused with nonzero exit' 'expected nonzero exit' "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check 'long disk folder: the record shows the shortened folder and the whole fix' 'expected the shortened folder with the setting and the fix' \
  "$(grep -qF "\"reason\": \"Backup folder $SHORT_DISK belongs to another installation (its ID $FOREIGN_ID, this site's $THIS_ID). Use a new folder (change BACKUP_DISK_DIR in .env), or move the old backups and the .lesson3-installation file out of the folder. Then run again.\"" "$STATUS" && echo 0 || echo 1)"
check 'long disk folder: the marker is not overwritten' 'expected the foreign identity' \
  "$(ok test "$(cat "$LONG_DISK/.lesson3-installation")" = "$FOREIGN_ID")"

prepare_case
LONG_REMOTE_NAME="$(printf 'b%.0s' $(seq 1 200))"
mkdir -p "$SANDBOX/cloud/$LONG_REMOTE_NAME"
printf '%s\n' "$FOREIGN_ID" >"$SANDBOX/cloud/$LONG_REMOTE_NAME/.lesson3-installation"
LONG_REMOTE="drive:$LONG_REMOTE_NAME"
run_dual "$LONG_REMOTE"
STATUS="$SANDBOX/repo/out/ops/backup/remote/daily.json"
SHORT_REMOTE="${LONG_REMOTE:0:100}...${LONG_REMOTE: -50}"
check 'long remote folder: refused with nonzero exit' 'expected nonzero exit' "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check 'long remote folder: the record shows the shortened remote and the whole fix' 'expected the shortened remote with the setting and the fix' \
  "$(grep -qF "\"reason\": \"Backup folder $SHORT_REMOTE belongs to another installation (its ID $FOREIGN_ID, this site's $THIS_ID). Use a new folder (change BACKUP_RCLONE_REMOTE in .env), or move the old backups and the .lesson3-installation file out of the folder. Then run again.\"" "$STATUS" && echo 0 || echo 1)"

# The fix in the message works: with the old backups and the marker moved out, the next run claims the folder.
prepare_case
mkdir -p "$SANDBOX/disk/daily"
printf '%s\n' "$FOREIGN_ID" >"$SANDBOX/disk/.lesson3-installation"
printf 'old backup' >"$SANDBOX/disk/daily/lesson3-20200101T000000Z.dump.age"
run_dual ''
check 'before the fix: the foreign folder is refused' 'expected nonzero exit' "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
mkdir "$SANDBOX/old-backups"
mv "$SANDBOX/disk/daily" "$SANDBOX/disk/.lesson3-installation" "$SANDBOX/old-backups/"
run_dual ''
check 'after moving the old backups and the marker out, the next run succeeds' 'expected success and this site’s marker' \
  "$([[ $EXIT -eq 0 && "$(cat "$SANDBOX/disk/.lesson3-installation")" == "$THIS_ID" ]] && echo 0 || echo 1)"

prepare_case
TEST_MARGIN=999999999999999 run_dual 'drive:backups'
check 'insufficient disk space is a real error' 'expected nonzero' "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check 'insufficient disk space is recorded' 'expected space failure' "$(ok failed_at space)"
check 'insufficient disk space does not stop cloud' 'expected cloud success' "$(grep -q '"lastSuccess": {"seq":' "$SANDBOX/repo/out/ops/backup/remote/daily.json" && echo 0 || echo 1)"

prepare_case
TEST_ID='' run_dual 'drive:backups'
check 'missing database identity refuses all writes' 'expected nonzero and no rclone call or disk' "$([[ $EXIT -ne 0 && "$CALLS" != *rclone* && ! -e "$SANDBOX/disk" ]] && echo 0 || echo 1)"

prepare_case
mkdir "$SANDBOX/disk"
printf '11111111-1111-1111-1111-111111111111\n' >"$SANDBOX/elsewhere"
ln -s "$SANDBOX/elsewhere" "$SANDBOX/disk/.lesson3-installation"
run_dual ''
check 'symlink installation marker is refused' 'expected nonzero without a dump' "$([[ $EXIT -ne 0 && "$CALLS" != *pg_dump* ]] && echo 0 || echo 1)"

prepare_case
TEST_COPY_FAILURE=disk run_dual 'drive:backups'
check 'disk copy failure does not stop the later cloud copy' 'expected nonzero and cloud success' \
  "$([[ $EXIT -ne 0 ]] && grep -q '"lastSuccess": {"seq":' "$SANDBOX/repo/out/ops/backup/remote/daily.json" && echo 0 || echo 1)"
check 'disk copy failure records the upload stage' 'expected disk upload failure' "$(ok failed_at upload)"

prepare_case
USB="$SANDBOX/usb/backups"
mkdir -p "$USB"; touch "$USB/.lesson3-backup-volume"
run_dual "$USB"
check 'disk and connected USB both succeed' 'expected zero and two actual archive copies' \
  "$([[ $EXIT -eq 0 && $(archive_uploads) == 2 ]] && compgen -G "$USB/daily/*.dump.age" >/dev/null && echo 0 || echo 1)"

prepare_case
cat >"$SANDBOX/home/bin/df" <<'EOF'
#!/usr/bin/env bash
if [[ "$*" == *'/proc/self/fd/'* ]]; then
  printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/test 100 99 1 99%% /\n'
else exec /usr/bin/df "$@"; fi
EOF
chmod +x "$SANDBOX/home/bin/df"
TEST_MARGIN=1000 run_dual 'drive:backups'
check 'space check includes encrypted size after preflight passes' 'expected disk space failure and only cloud copied' \
  "$([[ $EXIT -ne 0 && $(archive_uploads) == 1 ]] && failed_at space && echo 0 || echo 1)"

prepare_case; with_one_file
head -c 1048576 /dev/zero >"$KEY_FILES/worksheet.pdf"
run_dual ''
cat >"$SANDBOX/home/bin/df" <<'EOF'
#!/usr/bin/env bash
if [[ "$*" == *'/proc/self/fd/'* ]]; then
  printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/test 2 1 128 99%% /\n'
else exec /usr/bin/df "$@"; fi
EOF
chmod +x "$SANDBOX/home/bin/df"
TEST_MARGIN=1 run_dual ''
check 'space check excludes the pool objects already on disk' 'expected the archive to fit' "$(ok test "$EXIT" -eq 0)"
printf 'changed bytes' >>"$KEY_FILES/worksheet.pdf"
TEST_MARGIN=1 run_dual ''
check 'space check includes a missing pool object' 'expected disk space failure without another pool upload' \
  "$([[ $EXIT -ne 0 && $(wc -l <"$SANDBOX/pool-uploads") == 1 ]] && failed_at space && echo 0 || echo 1)"

prepare_case
mkdir -p "$SANDBOX/disk/monthly"
for month in 01 02 03 04; do
  printf old >"$SANDBOX/disk/monthly/lesson3-2020${month}01T000000Z-monthly.dump.age"
done
TEST_LABEL=monthly run_dual ''
check 'disk monthly retention keeps only the newest when all other copies are too old' 'expected just this backup' \
  "$([[ $EXIT -eq 0 && $(archive_names "$SANDBOX/disk/monthly" | wc -l) == 1 && ! -e "$SANDBOX/disk/monthly/lesson3-20200401T000000Z-monthly.dump.age" ]] && echo 0 || echo 1)"

# The same files survive from run to run. Their real mtimes are all recent, so using
# those instead of the filename dates gives the wrong answer at the cutoff.
monthly_set() {
  local file
  for file in "$1"/lesson3-*.dump.age; do
    [[ -f "$file" ]] || continue
    file="${file##*/}"
    printf '%s\n' "${file:12:2}"
  done | sort | paste -sd' ' -
}
prepare_case
disk_months=('01' '01 02' '01 03' '01 04' '01 05' '01 06' '01 07' '07 08' '07 09' '07 10')
cloud_months=('01' '01 02' '01 02 03' '01 02 03 04' '01 03 04 05' '01 04 05 06' '01 05 06 07' '05 06 07 08' '05 07 08 09' '05 08 09 10')
for i in "${!disk_months[@]}"; do
  printf -v month '%02d' "$((i + 1))"
  printf '2025-%s-01T02:20:00Z\n' "$month" >"$SANDBOX/clock"
  TEST_LABEL=monthly run_dual 'drive:backups'
  for kind in disk cloud; do
    if [[ "$kind" == disk ]]; then dir="$SANDBOX/disk"; expected="${disk_months[i]}"
    else dir="$SANDBOX/cloud/backups"; expected="${cloud_months[i]}"; fi
    actual="$(monthly_set "$dir/monthly")"
    check "monthly run $month on $kind keeps $expected" "found '$actual'" \
      "$(ok test "$EXIT/$actual" = "0/$expected")"
  done
done
printf 'BACKUP_DISK_LONG_KEEP_DAYS=0\nBACKUP_LONG_KEEP_DAYS=0\n' >"$SANDBOX/repo/.env"
printf '2025-11-01T02:20:00Z\n' >"$SANDBOX/clock"
TEST_LABEL=monthly run_dual 'drive:backups'
check 'zero disables the extra monthly copy on disk and online' 'expected disk 11 and cloud 09 10 11' \
  "$(ok test "$EXIT/$(monthly_set "$SANDBOX/disk/monthly")/$(monthly_set "$SANDBOX/cloud/backups/monthly")" = '0/11/09 10 11')"

prepare_case
mkdir -p "$SANDBOX/disk/monthly"
printf '2025-07-03T02:20:00Z\n' >"$SANDBOX/clock"
for ts in 20250101T021959Z 20250101T022000Z 20250201T022000Z; do
  touch "$SANDBOX/disk/monthly/lesson3-$ts.dump.age"
done
touch "$SANDBOX/disk/monthly/lesson3-school-20250101T021959Z.dump.age"
TEST_LABEL=monthly run_dual ''
check '183 days is inclusive down to the second, and unlabelled names work' 'expected only the cutoff and the new copy' \
  "$(ok test "$EXIT/$(archive_names "$SANDBOX/disk/monthly" | paste -sd' ' -)" = '0/lesson3-20250101T022000Z.dump.age lesson3-20250703T022000Z-monthly.dump.age lesson3-school-20250101T021959Z.dump.age')"

prepare_case; with_one_file
declare -A monthly_hashes=()
for month in 01 02 03 08; do
  printf '2025-%s-01T02:20:00Z\n' "$month" >"$SANDBOX/clock"
  printf 'worksheet from month %s' "$month" >"$KEY_FILES/worksheet.pdf"
  monthly_hashes[$month]="$(sha256sum <"$KEY_FILES/worksheet.pdf" | cut -d' ' -f1)"
  TEST_LABEL=monthly run_dual ''
  check "monthly backup with supporting files succeeds in month $month" 'expected a successful backup' "$(ok test "$EXIT" -eq 0)"
  pool="$SANDBOX/disk/files"
  case "$month" in
    03)
      check 'the extra monthly copy keeps its file while an expired backup releases its file' 'expected January and March files only' \
        "$([[ -f "$pool/${monthly_hashes[01]}.age" && ! -e "$pool/${monthly_hashes[02]}.age" \
          && -f "$pool/${monthly_hashes[03]}.age" ]] && echo 0 || echo 1)" ;;
    08)
      check 'the pool follows the extra monthly copy when the cutoff advances' 'expected March and August files only' \
        "$([[ ! -e "$pool/${monthly_hashes[01]}.age" && -f "$pool/${monthly_hashes[03]}.age" \
          && -f "$pool/${monthly_hashes[08]}.age" ]] && echo 0 || echo 1)" ;;
  esac
done

for stream in daily weekly; do
  prepare_case
  USB="$SANDBOX/usb"
  mkdir -p "$USB/$stream" "$SANDBOX/disk/$stream"
  touch "$USB/.lesson3-backup-volume"
  label=''; count=7; first=04
  [[ "$stream" == daily ]] || { label=weekly; count=3; first=08; }
  for day in 01 02 03 04 05 06 07 08 09; do
    name="lesson3-202512${day}T000000Z${label:+-$label}.dump.age"
    touch "$USB/$stream/$name" "$SANDBOX/disk/$stream/$name"
  done
  printf '2025-12-10T00:00:00Z\n' >"$SANDBOX/clock"
  TEST_LABEL="$label" run_dual "$USB"
  check "$stream defaults keep one disk copy and $count USB copies" 'expected newest copies at both destinations' \
    "$([[ $EXIT -eq 0 && $(archive_names "$SANDBOX/disk/$stream") == "lesson3-20251210T000000Z${label:+-$label}.dump.age" &&
      $(archive_names "$USB/$stream" | wc -l) -eq $count && $(archive_names "$USB/$stream" | head -n1) == "lesson3-202512${first}T000000Z${label:+-$label}.dump.age" ]] && echo 0 || echo 1)"
done

prepare_case
USB="$SANDBOX/usb"
mkdir -p "$USB/premigrate" "$SANDBOX/disk/premigrate"
touch "$USB/.lesson3-backup-volume"
printf '2025-10-01T02:20:00Z\n' >"$SANDBOX/clock"
old=lesson3-20250101T022000Z-premigrate-prev.dump.age
recent=lesson3-20250901T022000Z-premigrate-prev.dump.age
current=lesson3-20251001T022000Z-premigrate-test.dump.age
# Reverse the filename and file-time ordering to distinguish the two rules.
for dir in "$USB" "$SANDBOX/disk"; do
  touch -d '2025-09-01T02:20:00Z' "$dir/premigrate/$old"
  touch -d '2025-01-01T02:20:00Z' "$dir/premigrate/$recent"
done
touch -d '2025-01-01T02:20:00Z' "$SANDBOX/copy-mtime"
TEST_LABEL=premigrate-test run_dual "$USB"
check 'disk keeps only the newest pre-update copy' 'expected just this backup' \
  "$(ok test "$EXIT/$(archive_names "$SANDBOX/disk/premigrate")" = "0/$current")"
check 'USB pre-update pruning uses 90-day file age and protects this copy' 'expected the recent file time and this backup' \
  "$(ok test "$(archive_names "$USB/premigrate" | paste -sd' ' -)" = "$old $current")"

prepare_case
mkdir -p "$SANDBOX/disk/daily"
printf '2025-01-01T00:00:00Z\n' >"$SANDBOX/clock"
touch "$SANDBOX/disk/daily/lesson3-20250201T000000Z.dump.age"
run_dual ''
check 'count pruning protects the copy just written after a clock rollback' 'expected the new copy to survive' \
  "$([[ $EXIT -eq 0 && -f "$SANDBOX/disk/daily/lesson3-20250101T000000Z.dump.age" ]] && echo 0 || echo 1)"

prepare_case
printf 'BACKUP_DISK_LONG_KEEP_DAYS=-1\n' >"$SANDBOX/repo/.env"
TEST_LABEL=monthly run_dual 'drive:backups'
check 'an invalid extra monthly limit fails only the affected destination' 'expected disk setup failure and cloud success' \
  "$([[ $EXIT -ne 0 ]] && failed_at setup && group lastAttempt | grep -q 'BACKUP_DISK_LONG_KEEP_DAYS' &&
    grep -q '"outcome": "success"' "$SANDBOX/repo/out/ops/backup/remote/monthly.json" && echo 0 || echo 1)"

for fault in listing delete marker; do
  prepare_case
  mkdir -p "$SANDBOX/disk/daily"
  old="$SANDBOX/disk/daily/lesson3-20200101T000000Z.dump.age"
  touch "$old"
  printf '%s\n' "$fault" >"$SANDBOX/prune-fault"
  run_dual ''
  check "$fault failure while pruning keeps the successful backup and warns" 'expected success and the old copy intact' \
    "$([[ $EXIT -eq 0 && "$OUTPUT" == *'WARN prune step failed'* && "$OUTPUT" != *'backup-db: ERROR'* && -f "$old" ]] &&
      group lastAttempt | grep -q '"outcome": "success"' && echo 0 || echo 1)"
done

prepare_case
mkdir -p "$SANDBOX/disk/daily" "$SANDBOX/other/daily"
other="$SANDBOX/other/daily/lesson3-20200101T000000Z.dump.age"
touch "$other"
rmdir "$SANDBOX/disk/daily"
ln -s "$SANDBOX/other/daily" "$SANDBOX/disk/daily"
run_dual ''
check 'a linked stream folder is refused before copying or deleting' 'expected isolated failure and foreign copy intact' \
  "$([[ $EXIT -ne 0 && "$CALLS" != *'rclone copyto'* && "$CALLS" != *'rclone delete'* && -f "$other" ]] && echo 0 || echo 1)"

prepare_case
mkdir -p "$SANDBOX/disk/daily"
touch "$SANDBOX/disk/daily/lesson3-20200101T000000Z.dump.age" "$SANDBOX/fail-sync"
run_dual ''
check 'a local copy that fails to sync is never pruned' 'expected copy then sync failure, no deletion or success record' \
  "$([[ $EXIT -ne 0 && "$CALLS" == *'rclone copyto'*'sync -f'* && "$CALLS" != *'rclone delete'* ]] &&
    failed_at upload && no_success && echo 0 || echo 1)"

prepare_case
USB="$SANDBOX/usb"
mkdir -p "$USB"; touch "$USB/.lesson3-backup-volume"
cat >"$SANDBOX/home/bin/df" <<'EOF'
#!/usr/bin/env bash
available=6291456
if [[ "$2" == /proc/self/fd/* ]]; then
  # Exactly 5 GiB passes preflight on disk, but the encrypted bytes need room too.
  case "$(readlink "$2")" in */disk) available=5242880 ;; */usb) available=262200 ;; esac
fi
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/test 100 99 %s 99%% /\n' "$available"
EOF
chmod +x "$SANDBOX/home/bin/df"
run_dual "$USB"
check 'the 5 GiB default disk margin leaves USB free to copy at 256 MiB plus the file' 'expected disk space failure and USB success' \
  "$([[ $EXIT -ne 0 && "$OUTPUT" == *'disk nearly full'* && $(archive_uploads) == 1 ]] &&
    failed_at space && grep -q '"outcome": "success"' "$SANDBOX/repo/out/ops/backup/usb/daily.json" && echo 0 || echo 1)"

prepare_case
cat >"$SANDBOX/home/bin/df" <<'EOF'
#!/usr/bin/env bash
available=5242880
[[ "$2" != /proc/self/fd/* ]] || available=6291456
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/test 100 99 %s 99%% /\n' "$available"
EOF
chmod +x "$SANDBOX/home/bin/df"
run_dual ''
check 'the staging file also reserves 5 GiB' 'expected no dump or copy' \
  "$([[ $EXIT -ne 0 && "$OUTPUT" == *'disk nearly full — no room to stage the backup'* && "$CALLS" != *pg_dump* ]] &&
    failed_at encrypt && echo 0 || echo 1)"

prepare_case
USB="$SANDBOX/usb/backups"
mkdir -p "$USB"; touch "$USB/.lesson3-backup-volume"
cat >"$SANDBOX/home/bin/df" <<'EOF'
#!/usr/bin/env bash
if [[ "$*" == *'/proc/self/fd/'* ]]; then
  printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/test 100 99 0 99%% /\n'
else exec /usr/bin/df "$@"; fi
EOF
chmod +x "$SANDBOX/home/bin/df"
run_case "$USB"
check 'a full USB drive is refused before the copy' 'expected space error and no archive copy' \
  "$([[ $EXIT -ne 0 && "$OUTPUT" == *'backup drive nearly full'* && "$CALLS" != *'rclone copyto'* ]] && echo 0 || echo 1)"

# Part 3b: relocate old layouts once; never let an archived success replace newer failure.
prepare_case
mkdir -p "$SANDBOX/repo/out/ops/backup"
printf '{"version":1,"completedAt":"2026-10-01T00:00:00Z","stream":"daily","destination":"drive:backups","filename":"older.dump.age","encryptedBytes":1}\n' >"$SANDBOX/repo/out/ops/backup-status.json"
cp "$SANDBOX/repo/out/ops/backup-status.json" "$SANDBOX/older-status"
run_case 'drive:backups'
check 'version-1 evidence is moved to the external folder' 'expected byte-identical relocated evidence and no root file' \
  "$([[ $EXIT -eq 0 && ! -e "$SANDBOX/repo/out/ops/backup-status.json" ]] && cmp -s "$SANDBOX/older-status" "$SANDBOX/repo/out/ops/backup/remote/backup-status.json" && echo 0 || echo 1)"
run_case 'drive:backups'
check 'record relocation is safe on the next run' 'expected success and unchanged relocated version 1' \
  "$([[ $EXIT -eq 0 ]] && cmp -s "$SANDBOX/older-status" "$SANDBOX/repo/out/ops/backup/remote/backup-status.json" && echo 0 || echo 1)"

prepare_case
mkdir -p "$SANDBOX/repo/out/ops/backup/remote"
printf 'older successful record\n' >"$SANDBOX/repo/out/ops/backup/daily.json"
printf 'newer failed record\n' >"$SANDBOX/repo/out/ops/backup/remote/daily.json"
run_case 'drive:backups'
check 'a newer destination record survives relocation unchanged' 'expected newer record retained' \
  "$([[ $EXIT -eq 0 && $(cat "$SANDBOX/repo/out/ops/backup/remote/daily.json") == 'newer failed record' ]] && echo 0 || echo 1)"
check 'an older duplicate is archived instead of used as fallback' 'expected archive and no pre-3a stream file' \
  "$([[ ! -e "$SANDBOX/repo/out/ops/backup/daily.json" && $(cat "$SANDBOX/repo/out/ops/backup/remote/pre3a/daily.json") == 'older successful record' ]] && echo 0 || echo 1)"
check 'new records contain one attempt outcome and no retired fields' 'expected lastAttempt only' \
  "$(grep -q '"outcome": "success"' "$STATUS" && ! grep -Eq '"lastFailure"|"lastNotConnected"' "$STATUS" && echo 0 || echo 1)"

# Old per-destination records need conversion too, even when no root-layout files remain.
prepare_case
mkdir -p "$SANDBOX/repo/out/ops/backup/remote"
cat >"$SANDBOX/repo/out/ops/backup/remote/weekly.json" <<'JSON'
{
  "version": 2,
  "stream": "weekly",
  "recordingSince": "2026-10-01T02:00:00Z",
  "lastSuccess": {"seq": 4, "coversUntil": "2026-10-20T02:00:00Z", "completedAt": "2026-10-20T02:00:00Z", "filename": "old.dump.age", "encryptedBytes": 1, "destination": "drive:backups"},
  "lastFailure": {"seq": 5, "at": "2026-10-20T02:00:00Z", "stage": "upload", "reason": "quota"},
  "lastNotConnected": {"seq": 3, "at": "2026-10-21T02:00:00Z", "reason": "absent"},
  "history": ["2026-10-20T02:00:00Z"]
}
JSON
sed 's/"stream": "weekly"/"stream": "monthly"/' "$SANDBOX/repo/out/ops/backup/remote/weekly.json" >"$SANDBOX/repo/out/ops/backup/monthly.json"
run_case 'drive:backups'
for record_path in remote/weekly.json remote/monthly.json; do
  migrated="$SANDBOX/repo/out/ops/backup/$record_path"
  check "old attempt fields are converted in $record_path" 'expected latest sequence failure and no retired fields' \
    "$(grep -Eq '\"lastAttempt\": .*\"outcome\": \"failure\".*\"seq\": 5' "$migrated" && ! grep -Eq '\"lastFailure\"|\"lastNotConnected\"' "$migrated" && echo 0 || echo 1)"
done
cp "$SANDBOX/repo/out/ops/backup/remote/weekly.json" "$SANDBOX/migrated"
run_case 'drive:backups'
check 'converted records are unchanged on the next run' 'expected byte-identical record' \
  "$(cmp -s "$SANDBOX/migrated" "$SANDBOX/repo/out/ops/backup/remote/weekly.json" && echo 0 || echo 1)"

# Cover all conversion outcomes and the old reader's conservative timestamp tie rule.
for expected in success notConnected failure none; do
  prepare_case
  mkdir -p "$SANDBOX/repo/out/ops/backup/usb"
  old_success='{"seq": 2, "coversUntil": "2026-10-20T02:00:00Z", "completedAt": "2026-10-20T02:00:00Z", "filename": "old.dump.age", "encryptedBytes": 1, "destination": "/media/usb"}'
  old_failure='{"seq": 1, "at": "2026-10-20T02:00:00Z", "stage": "upload", "reason": "quota"}'
  old_absent='{"seq": 1, "at": "2026-10-20T02:00:00Z", "reason": "absent"}'
  case "$expected" in
    success) ;;
    notConnected) old_absent="${old_absent/\"seq\": 1/\"seq\": 3}" ;;
    failure) old_success="${old_success/\"seq\": 2, /}"; old_failure="${old_failure/\"seq\": 1, /}"; old_absent=null ;;
    none) old_success=null; old_failure=null; old_absent=null ;;
  esac
  migrated="$SANDBOX/repo/out/ops/backup/usb/weekly.json"
  printf '{\n  "version": 2,\n  "stream": "weekly",\n  "recordingSince": "2026-10-01T02:00:00Z",\n  "lastSuccess": %s,\n  "lastFailure": %s,\n  "lastNotConnected": %s,\n  "history": ["2026-10-20T02:00:00Z"]\n}\n' \
    "$old_success" "$old_failure" "$old_absent" >"$migrated"
  run_case 'drive:backups'
  if [[ "$expected" == none ]]; then pattern='"lastAttempt": null'; else pattern="\"outcome\": \"$expected\""; fi
  check "record conversion selects $expected without changing success/history" 'expected correct newest event and unchanged evidence' \
    "$(grep -Fq "$pattern" "$migrated" && grep -Fq "\"lastSuccess\": $old_success," "$migrated" && grep -Fq '"history": ["2026-10-20T02:00:00Z"]' "$migrated" && echo 0 || echo 1)"
done

# ── The default disk folder before anyone has created it (2026-10-27, the Rock's deploy) ──
# BACKUP_DISK_DIR is left unset, so the script falls back to /var/lib/lesson3-backups. These cases need
# that folder to be absent, and must not create it, so they are skipped where it exists or as root.
run_default() { # remote
  env -i TMPDIR="$SANDBOX/tmp" HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" BACKUP_RCLONE_REMOTE="$1" \
    BACKUP_AGE_RECIPIENT=age1testrecipient PATH="$SANDBOX/home/bin:/usr/bin:/bin" \
    bash "$BACKUP" >"$SANDBOX/output" 2>&1
  EXIT=$?; OUTPUT="$(cat "$SANDBOX/output")"
}
if [[ -e /var/lib/lesson3-backups || "$EUID" -eq 0 ]]; then
  echo "  skip default disk folder cases (it exists here, or running as root could create it)"
else
  prepare_case
  run_default 'drive:backups'
  check 'missing default disk folder is skipped, not a failure' 'expected zero exit and a note' \
    "$([[ $EXIT -eq 0 && "$OUTPUT" == *'skipping the disk copy'* && "$OUTPUT" == *'backup-db: OK'* ]] && echo 0 || echo 1)"
  check 'a skipped disk copy writes no disk record' 'expected no disk record' \
    "$([[ ! -e "$SANDBOX/repo/out/ops/backup/disk/daily.json" && -f "$SANDBOX/repo/out/ops/backup/remote/daily.json" ]] && echo 0 || echo 1)"

  prepare_case
  run_default ''
  check 'no destination at all is still an error' 'expected nonzero exit naming the folder' \
    "$([[ $EXIT -ne 0 && "$OUTPUT" == *'no backup destination is set up'* ]] && echo 0 || echo 1)"

  prepare_case
  mkdir -p "$SANDBOX/repo/out/ops/backup/disk"
  printf '{\n  "version": 2,\n  "stream": "daily",\n  "recordingSince": "2026-10-20T02:00:00Z",\n  "lastSuccess": {"seq": 1, "coversUntil": "2026-10-20T02:00:00Z", "completedAt": "2026-10-20T02:01:00Z", "filename": "x.dump.age", "encryptedBytes": 1, "destination": "/var/lib/lesson3-backups"},\n  "lastAttempt": null,\n  "history": ["2026-10-20T02:00:00Z"]\n}\n' \
    >"$SANDBOX/repo/out/ops/backup/disk/daily.json"
  run_default 'drive:backups'
  check 'a default folder that already held a backup and vanished is an error' 'expected nonzero exit, no skip' \
    "$([[ $EXIT -ne 0 && "$OUTPUT" != *'skipping the disk copy'* ]] && echo 0 || echo 1)"
fi

# Hourly school timer. Its own process and each backup hold the same real lock. Use the server's
# local day (three hours ahead of UTC) and real archives alongside stubbed success records.
prepare_timer() {
  prepare_case
  mkdir -p "$SANDBOX/repo/scripts/lib" "$SANDBOX/disk" "$SANDBOX/repo/out/ops/backup/disk"
  cp "$BACKUP" "$SANDBOX/repo/scripts/backup-db.sh"
  cp "$(dirname "$BACKUP")/lib.sh" "$SANDBOX/repo/scripts/"
  cp "$(dirname "$BACKUP")/lib/"backup-{common,destinations,offsite}.sh "$SANDBOX/repo/scripts/lib/"
  cp /usr/bin/flock "$SANDBOX/home/bin/flock"
  printf '2026-12-09T22:00:00Z\n' >"$SANDBOX/clock"
}
set_due_record() {
  local stream="$1" at="$2"
  mkdir -p "$SANDBOX/disk/$stream"
  printf 'backup' >"$SANDBOX/disk/$stream/previous.dump.age"
  printf '  "lastSuccess": {"coversUntil": "%s", "filename": "previous.dump.age"},\n' "$at" \
    >"$SANDBOX/repo/out/ops/backup/disk/$stream.json"
}
run_timer() {
  env -i TZ=Africa/Nairobi TMPDIR="$SANDBOX/tmp" HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" \
    BACKUP_DISK_DIR="$SANDBOX/disk" BACKUP_AGE_RECIPIENT=age1testrecipient BACKUP_RCLONE_REMOTE="${1:-}" \
    FAIL_COPY="${2:-}" \
    PATH="$SANDBOX/home/bin:/usr/bin:/bin" bash "$BACKUP" --if-due >"$SANDBOX/output" 2>&1
  EXIT=$?; CALLS="$(cat "$SANDBOX/calls")"; OUTPUT="$(cat "$SANDBOX/output")"
}
timer_outcome() {
  STATUS="$SANDBOX/repo/out/ops/backup/$1/$2.json" group lastAttempt | grep -Fq "\"outcome\": \"$3\""
}
prepare_timer
set_due_record weekly '2026-12-08T10:00:00Z'
set_due_record monthly '2026-12-01T10:00:00Z'
run_timer
check 'timer makes the missing local daily copy' 'expected one archive' \
  "$([[ $EXIT == 0 && $(archive_uploads) == 1 && -f "$SANDBOX/disk/daily/lesson3-20261209T220000Z.dump.age" ]] && echo 0 || echo 1)"
run_timer
check 'timer repeats nothing in the same hour' 'expected the same one archive' \
  "$([[ $EXIT == 0 && $(archive_uploads) == 1 ]] && echo 0 || echo 1)"
set_due_record weekly '2026-12-03T10:00:00Z'
run_timer
check 'timer makes last week’s copy after seven local dates' 'expected one more weekly archive' \
  "$([[ $EXIT == 0 && $(archive_uploads) == 2 && -f "$SANDBOX/disk/weekly/lesson3-20261209T220000Z-weekly.dump.age" ]] && echo 0 || echo 1)"
set_due_record monthly '2026-11-30T10:00:00Z'
run_timer
check 'timer makes the monthly copy when the newest is from last month' 'expected one more monthly archive' \
  "$([[ $EXIT == 0 && $(archive_uploads) == 3 && -f "$SANDBOX/disk/monthly/lesson3-20261209T220000Z-monthly.dump.age" ]] && echo 0 || echo 1)"

prepare_timer
USB="$SANDBOX/usb/lesson3-backups"
mkdir -p "$USB/weekly"; : >"$USB/.lesson3-backup-volume"
run_timer "$USB" "$USB/weekly"
check 'timer reports a failed weekly USB backup and still runs the monthly backup' 'expected exit 1 and independent weekly and monthly outcomes' \
  "$([[ $EXIT == 1 ]] && timer_outcome usb weekly failure && timer_outcome disk weekly success &&
    timer_outcome usb monthly success && timer_outcome disk monthly success && echo 0 || echo 1)"
check 'weekly USB failure leaves both daily successes intact' 'expected two daily successes' \
  "$(timer_outcome disk daily success && timer_outcome usb daily success && echo 0 || echo 1)"

prepare_timer
mkdir "$SANDBOX/disk/monthly"
run_timer "$SANDBOX/absent-usb" "$SANDBOX/disk/monthly"
check 'timer reports a failed monthly disk backup with USB disconnected' 'expected exit 1, monthly disk failure and USB not connected' \
  "$([[ $EXIT == 1 ]] && timer_outcome disk monthly failure && timer_outcome usb monthly notConnected && echo 0 || echo 1)"
check 'monthly disk failure preserves daily disk success and USB not connected' 'expected the daily attempts to keep their outcomes' \
  "$(timer_outcome disk daily success && timer_outcome usb daily notConnected && echo 0 || echo 1)"

prepare_timer
USB="$SANDBOX/usb/lesson3-backups"
mkdir -p "$USB" "$SANDBOX/disk/daily"; : >"$USB/.lesson3-backup-volume"
run_timer "$USB" "$SANDBOX/disk/daily"
check 'timer keeps a partial daily failure with its original cause' 'expected exit 1, the disk error and USB success' \
  "$([[ $EXIT == 1 ]] && timer_outcome disk daily failure && timer_outcome usb daily success &&
    grep -Fq '"reason": "backup copy failed"' "$SANDBOX/repo/out/ops/backup/disk/daily.json" && echo 0 || echo 1)"

for fault in none archive list unmount power-off; do
  prepare_case
  if [[ "$fault" == list ]]; then with_one_file; fi
  USB="$SANDBOX/usb/lesson3-backups"
  mkdir -p "$USB"; : >"$USB/.lesson3-backup-volume"
  sed -i '2i if [[ "$*" == *"--nofsroot"* ]]; then echo /dev/test-usb; exit; fi' "$SANDBOX/home/bin/findmnt"
  cat >"$SANDBOX/home/bin/lsblk" <<'STUB'
#!/usr/bin/env bash
printf 'part \ndisk usb\n'
STUB
  cat >"$SANDBOX/home/bin/udisksctl" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$HOME/../eject"
[[ "$1" != "$USB_FAULT" ]]
STUB
  chmod +x "$SANDBOX/home/bin/lsblk" "$SANDBOX/home/bin/udisksctl"
  corrupt=""
  case "$fault" in archive) corrupt=.dump.age ;; list) corrupt=.files ;; esac
  env -i TMPDIR="$SANDBOX/tmp" HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" \
    BACKUP_DISK_DIR="" BACKUP_AGE_RECIPIENT=age1testrecipient BACKUP_RCLONE_REMOTE="$USB" \
    PATH="$SANDBOX/home/bin:/usr/bin:/bin" CORRUPT_BROWSER_COPY="$corrupt" USB_FAULT="$fault" \
    bash "$BACKUP" --browser >"$SANDBOX/receipt" 2>"$SANDBOX/output"
  EXIT=$?; CALLS="$(cat "$SANDBOX/calls")"; OUTPUT="$(cat "$SANDBOX/output")"
  if [[ "$fault" == none ]]; then
    check 'browser USB succeeds only after unmount and power-off' 'expected removal receipt' \
      "$([[ $EXIT == 0 && $(wc -l <"$SANDBOX/eject") == 2 ]] &&
        grep -qx $'result\tusb' "$SANDBOX/receipt" && echo 0 || echo 1)"
  else
    check "browser USB fault ($fault) never confirms removal" 'expected an error and no receipt' \
      "$([[ $EXIT != 0 ]] && ! grep -q $'result\t' "$SANDBOX/receipt" && echo 0 || echo 1)"
    if [[ "$fault" == archive || "$fault" == list ]]; then
      check "browser USB fault ($fault) blocks unmount" 'expected checksum failure, no eject' \
        "$([[ ! -e "$SANDBOX/eject" && "$OUTPUT" == *'checksum does not match'* ]] && echo 0 || echo 1)"
    fi
  fi
done

# ── Classroom Navigator's backup (issue 1331) ────────────────────────────────────────────────────────
# The real step runs against a scratch folder standing in for /var/lib/ares-cbe-backup. In every refusal our
# own backup must still be recorded as successful and nothing may be left in navigator/.
for absent in 'no folder' 'no latest.json'; do
  prepare_navigator
  [[ "$absent" == 'no latest.json' ]] || rmdir "$SANDBOX/navigator"
  run_navigator
  check "Navigator absent ($absent): our backup is as before, with no navigator folder" 'expected success and no copy' \
    "$([[ $EXIT == 0 && ! -e "$SANDBOX/disk/navigator" && ! -e "$USB/navigator" ]] && own_success disk usb && echo 0 || echo 1)"
  check "Navigator absent ($absent): recorded as not installed, without an error" 'expected notInstalled' \
    "$([[ "$(nav_record disk '"\(.lastAttempt.outcome) \(.lastSuccess) \(.lastFailure)"')" == 'notInstalled null null' &&
      "$OUTPUT" != *Navigator* ]] && echo 0 || echo 1)"
done

prepare_navigator
navigator_backup 20261209T100000Z
run_navigator
copy=navigator-20261209T100000Z.tar.gz
for root in "$SANDBOX/disk" "$USB"; do
  check "Navigator's file on ${root##*/} decrypts to the same bytes" 'expected one copy with the original checksum' \
    "$([[ "$(nav_names "$root")" == "$copy.age" ]] && base64 -d "$root/navigator/$copy.age" | cmp -s - "$SANDBOX/navigator/$copy" && echo 0 || echo 1)"
  check "Navigator's copy on ${root##*/} is private" 'expected mode 600 in a 700 folder' \
    "$(ok test "$(stat -c %a "$root/navigator" "$root/navigator/$copy.age" | paste -sd' ' -)" = '700 600')"
done
check "Navigator's copy is encrypted to both keys" 'expected both recipients' \
  "$(ok test "$(grep -c '^age -r age1ares -r age1school$' "$SANDBOX/calls")" = 2)"
check "Navigator's copy is recorded and readable by the app" 'expected file, time, size and mode 644' \
  "$([[ "$(nav_record usb '"\(.lastSuccess.filename) \(.lastSuccess.createdAt) \(.lastSuccess.sizeBytes) \(.lastAttempt.outcome) \(.lastFailure) \(.newest.lastError)"')" == \
    "$copy.age 2026-12-09T10:00:00Z $(stat -c %s "$SANDBOX/navigator/$copy") success null null" &&
    "$(stat -c %a "$SANDBOX/repo/out/ops/backup/usb/navigator.json")" == 644 ]] && own_success disk usb && echo 0 || echo 1)"
check 'the page can tell which place was looked at last' 'expected a later number for USB, though both can share one second' \
  "$(ok test "$(nav_record usb .lastAttempt.seq)" -gt "$(nav_record disk .lastAttempt.seq)")"
before="$(stat -c '%i %y' "$SANDBOX/disk/navigator/$copy.age" "$USB/navigator/$copy.age") $(nav_record disk .lastSuccess)"
run_navigator
check 'the same latest.json copies nothing the second time' 'expected untouched files, success record and no third encryption' \
  "$([[ $EXIT == 0 && "$before" == "$(stat -c '%i %y' "$SANDBOX/disk/navigator/$copy.age" "$USB/navigator/$copy.age") $(nav_record disk .lastSuccess)" &&
    "$(nav_encryptions)" == 2 ]] && echo 0 || echo 1)"

# A copy damaged after it was written, or any file put there with its name (issue 1360).
nav_good() { nav_pair "$1" "$2.age" && base64 -d "$1/navigator/$2.age" | cmp -s - "$SANDBOX/navigator/$2"; } # folder file
nav_original() { printf 'learners and marks %s\0\377' "$1"; } # stamp
flip_byte() { # file — the same size, one byte different
  local byte; byte="$(dd if="$1" bs=1 skip=9 count=1 status=none)"
  [[ "$byte" == Z ]] && byte=Y || byte=Z
  printf '%s' "$byte" | dd of="$1" bs=1 seek=9 conv=notrunc status=none
}
for damage in 'one byte' emptied 'another file' 'checksum missing' 'checksum emptied' 'checksum of another copy' 'checksum is a link'; do
  prepare_navigator; navigator_backup 20261209T100000Z
  run_navigator
  path="$USB/navigator/$copy.age"
  case "$damage" in
    'one byte') flip_byte "$path" ;;
    emptied) : >"$path" ;;
    'another file') head -c 5000 /dev/zero >"$path" ;;
    'checksum missing') rm "$path.sha256" ;;
    'checksum emptied') : >"$path.sha256" ;;
    'checksum of another copy') sed -i 's/^./x/' "$path.sha256" ;;
    'checksum is a link') mv "$path.sha256" "$SANDBOX/real"; ln -s "$SANDBOX/real" "$path.sha256" ;;
  esac
  run_navigator
  check "a damaged copy ($damage) is replaced by a good one" "record: $(nav_record usb .lastAttempt); found: $(nav_names "$USB")" \
    "$([[ $EXIT == 0 && "$(nav_record usb .lastAttempt.outcome)" == success && "$(nav_names "$USB")" == "$copy.age" &&
      ! -L "$path.sha256" && "$(stat -c %a "$path" "$path.sha256" | paste -sd' ' -)" == '600 600' && "$(nav_encryptions)" == 3 ]] &&
      nav_good "$USB" "$copy" && nav_good "$SANDBOX/disk" "$copy" && own_success disk usb && echo 0 || echo 1)"
  run_navigator
  check "a copy made again ($damage) is made only once" 'expected no fourth encryption' "$(ok test "$(nav_encryptions)" = 3)"
done

# The same, when it cannot be replaced: the old copy stays as it is, gets no checksum of its own, and the record says so.
for old in damaged 'without a checksum'; do
  for fault in 'file gone' 'file changed' 'age stops' 'sync fails'; do
    prepare_navigator; navigator_backup 20261209T100000Z
    run_navigator
    for root in "$SANDBOX/disk" "$USB"; do
      if [[ "$old" == damaged ]]; then flip_byte "$root/navigator/$copy.age"; else rm "$root/navigator/$copy.age.sha256"; fi
    done
    cp -a "$USB/navigator" "$SANDBOX/kept"
    stage=source stop_age=0
    case "$fault" in
      'file gone') rm "$SANDBOX/navigator/$copy" ;;
      'file changed') flip_byte "$SANDBOX/navigator/$copy" ;;
      'age stops') stage=encrypt stop_age=1 ;;
      'sync fails')
        stage=upload
        printf '#!/usr/bin/env bash\n[[ "$*" != */navigator/.incoming ]] || exit 1\nexec /usr/bin/sync "$@"\n' >"$SANDBOX/home/bin/sync" ;;
    esac
    FAIL_NAVIGATOR_AGE="$stop_age" run_navigator
    check "a copy $old is kept when it cannot be replaced ($fault)" "record: $(nav_record usb .lastAttempt); found: $(nav_names "$USB")" \
      "$([[ $EXIT == 0 && "$(nav_record usb '"\(.lastAttempt.outcome) \(.lastAttempt.stage)"')" == "failure $stage" &&
        "$(nav_record disk .lastAttempt.reason)" == *"$copy.age, could not be verified or replaced" ]] &&
        diff -r "$SANDBOX/kept" "$USB/navigator" && own_success disk usb && echo 0 || echo 1)"
  done
done
# The drive spoils the new copy but reports no error (the sync stub does it, after the real sync). Nothing may take the
# old copy's place, whether that one is usable, damaged or not there.
spoil_on_sync() { # shell code that changes "$file"
  cat >"$SANDBOX/home/bin/sync" <<EOF
#!/usr/bin/env bash
/usr/bin/sync "\$@" || exit
[[ "\$*" == */navigator/.incoming ]] || exit 0
file="\${*: -1}"
$1
EOF
}
for spoil in 'one byte|printf "?" | dd of="$file" bs=1 seek=9 conv=notrunc status=none' 'cut short|truncate -s -1 "$file"' \
  'a byte too many|printf "?" >>"$file"' 'only zeros|size="$(stat -c %s "$file")"; truncate -s 0 "$file"; truncate -s "$size" "$file"' \
  'emptied|: >"$file"' 'checksum file|printf "?" | dd of="$file.sha256" bs=1 conv=notrunc status=none'; do
  for old in 'without a checksum' damaged none; do
    prepare_navigator; navigator_backup 20261209T100000Z
    [[ "$old" == none ]] || run_navigator
    for root in "$SANDBOX/disk" "$USB"; do
      case "$old" in
        'without a checksum') rm "$root/navigator/$copy.age.sha256" ;;
        damaged) flip_byte "$root/navigator/$copy.age" ;;
        none) mkdir -p "$root/navigator" ;;
      esac
    done
    cp -a "$USB/navigator" "$SANDBOX/kept-usb"; cp -a "$SANDBOX/disk/navigator" "$SANDBOX/kept-disk"
    cp "$SANDBOX/home/bin/sync" "$SANDBOX/sync"
    spoil_on_sync "${spoil#*|}"
    run_navigator
    check "a new copy spoiled by the drive (${spoil%%|*}) is not used; old copy: $old" "record: $(nav_record usb .lastAttempt); found: $(nav_names "$USB")" \
      "$([[ $EXIT == 0 && "$(nav_record usb '"\(.lastAttempt.outcome) \(.lastAttempt.stage)"')" == 'failure upload' &&
        "$(nav_record disk .lastAttempt.reason)" == *'damaged while it was written'* ]] &&
        diff -r "$SANDBOX/kept-usb" "$USB/navigator" && diff -r "$SANDBOX/kept-disk" "$SANDBOX/disk/navigator" &&
        own_success disk usb && echo 0 || echo 1)"
    cp "$SANDBOX/sync" "$SANDBOX/home/bin/sync"
    run_navigator
    check "the next run after that (${spoil%%|*}; old copy: $old) makes a good copy" "record: $(nav_record usb .lastAttempt)" \
      "$([[ "$(nav_names "$USB")" == "$copy.age" ]] && nav_good "$USB" "$copy" && nav_good "$SANDBOX/disk" "$copy" && echo 0 || echo 1)"
  done
done
# A folder or link with the copy's name is not ours to replace.
prepare_navigator; navigator_backup 20261209T100000Z
mkdir -p "$SANDBOX/disk/navigator/$copy.age" "$USB/navigator"; ln -s "$SANDBOX/real" "$USB/navigator/$copy.age"
run_navigator
check "a folder or link with the copy's name is reported and left alone" "record: $(nav_record usb .lastAttempt)" \
  "$([[ $EXIT == 0 && -d "$SANDBOX/disk/navigator/$copy.age" && -L "$USB/navigator/$copy.age" && ! -e "$SANDBOX/real" &&
    "$(nav_record disk .lastAttempt.outcome) $(nav_record usb .lastAttempt.outcome)" == 'failure failure' ]] && own_success disk usb && echo 0 || echo 1)"

# The power goes off while a copy and its checksum take their names. Everything of the run stops at once, before the
# step named here. The good copies that were there must still be there, and the next run puts things right.
stop_before() { # text in mv's arguments
  cat >"$SANDBOX/home/bin/mv" <<EOF
#!/usr/bin/env bash
if [[ "\$*" == *"$1" ]]; then echo stopped >>"$SANDBOX/stopped"; kill -KILL 0; fi
exec /usr/bin/mv "\$@"
EOF
  chmod +x "$SANDBOX/home/bin/mv"
}
for start in 'new file' 'copy without a checksum' 'damaged copy'; do
  for point in 'staged only' 'checksum published' 'both published'; do
    prepare_navigator
    navigator_backup 20261208T100000Z; NAV_REMOTE='' run_navigator
    navigator_backup 20261209T100000Z
    [[ "$start" == 'new file' ]] || NAV_REMOTE='' run_navigator
    path="$SANDBOX/disk/navigator/$copy.age"
    case "$start" in
      'copy without a checksum') rm "$path.sha256" ;;
      'damaged copy') flip_byte "$path" ;;
    esac
    [[ "$start" == 'new file' ]] || cp "$path" "$SANDBOX/before"
    case "$point" in
      'staged only') stop_before "/navigator/$copy.age.sha256" ;;
      'checksum published') stop_before "/navigator/$copy.age" ;;
      'both published') stop_before '/disk/navigator.json' ;;
    esac
    NAV_KEEP=1 NAV_REMOTE='' run_navigator 2>/dev/null
    rm "$SANDBOX/home/bin/mv"
    case "$point" in
      'staged only') ok_now="$(ok test -f "$SANDBOX/disk/navigator/.incoming" -a -f "$SANDBOX/disk/navigator/.incoming.sha256")" ;;
      'checksum published') ok_now="$(ok test -f "$SANDBOX/disk/navigator/.incoming" -a -f "$path.sha256")" ;;
      'both published') ok_now="$(ok nav_good "$SANDBOX/disk" "$copy")" ;;
    esac
    if [[ "$point" != 'both published' ]]; then
      if [[ "$start" == 'new file' ]]; then [[ ! -e "$path" ]] || ok_now=1; else cmp -s "$path" "$SANDBOX/before" || ok_now=1; fi
    fi
    base64 -d "$SANDBOX/disk/navigator/navigator-20261208T100000Z.tar.gz.age" | cmp -s - <(nav_original 20261208T100000Z) || ok_now=1
    check "stopped with $point ($start): every earlier copy is still there" "exit $EXIT; found: $(nav_names "$SANDBOX/disk")" \
      "$([[ $EXIT == 137 && -s "$SANDBOX/stopped" && $ok_now == 0 ]] && echo 0 || echo 1)"
    if [[ "$start:$point" == 'copy without a checksum:checksum published' ]]; then
      mv "$SANDBOX/navigator/$copy" "$SANDBOX/away"
      NAV_REMOTE='' run_navigator
      check "stopped with $point, and Navigator's file is gone: the old copy is kept" "record: $(nav_record disk .lastAttempt)" \
        "$([[ $EXIT == 0 && "$(nav_record disk .lastAttempt.stage)" == source ]] && cmp -s "$path" "$SANDBOX/before" && own_success disk && echo 0 || echo 1)"
      mv "$SANDBOX/away" "$SANDBOX/navigator/$copy"
    fi
    NAV_REMOTE='' run_navigator
    check "stopped with $point ($start): the next run ends with good copies only" "found: $(nav_names "$SANDBOX/disk")" \
      "$([[ $EXIT == 0 && "$(nav_record disk .lastAttempt.outcome)" == success &&
        "$(nav_names "$SANDBOX/disk")" == "navigator-20261208T100000Z.tar.gz.age $copy.age" ]] &&
        nav_good "$SANDBOX/disk" "$copy" && own_success disk && echo 0 || echo 1)"
  done
done

# A copy that cannot be trusted never pushes out the good one before it, also when only one copy is kept.
prepare_navigator; navigator_backup 20261208T100000Z; run_navigator
navigator_backup 20261209T100000Z
printf 'not a backup, but long enough to look like one: %0100d' 0 | tee "$SANDBOX/disk/navigator/$copy.age" >"$USB/navigator/$copy.age"
mv "$SANDBOX/navigator/$copy" "$SANDBOX/away"
NAV_KEEP=1 run_navigator
check 'a bad newest copy does not push out the good one before it' "found: $(nav_names "$USB")" \
  "$([[ $EXIT == 0 && "$(nav_record usb .lastAttempt.outcome)" == failure ]] && nav_pair "$USB" navigator-20261208T100000Z.tar.gz.age &&
    own_success disk usb && echo 0 || echo 1)"
mv "$SANDBOX/away" "$SANDBOX/navigator/$copy"
NAV_KEEP=1 run_navigator
check 'once the bad copy is replaced, the older one goes' "found: $(nav_names "$USB")" \
  "$([[ "$(nav_names "$USB")" == "$copy.age" ]] && nav_good "$USB" "$copy" && echo 0 || echo 1)"

# Eight files over eight runs. Other names in the folder are never touched, also when they look similar.
prepare_navigator
for day in 01 02 03 04 05 06 07 08; do
  navigator_backup "202612${day}T100000Z"
  run_navigator
  [[ "$day" != 01 ]] || touch "$SANDBOX/disk/navigator/"{notes.txt,navigator-old.tar.gz.age,navigator-20250101T000000Z.tar.gz.age.bak}
done
kept="$(printf 'navigator-202612%sT100000Z.tar.gz.age ' 02 03 04 05 06 07 08)"
check 'eight Navigator files leave the newest seven' "found: $(nav_names "$USB")" "$(ok test "$(nav_names "$USB")" = "${kept% }")"
check 'seven copies keep exactly their seven checksum files' "found: $(ls -A "$USB/navigator")" \
  "$(for name in $kept; do nav_pair "$USB" "$name" || exit 1; done; ok test "$(find "$USB/navigator" -mindepth 1 | wc -l)" = 14)"
check 'only names of Navigator copies are deleted' "found: $(nav_names "$SANDBOX/disk")" \
  "$(ok test "$(nav_names "$SANDBOX/disk")" = "navigator-20250101T000000Z.tar.gz.age.bak ${kept}navigator-old.tar.gz.age notes.txt")"
check "Navigator's cleanup leaves our own copies to our own rules" 'expected one disk and seven USB daily copies' \
  "$(ok test "$(archive_names "$SANDBOX/disk/daily" | wc -l) $(archive_names "$USB/daily" | wc -l)" = '1 7')"
# Nothing new to copy: a lower number, or a cleanup that was cut short, is still put right.
before="$(nav_encryptions)"
printf 'left by a cut-short cleanup' >"$USB/navigator/navigator-20261101T100000Z.tar.gz.age"
printf 'its copy is already gone' >"$USB/navigator/navigator-20261102T100000Z.tar.gz.age.sha256"
run_navigator
check 'a cleanup that was cut short is finished with no new file' "found: $(nav_names "$USB")" "$(ok test "$(nav_names "$USB")" = "${kept% }")"
# Two of the copies to go have a link for a checksum file, one to a real file and one to nothing.
printf 'not ours' >"$SANDBOX/real"
ln -sfn "$SANDBOX/real" "$USB/navigator/navigator-20261202T100000Z.tar.gz.age.sha256"
ln -sfn "$SANDBOX/nothing" "$USB/navigator/navigator-20261203T100000Z.tar.gz.age.sha256"
NAV_KEEP=3 run_navigator
check 'a link in place of a checksum file goes with its copy, and what it points to stays' "found: $(ls -A "$USB/navigator")" \
  "$([[ "$(find "$USB/navigator" -mindepth 1 | wc -l)" == 6 && "$(cat "$SANDBOX/real")" == 'not ours' ]] && echo 0 || echo 1)"
kept="$(printf 'navigator-202612%sT100000Z.tar.gz.age ' 06 07 08)"
check 'a smaller BACKUP_NAVIGATOR_KEEP works at once, with no new file and no second encryption' "found: $(nav_names "$USB")" \
  "$([[ $EXIT == 0 && "$(nav_names "$USB")" == "${kept% }" && "$(nav_names "$SANDBOX/disk")" == *" ${kept}navigator-old"* &&
    "$(nav_record usb .lastAttempt.outcome)" == success && "$(nav_encryptions)" == "$before" ]] &&
    own_success disk usb && echo 0 || echo 1)"
navigator_backup 20261209T100000Z
NAV_KEEP=2 run_navigator
newest='navigator-20261208T100000Z.tar.gz.age navigator-20261209T100000Z.tar.gz.age'
check 'a smaller BACKUP_NAVIGATOR_KEEP keeps the newest by date' "found: $(nav_names "$USB")" "$(ok test "$(nav_names "$USB")" = "$newest")"
# Navigator was itself restored and names an older backup. It must not cost us a newer one.
older_refused() { # copies to keep, names expected afterwards
  navigator_backup 20261101T100000Z
  NAV_KEEP=$1 run_navigator
  check "an older Navigator file never replaces newer copies (keep $1)" "record: $(nav_record usb .lastAttempt); found: $(nav_names "$USB")" \
    "$([[ $EXIT == 0 && "$(nav_names "$USB")" == "$2" && "$(nav_record usb .lastAttempt.reason)" == *'older than the copies already kept'* ]] &&
      own_success disk usb && echo 0 || echo 1)"
}
older_refused 2 "$newest"
check 'a refused older file leaves the last success as it was' "record: $(nav_record usb .lastSuccess)" \
  "$(ok test "$(nav_record usb .lastSuccess.filename)" = navigator-20261209T100000Z.tar.gz.age)"
NAV_KEEP=3 run_navigator
check 'an older Navigator file is copied while there is room for it' "found: $(nav_names "$USB")" \
  "$(ok test "$(nav_names "$USB")" = "navigator-20261101T100000Z.tar.gz.age $newest")"
navigator_backup 20261210T100000Z
NAV_KEEP=0 run_navigator
check 'BACKUP_NAVIGATOR_KEEP must be at least 1' 'expected a recorded failure and nothing deleted' \
  "$([[ $EXIT == 0 && "$(nav_record usb .lastAttempt.stage)" == setup && "$(nav_names "$USB" | wc -w)" == 3 ]] && own_success disk usb && echo 0 || echo 1)"
# The older file was copied above. With a lower number it is one of those to delete, and it is not copied again.
older_refused 1 navigator-20261209T100000Z.tar.gz.age

# Every refusal: a recorded failure for Navigator, nothing copied, and our own backup as good as ever.
refused_navigator() { # label stage
  run_navigator
  check "Navigator refused ($1): our own backup is still a success" 'expected exit 0 and two daily successes' \
    "$([[ $EXIT == 0 ]] && own_success disk usb && echo 0 || echo 1)"
  check "Navigator refused ($1): recorded at $2, nothing copied" "record: $(nav_record disk .lastAttempt)" \
    "$([[ "$(nav_record disk '"\(.lastAttempt.outcome) \(.lastFailure.stage) \(.lastSuccess)"')" == "failure $2 null" &&
      "$(nav_record usb '.lastFailure.reason | length > 10')" == true && -z "$(nav_names "$SANDBOX/disk")$(nav_names "$USB")" &&
      ! -e "$SANDBOX/repo/pwned" ]] && echo 0 || echo 1)"
}
good=20261209T100000Z
for name in '../navigator-20261209T100000Z.tar.gz' '.navigator-20261209T100000Z.tar.gz' 'navigator-20261209T100000Z.tar.gz.part' \
  'navigator-20261209T100000Z.tar.gz\n' 'navigator-2026.tar.gz' '/etc/passwd' '$(touch pwned)' ''; do
  prepare_navigator; navigator_backup "$good"
  # Bash replaces the text itself, so a name reaches latest.json exactly as written here.
  latest="$(cat "$SANDBOX/navigator/latest.json")"
  printf '%s\n' "${latest/"navigator-$good.tar.gz"/"$name"}" >"$SANDBOX/navigator/latest.json"
  refused_navigator "name '$name'" source
done
i=0
for json in '' '{' '{}' '[]' 'null' '{"file": "navigator-20261209T100000Z.tar.gz"' '{"file": navigator}' '{"createdAt": {"a": 1}}' \
  '{"file": "a" "sha256": "b"}' '{"createdAt": "bad \x"}' '{"lastError": 5}' 'file=$(touch pwned)'; do
  prepare_navigator; navigator_backup "$good"; i=$((i + 1))
  printf '%s' "$json" >"$SANDBOX/navigator/latest.json"
  refused_navigator "broken JSON $i" source
done
# Bytes and numbers JSON forbids, in a file that is otherwise good. Bash alone would drop the NUL.
for change in 's/file": "navigator/file": "navi\x00gator/' 's/^{/{\x00/' '$s/$/\x00/' 's/"sizeBytes": /&0/' 's/"sizeBytes": /&+/' \
  's/"sizeBytes": [0-9]*/&./' 's/"schemaVersion": 12/"schemaVersion": 012/' 's/"schemaVersion": 12/"schemaVersion": -01/' \
  's/"file": "/&\x01/' 's/^{/{\x0b/' 's/^{/\xef\xbb\xbf{/' 's/^{/{"note": "\xff",/' 's/^{/{"note": "\xc3",/' 's/,$/,,/'; do
  prepare_navigator; navigator_backup "$good"
  LC_ALL=C sed -i "$change" "$SANDBOX/navigator/latest.json"
  refused_navigator "not JSON: $change" source
done
for change in 's/"sizeBytes": /&1/' 's/"sizeBytes": [0-9]*/"sizeBytes": 1/' 's/"sizeBytes": [0-9]*/"sizeBytes": "44"/' \
  's/"sha256": "./"sha256": "x/' 's/"sha256": "[0-9a-f]*/&0/' 's/"createdAt": "2026/"createdAt": "last year/' '$s/$/ trailing/' \
  "s/\"sha256\": \"[0-9a-f]*/\"sha256\": \"$(printf 'a%.0s' {1..64})/"; do
  prepare_navigator; navigator_backup "$good"
  sed -i "$change" "$SANDBOX/navigator/latest.json"
  refused_navigator "latest.json changed by $change" source
done
for fault in 'file is a link' 'latest.json is a link' 'folder is a link' 'file is a folder' 'file is a pipe' 'file is gone' 'file changed, same size'; do
  prepare_navigator; navigator_backup "$good"
  file="$SANDBOX/navigator/navigator-$good.tar.gz"
  case "$fault" in
    'file is a link') mv "$file" "$SANDBOX/real"; ln -s "$SANDBOX/real" "$file" ;;
    'latest.json is a link') mv "$SANDBOX/navigator/latest.json" "$SANDBOX/real"; ln -s "$SANDBOX/real" "$SANDBOX/navigator/latest.json" ;;
    'folder is a link') mv "$SANDBOX/navigator" "$SANDBOX/real"; ln -s "$SANDBOX/real" "$SANDBOX/navigator" ;;
    'file is a folder') rm "$file"; mkdir "$file" ;;
    'file is a pipe') rm "$file"; mkfifo "$file" ;;
    'file is gone') rm "$file" ;;
    'file changed, same size') printf X | dd of="$file" conv=notrunc status=none ;;
  esac
  refused_navigator "$fault" source
done
# The file is replaced at the last moment, just before it is opened. A pipe must not hold up the backup.
for swap in 'mkfifo "$file"' 'ln -s "$file.real" "$file"' 'mkdir "$file"'; do
  for target in latest.json "navigator-$good.tar.gz"; do
    prepare_navigator; navigator_backup "$good"
    cat >"$SANDBOX/home/bin/perl" <<EOF
#!/usr/bin/env bash
file="$SANDBOX/navigator/$target"
if [[ " \$* " == *" $target "* && ! -e "\$file.real" ]]; then mv "\$file" "\$file.real"; $swap; fi
exec /usr/bin/perl "\$@"
EOF
    chmod +x "$SANDBOX/home/bin/perl"
    refused_navigator "$target replaced before the open by: $swap" source
  done
done
# The file gets shorter while it is read, and the checksum in latest.json is that of the shorter file.
prepare_navigator
truncate -s 8M "$SANDBOX/navigator/navigator-$good.tar.gz"
navigator_latest "navigator-$good.tar.gz" 2026-12-09T10:00:00Z
short="$(head -c 2M /dev/zero | sha256sum | cut -d' ' -f1)"
sed -i "s/\"sha256\": \"[0-9a-f]*/\"sha256\": \"$short/" "$SANDBOX/navigator/latest.json"
SHRINK_NAVIGATOR="navigator-$good.tar.gz" refused_navigator 'the file got shorter during the copy' source
check 'the size is counted, not only the checksum' 'expected the size reason' \
  "$([[ "$(nav_record disk .lastFailure.reason)" == *'does not have the size'* ]] && echo 0 || echo 1)"
# ⚑ The destination is a network share, or anything else that is not a disk here, whatever the settings call it.
for share in nas:/export //nas/backups backup@nas:/srv overlay tmpfs /dev/mapper/unknown; do
  prepare_navigator; navigator_backup "$good"
  printf '%s\t%s\n' "$share" "$SANDBOX" >"$SANDBOX/mounted"
  refused_navigator "destination on $share" destination
done
# Block devices whose bytes are on another computer, alone or under LVM or RAID, or beside a local disk.
network_nvme() { # transport
  sys_disk nvme1n1 virtual/nvme-fabrics/ctl/nvme1/nvme1n1 nvme1="$1"
  printf 'nvme1n1p1 part nvme\nnvme1n1 disk nvme\n' >"$SANDBOX/layers"
}
for layers in 'nvme tcp' 'nvme rdma' 'nvme fc' 'nvme loop' 'nvme with no transport' 'nvme unknown to sysfs' 'nvme with one path on tcp' \
  'nvme tcp under lvm' $'sda disk sata\nsdc disk iscsi' $'sdc1 part \nsdc disk iscsi' 'sdc disk fc' 'sdc disk fcoe' 'sdc disk ' \
  $'dm-0 lvm \nnbd0 disk ' 'rbd0 disk ' $'drbd0 disk \nsda disk sata' 'etherd!e0.0 disk ' 'loop7 loop ' $'dm-0 lvm \nsda disk sata\nloop7 loop ' \
  'usb over ip'; do
  prepare_navigator; navigator_backup "$good"
  printf '/dev/test-layers\t%s\n' "$SANDBOX" >"$SANDBOX/mounted"
  case "$layers" in
    'nvme with no transport') network_nvme tcp; rm "$SANDBOX/sys/devices/virtual/nvme-fabrics/ctl/nvme1/transport" ;;
    'nvme unknown to sysfs') echo 'nvme1n1 disk nvme' >"$SANDBOX/layers" ;;
    'nvme with one path on tcp')
      sys_disk nvme1n1 virtual/nvme-subsystem/nvme-subsys1/nvme1n1 nvme1=pcie nvme2=tcp
      echo 'nvme1n1 disk nvme' >"$SANDBOX/layers" ;;
    'nvme tcp under lvm') network_nvme tcp; printf 'dm-0 lvm \nnvme1n1 disk nvme\nnvme0n1 disk nvme\n' >"$SANDBOX/layers" ;;
    nvme*) network_nvme "${layers#* }" ;;
    'usb over ip')
      sys_disk sdc platform/vhci_hcd.0/usb5/5-1/sdc
      printf 'sdc1 part \nsdc disk usb\n' >"$SANDBOX/layers" ;;
    *) printf '%s\n' "$layers" >"$SANDBOX/layers" ;;
  esac
  refused_navigator "destination on ${layers//$'\n'/, }" destination
done
prepare_navigator
sys_disk nvme1n1 virtual/nvme-subsystem/nvme-subsys1/nvme1n1 nvme1=pcie nvme2=pcie
printf '/dev/test-layers\t%s\n' "$SANDBOX/disk" >"$SANDBOX/mounted"
day=10
for layers in 'sda disk sata' 'sda disk ata' 'sda disk sas' 'sdb disk usb' 'mmcblk0 disk ' 'vda disk ' 'nvme1n1 disk nvme' \
  $'md0 raid1 \nsda disk sata\nnvme0n1 disk nvme'; do
  navigator_backup "202612${day}T100000Z"
  printf '%s\n' "$layers" >"$SANDBOX/layers"
  run_navigator
  check "Navigator's file is copied to a disk in the server: ${layers//$'\n'/, }" "record: $(nav_record disk .lastAttempt)" \
    "$([[ $EXIT == 0 && "$(nav_record disk .lastAttempt.outcome)" == success && -s "$SANDBOX/disk/navigator/navigator-202612${day}T100000Z.tar.gz.age" ]] && echo 0 || echo 1)"
  day=$((day + 1))
done
prepare_navigator; navigator_backup "$good"
mkdir -p "$SANDBOX/disk/navigator" "$USB/navigator"
printf 'nas:/export\t%s\n' "$SANDBOX/disk/navigator" "$USB/navigator" >"$SANDBOX/mounted"
printf 'theirs' | tee "$SANDBOX/disk/navigator/.incoming" >"$USB/navigator/.incoming"
run_navigator
check 'a network share mounted at navigator/ itself is never written' "record: $(nav_record usb .lastAttempt)" \
  "$([[ $EXIT == 0 && "$(nav_record disk .lastAttempt.outcome) $(nav_record usb .lastAttempt.outcome)" == 'failure failure' &&
    "$(cat "$SANDBOX/disk/navigator/.incoming" "$USB/navigator/.incoming")" == theirstheirs &&
    "$(nav_names "$SANDBOX/disk") $(nav_names "$USB")" == '.incoming .incoming' ]] && own_success disk usb && echo 0 || echo 1)"
prepare_navigator; navigator_backup "$good"
printf '/dev/test-disk\t%s\n' "$SANDBOX/usb" >"$SANDBOX/mounted"
run_navigator
check 'a "USB" destination on another disk gets no Navigator copy; the server disk does' "record: $(nav_record usb .lastAttempt)" \
  "$([[ $EXIT == 0 && "$(nav_record usb .lastAttempt.reason)" == *'not a USB drive'* && -z "$(nav_names "$USB")" &&
    "$(nav_names "$SANDBOX/disk")" == "navigator-$good.tar.gz.age" ]] && own_success disk usb && echo 0 || echo 1)"
if [[ "$EUID" -ne 0 ]]; then
  for locked in folder latest.json file; do
    prepare_navigator; navigator_backup "$good"
    case "$locked" in
      folder) path="$SANDBOX/navigator" ;;
      latest.json) path="$SANDBOX/navigator/latest.json" ;;
      file) path="$SANDBOX/navigator/navigator-$good.tar.gz" ;;
    esac
    chmod 000 "$path"
    refused_navigator "unreadable $locked" access
    chmod 700 "$path"
    check "unreadable $locked: the reason is the one in OPS.md" 'expected the plain reason' \
      "$([[ "$(nav_record disk .lastFailure.reason)" == "Content Manager's backup can't read Classroom Navigator's backups. Ask the ARES technician." ]] && echo 0 || echo 1)"
  done
fi
prepare_navigator
truncate -s 30M "$SANDBOX/navigator/navigator-$good.tar.gz"
navigator_latest "navigator-$good.tar.gz" 2026-12-09T10:00:00Z
# 10 MiB more than the 5 GiB kept free: room for our small test backup, not for Navigator's 30 MiB.
cat >"$SANDBOX/home/bin/df" <<'EOF'
#!/usr/bin/env bash
free=5253120
case "$(readlink -f "$2")" in */usb/*) free=272384 ;; esac
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/test 99999999 0 %s 1%% /\n' "$free"
EOF
refused_navigator 'no room' space
# A small disk of its own is mounted at navigator/. The room beside it does not count.
cat >"$SANDBOX/home/bin/df" <<'EOF'
#!/usr/bin/env bash
free=20971520
case "$(readlink -f "$2")" in */usb/*/navigator) free=272384 ;; */navigator) free=5253120 ;; esac
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/test 99999999 0 %s 1%% /\n' "$free"
EOF
mkdir -p "$SANDBOX/disk/navigator" "$USB/navigator"
refused_navigator 'no room on the disk mounted at navigator/' space
# The way out of a full disk is a lower number. It must work although the new file cannot be copied yet.
for day in 01 02 03; do printf 'an earlier copy' >"$SANDBOX/disk/navigator/navigator-202612${day}T100000Z.tar.gz.age"; done
NAV_KEEP=2 run_navigator
check 'a smaller BACKUP_NAVIGATOR_KEEP frees space on a full disk' "found: $(nav_names "$SANDBOX/disk")" \
  "$([[ $EXIT == 0 && "$(nav_record disk .lastAttempt.stage)" == space &&
    "$(nav_names "$SANDBOX/disk")" == 'navigator-20261202T100000Z.tar.gz.age navigator-20261203T100000Z.tar.gz.age' ]] && own_success disk usb && echo 0 || echo 1)"
prepare_navigator; navigator_backup "$good"
FAIL_NAVIGATOR_AGE=1 refused_navigator 'age stops part way' encrypt
printf 'half a copy' | tee "$SANDBOX/disk/navigator/.incoming" >"$SANDBOX/disk/navigator/.incoming.sha256"
run_navigator
check 'the next run clears an interrupted copy and carries on' 'expected the copy, a success and the failure kept' \
  "$([[ "$(nav_names "$SANDBOX/disk")" == "navigator-$good.tar.gz.age" &&
    "$(nav_record disk '"\(.lastAttempt.outcome) \(.lastFailure.stage)"')" == 'success encrypt' ]] && echo 0 || echo 1)"

# Navigator finishes a new backup and deletes the old one just after we read latest.json.
prepare_navigator; navigator_backup 20261208T100000Z
cp -R "$SANDBOX/navigator" "$SANDBOX/older"
navigator_backup "$good"
mv "$SANDBOX/navigator" "$SANDBOX/newer"; mv "$SANDBOX/older" "$SANDBOX/navigator"
rm "$SANDBOX/newer/navigator-20261208T100000Z.tar.gz"
cat >"$SANDBOX/home/bin/perl" <<EOF
#!/usr/bin/env bash
/usr/bin/perl "\$@"
status=\$?
if [[ " \$* " == *" latest.json "* && -d "$SANDBOX/newer" ]]; then
  mv "$SANDBOX/navigator" "$SANDBOX/older"; mv "$SANDBOX/newer" "$SANDBOX/navigator"
fi
exit "\$status"
EOF
chmod +x "$SANDBOX/home/bin/perl"
run_navigator
check 'a file replaced while we read is found on the second try' "record: $(nav_record disk .lastAttempt)" \
  "$([[ -d "$SANDBOX/older" && "$(nav_names "$SANDBOX/disk")" == "navigator-$good.tar.gz.age" && "$(nav_record disk .lastAttempt.outcome)" == success ]] && echo 0 || echo 1)"

prepare_navigator
navigator_backup "$good" ',
  "lastError": "No room: \"disk\" \u00e9 \\ full\n"'
run_navigator
check "Navigator's own lastError is recorded beside a good copy" 'expected the same text after decoding' \
  "$([[ "$(nav_record disk '.lastAttempt.outcome + " " + .newest.createdAt')" == 'success 2026-12-09T10:00:00Z' ]] &&
    nav_record usb '.newest.lastError == "No room: \"disk\" \u00e9 \\ full\n"' >/dev/null && echo 0 || echo 1)"
navigator_backup "$good" ", \"lastError\": \"$(printf 'x\\"%.0s' {1..400})\""
run_navigator
check 'a very long lastError is cut without breaking the record' 'expected 250 characters' \
  "$(ok test "$(nav_record disk '.newest.lastError | length')" = 250)"
navigator_backup "$good" ", \"lastError\": \"$(printf 'é%.0s' {1..400})\""
run_navigator
check 'a long lastError in another script is cut between characters' 'expected 250 whole characters' \
  "$(ok test "$(nav_record disk .newest.lastError)" = "$(printf 'é%.0s' {1..250})")"
printf '{"lastError": "disk full"}' >"$SANDBOX/navigator/latest.json"
run_navigator
check 'lastError is kept when Navigator has no good backup to name' 'expected the error in the failure record' \
  "$([[ "$(nav_record disk '"\(.lastAttempt.outcome) \(.newest.createdAt) \(.newest.lastError)"')" == 'failure null disk full' ]] && echo 0 || echo 1)"

# restore-db.sh takes this backup before an undo. A restore of ours never writes, deletes or records there.
grep -Fq -- '--label "premigrate-prerestore-undo-$(j_get id)"' "$(dirname "$BACKUP")/restore-db.sh"
check 'restore-db.sh still uses the label the next check is about' 'the label changed' "$?"
prepare_navigator; navigator_backup 20261208T100000Z
NAV_KEEP=1 run_navigator
navigator_backup "$good"
before="$(nav_record disk .)"
NAV_KEEP=1 run_navigator --label premigrate-prerestore-undo-20261209T100000Z
check 'the backup before an undo leaves navigator/ alone' "found: $(nav_names "$SANDBOX/disk")" \
  "$([[ $EXIT == 0 && "$(nav_names "$SANDBOX/disk") $(nav_names "$USB")" == 'navigator-20261208T100000Z.tar.gz.age navigator-20261208T100000Z.tar.gz.age' &&
    "$(nav_record disk .)" == "$before" ]] && compgen -G "$SANDBOX/disk/premigrate/*undo*.dump.age" >/dev/null && echo 0 || echo 1)"
NAV_KEEP=1 run_navigator --label premigrate-v1.2.3
check 'the backup before an update does copy it' "found: $(nav_names "$SANDBOX/disk")" \
  "$(ok test "$(nav_names "$SANDBOX/disk")" = "navigator-$good.tar.gz.age")"

# ⚑ Learners' names and marks stay in the school: never to a remote such as Google Drive, never off-site.
prepare_navigator; navigator_backup "$good"
NAV_REMOTE=drive:backups run_navigator
check "a Google Drive remote gets our backup and never Navigator's" 'expected the disk copy only' \
  "$([[ $EXIT == 0 && "$(nav_names "$SANDBOX/disk")" == "navigator-$good.tar.gz.age" && ! -e "$SANDBOX/repo/out/ops/backup/remote/navigator.json" ]] &&
    compgen -G "$SANDBOX/cloud/backups/daily/*.dump.age" >/dev/null && [[ -z "$(find "$SANDBOX/cloud" -iname '*navigator*')" ]] &&
    ! grep '^rclone' "$SANDBOX/calls" | grep -qi navigator && echo 0 || echo 1)"
offsite_stub() {
  mkdir -p "$SANDBOX/home/.config/rclone/lesson3-offsite"
  : >"$SANDBOX/home/.config/rclone/lesson3-offsite/11111111-1111-1111-1111-111111111111.conf"
  mv "$SANDBOX/home/bin/rclone" "$SANDBOX/home/bin/rclone-stub"
  # The off-site calls put global flags first. Drop them and use the cloud folder as the store.
  cat >"$SANDBOX/home/bin/rclone" <<'EOF'
#!/usr/bin/env bash
while [[ ! "$1" =~ ^(lsf|cat|copy|copyto|mkdir|delete|deletefile)$ ]]; do shift; done
exec rclone-stub "${@/kenya-lessons:/drive:store}"
EOF
  chmod +x "$SANDBOX/home/bin/rclone"
}
prepare_navigator; navigator_backup "$good"
offsite_stub
TEST_ONLINE=1 run_navigator --offsite-now
check "an off-site run never sends or reads Navigator's file" "$OUTPUT" \
  "$([[ $EXIT == 0 && -z "$(find "$SANDBOX/cloud" "$SANDBOX/disk" "$SANDBOX/repo" -iname '*navigator*' 2>/dev/null)" && "$CALLS" != *navigator* ]] &&
    compgen -G "$SANDBOX/cloud/store/daily/*.dump.age" >/dev/null && echo 0 || echo 1)"

for fault in none navigator; do
  prepare_navigator; navigator_backup "$good"
  [[ "$fault" == none ]] || rm "$SANDBOX/navigator/navigator-$good.tar.gz"
  # The drive is gone after this, so note what it held.
  printf '#!/usr/bin/env bash\nls "%s/navigator" >>"%s/at-eject" 2>/dev/null || true\n' "$USB" "$SANDBOX" >"$SANDBOX/home/bin/udisksctl"
  chmod +x "$SANDBOX/home/bin/udisksctl"
  run_navigator --browser
  expected="navigator-$good.tar.gz.age"$'\n'"navigator-$good.tar.gz.age.sha256"; [[ "$fault" == none ]] || expected=''
  check "Back up to USB (Navigator fault: $fault): the drive has Navigator's copy before it is removed" "at eject: $(cat "$SANDBOX/at-eject")" \
    "$([[ $EXIT == 0 && "$(sort -u "$SANDBOX/at-eject")" == "$expected" ]] && grep -qx $'result\tusb' "$SANDBOX/receipt" && own_success usb && echo 0 || echo 1)"
done

# The hourly timer looks for a new Navigator file, also when none of our own backups is due.
run_hourly() { NAV_REMOTE="${1-$USB}" run_navigator --if-due; }
prepare_hourly() {
  prepare_timer
  USB="$SANDBOX/usb/lesson3-backups"
  mkdir -p "$SANDBOX/navigator" "$USB"
  : >"$USB/.lesson3-backup-volume"
  for stream in daily weekly monthly; do set_due_record "$stream" '2026-12-09T21:00:00Z'; done
  printf '11111111-1111-1111-1111-111111111111\n' | tee "$SANDBOX/disk/.lesson3-installation" >"$USB/.lesson3-installation"
}
prepare_hourly
run_hourly
check 'hourly, without Navigator: nothing is asked of the database' 'expected no docker call' \
  "$([[ $EXIT == 0 && "$CALLS" != *docker* && "$(nav_record disk .lastAttempt.outcome)" == notInstalled ]] && echo 0 || echo 1)"
navigator_backup "$good"
run_hourly
navigator_backup 20261209T140000Z
run_hourly
check "hourly: each new Navigator file is copied though our own backup is not due" 'expected two copies and no dump' \
  "$([[ $EXIT == 0 && "$CALLS" != *pg_dump* && "$(nav_names "$SANDBOX/disk")" == "navigator-$good.tar.gz.age navigator-20261209T140000Z.tar.gz.age" &&
    "$(nav_names "$USB")" == "$(nav_names "$SANDBOX/disk")" ]] && echo 0 || echo 1)"
cp "$SANDBOX/repo/out/ops/backup/disk/daily.json" "$SANDBOX/daily-before"
navigator_backup 20261209T150000Z
rm "$SANDBOX/navigator/navigator-20261209T150000Z.tar.gz"
run_hourly
check "hourly: Navigator's failure changes neither the exit status nor our own record" 'expected exit 0 and an identical record' \
  "$([[ $EXIT == 0 && "$(nav_record disk .lastAttempt.outcome)" == failure ]] && cmp -s "$SANDBOX/daily-before" "$SANDBOX/repo/out/ops/backup/disk/daily.json" && echo 0 || echo 1)"
navigator_backup 20261209T160000Z
run_hourly "$SANDBOX/usb/away"
check 'hourly, USB drive away: neutral for USB, and the last copy is kept in its record' 'expected notConnected with the newest file known' \
  "$([[ $EXIT == 0 && "$(nav_record usb '"\(.lastAttempt.outcome) \(.lastSuccess.filename) \(.newest.createdAt)"')" == \
    'notConnected navigator-20261209T140000Z.tar.gz.age 2026-12-09T16:00:00Z' && "$(nav_record disk .lastAttempt.outcome)" == success &&
    ! -e "$SANDBOX/usb/away" ]] && echo 0 || echo 1)"
navigator_backup 20261209T170000Z
printf '22222222-2222-2222-2222-222222222222\n' >"$USB/.lesson3-installation"
before="$(nav_names "$USB")"
run_hourly
check "hourly: another school's drive never receives Navigator's file" 'expected a destination failure and an unchanged drive' \
  "$([[ $EXIT == 0 && "$(nav_record usb .lastAttempt.stage)" == destination && "$(nav_names "$USB")" == "$before" ]] && echo 0 || echo 1)"
prepare_hourly; navigator_backup "$good"
offsite_stub
TEST_ONLINE=1 run_hourly
check "hourly, with an off-site copy due: Navigator's file reaches the disk and USB, never the store" "$OUTPUT" \
  "$([[ $EXIT == 0 && "$(nav_names "$SANDBOX/disk")" == "navigator-$good.tar.gz.age" && "$(nav_names "$USB")" == "navigator-$good.tar.gz.age" &&
    -z "$(find "$SANDBOX/cloud" "$SANDBOX/repo/out/ops/backup/offsite" -iname '*navigator*')" ]] &&
    compgen -G "$SANDBOX/cloud/store/daily/*.dump.age" >/dev/null && compgen -G "$SANDBOX/cloud/store/monthly/*.dump.age" >/dev/null &&
    ! grep '^rclone' "$SANDBOX/calls" | grep -qi navigator && echo 0 || echo 1)"

fi
# ── Moving another installation's backups aside (issue 1384) ──────────────────────────────────────
#
# Manage's button. Every file must still be there afterwards, the place must be one the next backup can use, and
# a move that stops half way must leave the place refused. Manage shows the button by the refusal's text (pinned
# above, matched by MARKED_FOR_ANOTHER in app/src/lib/backupStatus.ts).
prepare_move() {
  prepare_case
  USB="$SANDBOX/usb/lesson3-backups"; DISK="$SANDBOX/disk"; TODAY="$(/usr/bin/date +%F)"
  echo 12345678-1234-1234-1234-123456789abc >"$SANDBOX/usb-uuid"
  mkdir -p "$USB" "$DISK"
  # Matched against the new name of a rename: FAIL_RENAME stops there, CUT_AFTER does it and then kills the
  # script at once, like a power cut. FAIL_FIND makes the folder unreadable.
  cat >"$SANDBOX/home/bin/perl" <<'EOF'
#!/usr/bin/env bash
if [[ -n "${FAIL_RENAME:-}" && "${!#}" == $FAIL_RENAME ]]; then echo 'rename: Input/output error' >&2; exit 5; fi
if [[ -n "${CUT_AFTER:-}" && "${!#}" == $CUT_AFTER ]]; then /usr/bin/perl "$@"; kill -KILL "$PPID"; exit 5; fi
exec /usr/bin/perl "$@"
EOF
  cat >"$SANDBOX/home/bin/find" <<'EOF'
#!/usr/bin/env bash
[[ "${FAIL_FIND:-0}" == 0 ]] || exit 1
exec /usr/bin/find "$@"
EOF
  chmod +x "$SANDBOX/home/bin/"{perl,find}
}
old_place() { # folder — another installation's backups, with a hidden file, a link and an awkward name
  mkdir -p "$1"/{daily,weekly,files,navigator}
  printf '%s\n' "$FOREIGN_ID" >"$1/.lesson3-installation"
  printf 'old daily' >"$1/daily/lesson3-20200101T000000Z.dump.age"
  printf 'old weekly' >"$1/weekly/lesson3-20200101T000000Z-weekly.dump.age"
  printf 'old pool' >"$1/files/$ORPHAN.age"
  printf 'other keys' >"$1/files/.recipients"
  printf 'old marks' >"$1/navigator/navigator-20200101T000000Z.tar.gz.age"
  printf -- '-----BEGIN AGE ENCRYPTED FILE-----\nold key' >"$1/school-recovery-key.age"
  printf 'hidden' >"$1/.staged"
  printf 'kept too' >"$1/a name with "$'\n'"a line break"
}
usb_place() { old_place "$USB"; : >"$USB/.lesson3-backup-volume"; }
our_key() { mkdir -p "$DISK"; cp "$OUR_KEY" "$DISK/school-recovery-key.age"; }
# Setup has made a password-locked key for the school recipient that run_backup_db configures.
setup_receipt() { # optional fingerprint field, omitted by older setup, and optional recipient
  mkdir -p "$SANDBOX/repo/out/ops"
  local field=''
  if [[ -n "${1-$OUR_HASH}" ]]; then field=",\"keySha256\":\"${1-$OUR_HASH}\""; fi
  printf '{"version":1,"installationId":"%s","recipient":"%s"%s}\n' \
    "$THIS_ID" "${2:-age1school}" "$field" >"$SANDBOX/repo/out/ops/backup-setup.json"
}
tree() { (cd "$1" && /usr/bin/find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) 2>&1; }
top() { ls -A "$1" | LC_ALL=C sort | paste -sd' ' -; }
run_backup_db() { # backup-db.sh arguments
  env -i TMPDIR="$SANDBOX/tmp" HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" PATH="$SANDBOX/home/bin:/usr/bin:/bin" \
    BACKUP_DISK_DIR="$DISK" BACKUP_RCLONE_REMOTE="${MOVE_REMOTE-$USB}" BACKUP_AGE_RECIPIENT=age1ares \
    BACKUP_AGE_RECIPIENT_SCHOOL="${MOVE_SCHOOL-age1school}" BACKUP_NAVIGATOR_TEST_SYS="$SANDBOX/sys" \
    BACKUP_NAVIGATOR_TEST_DIR="$SANDBOX/navigator" \
    LOCK_HELD="${LOCK_HELD:-0}" FAIL_RENAME="${FAIL_RENAME:-}" CUT_AFTER="${CUT_AFTER:-}" FAIL_FIND="${FAIL_FIND:-0}" \
    timeout 60 bash "$BACKUP" "$@" >"$SANDBOX/output" 2>&1
  EXIT=$?; CALLS="$(cat "$SANDBOX/calls")"; OUTPUT="$(cat "$SANDBOX/output")"
}
code() {
  if [[ -n "${3-}" ]]; then printf '%s\n%s\n%s\n' "$1" "$2" "$3"
  else printf '%s\n%s\n' "$1" "$2"; fi | sha256sum | cut -d' ' -f1
} # folder installation-id [USB volume UUID]
run_move() { # place [folder] [installation-id] — asks as Manage does after it showed that folder's refusal
  local folder="$DISK"
  local volume=''
  [[ "$1" != usb ]] || { folder="$USB"; volume=12345678-1234-1234-1234-123456789abc; }
  run_backup_db --move-old "$1" "$(code "${2:-$folder}" "${3:-$FOREIGN_ID}" "$volume")"
}
last_reason() { jq -r '.lastAttempt.reason // "none"' "$SANDBOX/repo/out/ops/backup/$1/daily.json"; }
records_empty() { # places
  local place
  for place; do
    jq -e '.version == 2 and .lastSuccess == null and .lastAttempt == null and .history == []' \
      "$SANDBOX/repo/out/ops/backup/$place/daily.json" >/dev/null || return 1
    [[ ! -e "$SANDBOX/repo/out/ops/backup/$place/navigator.json" ]] || return 1
  done
}

# A configured school key can be on disk before setup publishes its receipt. The same refusal applies
# to any file at that path, so the default suite can exercise it without age.
for receipt in missing different-recipient; do
  for kind in disk usb; do
    prepare_move; old_place "$DISK"; usb_place
    key="$DISK/school-recovery-key.age"
    if [[ "${1:-}" == --move-aside ]]; then cp -- "$2" "$key" || exit 1; fi
    if [[ "$receipt" == different-recipient ]]; then
      setup_receipt "$(sha256sum <"$key" | cut -d' ' -f1)" age1other
    fi
    before_disk="$(tree "$DISK")"; before_usb="$(tree "$USB")"
    run_move "$kind"
    check "move, $kind: a configured school key with a $receipt setup receipt stays in place" 'expected exit 15, no archive and no changes' \
      "$([[ $EXIT == 15 && "$OUTPUT" == *'no matching setup receipt'* &&
        "$(tree "$DISK")" == "$before_disk" && "$(tree "$USB")" == "$before_usb" ]] &&
        ! compgen -G "$DISK-old*" >/dev/null && ! compgen -G "$USB-old*" >/dev/null && echo 0 || echo 1)"
  done
done

# An interrupted setup move still has this school's installation marker. Normal backups
# must leave the USB files alone whether the cut came before or after the marker moved.
for marker in present moved; do
  prepare_move; usb_place
  printf '%s\n' "$THIS_ID" >"$USB/.lesson3-installation"
  printf '%064d\n' 0 >"$USB/.lesson3-setup-moving"
  if [[ "$marker" == moved ]]; then rm -- "$USB/.lesson3-installation"; fi
  before_usb="$(tree "$USB")"
  MOVE_SCHOOL='' run_backup_db
  check "setup move: a normal backup leaves the USB alone with marker $marker" 'expected the setup refusal and no changes' \
    "$([[ $EXIT != 0 && "$(last_reason usb)" == *'Backup setup is moving the earlier backups aside'* &&
      "$(tree "$USB")" == "$before_usb" ]] && echo 0 || echo 1)"
done

# This interruption needs no school key, so it runs without Docker as well as in backup_store.
prepare_move
: >"$USB/.lesson3-backup-volume"
MOVE_SCHOOL='' run_backup_db
check 'before the interrupted move: a backup fills the records' 'expected a successful backup' "$EXIT"
usb_place; before_usb="$(tree "$USB")"
records="$SANDBOX/repo/out/ops/backup/usb"
MOVE_SCHOOL='' run_backup_db
# Leave a previous Navigator copy on record, too.
sed -i 's/"lastSuccess": null/"lastSuccess": {"filename": "navigator-20200101T000000Z.tar.gz.age"}/' "$records/navigator.json"
archived="$USB-old-$TODAY"
MOVE_SCHOOL='' CUT_AFTER='*/../lesson3-backups-old-*/.lesson3-installation' run_move usb
check 'power cut after the marker moved: the old records are already reset' 'expected empty records and the unfinished flag' \
  "$([[ $EXIT == 137 && -f "$archived/.lesson3-moving" && ! -e "$USB/.lesson3-installation" ]] && records_empty usb && echo 0 || echo 1)"
MOVE_SCHOOL='' run_backup_db
new_name="$(jq -r .lastSuccess.filename "$records/daily.json")"
check 'backup after the cut: it claims the place and records only the new backup' 'expected one archive and one history entry' \
  "$([[ $EXIT == 0 && "$(cat "$USB/.lesson3-installation")" == "$THIS_ID" && "$(archive_names "$USB/daily")" == "$new_name" ]] &&
    jq -e '.lastAttempt.outcome == "success" and .history == [.lastSuccess.coversUntil]' "$records/daily.json" >/dev/null &&
    jq -e '.lastSuccess == null' "$records/navigator.json" >/dev/null && echo 0 || echo 1)"
records_after_backup="$(tree "$records")"
MOVE_SCHOOL='' run_move usb
check 'retry after the backup: finishes the move without touching its records' 'expected exit 0, one dated folder and no flag' \
  "$([[ $EXIT == 0 && "$OUTPUT" == *'already moved'* && "$(tree "$records")" == "$records_after_backup" &&
    "$(tree "$archived")" == "$before_usb" && "$(top "$SANDBOX/usb")" == "lesson3-backups lesson3-backups-old-$TODAY" ]] && echo 0 || echo 1)"

if [[ "${1:-}" == --move-aside ]]; then
OUR_KEY="${2:-}"; OTHER_KEY="${3:-}"
[[ -s "$OUR_KEY" && -s "$OTHER_KEY" ]] || { echo 'The move-aside tests need two password-locked keys from age.' >&2; exit 1; }
OUR_HASH="$(sha256sum <"$OUR_KEY" | cut -d' ' -f1)"

prepare_move
old_place "$DISK"; usb_place; our_key; setup_receipt
before_disk="$(tree "$DISK")"; before_usb="$(tree "$USB")"
run_backup_db
check 'before a move: both places are refused for their marker' 'expected the marker reason on both' \
  "$([[ $EXIT -ne 0 && "$(last_reason disk)" == *'belongs to another installation (its ID'* && "$(last_reason usb)" == *'belongs to another installation (its ID'* ]] && echo 0 || echo 1)"
# Manage makes its code from this text, as here.
reason_code="$(last_reason usb | sed -nE 's/^Backup folder (.+) belongs to another installation \(its ID ([0-9a-f-]{36}), .*USB volume ([0-9a-f-]{8,64})\).*/\1\n\2\n\3/p' | sha256sum | cut -d' ' -f1)"
before_usb="$(tree "$USB")"
echo aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa >"$SANDBOX/usb-uuid"
run_backup_db --move-old usb "$reason_code"
check 'move, USB: a different drive at the same path is refused' 'expected exit 14 and no change' \
  "$([[ $EXIT == 14 && "$(tree "$USB")" == "$before_usb" ]] && echo 0 || echo 1)"
echo 12345678-1234-1234-1234-123456789abc >"$SANDBOX/usb-uuid"
run_backup_db --move-old usb "$reason_code"
check 'move, USB: a real school key lets every file move to the dated folder on the same drive' 'expected exit 0 and the same files' \
  "$([[ $EXIT == 0 && "$(tree "$USB-old-$TODAY")" == "$before_usb" && "$(top "$SANDBOX/usb")" == "lesson3-backups lesson3-backups-old-$TODAY" ]] && echo 0 || echo 1)"
check "move, USB: the drive keeps its sentinel and gets this server's locked key" 'expected only those two' \
  "$([[ "$(top "$USB")" == '.lesson3-backup-volume school-recovery-key.age' ]] && cmp -s "$OUR_KEY" "$USB/school-recovery-key.age" && echo 0 || echo 1)"
check 'move, USB: the disk is not touched' 'expected the same disk' "$(ok test "$(tree "$DISK")" = "$before_disk")"
run_move disk
check 'move, disk: a real school key lets every file move to the dated folder beside it' 'expected exit 0 and the same files' \
  "$([[ $EXIT == 0 && "$(tree "$DISK-old-$TODAY")" == "$before_disk" ]] && echo 0 || echo 1)"
check "move, disk: the place is empty but for this server's locked key" 'expected only the key' \
  "$([[ "$(top "$DISK")" == school-recovery-key.age ]] && cmp -s "$OUR_KEY" "$DISK/school-recovery-key.age" && echo 0 || echo 1)"
check 'move: the records no longer speak of the moved backups or the refusal' 'expected empty records' "$(ok records_empty disk usb)"
check 'move: nothing is dumped, copied or deleted by rclone' 'expected no such call' \
  "$([[ "$CALLS" != *pg_dump* && "$CALLS" != *'rclone copy'* && "$CALLS" != *'rclone delete'* ]] && echo 0 || echo 1)"
run_backup_db
check 'after a move: the next backup marks both places for this installation' 'expected success and this ID' \
  "$([[ $EXIT == 0 && "$(cat "$DISK/.lesson3-installation" "$USB/.lesson3-installation")" == "$THIS_ID"$'\n'"$THIS_ID" &&
    $(archive_names "$DISK/daily" | wc -l) == 1 && $(archive_names "$USB/daily" | wc -l) == 1 ]] && echo 0 || echo 1)"
check 'after a move: the next backup leaves the old ones alone' 'expected the same files' \
  "$([[ "$(tree "$DISK-old-$TODAY")" == "$before_disk" && "$(tree "$USB-old-$TODAY")" == "$before_usb" ]] && echo 0 || echo 1)"
run_move disk
check 'after a move and a backup: the same page can move nothing more' 'expected 14 and the new backup in place' \
  "$([[ $EXIT == 14 && $(archive_names "$DISK/daily" | wc -l) == 1 ]] && echo 0 || echo 1)"
printf '%s\n' "$FOREIGN_ID" >"$DISK/.lesson3-installation"
run_move disk
check 'move: a second one on the same day gets its own folder' 'expected -2, and the first one unchanged' \
  "$([[ $EXIT == 0 && "$(cat "$DISK-old-$TODAY-2/.lesson3-installation")" == "$FOREIGN_ID" && "$(tree "$DISK-old-$TODAY")" == "$before_disk" ]] && echo 0 || echo 1)"

# On a school image the folder above is /var/lib, where the backup login cannot write. The backup service keeps a
# folder there for it. The old backups must never stay inside the active folder.
if [[ "$EUID" -ne 0 ]]; then
  for beside in none link folder; do
    prepare_move; DISK="$SANDBOX/lib/lesson3-backups"; old_place "$DISK"; our_key; setup_receipt
    before_disk="$(tree "$DISK")"
    case "$beside" in
      link) mkdir "$SANDBOX/elsewhere"; ln -s "$SANDBOX/elsewhere" "$DISK-old" ;;
      folder) mkdir "$DISK-old" ;;
    esac
    chmod 0555 "$SANDBOX/lib"
    MOVE_REMOTE='' run_move disk
    if [[ "$beside" != folder ]]; then
      check "move, folder above not writable, beside it: $beside: left to a technician" 'expected 16, the folder in the log and no change' \
        "$([[ $EXIT == 16 && "$OUTPUT" == *"needs the folder $DISK-old"* && "$(tree "$DISK")" == "$before_disk" ]] && echo 0 || echo 1)"
    else
      check 'move, folder above not writable: every file is in a dated folder in the one beside it' 'expected exit 0 and the same files' \
        "$([[ $EXIT == 0 && "$(tree "$DISK-old/$TODAY")" == "$before_disk" && "$(top "$DISK")" == school-recovery-key.age ]] && echo 0 || echo 1)"
      MOVE_REMOTE='' run_backup_db
      check 'move, folder above not writable: the next backup uses the place and leaves the old ones' 'expected success' \
        "$([[ $EXIT == 0 && "$(cat "$DISK/.lesson3-installation")" == "$THIS_ID" && "$(tree "$DISK-old/$TODAY")" == "$before_disk" ]] && echo 0 || echo 1)"
      printf '%s\n' "$FOREIGN_ID" >"$DISK/.lesson3-installation"
      MOVE_REMOTE='' run_move disk
      check 'move, folder above not writable: an earlier set stays as it is' 'expected two folders side by side' \
        "$([[ $EXIT == 0 && "$(top "$DISK-old")" == "$TODAY $TODAY-2" && "$(tree "$DISK-old/$TODAY")" == "$before_disk" ]] && echo 0 || echo 1)"
    fi
    chmod 0755 "$SANDBOX/lib"
  done
fi

# Refused places: nothing may change.
for marker in "$THIS_ID" 'not an installation ID' ''; do
  prepare_move; old_place "$DISK"
  if [[ -n "$marker" ]]; then printf '%s\n' "$marker" >"$DISK/.lesson3-installation"; else rm "$DISK/.lesson3-installation"; fi
  before_disk="$(tree "$DISK")"
  run_move disk "$DISK" "${marker:-$FOREIGN_ID}"
  check "move: refused with the marker '$marker'" 'expected 14, no change and no record' \
    "$([[ $EXIT == 14 && "$(tree "$DISK")" == "$before_disk" && -z "$(compgen -G "$DISK-old*")" && ! -e "$SANDBOX/repo/out/ops/backup/disk/daily.json" ]] && echo 0 || echo 1)"
done
prepare_move; old_place "$SANDBOX/cloud/backups"; before_cloud="$(tree "$SANDBOX/cloud")"
for place in remote usb offsite ''; do
  MOVE_REMOTE=drive:backups run_backup_db --move-old "$place" "$(code drive:backups "$FOREIGN_ID")"
  check "move: an online place is refused (asked as '$place')" 'expected 14 and no rclone call' \
    "$([[ $EXIT == 14 && "$CALLS" != *rclone* && "$(tree "$SANDBOX/cloud")" == "$before_cloud" ]] && echo 0 || echo 1)"
done
prepare_move; old_place "$DISK"; before_disk="$(tree "$DISK")"
LOCK_HELD=1 run_move disk
check 'move: refused while a backup is running' 'expected 75 at once and no change' \
  "$([[ $EXIT == 75 && "$(tree "$DISK")" == "$before_disk" && "$CALLS" != *'flock -w'* ]] && echo 0 || echo 1)"
prepare_move; old_place "$USB"; before_usb="$(tree "$USB")"
run_move usb
check 'move, USB: a folder without the drive sentinel is not touched' 'expected a failure and no change' \
  "$([[ $EXIT == 1 && "$(tree "$USB")" == "$before_usb" ]] && echo 0 || echo 1)"
: >"$USB/.lesson3-backup-volume"; run_backup_db; reason="$(last_reason usb)"
mv "$USB" "$SANDBOX/away"
run_move usb
check 'move, USB drive away: said so, and the refusal stays on record' 'expected 10 and the same reason' \
  "$([[ $EXIT == 10 && "$reason" == *'belongs to another'* && "$(last_reason usb)" == "$reason" ]] && echo 0 || echo 1)"

# The request is for one refusal: its folder and its marker. Anything else there now is left alone.
OTHER_ID=33333333-3333-3333-3333-333333333333
prepare_move; usb_place; run_backup_db
printf '%s\n' "$OTHER_ID" >"$USB/.lesson3-installation"; before_usb="$(tree "$USB")"
run_move usb
check 'move, USB: another drive plugged in at the same path is left alone' 'expected 14 and no change' \
  "$([[ $EXIT == 14 && "$(tree "$USB")" == "$before_usb" && "$(last_reason usb)" == *"$FOREIGN_ID"* ]] && echo 0 || echo 1)"
prepare_move; old_place "$DISK"; old_place "$DISK/before-setup"; before_disk="$(tree "$DISK")"
MOVE_SCHOOL='' run_move disk "$DISK/before-setup"
check "move, disk: the refusal of before-setup never moves the main folder" 'expected 14 and no change' \
  "$([[ $EXIT == 14 && "$(tree "$DISK")" == "$before_disk" ]] && echo 0 || echo 1)"
for bad in '' 0123 "$(code "$DISK" "$FOREIGN_ID" | tr 'a-f' 'A-F')x"; do
  run_backup_db --move-old disk "$bad"
  check "move, disk: a request without a proper code is refused ('$bad')" 'expected 14 and no change' \
    "$([[ $EXIT == 14 && "$(tree "$DISK")" == "$before_disk" ]] && echo 0 || echo 1)"
done
main_disk="$DISK"; DISK="$DISK/before-setup"; before_setup="$(tree "$DISK")"
MOVE_REMOTE='' MOVE_SCHOOL='' run_move disk
check 'move, before-setup: moved beside itself, and the main folder keeps its marker' 'expected exit 0 and the same files' \
  "$([[ $EXIT == 0 && "$(tree "$DISK-old-$TODAY")" == "$before_setup" && -z "$(top "$DISK")" && "$(cat "$main_disk/.lesson3-installation")" == "$FOREIGN_ID" ]] && echo 0 || echo 1)"

# ⚑ "disk" and "usb" are only what the settings say. Nothing is renamed on a network share or a network disk.
for kind in disk usb; do
  for storage in nas:/export //nas/backups backup@nas:/srv tmpfs 'sdc disk iscsi' 'nbd0 disk ' 'loop7 loop ' \
    $'dm-0 lvm \nsda disk sata\nrbd0 disk ' 'usb over ip'; do
    prepare_move; usb_place; old_place "$DISK"; our_key; before="$(tree "$SANDBOX/usb"; tree "$DISK")"
    case "$storage" in
      *disk*|*loop*|usb*)
        printf '/dev/test-layers\t%s\n' "$SANDBOX" >"$SANDBOX/mounted"
        if [[ "$storage" == usb* ]]; then
          sys_disk sdc platform/vhci_hcd.0/usb5/5-1/sdc; storage='sdc disk usb'
        fi
        printf '%s\n' "$storage" >"$SANDBOX/layers" ;;
      *) printf '%s\t%s\n' "$storage" "$SANDBOX" >"$SANDBOX/mounted" ;;
    esac
    run_move "$kind"
    check "move, $kind on ${storage//$'\n'/, }: nothing is moved" 'expected 16 and no change' \
      "$([[ $EXIT == 16 && "$(tree "$SANDBOX/usb"; tree "$DISK")" == "$before" && -z "$(compgen -G "$SANDBOX/*-old*")" ]] && echo 0 || echo 1)"
  done
done
prepare_move; usb_place; before="$(tree "$SANDBOX/usb")"
printf '/dev/test-disk\t%s\n' "$SANDBOX/usb" >"$SANDBOX/mounted"
run_move usb
check 'move, USB: a disk in the server is not a USB drive' 'expected 16 and no change' \
  "$([[ $EXIT == 16 && "$(tree "$SANDBOX/usb")" == "$before" ]] && echo 0 || echo 1)"

# The school's locked key. New USB backups are opened with the key beside them, so the other server's may not stay.
truncate_locked_key() { # cut the decoded bytes, then wrap in complete armor
  printf '%s\n' '-----BEGIN AGE ENCRYPTED FILE-----'
  sed '1d;$d' "$OUR_KEY" | base64 -d | perl -0777 -pe "$1" | base64 -w 64 || return 1
  printf '%s\n' '-----END AGE ENCRYPTED FILE-----'
}
damage_key() {
  local key="$DISK/school-recovery-key.age"
  rm -f "$key"
  case "$1" in
    link) cp "$OUR_KEY" "$SANDBOX/key"; ln -s "$SANDBOX/key" "$key" ;;
    empty) : >"$key" ;;
    tiny) printf '%s\n' '-----BEGIN AGE ENCRYPTED FILE-----' >"$key" ;;
    non-armored) sed '1d;$d' "$OUR_KEY" | base64 -d >"$key" || exit 1 ;;
    no-end) sed '$d' "$OUR_KEY" >"$key" ;;
    invalid-base64) sed '$i !' "$OUR_KEY" >"$key" ;;
    inside-header) truncate_locked_key 's/^--- .*//ms' >"$key" || exit 1 ;;
    after-mac) truncate_locked_key 's/(^--- [^\n]*\n).*/$1/ms' >"$key" || exit 1 ;;
    one-byte) truncate_locked_key 's/(^--- [^\n]*\n.).*/$1/ms' >"$key" || exit 1 ;;
    tail-cut) truncate_locked_key 'substr($_, -10, 10, "")' >"$key" || exit 1 ;;
    different-key) cp "$OTHER_KEY" "$key" ;;
  esac
}
for problem in missing link empty tiny non-armored no-end invalid-base64 inside-header after-mac one-byte tail-cut different-key; do
  for kind in usb disk; do
    prepare_move; usb_place; old_place "$DISK"; setup_receipt
    damage_key "$problem"
    run_backup_db
    before="$(tree "$SANDBOX/usb"; tree "$DISK")"
    run_move "$kind"
    check "move, $kind: the school's locked key is $problem: nothing is moved" 'expected 15, no change and the refusal on record' \
      "$([[ $EXIT == 15 && "$(tree "$SANDBOX/usb"; tree "$DISK")" == "$before" && "$(last_reason "$kind")" == *'belongs to another'* ]] &&
        ! compgen -G "$DISK-old*" >/dev/null && ! compgen -G "$USB-old*" >/dev/null && echo 0 || echo 1)"
  done
done

# An older setup receipt needs its first backup check to establish the fingerprint.
prepare_move; usb_place; our_key; setup_receipt ''
run_move usb
check 'legacy setup: the move needs a recorded fingerprint' 'expected exit 15' "$(ok test "$EXIT" = 15)"
run_backup_db
key_record="$SANDBOX/repo/out/ops/backup/school-key.json"
check 'legacy setup: a backup records the whole key' 'expected the key fingerprint and an unchanged setup receipt' \
  "$(jq -e --arg hash "$OUR_HASH" '.keySha256 == $hash and .observedSha256 == $hash' "$key_record" >/dev/null &&
    ! grep -q keySha256 "$SANDBOX/repo/out/ops/backup-setup.json" && echo 0 || echo 1)"
before_usb="$(tree "$USB")"
for problem in one-byte tail-cut different-key; do
  damage_key "$problem"
  run_backup_db
  check "legacy setup: backup reports $problem against the recorded fingerprint" 'expected the original fingerprint and a mismatch' \
    "$(jq -e --arg hash "$OUR_HASH" '.keySha256 == $hash and .observedSha256 != $hash' "$key_record" >/dev/null && echo 0 || echo 1)"
  run_move usb
  check "legacy setup: the move refuses $problem" 'expected exit 15 and the old backups in place' \
    "$([[ $EXIT == 15 && "$(tree "$USB")" == "$before_usb" ]] && echo 0 || echo 1)"
done
setup_receipt "$(sha256sum <"$OTHER_KEY" | cut -d' ' -f1)"
run_move usb
check 'a new setup receipt takes precedence over the legacy fingerprint' 'expected every file moved and the newly verified key copied' \
  "$([[ $EXIT == 0 && "$(tree "$USB-old-$TODAY")" == "$before_usb" ]] && cmp -s "$OTHER_KEY" "$USB/school-recovery-key.age" && echo 0 || echo 1)"

prepare_move; usb_place; setup_receipt ''
damage_key one-byte
before_usb="$(tree "$USB")"
run_backup_db
check 'legacy setup: a key with only one payload byte is never enrolled' 'expected neither fingerprint recorded' \
  "$(jq -e '.keySha256 == null and .observedSha256 == null' "$SANDBOX/repo/out/ops/backup/school-key.json" >/dev/null && echo 0 || echo 1)"
run_move usb
check 'legacy setup: the damaged unenrolled key is refused' 'expected exit 15 and no move' \
  "$([[ $EXIT == 15 && "$(tree "$USB")" == "$before_usb" ]] && echo 0 || echo 1)"
our_key
run_backup_db
run_move usb
check 'legacy setup: the matching whole key allows the move' 'expected every file moved and the key copied' \
  "$([[ $EXIT == 0 && "$(tree "$USB-old-$TODAY")" == "$before_usb" ]] && cmp -s "$OUR_KEY" "$USB/school-recovery-key.age" && echo 0 || echo 1)"
# Without a password-locked key there is none to put on the drive, and the other server's still may not stay.
for school in '' age1school; do
  prepare_move; usb_place; before_usb="$(tree "$USB")"
  MOVE_SCHOOL="$school" run_move usb
  check "move, USB: no locked key here (school key '$school'): the old key goes with its backups" 'expected exit 0 and only the sentinel' \
    "$([[ $EXIT == 0 && "$(top "$USB")" == .lesson3-backup-volume && "$(tree "$USB-old-$TODAY")" == "$before_usb" ]] && echo 0 || echo 1)"
done
prepare_move; old_place "$DISK"; before_disk="$(tree "$DISK")"
MOVE_REMOTE='' MOVE_SCHOOL='' run_move disk
check 'move, disk: before setup the old installation'"'"'s key goes too, so setup makes a new one' 'expected an empty place' \
  "$([[ $EXIT == 0 && -z "$(top "$DISK")" && "$(tree "$DISK-old-$TODAY")" == "$before_disk" ]] && echo 0 || echo 1)"

# A drive can come with anything on it, also a prepared folder for the move to carry on in.
for trap_name in .copy .lesson3-copy.AAAAAA .lesson3-backup-volume school-recovery-key.age .lesson3-installation daily .lesson3-moving folder; do
  for target in file missing; do
    prepare_move; usb_place; our_key; setup_receipt; before_usb="$(tree "$USB")"
    victim="$SANDBOX/victim"; [[ "$target" == missing ]] || printf 'mine' >"$victim"
    planted="$USB-old-$TODAY"
    if [[ "$trap_name" == folder ]]; then mkdir "$SANDBOX/elsewhere"; ln -s "$SANDBOX/elsewhere" "$planted"
    else
      mkdir "$planted"; printf '%s\n' "$FOREIGN_ID" >"$planted/.lesson3-moving"
      ln -sfn "$victim" "$planted/$trap_name"
    fi
    run_move usb
    check "move, USB: a link prepared as $trap_name to a $target is never written through" 'expected no change outside the drive' \
      "$(if [[ "$target" == missing ]]; then [[ ! -e "$victim" ]]; else [[ "$(cat "$victim")" == mine ]]; fi &&
        [[ -z "$(ls -A "$SANDBOX/elsewhere" 2>/dev/null)" ]] && echo 0 || echo 1)"
    case "$trap_name" in
      .copy|.lesson3-copy.*) expected=0 at="$planted" ;;
      .lesson3-moving|.lesson3-installation|folder) expected=0 at="$planted-2" ;;
      *) expected=1 at='' ;;
    esac
    check "move, USB: a link prepared as $trap_name to a $target: the old set is whole, or still refused" "expected exit $expected" \
      "$([[ $EXIT == "$expected" ]] && if [[ -n "$at" ]]; then [[ "$(tree "$at")" == "$before_usb" ]]
        else [[ "$(cat "$USB/.lesson3-installation")" == "$FOREIGN_ID" && "$(cat "$USB/daily/"*.age "$planted/daily/"*.age 2>/dev/null)" == 'old daily' ]]; fi && echo 0 || echo 1)"
  done
done

# Stopped half way: at one entry or another, at the marker, by an unreadable folder, by a name in the way.
for fault in daily weekly .lesson3-installation find collision other-key; do
  prepare_move; old_place "$DISK"; our_key; setup_receipt; before_disk="$(tree "$DISK")"
  MOVE_REMOTE='' run_backup_db
  FAIL_RENAME='' FAIL_FIND=0
  planted="$DISK-old-$TODAY"
  case "$fault" in
    find) FAIL_FIND=1 ;;
    collision) mkdir "$planted"; printf '%s\n' "$FOREIGN_ID" >"$planted/.lesson3-moving"; printf 'in the way' >"$planted/.staged" ;;
    other-key) mkdir "$planted"; printf '%s\n' "$FOREIGN_ID" >"$planted/.lesson3-moving"; printf 'in the way' >"$planted/school-recovery-key.age" ;;
    *) FAIL_RENAME="*/$fault" ;;
  esac
  MOVE_REMOTE='' run_move disk
  FAIL_RENAME='' FAIL_FIND=0
  check "move stopped by $fault: the place keeps its marker" 'expected a failure and the old marker' \
    "$([[ $EXIT == 1 && "$(cat "$DISK/.lesson3-installation")" == "$FOREIGN_ID" ]] && echo 0 || echo 1)"
  if [[ "$fault" == .lesson3-installation ]]; then
    check 'a failed marker rename: the records were already reset' 'expected empty records' "$(ok records_empty disk)"
  else
    check "move stopped by $fault: the refusal stays on record" 'expected the refusal' \
      "$([[ "$(last_reason disk)" == *'belongs to another'* ]] && echo 0 || echo 1)"
  fi
  MOVE_REMOTE='' run_backup_db
  check "move stopped by $fault: a backup still refuses the place" 'expected no new backup there' \
    "$([[ $EXIT -ne 0 && -z "$(/usr/bin/find "$DISK" "$planted" -name 'lesson3-2026*' 2>/dev/null)" ]] && echo 0 || echo 1)"
  case "$fault" in
    collision)
      check 'move stopped by collision: the file in the way is not replaced' 'expected both' \
        "$([[ "$(cat "$planted/.staged")" == 'in the way' && "$(cat "$DISK/.staged")" == hidden ]] && echo 0 || echo 1)"
      rm "$planted/.staged" ;;
    other-key)
      check 'move stopped by other-key: neither key is replaced' 'expected both' \
        "$([[ "$(cat "$planted/school-recovery-key.age")" == 'in the way' ]] && cmp -s "$OUR_KEY" "$DISK/school-recovery-key.age" && echo 0 || echo 1)"
      rm "$planted/school-recovery-key.age" ;;
  esac
  MOVE_REMOTE='' run_move disk
  check "move stopped by $fault: the next try finishes in one folder" 'expected every file together' \
    "$([[ $EXIT == 0 && "$(tree "$planted")" == "$before_disk" && ! -e "$planted-2" ]] && echo 0 || echo 1)"
done

# Power lost right after each step. The next try must finish the same set, also when the marker has already gone.
A="*/../lesson3-backups-old-*"
for cut in "$A/.lesson3-moving" "$A/.lesson3-backup-volume" "$A/daily" "$A/school-recovery-key.age" \
  '*/fd/9/school-recovery-key.age' "$A/.lesson3-installation"; do
  prepare_move; usb_place; our_key; setup_receipt; before_usb="$(tree "$USB")"
  run_backup_db
  CUT_AFTER="$cut" run_move usb
  check "power cut after $cut: the move was interrupted" 'expected the script killed' "$(ok test "$EXIT" = 137)"
  if [[ "$cut" == *.lesson3-installation ]]; then
    check 'power cut after the marker moved: it is no longer in the place' 'expected it in the dated folder' \
      "$([[ ! -e "$USB/.lesson3-installation" && -f "$USB-old-$TODAY/.lesson3-installation" ]] && echo 0 || echo 1)"
    run_move usb "$USB" "$OTHER_ID"
    check 'power cut after the marker moved: a request about other backups finishes nothing' 'expected 14 and empty records' \
      "$([[ $EXIT == 14 && -f "$USB-old-$TODAY/.lesson3-moving" ]] && records_empty usb && echo 0 || echo 1)"
  else
    check "power cut after $cut: the page still shows the refusal" 'expected the refusal on record' \
      "$([[ "$(last_reason usb)" == *'belongs to another'* ]] && echo 0 || echo 1)"
  fi
  run_move usb
  check "power cut after $cut: the next try finishes with one dated folder and empty records" 'expected every file, one folder and empty records' \
    "$([[ $EXIT == 0 && "$(tree "$USB-old-$TODAY")" == "$before_usb" && "$(top "$SANDBOX/usb")" == "lesson3-backups lesson3-backups-old-$TODAY" &&
      "$(top "$USB")" == '.lesson3-backup-volume school-recovery-key.age' ]] && cmp -s "$OUR_KEY" "$USB/school-recovery-key.age" && records_empty usb && echo 0 || echo 1)"
done
# The records cannot be written: say so, and let the next try do it.
prepare_move; old_place "$DISK"; our_key; setup_receipt; before_disk="$(tree "$DISK")"; MOVE_REMOTE='' run_backup_db
cat >"$SANDBOX/home/bin/mktemp" <<'EOF'
#!/usr/bin/env bash
[[ "${!#}" != */out/ops/backup/disk/* ]] || exit 1
exec /usr/bin/mktemp "$@"
EOF
chmod +x "$SANDBOX/home/bin/mktemp"
MOVE_REMOTE='' run_move disk
rm "$SANDBOX/home/bin/mktemp"
check 'move: records that cannot be reset are an error' 'expected a failure and the marker still in place' \
  "$([[ $EXIT == 1 && "$(cat "$DISK/.lesson3-installation")" == "$FOREIGN_ID" ]] && echo 0 || echo 1)"
MOVE_REMOTE='' run_move disk
check 'move: the next try resets them and finishes the same folder' 'expected every file moved and empty records' \
  "$([[ $EXIT == 0 && "$(tree "$DISK-old-$TODAY")" == "$before_disk" ]] && records_empty disk && echo 0 || echo 1)"
fi

echo
printf 'backup status: %d passed, %d failed\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]]
