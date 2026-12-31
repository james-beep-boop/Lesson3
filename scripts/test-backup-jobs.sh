#!/usr/bin/env bash
set -euo pipefail
real_age=0
if [[ "${1:-}" == --real-age ]]; then
  command -v age >/dev/null
  command -v age-keygen >/dev/null
  real_age=1
fi
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'chmod -R u+w -- "$tmp"; rm -rf -- "$tmp"' EXIT
export BACKUP_REPO_DIR="$tmp" BACKUP_DISK_DIR="$tmp/disk" BACKUP_BROWSER_CONTROL=1
export BACKUP_RCLONE_REMOTE=
mkdir -p "$tmp/scripts/school" "$tmp/scripts/lib" "$tmp/disk/daily"
cp "$here/school/backup-job.sh" "$tmp/scripts/school/"
cp "$here/lib.sh" "$tmp/scripts/"
cp "$here/lib/"backup-{common,password,destinations,offsite}.sh "$tmp/scripts/lib/"
backup=lesson3-20261130T070000Z.dump.age
id="disk/daily/$backup"
printf archive >"$tmp/disk/daily/$backup"
ln -s "$tmp/disk/daily/$backup" "$tmp/disk/daily/alias-20261130T070000Z.dump.age"
mkdir "$tmp/disk/daily/folder-20261130T070000Z.dump.age"
printf archive >"$tmp/disk/daily/not-a-dated-backup.dump.age"
printf archive >"$tmp/disk/daily/lesson3..old-20261130T070000Z.dump.age"
# Copies of Classroom Navigator's backup are not ours to list, check or restore.
navigator_copy="navigator-20261130T070000Z.tar.gz.age"
mkdir "$tmp/disk/navigator"
printf archive | tee "$tmp/disk/navigator/$navigator_copy" >"$tmp/disk/navigator/$backup"
printf '%s\n' '-----BEGIN AGE ENCRYPTED FILE-----' >"$tmp/disk/school-recovery-key.age"
secret='a school test password'
cat >"$tmp/scripts/backup-db.sh" <<'STUB'
#!/usr/bin/env bash
set -eu
if [[ "$1" == --move-old ]]; then
  [[ "$#" == 3 ]]
  printf '%s|%s|%s\n' "$2" "${BACKUP_DISK_DIR-unset}" "$3" >>"$BACKUP_REPO_DIR/moves"
  echo 'a message for the journal'
  if [[ "$BACKUP_DISK_DIR" == */before-setup ]]; then exit "${MOVE_BEFORE_SETUP_EXIT:-0}"; fi
  exit "${MOVE_EXIT:-0}"
fi
[[ "$#" == 1 && "$1" == --browser ]]
printf 'backup\n' >>"$BACKUP_REPO_DIR/calls"
printf '%s|%s\n' "${BACKUP_DISK_DIR-unset}" "${BACKUP_RCLONE_REMOTE-unset}" >>"$BACKUP_REPO_DIR/backup-places"
printf 'result\tdisk\n'
STUB
cat >"$tmp/scripts/restore-db.sh" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$1" in
  --status) [[ "$#" == 1 ]]; printf 'status\n' >>"$BACKUP_REPO_DIR/calls"; exit ;;
  --undo|--resume)
    [[ "$#" == 3 && "$2" == --browser-id && "$3" == 0123456789abcdef0123456789abcdef ]]
    if [[ "$1" == --undo ]]; then IFS= read -r typed; [[ "$typed" == undo ]]; fi
    printf '%s\n' "$1" >>"$BACKUP_REPO_DIR/calls"
    exit ;;
esac
[[ "$1" == --local-file && -r "$2" && "${2##*/}" == lesson3-20261130T070000Z.dump.age &&
  "$3" == --into && -r "$AGE_IDENTITY" ]]
if [[ -n "${EXPECTED_RESTORE_ROOT:-}" ]]; then
  [[ "$2" -ef "$EXPECTED_RESTORE_ROOT/daily/${2##*/}" &&
     "$AGE_IDENTITY" -ef "$EXPECTED_RESTORE_ROOT/school-recovery-key.age" &&
     "${2%/daily/*}/files" -ef "$EXPECTED_RESTORE_ROOT/files" ]]
fi
if [[ "$4" == lesson3_restore_check ]]; then
  [[ "$#" == 5 && "$5" == --discard-check ]]
else
  [[ "$#" == 9 && "$4" == lesson3 && "$5" == --force-prod && "$6" == --browser-id &&
    "$7" == 0123456789abcdef0123456789abcdef && "$8" == --backup-date && "$9" == 2026-11-30 ]]
fi
printf 'Enter passphrase: ' >/dev/tty
IFS= read -r answer </dev/tty
[[ "$answer" == 'a school test password' ]] || exit 1
# The PTY child and its parent shell are both visible in /proc while the password is in use.
for pid in "$$" "$PPID"; do
  ! grep -aFq -- "$answer" /proc/"$pid"/cmdline /proc/"$pid"/environ || exit 2
done
printf '%s\n' "$4" >>"$BACKUP_REPO_DIR/calls"
# Even raw restore output is private. This would expose a password if the wrapper printed its PTY.
printf '%s\n' "$answer"
exit "${CHECK_EXIT:-0}"
STUB
# systemd lists a request that exits non-zero as a failed job. Only a real failure may (#1382).
expect_exit() { # result, exit status
  local wanted=1
  case "$1" in
    busy|disk|listed|checked|moved|status-ready|restore-finished|setup-ready|usb-listed|set-up|time-set) wanted=0 ;;
  esac
  if [[ "$2" != "$wanted" ]]; then
    printf 'Wrong exit status for %s (expected %s, got %s)\n' "$1" "$wanted" "$2" >&2
    exit 1
  fi
}
run() {
  local expected="$1" status=0
  "$BASH" -x "$tmp/scripts/school/backup-job.sh" >"$tmp/output" 2>"$tmp/log" || status=$?
  if ! grep -qxF $'result\t'"$expected" "$tmp/output"; then
    printf 'Wrong job result (expected %s, exit %s)\n' "$expected" "$status" >&2
    exit 1
  fi
  if grep -Fq -- "$secret" "$tmp/output" "$tmp/log"; then
    printf 'The password escaped the private PTY.\n' >&2
    exit 1
  fi
  expect_exit "$expected" "$status"
}
school_key="age1$(printf 'k%.0s' {1..58})"
# Before setup there is no school key: Back up now keeps its ARES-only backups in their own disk
# folder, so setup can still use the backup places for the school key (#829).
run disk < <(printf 'backup-now\n')
BACKUP_AGE_RECIPIENT_SCHOOL="$school_key" run disk < <(printf 'backup-now\n')
[[ "$(cat "$tmp/backup-places")" == "$tmp/disk/before-setup|"$'\n'"$tmp/disk|" ]]
BACKUP_DISK_DIR="$tmp/no-disk-folder" run backup-failed < <(printf 'backup-now\n')
[[ "$(cat "$tmp/calls")" == $'backup\nbackup' ]]
: >"$tmp/calls"
run listed < <(printf 'list\n')
[[ "$(cat "$tmp/output")" == $'backup\t'"$id"$'\t7\nresult\tlisted' ]]
run checked < <(printf 'check %s\n%s\n' "$id" "$secret")
CHECK_EXIT=1 run check-failed < <(printf 'check %s\n%s\n' "$id" "$secret")
[[ "$(cat "$tmp/calls")" == $'lesson3_restore_check\nlesson3_restore_check' ]]

for frame in 'unknown\n' 'backup-now extra\n' 'list\nextra\n' 'l\000ist\n' \
  "check /tmp/$backup\n%s\n" "check disk/../$backup\n%s\n" \
  "check disk/daily/$backup extra\n%s\n" "check $id\n%s\nextra\n" \
  "check $id\n%s" "check $id\n%s\r\n" \
  "check disk/navigator/$navigator_copy\n%s\n" "check disk/navigator/$backup\n%s\n" \
  'check disk/daily/lesson3-20261130T080000Z.dump.age\n%s\n'; do
  run refused < <(printf '%b' "${frame//%s/$secret}")
done
run refused < <(printf 'check disk/daily/alias-20261130T070000Z.dump.age\n%s\n' "$secret")
BACKUP_BROWSER_CONTROL=0 run refused < <(printf 'backup-now\n')
(
  flock -n 9
  run busy < <(printf 'list\n')
) 9>"$tmp/out/ops/backup/.lock"
[[ "$(cat "$tmp/calls")" == $'lesson3_restore_check\nlesson3_restore_check' ]]
# Move old backups aside (#1384): only the server disk or the USB drive, and one answer for each way it can end.
# test-backup-status.sh checks the move itself with the real backup-db.sh.
code="$(printf 'a refusal' | sha256sum | cut -d' ' -f1)"
for frame in "move-old remote $code\n" "move-old offsite $code\n" 'move-old\n' 'move-old disk\n' "move-old /tmp $code\n" \
  "move-old disk usb $code\n" "move-old disk $code extra\n" "move-old disk $code\nextra\n" "move-old disk $code" \
  "move-old disk ${code}0\n" "move-old disk ${code%?}\n" "move-old disk ${code%?}/\n"; do
  run refused < <(printf '%b' "$frame")
done
BACKUP_BROWSER_CONTROL=0 run refused < <(printf 'move-old disk %s\n' "$code")
mkdir -p "$tmp/out/ops"
(
  flock -n 9
  run busy < <(printf 'move-old disk %s\n' "$code")
) 9>"$tmp/out/ops/.backup-browser.lock"
[[ ! -e "$tmp/moves" ]]
export BACKUP_AGE_RECIPIENT_SCHOOL="$school_key"
run moved < <(printf 'move-old disk %s\n' "$code")
[[ "$(cat "$tmp/output")" == $'result\tmoved' ]]
run moved < <(printf 'move-old usb %s\n' "$code")
for outcome in '10 drive-missing' '14 not-another' '15 key-missing' '16 move-by-hand' '75 busy' '1 move-failed'; do
  MOVE_EXIT="${outcome% *}" run "${outcome#* }" < <(printf 'move-old disk %s\n' "$code")
done
[[ "$(sort "$tmp/moves" | uniq -c | tr -s ' ')" == " 7 disk|$tmp/disk|$code"$'\n'" 1 usb|$tmp/disk|$code" ]]
# The folder backup-db.sh moves them into when the backup login cannot make one in /var/lib. systemd makes it.
grep -Fxq 'StateDirectory=lesson3-backups-old' "$(dirname "${BASH_SOURCE[0]}")/../deploy/school/lesson3-backup-jobs@.service"
# Before setup the refused place can be the folder Back up now uses then. It gets the same code, which names it.
unset BACKUP_AGE_RECIPIENT_SCHOOL
rm "$tmp/moves"
MOVE_EXIT=14 run not-another < <(printf 'move-old disk %s\n' "$code")
mkdir "$tmp/disk/before-setup"
MOVE_EXIT=14 run moved < <(printf 'move-old disk %s\n' "$code")
MOVE_EXIT=14 MOVE_BEFORE_SETUP_EXIT=14 run not-another < <(printf 'move-old disk %s\n' "$code")
MOVE_EXIT=14 MOVE_BEFORE_SETUP_EXIT=1 run move-failed < <(printf 'move-old disk %s\n' "$code")
MOVE_EXIT=14 run not-another < <(printf 'move-old usb %s\n' "$code")
[[ "$(grep -cFx "disk|$tmp/disk/before-setup|$code" "$tmp/moves")" == 3 ]]
rmdir "$tmp/disk/before-setup"
# The longest password the app sends (1024 bytes) reaches the restore; one byte more is refused.
long="$(printf 'p%.0s' {1..1024})"
run check-failed < <(printf 'check %s\n%s\n' "$id" "$long")
run refused < <(printf 'check %s\n%s\n' "$id" "${long}p")
[[ "$(cat "$tmp/calls")" == $'lesson3_restore_check\nlesson3_restore_check' ]]

: >"$tmp/calls"
run_id=0123456789abcdef0123456789abcdef
actor='22 416461'
run status-ready < <(printf 'status\n')
(
  flock -n 9
  run busy < <(printf 'status\n')
  run busy < <(printf 'restore %s %s %s\n%s\n2026-11-30\n' "$id" "$run_id" "$actor" "$secret")
) 9>"$tmp/out/ops/.backup-browser.lock"
run refused < <(printf 'restore %s %s %s\n%s\n2026-12-01\n' "$id" "$run_id" "$actor" "$secret")
# Reject malformed frames before recording a restore attempt.
for invalid_id in "disk/../$backup" "disk/unknown/$backup" 'disk/daily/lesson3..old-20261130T070000Z.dump.age'; do
  run refused < <(printf 'restore %s %s %s\n%s\n2026-11-30\n' "$invalid_id" "$run_id" "$actor" "$secret")
done
for invalid_password in '' "$secret"$'\r' "${long}p"; do
  run refused < <(printf 'restore %s %s %s\n%s\n2026-11-30\n' "$id" "$run_id" "$actor" "$invalid_password")
done
printf -v max_actor '61%.0s' {1..512}
for invalid_actor in '' '6' '6g' "${max_actor}61"; do
  run refused < <(printf 'resume %s %s 22 %s\n' "$run_id" "$run_id" "$invalid_actor")
done
if [[ -e "$tmp/out/ops/restore-browser.log" ]]; then
  printf 'A malformed restore request reached the audit log.\n' >&2
  exit 1
fi
run refused < <(printf 'restore disk/daily/missing-20261130T070000Z.dump.age %s %s\n%s\n2026-11-30\n' "$run_id" "$actor" "$secret")
BACKUP_BROWSER_CONTROL=0 run refused < <(printf 'restore %s %s %s\n%s\n2026-11-30\n' "$id" "$run_id" "$actor" "$secret")
run refused < <(printf 'undo %s %s %s\nUndo\n' "$run_id" "$run_id" "$actor")
[[ "$(cat "$tmp/calls")" == status ]]
(
  flock -n 9
  run busy < <(printf 'restore %s %s %s\n%s\n2026-11-30\n' "$id" "$run_id" "$actor" "$secret")
) 9>"$tmp/out/ops/backup/.lock"
grep -qF '"result":"busy"' "$tmp/out/ops/restore-browser-job.json"
run restore-finished < <(printf 'restore %s %s %s\n%s\n2026-11-30\n' "$id" "$run_id" "$actor" "$secret")
grep -qF "\"target\":\"$id\",\"actorId\":22,\"actorHex\":\"416461\"" "$tmp/out/ops/restore-browser-job.json"
run restore-finished < <(printf 'undo %s %s %s\nundo\n' "$run_id" "$run_id" "$actor")
run restore-finished < <(printf 'resume %s %s 22 %s\n' "$run_id" "$run_id" "$max_actor")
grep -qF "\"actorHex\":\"$max_actor\"" "$tmp/out/ops/restore-browser-job.json"
[[ "$(cat "$tmp/calls")" == $'status\nlesson3\n--undo\n--resume' ]]
if grep -Fq -- "$secret" "$tmp/out/ops/restore-browser.log" "$tmp/out/ops/restore-browser-job.json"; then
  printf 'The restore password was written to the audit.\n' >&2
  exit 1
fi

# Browser backup setup (#829) through the same socket script, with stubbed host tools. The
# installation folder is read-only, like a school image's root-owned /srv/lesson3.
school="$tmp/school"
media="$tmp/media/u"
# lib.sh puts $HOME/bin first on PATH, so the stubbed host tools live there.
bin="$tmp/home/bin"
mkdir -p "$school/scripts/school" "$school/scripts/lib" "$school/scripts/vendor" "$school/out/ops" \
  "$school/disk" "$bin" "$media"/{SCHOOLUSB,ROOTFOLDER,FAKEROOT,SATADISK,OTHERUSB/lesson3-backups,FULLUSB}
cp "$here/school/backup-job.sh" "$school/scripts/school/"
cp "$here/lib.sh" "$here/setup-school-backups.sh" "$school/scripts/"
cp "$here/backup-db.sh" "$school/scripts/backup-db-real.sh"
cp "$here/lib/"backup-{common,password,destinations,offsite}.sh "$school/scripts/lib/"
cp "$here/vendor/eff_large_wordlist.txt" "$school/scripts/vendor/"
installation=12345678-1234-4123-8123-123456789abc
other_installation=87654321-4321-4321-8321-cba987654321
printf '%s\n' "$other_installation" >"$media/OTHERUSB/lesson3-backups/.lesson3-installation"
ares="age1$(printf 'a%.0s' {1..58})"
cat >"$school/.env" <<ENV
POSTGRES_PASSWORD=not-a-real-secret
BACKUP_BROWSER_CONTROL=1
BACKUP_RCLONE_REMOTE=
BACKUP_DISK_DIR=$school/disk
BACKUP_AGE_RECIPIENT_SCHOOL=
ENV
chmod 0600 "$school/.env"
# Mount table: <mount point> <MAJ:MIN> <device> <mount ID> <UUID>. The root filesystem is 8:1, on a USB disk (a server
# that boots from USB), so only the root-filesystem check keeps FAKEROOT out of the drive list.
cat >"$tmp/mounts" <<MOUNTS
$media/SCHOOLUSB 8:17 /dev/sdb1 21 ABCD-0021
$media/FAKEROOT 8:1 /dev/sda1 22 ABCD-0022
$media/SATADISK 8:33 /dev/sdc1 23 ABCD-0023
$media/OTHERUSB 8:49 /dev/sdd1 24 ABCD-0024
$media/FULLUSB 8:65 /dev/sde1 25 ABCD-0025
MOUNTS

cat >"$bin/findmnt" <<'STUB'
#!/usr/bin/env bash
# findmnt -T <path> | -M <mount point>, -n, -r, -o <columns>. Like the real one, the table layout
# (no -r) pads MAJ:MIN; only raw output is safe to compare.
set -eu
mode='' path='' columns='' raw=0
while (($#)); do
  case "$1" in -T|-M) mode="$1"; path="$2"; shift ;; -o) columns="$2"; shift ;; --*) ;; -*r*) raw=1 ;; esac
  shift
done
[[ "$path" != /proc/self/fd/* ]] || path="$(readlink -f "$path")"
best='/ 8:1 /dev/sda1 20 ABCD-0020' size=0
while read -r mount majmin device mount_id uuid; do
  if [[ "$mode" == -M && "$path" == "$mount" ]] ||
    [[ "$mode" == -T && ( "$path" == "$mount" || "$path" == "$mount"/* ) && "${#mount}" -gt "$size" ]]; then
    best="$mount $majmin $device $mount_id $uuid"; size="${#mount}"
  fi
done <"$TEST_MOUNTS"
if [[ "$mode" == -M && "$size" == 0 ]]; then exit 1; fi
read -r mount majmin device mount_id uuid <<<"$best"
[[ "$raw" == 1 ]] || printf -v majmin '%-7s' "$majmin"
out=()
IFS=, read -ra wanted <<<"$columns"
for column in "${wanted[@]}"; do
  case "$column" in
    TARGET) out+=("$mount") ;; SOURCE) out+=("$device") ;; FSTYPE) out+=(vfat) ;;
    MAJ:MIN) out+=("$majmin") ;; ID) out+=("$mount_id") ;; UUID) out+=("$uuid") ;;
  esac
done
echo "${out[*]}"
STUB
cat >"$bin/lsblk" <<'STUB'
#!/usr/bin/env bash
case "${*: -1}" in
  /dev/sdc1) transport=sata; disk_seq=33 ;;
  /dev/sdd1) transport=usb; disk_seq="${TEST_USB_SEQUENCE:-40}" ;;
  *) transport=usb; disk_seq=41 ;;
esac
case "$2" in
  UUID) printf '12345678-1234-1234-1234-123456789abc\n' ;;
  KNAME,TYPE,TRAN) printf 'sdb disk %s\n' "$transport" ;;
  TYPE,TRAN) printf 'part \ndisk %s\n' "$transport" ;;
  TYPE,TRAN,DISK-SEQ) printf 'part  \ndisk %s %s\n' "$transport" "$disk_seq" ;;
  *) exit 1 ;;
esac
STUB
# Free space: the FULLUSB drive is nearly full; everything else has room.
cat >"$bin/df" <<'STUB'
#!/usr/bin/env bash
path="$(readlink -f -- "${*: -1}")"
available=50000000
[[ "$path" != "$TEST_FULL"* ]] || available=1000
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nstub 99999999 0 %s 1%% /\n' "$available"
STUB
# The drives are FAT, like most thumb drives: no hard links there.
cat >"$bin/ln" <<'STUB'
#!/usr/bin/env bash
for arg; do
  [[ "$arg" == -* ]] && continue
  dir="$(readlink -f -- "$(dirname -- "$arg")")"
  if [[ "$dir" == "$TEST_NO_LINKS"/* ]]; then
    echo "$dir" >>"$TEST_LINKS"
    echo "ln: failed to create hard link '$arg': Operation not permitted" >&2
    exit 1
  fi
done
if [[ -n "${TEST_CUT:-}" && "${!#}" == $TEST_CUT ]]; then
  PATH=/usr/bin:/bin ln "$@"
  touch "$TEST_CUT_REACHED"
  kill -KILL "$PPID"
  exit 1
fi
PATH=/usr/bin:/bin exec ln "$@"
STUB
# A lock error that is not another job holding the lock (such as ENOLCK), on the descriptor a test names.
cat >"$bin/flock" <<'STUB'
#!/usr/bin/env bash
if [[ "${*: -1}" == "${TEST_LOCK_FAULT:-}" ]]; then echo 'flock: No locks available' >&2; exit 71; fi
PATH=/usr/bin:/bin exec flock "$@"
STUB
cat >"$bin/systemctl" <<'STUB'
#!/usr/bin/env bash
[[ "$*" == 'is-enabled --quiet lesson3-school-backups.timer' && "${TEST_TIMER:-0}" == 1 ]]
STUB
cat >"$bin/crontab" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$*" in
  -l)
    if [[ "${TEST_CRONTAB_FAULT:-0}" == 1 ]]; then echo 'crontab: cannot open the spool' >&2; exit 1; fi
    if [[ -f "$TEST_CRONTAB" ]]; then cat "$TEST_CRONTAB"; else echo 'no crontab for school' >&2; exit 1; fi ;;
  -) cat >"$TEST_CRONTAB" ;;
  *) exit 99 ;;
esac
STUB
cat >"$bin/sudo" <<'STUB'
#!/usr/bin/env bash
echo sudo >>"$TEST_CALLS"
exit 1
STUB
cat >"$bin/docker" <<'STUB'
#!/usr/bin/env bash
set -eu
printf '%s\n' "$*" >>"$TEST_CALLS"
case "$*" in
  *'SELECT installation_id'*) echo "$TEST_INSTALLATION" ;;
  *'SELECT coalesce(school_name'*) echo 'Test School' ;;
  'compose up -d --no-deps --no-build --pull never --wait app') ;;
  *'DROP DATABASE'*) ;;
  *) exit 99 ;;
esac
STUB
cat >"$bin/rclone" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$1" in
  lsf) if [[ -f "$2/files/.recipients" ]]; then printf 'files/.recipients\n'; fi ;;
  cat) cat "$2" ;;
  *) exit 99 ;;
esac
STUB
# A stand-in for age that keeps the same terminal prompts. The "locked" key stores a hash of the
# password, never the password. Every process holding the password must keep it out of /proc.
cat >"$bin/age" <<'STUB'
#!/usr/bin/env bash
set -eu
ask() {
  printf '%s' "$1" >/dev/tty
  IFS= read -r answer </dev/tty
  for pid in "$$" "$PPID"; do
    ! grep -aFq -- "$answer" /proc/"$pid"/cmdline /proc/"$pid"/environ || exit 9
  done
  printf '%s' "$answer" | sha256sum | cut -c1-64
}
case "$*" in
  '-r '*)
    # Like the decrypt stub below, only used for synthetic encrypted fixtures when age is stubbed.
    output="${!#}"
    while [[ "$1" == -r ]]; do recipient="$2"; shift 2; done
    [[ "$1" == -o ]]
    { printf '%s\n' "$recipient"; base64 -w0; } >"$output" ;;
  '-d -i '*' -o '*)
    # A copy names the public key it is for, then holds the bytes. "damaged" stops part of the way through.
    body="$(sed -n '2p' "$3" | base64 -d)"
    [[ "$(ask "Enter passphrase for identity file \"$3\": ")" == "${body%%$'\n'*}" ]] \
      || { echo 'age: error: failed to decrypt identity file: incorrect passphrase' >&2; exit 1; }
    [[ "$(head -n1 "$6")" == "$(printf '%s\n' "${body#*$'\n'}" | age-keygen -y)" ]] \
      || { echo 'age: error: no identity matched any of the recipients' >&2; exit 1; }
    if [[ "$(tail -n +2 "$6")" == damaged ]]; then printf 'learners' >"$5"; exit 1; fi
    tail -n +2 "$6" | base64 -d >"$5" ;;
  '-p -a')
    identity="$(cat)"
    first="$(ask 'Enter passphrase (leave empty to autogenerate a secure one): ')"
    [[ "$first" == "$(ask 'Confirm passphrase: ')" ]]
    printf -- '-----BEGIN AGE ENCRYPTED FILE-----\n%s\n-----END AGE ENCRYPTED FILE-----\n' \
      "$(printf '%s\n%s' "$first" "$identity" | base64 -w0)" ;;
  "-d "*)
    body="$(sed -n '2p' "$2" | base64 -d)"
    [[ "$(ask 'Enter passphrase: ')" == "${body%%$'\n'*}" ]] || { echo 'age: incorrect passphrase' >&2; exit 1; }
    printf '%s\n' "${body#*$'\n'}" ;;
  *) exit 99 ;;
esac
STUB
cat >"$bin/age-keygen" <<'STUB'
#!/usr/bin/env bash
set -eu
if [[ "$*" == -y ]]; then
  printf 'age1%s\n' "$(sha256sum | cut -c1-58)"
else
  printf '# created: now\nAGE-SECRET-KEY-1%s\n' "$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')"
fi
STUB
# Writes the disk copy, and the USB copy unless the drive is "unplugged" (TEST_SKIP_USB), which the
# real backup-db.sh skips without failing.
cat >"$school/scripts/backup-db.sh" <<'STUB'
#!/usr/bin/env bash
set -eu
if [[ "${1:-}" == --move-old ]]; then
  exec "$BASH" "$BACKUP_REPO_DIR/scripts/backup-db-real.sh" "$@"
fi
[[ "$#" == 0 ]]
echo backup >>"$TEST_CALLS"
[[ "${TEST_BACKUP_FAIL:-0}" == 0 ]] || exit 1
name="lesson3-$(date -u +%Y%m%dT%H%M%S%NZ).dump.age"
record() {
  mkdir -p "$BACKUP_REPO_DIR/out/ops/backup/$1" "$2/daily"
  if [[ "${TEST_RESTORED_BACKUP:-0}" == 1 ]]; then
    source "$BACKUP_REPO_DIR/scripts/lib.sh"
    printf 'backup after restore' | age -r "$(env_get BACKUP_AGE_RECIPIENT)" \
      -r "$(env_get BACKUP_AGE_RECIPIENT_SCHOOL)" -o "$2/daily/$name"
  else
    printf archive >"$2/daily/$name"
  fi
  printf '{\n  "version": 2,\n  "lastSuccess": {"seq": 1, "filename": "%s", "destination": "%s"},\n  "lastAttempt": {"seq": 1}\n}\n' \
    "$name" "$2" >"$BACKUP_REPO_DIR/out/ops/backup/$1/daily.json"
}
record disk "$BACKUP_REPO_DIR/disk"
usb="$(grep '^BACKUP_RCLONE_REMOTE=' "$BACKUP_REPO_DIR/.env" | tail -n1 | cut -d= -f2-)"
if [[ -n "$usb" && "${TEST_SKIP_USB:-0}" == 0 ]]; then record usb "$usb"; fi
STUB
cat >"$school/scripts/restore-db.sh" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$#" == 4 && "$1" == --local-file && -r "$2" && "$3" == --into && "$4" == lesson3_setup_* && -r "$AGE_IDENTITY" ]]
printf 'Enter passphrase: ' >/dev/tty
IFS= read -r answer </dev/tty
for pid in "$$" "$PPID"; do
  ! grep -aFq -- "$answer" /proc/"$pid"/cmdline /proc/"$pid"/environ || exit 2
done
echo drill >>"$TEST_CALLS"
printf '%s\nRESTORE DRILL PASSED\n' "$answer"
STUB
chmod +x "$bin"/* "$school/scripts/"*.sh

export HOME="$tmp/home" TEST_MOUNTS="$tmp/mounts" TEST_CALLS="$tmp/setup-calls" TEST_CRONTAB="$tmp/crontab"
export TEST_INSTALLATION="$installation" BACKUP_MEDIA_DIR="$media" BACKUP_SETUP_RESTART_DELAY=0
export TEST_FULL="$media/FULLUSB" TEST_NO_LINKS="$media" TEST_LINKS="$tmp/links-refused"
export BACKUP_REPO_DIR="$school"
unset BACKUP_DISK_DIR BACKUP_RCLONE_REMOTE BACKUP_BROWSER_CONTROL
command="$school/scripts/backup-db.sh"
# Other people's lines, some of which run backup-db.sh too, must all survive setup and Backup time:
# also ones with this installation's command and times, when they write to another log or none.
others="30 3 * * * /elsewhere/prune-db.sh
0 4 * * * $command --label premigrate-maintenance >> /var/log/maintenance.log 2>&1
15 1 * * 3 $command >> /var/log/wednesday.log 2>&1
0 2 * * * $command >> $school/out/backup.log 2>&1; /elsewhere/notify.sh
# 0 2 * * * $command
0 4 * * * $command >> /var/log/maintenance.log 2>&1
10 4 * * 0 $command --label weekly >> /var/log/maintenance.log 2>&1
20 4 1 * * $command --label monthly"
others_lines="$(wc -l <<<"$others")"
printf '%s\n' "$others" >"$TEST_CRONTAB"
: >"$TEST_CALLS"
: >"$school/calls"
chmod 0555 "$school"
drive_id() {
  local mount major_minor device uuid disk_seq
  while read -r mount major_minor device _ uuid; do
    if [[ "$mount" == "$1" ]]; then
      case "$device" in /dev/sdc1) disk_seq=33 ;; /dev/sdd1) disk_seq=40 ;; *) disk_seq=41 ;; esac
      printf '%s\n' "$mount" "$major_minor" "$device" "$disk_seq" "$uuid" | sha256sum | cut -c1-16
      return
    fi
  done <"$TEST_MOUNTS"
}
usb_id="$(drive_id "$media/SCHOOLUSB")"
usb_folder="$media/SCHOOLUSB/lesson3-backups"
key="$school/disk/school-recovery-key.age"
state="$school/out/ops/.school-backup-setup"
receipt="$school/out/ops/backup-setup.json"
job() { # expected result, frame (printf format), arguments
  local expected="$1" format="$2" status=0
  shift 2
  # shellcheck disable=SC2059 # The frame is the format.
  "$BASH" -x "$school/scripts/school/backup-job.sh" < <(printf "$format" "$@") >"$tmp/output" 2>"$tmp/log" || status=$?
  if [[ "$(tail -n1 "$tmp/output")" != "result"$'\t'"$expected" || "$(grep -c '^result' "$tmp/output")" != 1 ]]; then
    printf 'Wrong setup result (expected %s, exit %s):\n' "$expected" "$status" >&2
    cat "$tmp/output" "$tmp/log" >&2
    exit 1
  fi
  expect_exit "$expected" "$status"
}
no_password() {
  if grep -rFq -- "$1" "$tmp/output" "$tmp/log" "$school" "$media" "$TEST_CRONTAB" "$TEST_CALLS"; then
    printf 'The backup password escaped.\n' >&2
    exit 1
  fi
}
expect() { if ! "$@"; then printf 'Setup check failed: %s\n' "$*" >&2; exit 1; fi; }
has() { grep -qxF -- "$1" "$tmp/output"; }
lacks() { ! grep -q -- "$1" "$tmp/output"; }
status_is() { job setup-ready 'setup-start\n'; expect has "state"$'\t'"$1"; }
managed() { # this installation's three schedule lines, as "minute hour day month weekday"
  grep -E "^[0-9]+ [0-9]+ (\* \* \* $command|\* \* 0 $command --label weekly|1 \* \* $command --label monthly) >> $school/out/backup.log 2>&1\$" \
    "$TEST_CRONTAB" | cut -d' ' -f1-5 | paste -sd'|' -
}

# A replacement server with no finished setup can read the old server's marked backup drive.
old_usb="$media/OTHERUSB/lesson3-backups"
old_id="usb-$(drive_id "$media/OTHERUSB")/daily/$backup"
mkdir -p "$old_usb/daily" "$old_usb/files"
cp "$tmp/disk/daily/$backup" "$old_usb/daily/"
cp "$tmp/disk/school-recovery-key.age" "$old_usb/"
job listed 'list\n'
expect lacks '^backup'
touch "$old_usb/.lesson3-backup-volume"
cp -a "$old_usb" "$tmp/usb-original"
job listed 'list\n'
expect has "$(printf 'backup\t%s\t7\tOTHERUSB\tother' "$old_id")"
expect [ ! -e "$key" ] && expect [ ! -e "$receipt" ]
BACKUP_RCLONE_REMOTE="$old_usb/" job listed 'list\n'
expect [ "$(grep -c '^backup' "$tmp/output")" == 1 ]
expect has "$(printf 'backup\t%s\t7\tOTHERUSB\tother' "$old_id")"
TEST_INSTALLATION="$other_installation" job listed 'list\n'
expect has "$(printf 'backup\t%s\t7\tOTHERUSB\tsame' "$old_id")"
marker="$old_usb/.lesson3-installation"
mv "$marker" "$tmp/original-marker"
job listed 'list\n'
expect has "$(printf 'backup\t%s\t7\tOTHERUSB\tunknown' "$old_id")"
ln -s "$tmp/original-marker" "$marker"
TEST_INSTALLATION="$other_installation" job listed 'list\n'
expect has "$(printf 'backup\t%s\t7\tOTHERUSB\tunknown' "$old_id")"
rm "$marker"
printf '%s\n' "$installation" 'damaged' >"$marker"
job listed 'list\n'
expect has "$(printf 'backup\t%s\t7\tOTHERUSB\tunknown' "$old_id")"
mv "$tmp/original-marker" "$marker"
TEST_INSTALLATION='' job listed 'list\n'
expect has "$(printf 'backup\t%s\t7\tOTHERUSB\tunknown' "$old_id")"
mv "$school/scripts/restore-db.sh" "$tmp/setup-restore.sh"
cp "$tmp/scripts/restore-db.sh" "$school/scripts/restore-db.sh"
usb_restore() { job "$1" 'restore %s %s %s\n%s\n2026-11-30\n' "${2:-$old_id}" "$run_id" "$actor" "$secret"; }
EXPECTED_RESTORE_ROOT="$old_usb" job checked 'check %s\n%s\n' "$old_id" "$secret"
EXPECTED_RESTORE_ROOT="$old_usb" usb_restore restore-finished
expect [ "$(cat "$school/calls")" == $'lesson3_restore_check\nlesson3' ]
mv "$media/OTHERUSB" "$tmp/unplugged"
usb_restore refused
job refused 'check %s\n%s\n' "$old_id" "$secret"
mv "$tmp/unplugged" "$media/OTHERUSB"
cp "$TEST_MOUNTS" "$tmp/mounts-saved"
# The host service has a fresh private mount namespace per request, so its mount ID can differ.
sed 's/24 ABCD-0024/26 ABCD-0024/' "$tmp/mounts-saved" >"$TEST_MOUNTS"
EXPECTED_RESTORE_ROOT="$old_usb" job checked 'check %s\n%s\n' "$old_id" "$secret"
TEST_USB_SEQUENCE=42 usb_restore refused
sed 's/24 ABCD-0024/24 ABCD-0026/' "$tmp/mounts-saved" >"$TEST_MOUNTS"
usb_restore refused
cp "$tmp/mounts-saved" "$TEST_MOUNTS"
mv "$old_usb" "$old_usb.saved"
ln -s "$old_usb.saved" "$old_usb"
job listed 'list\n'
expect lacks '^backup'
usb_restore refused
rm "$old_usb"
mv "$old_usb.saved" "$old_usb"
for part in daily files school-recovery-key.age .lesson3-backup-volume; do
  mv "$old_usb/$part" "$old_usb/$part.saved"
  ln -s "$part.saved" "$old_usb/$part"
  case "$part" in
    school-recovery-key.age) usb_restore key-missing ;;
    *) usb_restore refused ;;
  esac
  rm "$old_usb/$part"
  mv "$old_usb/$part.saved" "$old_usb/$part"
done
usb_restore refused "usb-0000000000000000/daily/$backup"
expect [ "$(cat "$school/calls")" == $'lesson3_restore_check\nlesson3\nlesson3_restore_check' ]
expect diff -r "$tmp/usb-original" "$old_usb"
expect [ ! -e "$key" ] && expect [ ! -e "$receipt" ]
rm -r "$old_usb/daily" "$old_usb/files" "$old_usb/school-recovery-key.age" "$old_usb/.lesson3-backup-volume"
mv "$tmp/setup-restore.sh" "$school/scripts/restore-db.sh"
: >"$TEST_CALLS"

# Only USB drives are offered: never a folder on the root filesystem (even when the root disk is on
# USB) or a non-USB disk.
job usb-listed 'usb-list\n'
expect [ "$(cut -f1,2,4 "$tmp/output")" == "$(printf 'drive\t%s\t%s\n' \
  "$(drive_id "$media/FULLUSB")" "$media/FULLUSB/lesson3-backups" \
  "$(drive_id "$media/OTHERUSB")" "$media/OTHERUSB/lesson3-backups" \
  "$usb_id" "$usb_folder")"$'\n'"result"$'\t'usb-listed ]
expect grep -qE '^drive	[0-9a-f]{16}	[1-9][0-9]*	' "$tmp/output"

# Without the ARES recovery key nothing starts and nothing is made.
job recipient-missing 'setup-start\n'
job recipient-missing 'setup %s\n%s\n%s\n' "$usb_id" 'paper password 1' 'paper password 1'
expect [ ! -e "$state" ]
chmod 0755 "$school"
printf 'BACKUP_AGE_RECIPIENT=%s' "$ares" >>"$school/.env" # no final newline: the append must add one
chmod 0555 "$school"

status_is new
expect has "disk"$'\t'"$school/disk"
expect has "schedule"$'\t'"cron"
expect lacks '^chosen' && expect lacks '^online'
password="$(sed -n 's/^password\t//p' "$tmp/output")"
expect [ "$(grep -o -- - <<<"$password" | wc -l)" -ge 3 ]
expect [ ! -e "$key" ]
# An online place set up earlier is named, so "No USB drive" can say it stays. An old USB path is not.
BACKUP_RCLONE_REMOTE=schoolcloud:lesson3 status_is new
expect has "online"$'\t'"schoolcloud:lesson3"
BACKUP_RCLONE_REMOTE=/media/old/lesson3-backups status_is new
expect lacks '^online'

# A folder on the root filesystem, a non-USB disk or an unknown id is refused before setup runs.
for refused_id in "$(drive_id "$media/FAKEROOT")" "$(drive_id "$media/ROOTFOLDER")" \
  "$(drive_id "$media/SATADISK")" 0123456789abcdef; do
  job refused 'setup %s\n%s\n%s\n' "$refused_id" "$password" "$password"
done
for frame in 'setup ../x\n%s\n%s\n' 'setup /tmp\n%s\n%s\n' 'setup none\n%s\n' 'setup none\n%s\n%s\nextra\n' \
  'setup resume\n%s\n%s\n'; do
  job refused "$frame" "$password" "$password"
done
expect [ ! -e "$key" ] && expect [ ! -s "$TEST_CALLS" ]

# A password typed back wrong makes no key and changes nothing.
job mismatch 'setup %s\n%s\n%s\n' "$usb_id" "$password" "$password-typo"
expect [ ! -e "$key" ] && expect [ ! -s "$TEST_CALLS" ]
expect [ -z "$(find "$state" -type f ! -name .lock)" ]

# A drive refused before the key is made (another school's backups, nearly full) leaves the choice
# open: no key, nothing in .env, and the next drive can still be chosen.
job drive-in-use 'setup %s\n%s\n%s\n' "$(drive_id "$media/OTHERUSB")" "$password" "$password"
expect [ "$(cat "$media/OTHERUSB/lesson3-backups/.lesson3-installation")" == "$other_installation" ]
job drive-full 'setup %s\n%s\n%s\n' "$(drive_id "$media/FULLUSB")" "$password" "$password"
expect [ ! -e "$key" ] && expect grep -qxF 'BACKUP_RCLONE_REMOTE=' "$school/.env"
expect [ "$(grep -c '^BACKUP_RCLONE_REMOTE=' "$school/.env")" == 1 ]
status_is new
expect lacks '^chosen'

# A restored database keeps the installation ID, but the new server has no school key.
mkdir -p "$usb_folder/files"
printf '%s\n' "$installation" >"$usb_folder/.lesson3-installation"
printf '\n%s\n' "$ares" >"$usb_folder/files/.recipients"
job usb-key-missing 'setup %s\n%s\n%s\n' "$usb_id" "$password" "$password"
expect [ ! -e "$school/disk/.school-recovery-key.age.staged" ]
rm -r -- "$usb_folder"

# A power cut stand-in: the first backup fails after the key is saved.
TEST_BACKUP_FAIL=1 job backup-failed 'setup %s\n%s\n%s\n' "$usb_id" "$password" "$password"
expect has "progress"$'\t'"key"
expect [ -f "$key" ] && expect cmp -s "$key" "$usb_folder/school-recovery-key.age"
# The drive has no hard links: the marker and the locked key were published by a no-replace rename.
expect [ "$(cat "$usb_folder/.lesson3-installation")" == "$installation" ]
expect [ "$(grep -cxF "$usb_folder" "$TEST_LINKS")" -ge 2 ]
expect [ -z "$(find "$usb_folder" -name '.school-recovery-key.*' -o -name '.lesson3-installation.*')" ]
locked="$(sha256sum <"$key")"
expect grep -qxF "BACKUP_RCLONE_REMOTE=$usb_folder" "$school/.env"
expect grep -qxF "BACKUP_AGE_RECIPIENT=$ares" "$school/.env"
expect grep -qxF "POSTGRES_PASSWORD=not-a-real-secret" "$school/.env"
no_password "$password"

status_is resume
expect has "chosen"$'\t'"usb"$'\t'"$usb_folder"
expect lacks '^password'
# A drive id after a drive was chosen is stale; a different password never replaces the saved key.
job refused 'setup %s\n%s\n%s\n' "$usb_id" "$password" "$password"
job wrong-password 'setup resume\n%s\n%s\n' 'another paper password' 'another paper password'
# The longest password the app accepts fits the frame twice and reaches the key check.
job wrong-password 'setup resume\n%s\n%s\n' "$long" "$long"
job refused 'setup resume\n%s\n%s\n' "${long}p" "${long}p"
expect [ "$(sha256sum <"$key")" == "$locked" ]
no_password 'another paper password'
no_password "$long"
# No recovery sheet is waiting before setup has finished.
for frame in 'sheet-shown\n' 'sheet-shown extra\n' 'sheet-shown\nextra\n'; do
  job refused "$frame"
done

# Setup is running in a terminal, which holds only setup's own lock.
(
  flock -n 9
  job busy 'setup resume\n%s\n%s\n' "$password" "$password"
  job busy 'sheet-shown\n'
) 9>"$state/.lock"
# A lock that cannot be taken, although no other job holds it, is a real failure: never "busy".
TEST_LOCK_FAULT=6 job unavailable 'list\n'
TEST_LOCK_FAULT=7 job setup-failed 'setup resume\n%s\n%s\n' "$password" "$password"
TEST_LOCK_FAULT=7 job setup-failed 'sheet-shown\n'
TEST_LOCK_FAULT=7 job setup-failed 'set-time 07:00\n'
TEST_LOCK_FAULT=8 job list-failed 'list\n'
TEST_LOCK_FAULT=8 job list-failed 'check %s\n%s\n' "$id" "$password"
TEST_LOCK_FAULT=8 job list-failed 'restore %s %s %s\n%s\n2026-11-30\n' "$id" "$run_id" "$actor" "$password"

# The USB drive was unplugged before the first backup: the disk copy alone is not "set up".
TEST_SKIP_USB=1 job backup-failed 'setup resume\n%s\n%s\n' "$password" "$password"
expect [ ! -e "$state/backup" ]
status_is resume

# Power fails between publishing the receipt (which switches the timer on) and the last checkpoint:
# setup is not finished and carries on. Here the receipt cannot be published at all.
mkdir -p "$receipt/in-the-way"
: >"$TEST_CALLS"
job setup-failed 'setup resume\n%s\n%s\n' "$password" "$password"
expect [ ! -e "$state/completed" ]
status_is resume
rm -r "$receipt"

: >"$TEST_CALLS"
job set-up 'setup resume\n%s\n%s\n' "$password" "$password"
expect [ "$(sha256sum <"$key")" == "$locked" ]
expect [ "$(grep -c '^progress' "$tmp/output")" == 1 ] && expect has "progress"$'\t'"key"
expect [ "$(grep -v '^compose exec' "$TEST_CALLS")" == 'compose up -d --no-deps --no-build --pull never --wait app' ]
expect grep -qE '^BACKUP_AGE_RECIPIENT_SCHOOL=age1[0-9a-f]{58}$' "$school/.env"
expect [ -f "$receipt" ] && expect [ -f "$state/completed" ] && expect [ -f "$usb_folder/.lesson3-backup-volume" ]
expect grep -Fq "\"keySha256\":\"${locked%% *}\"" "$receipt"
expect [ "$(stat -c %a "$school/.env")" == 600 ]
expect [ "$(managed)" == '0 2 * * *|10 2 * * 0|20 2 1 * *' ]
expect [ "$(head -n "$others_lines" "$TEST_CRONTAB")" == "$others" ]
if grep -q sudo "$TEST_CALLS"; then echo 'browser setup must never call sudo' >&2; exit 1; fi
no_password "$password"

# The page that started setup was closed: setup is finished, but no page has shown the recovery
# sheet. The password from paper shows it, once, and never needs the drive or another backup.
status_is sheet
expect has "chosen"$'\t'"usb"$'\t'"$usb_folder"
expect lacks '^password'
job refused 'setup %s\n%s\n%s\n' "$usb_id" "$password" "$password"
job wrong-password 'setup resume\n%s\n%s\n' 'another paper password' 'another paper password'
status_is sheet
: >"$TEST_CALLS"
mv "$media/SCHOOLUSB" "$tmp/unplugged"
job set-up 'setup resume\n%s\n%s\n' "$password" "$password"
mv "$tmp/unplugged" "$media/SCHOOLUSB"
read_installation='compose exec -T postgres psql -U lesson3 -d lesson3 -tAc SELECT installation_id FROM system_settings LIMIT 1;'
expect [ "$(cat "$TEST_CALLS")" == "$read_installation" ] && expect lacks '^progress'
# The page may have closed before it received that answer: the sheet waits until a page reports it
# on screen, and the paper password shows it again meanwhile.
status_is sheet
job set-up 'setup resume\n%s\n%s\n' "$password" "$password"
# Checking the paper password only verifies it: a page that closed before it received the sheet
# still finds the sheet waiting, not "done".
status_is sheet
job set-up 'setup resume\n%s\n%s\n' "$password" "$password"
job set-up 'sheet-shown\n'
status_is 'done'
expect has "time"$'\t'"02:00"
# After that every sheet request comes from a stale page.
job refused 'setup resume\n%s\n%s\n' "$password" "$password"
job refused 'sheet-shown\n'
expect cmp "$TEST_CALLS" <(printf '%s\n' "$read_installation" "$read_installation" "$read_installation" "$read_installation")
no_password "$password"
no_password 'another paper password'

# An older run could count setup finished before its receipt was published. That is not "set up":
# setup carries on and publishes it.
rm "$receipt"
status_is resume
job set-up 'setup resume\n%s\n%s\n' "$password" "$password"
expect grep -Fq "\"keySha256\":\"${locked%% *}\"" "$receipt"
job set-up 'setup resume\n%s\n%s\n' "$password" "$password"
status_is sheet
job set-up 'sheet-shown\n'
status_is 'done'

# The backup time: only HH:MM, only where this login's crontab holds the schedule. Only this
# installation's three lines change, also when they use OPS.md's manual layout.
job time-set 'set-time 23:55\n'
expect [ "$(managed)" == '55 23 * * *|5 0 * * 0|15 0 1 * *' ]
expect [ "$(head -n "$others_lines" "$TEST_CRONTAB")" == "$others" ]
printf '%s\n%s\n%s\n%s\n' "$others" \
  "0  2 * * *  $command                 >> $school/out/backup.log 2>&1" \
  "10 2 * * 0  $command --label weekly  >> $school/out/backup.log 2>&1" \
  "20 2 1 * *  $command --label monthly >> $school/out/backup.log 2>&1" >"$TEST_CRONTAB"
status_is 'done'
expect has "time"$'\t'"02:00"
job time-set 'set-time 06:30\n'
expect [ "$(managed)" == '30 6 * * *|40 6 * * 0|50 6 1 * *' ]
expect [ "$(head -n "$others_lines" "$TEST_CRONTAB")" == "$others" ] && expect [ "$(wc -l <"$TEST_CRONTAB")" == "$((others_lines + 4))" ]
cp "$TEST_CRONTAB" "$tmp/crontab.saved"
for frame in 'set-time 24:00\n' 'set-time 7:00\n' 'set-time 07:00 \n' 'set-time 07:00\nextra\n'; do
  job refused "$frame"
done
TEST_TIMER=1 job refused 'set-time 07:00\n'
TEST_CRONTAB_FAULT=1 job time-failed 'set-time 07:00\n'
expect cmp -s "$TEST_CRONTAB" "$tmp/crontab.saved"
TEST_TIMER=1 job setup-ready 'setup-start\n'
expect has "schedule"$'\t'"timer"
expect lacks '^time'
chmod 0755 "$school"

# A technician unlocks one copy of Classroom Navigator's backup with the school's password, from the key
# setup locked above. test-backup-store.sh does the same with the real age.
copies="$school/disk/navigator"
mkdir -p "$copies" "$tmp/unlocked"
copy="navigator-20261209T100000Z.tar.gz"
recipient="$(sed -n 's/^BACKUP_AGE_RECIPIENT_SCHOOL=//p' "$school/.env" | tail -n1)"
printf 'learners and marks\0\377' >"$tmp/navigator-original"
{ printf '%s\n' "$recipient"; base64 -w0 "$tmp/navigator-original"; } >"$copies/$copy.age"
printf '%s\ndamaged' "$recipient" >"$copies/${copy/09T/10T}.age"
printf 'age1another\n' >"$copies/${copy/09T/11T}.age"
ln -s "$copies/$copy.age" "$copies/${copy/09T/12T}.age"
unlock() { # password, file
  "$BASH" "$here/lib/backup-password.sh" unlock-navigator "$school/disk" "$2" "$tmp/unlocked" \
    <<<"$1" >"$tmp/output" 2>"$tmp/log"
}
nothing_unlocked() { [[ -z "$(ls -A "$tmp/unlocked")" ]]; }
for attempt in "a wrong password|$copy.age" "$password|${copy/09T/10T}.age" "$password|${copy/09T/11T}.age" \
  "$password|${copy/09T/12T}.age" "$password|${copy/09T/13T}.age" "$password|../school-recovery-key.age" "$password|"; do
  if unlock "${attempt%%|*}" "${attempt#*|}"; then printf 'Unlocked: %s\n' "$attempt" >&2; exit 1; fi
  expect nothing_unlocked
  no_password "$password"
done
expect unlock "$password" "$copy.age"
expect cmp "$tmp/navigator-original" "$tmp/unlocked/$copy"
expect [ "$(stat -c %a "$tmp/unlocked/$copy") $(ls -A "$tmp/unlocked")" == "600 $copy" ]
expect grep -qxF "The file is ready: $tmp/unlocked/$copy" "$tmp/output"
no_password "$password"
# A file that is already there is never replaced.
printf 'other work' >"$tmp/unlocked/$copy"
if unlock "$password" "$copy"; then printf 'An existing file was replaced.\n' >&2; exit 1; fi
expect [ "$(cat "$tmp/unlocked/$copy")" == 'other work' ]

# Restored database with the school's original drive. CI repeats these cases with real age.
# The database, mount table and schedule are disposable stubs; --move-old is the real script.
if [[ "$real_age" == 1 ]]; then
  rm -- "$bin/age" "$bin/age-keygen"
fi
export PATH="$bin:$PATH" TEST_RESTORED_BACKUP=1 BACKUP_NAVIGATOR_TEST_SYS="$tmp/sys"
export TEST_CUT_REACHED="$tmp/cut-reached"
mkdir -p "$BACKUP_NAVIGATOR_TEST_SYS/class/block/sdb"
# shellcheck source=scripts/lib/backup-password.sh
source "$here/lib/backup-password.sh"
# shellcheck source=scripts/lib/backup-common.sh
source "$here/lib/backup-common.sh"
old_password='the previous school password'
new_password='the new school backup password'
other_password='a password from a different sheet'
make_locked_key() {
  local PASSWORD="$1" AGE_OUTPUT
  with_backup_password bash -o pipefail -c 'age-keygen 2>/dev/null | age -p -a'
  printf '%s\n' "-----BEGIN AGE ENCRYPTED FILE-----${AGE_OUTPUT#*-----BEGIN AGE ENCRYPTED FILE-----}" |
    tr -d '\r' | sed -n '1,/^-----END AGE ENCRYPTED FILE-----$/p' >"$2"
}
locked_recipient() {
  local PASSWORD="$1" AGE_OUTPUT
  with_backup_password bash -o pipefail -c "age -d \"\$1\" | age-keygen -y" _ "$2"
  printf '%s' "$AGE_OUTPUT" | grep -oE 'age1[0-9a-z]{40,}' | tail -n 1
}
opens() {
  local PASSWORD="$1" AGE_OUTPUT
  rm -f -- "$tmp/opened"
  with_backup_password age -d -i "$2" -o "$tmp/opened" "$3" || return
  [[ "$(cat "$tmp/opened")" == "$4" ]]
}
ares="$(age-keygen 2>/dev/null | age-keygen -y)"
make_locked_key "$old_password" "$tmp/original-key"
make_locked_key "$other_password" "$tmp/legacy-key"
old_recipient="$(locked_recipient "$old_password" "$tmp/original-key")"
legacy_recipient="$(locked_recipient "$other_password" "$tmp/legacy-key")"
original="$tmp/original-usb"
old_backup=daily/lesson3-20261212T003000Z.dump.age
mkdir -p "$original"/{daily,files,navigator}
: >"$original/.lesson3-backup-volume"
printf '%s\n' "$installation" >"$original/.lesson3-installation"
pool_recipient_stamp "$ares" "$old_recipient" >"$original/files/.recipients"
cp -- "$tmp/original-key" "$original/school-recovery-key.age"
printf 'backup before restore' | age -r "$ares" -r "$old_recipient" -o "$original/$old_backup"
printf 'supporting file' | age -r "$ares" -r "$old_recipient" -o "$original/files/fixture.age"
printf 'old notes' >"$original/navigator/notes"
printf 'hidden evidence' >"$original/.hidden"
printf 'other file' >"$original/a file with a space"

test_folder="${usb_folder%/*}"
normal_stage="$school/disk/.school-recovery-key.age.staged"
replacement_stage="$school/disk/.school-recovery-key.age.replacement"
restored() {
  local source="${1:-$original}"
  # This deletes only the throwaway fixture. A real setup never clears a backup place.
  rm -rf -- "$state" "$receipt" "$school/disk" "$school"/disk-old-* \
    "$school/out/ops/backup" "$test_folder"/lesson3-backups*
  mkdir -p "$school/disk"
  cp -a -- "$source" "$usb_folder"
  cat >"$school/.env" <<ENV
BACKUP_BROWSER_CONTROL=1
BACKUP_DISK_DIR=$school/disk
BACKUP_RCLONE_REMOTE=
BACKUP_AGE_RECIPIENT=$ares
BACKUP_AGE_RECIPIENT_SCHOOL=
ENV
}
v132_state() {
  mkdir -p "$state"
  printf '%s\n' "$installation" >"$state/installation-id"
  printf '%s\n' "$school/disk" >"$state/disk-dir"
  printf '%s\n' "$usb_folder" >"$state/external-dir"
  printf '\n' >"$state/original-remote"
  printf 'done\n' >"$state/destinations"
  printf 'BACKUP_RCLONE_REMOTE=%s\n' "$usb_folder" >>"$school/.env"
  printf 'BACKUP_AGE_RECIPIENT_SCHOOL=%s\n' "$old_recipient" >>"$school/.env"
  printf '%s\n' "$old_recipient" >"$state/previous-recipient"
  cp -- "$tmp/legacy-key" "$normal_stage"
  if [[ "${1:-}" == published ]]; then
    mv -- "$normal_stage" "$key"
    printf '%s\n' '2026-12-30T00:00:00Z' >"$state/key-created-at"
    cp -- "$original/.lesson3-installation" "$school/disk/"
  fi
}
setup_job() { # result, drive, password [, earlier-key choice]
  local header="$2"
  if [[ -n "${4:-}" ]]; then header+=" $4"; fi
  job "$1" 'setup %s\n%s\n%s\n' "$header" "$3" "$3"
}
compare_files() {
  local rel source="${2:-$original}"
  while IFS= read -r -d '' rel; do
    cmp -- "$source/${rel#./}" "$1/${rel#./}" || return
  done < <(cd "$source" && find . -type f -print0)
}
both_open() {
  local place="$1" chosen_password="$2" old_place="$3" newest
  newest="$(sed -n 's/^  "lastSuccess": {.*"filename": "\([^"]*\)".*/\1/p' "$school/out/ops/backup/usb/daily.json")"
  expect [ -n "$newest" ]
  expect opens "$old_password" "$old_place/school-recovery-key.age" "$old_place/$old_backup" 'backup before restore'
  expect opens "$chosen_password" "$place/school-recovery-key.age" "$place/daily/$newest" 'backup after restore'
  expect compare_files "$old_place" "${4:-$original}"
}
archive_is_complete() {
  local -a archives=("$test_folder"/lesson3-backups-old-*)
  expect [ "${#archives[@]}" == 1 ]
  [[ -d "${archives[0]}" ]]
  expect [ ! -e "$usb_folder/$old_backup" ]
  expect [ ! -e "$usb_folder/.lesson3-setup-moving" ]
  both_open "$usb_folder" "$new_password" "${archives[0]}" "${1:-$original}"
}

before_update="$tmp/before-update-disk"
premigrate_archive=premigrate/lesson3-20261229T000000Z-premigrate-v1.33.dump.age
mkdir -p "$before_update"/{premigrate,files}
cp -- "$original/.lesson3-installation" "$before_update/"
pool_recipient_stamp "$ares" '' >"$before_update/files/.recipients"
printf 'database before update' | age -r "$ares" -o "$before_update/$premigrate_archive"
printf 'supporting file before update' | age -r "$ares" -o "$before_update/files/fixture.age"
updated_from_v132() {
  restored
  v132_state
  printf 'BACKUP_AGE_RECIPIENT_SCHOOL=\n' >>"$school/.env"
  rm -- "$state/previous-recipient"
  cp -a -- "$before_update/." "$school/disk/"
  mkdir -p "$school/disk/before-setup"
  cp -- "$before_update/$premigrate_archive" "$school/disk/before-setup/manual.dump.age"
}
disk_archive_is_complete() {
  local -a archives=("$school"/disk-old-*)
  expect [ "${#archives[@]}" == 1 ]
  expect compare_files "${archives[0]}" "$before_update"
  expect cmp "$before_update/$premigrate_archive" "$school/disk/before-setup/manual.dump.age"
  expect [ ! -e "$school/disk/$premigrate_archive" ]
  expect [ ! -e "$school/disk/.lesson3-setup-moving" ]
}

restored
cp -a -- "$before_update/." "$school/disk/"
printf '%s\n' "$other_installation" >"$school/disk/.lesson3-installation"
setup_job disk-keys-conflict "$usb_id" "$new_password"
expect [ "$(cat "$school/disk/.lesson3-installation")" == "$other_installation" ]
expect cmp "$before_update/$premigrate_archive" "$school/disk/$premigrate_archive"
expect [ ! -e "$key" ] && expect [ ! -e "$normal_stage" ]

restored
TEST_INSTALLATION="$other_installation" setup_job drive-in-use "$usb_id" "$new_password"
expect [ "$(cat "$state/installation-id")" == "$other_installation" ]
setup_job usb-earlier-key "$usb_id" "$new_password"
expect [ "$(cat "$state/installation-id")" == "$installation" ]
setup_job set-up "$usb_id" "$old_password" reuse
both_open "$usb_folder" "$old_password" "$usb_folder"

restored
v132_state
printf '%s\n' "$other_installation" >"$state/installation-id"
setup_job setup-installation-changed resume "$old_password" reuse
expect [ "$(cat "$state/installation-id")" == "$other_installation" ]
expect cmp "$tmp/legacy-key" "$normal_stage"
expect diff -r -- "$original" "$usb_folder"

restored
TEST_INSTALLATION="$other_installation" setup_job drive-in-use "$usb_id" "$new_password"
printf '%064d ABCD-0021\n' 0 >"$state/move-usb"
setup_job setup-installation-changed resume "$new_password"
expect [ -f "$state/move-usb" ] && expect [ ! -e "$key" ]
expect diff -r -- "$original" "$usb_folder"

updated_from_v132
setup_job usb-earlier-key resume "$other_password"
setup_job wrong-password resume "$other_password" reuse
expect compare_files "$school/disk" "$before_update"
setup_job set-up resume "$old_password" reuse
expect cmp "$tmp/legacy-key" "$normal_stage"
disk_archive_is_complete
both_open "$usb_folder" "$old_password" "$usb_folder"

updated_from_v132
setup_job usb-earlier-key resume "$other_password"
setup_job set-up resume "$new_password" move
expect cmp "$tmp/legacy-key" "$normal_stage"
disk_archive_is_complete
archive_is_complete

restored
setup_job usb-earlier-key "$usb_id" "$new_password"
expect [ ! -e "$normal_stage" ] && expect [ ! -e "$key" ]
cp -- "$school/.env" "$tmp/before.env"
setup_job wrong-password "$usb_id" "$other_password" reuse
expect cmp "$tmp/before.env" "$school/.env"
expect diff -r -- "$original" "$usb_folder"
expect [ ! -e "$replacement_stage" ] && expect [ ! -e "$key" ]
setup_job set-up "$usb_id" "$old_password" reuse
expect cmp "$key" "$original/school-recovery-key.age"
both_open "$usb_folder" "$old_password" "$usb_folder"
no_password "$old_password"

restored
v132_state
setup_job usb-earlier-key resume "$other_password"
setup_job set-up resume "$old_password" reuse
expect cmp "$tmp/legacy-key" "$normal_stage"
both_open "$usb_folder" "$old_password" "$usb_folder"

restored
v132_state
setup_job usb-earlier-key resume "$other_password"
setup_job set-up resume "$new_password" move
expect cmp "$tmp/legacy-key" "$normal_stage"
archive_is_complete
no_password "$new_password"

# With no supporting files, v1.32 published the disk key before finding the USB key conflict.
# Without a recipient stamp the locked key can go with the old backups, but cannot be adopted.
published_key="$school/disk/.school-recovery-key.age.before-recovery"
original_without_pool="$tmp/original-usb-without-pool"
cp -a -- "$original" "$original_without_pool"
rm -r -- "$original_without_pool/files"
# A folder can still contain backups after both records of their recovery keys are lost.
# Setup must leave it alone instead of claiming it for a new key.
for stream in daily weekly monthly premigrate; do
  restored "$original_without_pool"
  rm -- "$usb_folder/school-recovery-key.age"
  if [[ "$stream" != daily ]]; then mv -- "$usb_folder/daily" "$usb_folder/$stream"; fi
  case "$stream" in
    weekly) mkdir "$usb_folder/files"; touch "$usb_folder/files/.recipients" ;;
    monthly) mkdir "$usb_folder/files"; cp -- "$usb_folder/$stream/${old_backup##*/}" "$usb_folder/files/orphan.age" ;;
  esac
  snapshot="$tmp/usb-before-$stream"
  cp -a -- "$usb_folder" "$snapshot"
  cp -- "$school/.env" "$tmp/before.env"
  setup_job usb-no-recovery-key "$usb_id" "$new_password"
  expect cmp "$tmp/before.env" "$school/.env"
  expect diff -r -- "$snapshot" "$usb_folder"
  expect [ ! -e "$key" ] && expect [ ! -e "$normal_stage" ] && expect [ ! -e "$receipt" ]
done
v132_state published
setup_job usb-no-recovery-key resume "$old_password" reuse
setup_job usb-no-recovery-key resume "$new_password" move
expect diff -r -- "$snapshot" "$usb_folder"
expect cmp "$tmp/legacy-key" "$key"
expect [ ! -e "$published_key" ] && expect [ ! -e "$receipt" ]

restored "$original_without_pool"
v132_state published
setup_job usb-keys-unverified resume "$other_password"
setup_job usb-keys-unverified resume "$old_password" reuse
expect cmp "$tmp/legacy-key" "$key"
expect [ ! -e "$published_key" ]
expect diff -r -- "$original_without_pool" "$usb_folder"
setup_job set-up resume "$new_password" move
expect cmp "$tmp/legacy-key" "$published_key"
archive_is_complete "$original_without_pool"

# If the USB key has a matching recipient stamp, the published disk key can also be set aside
# to reuse the earlier key. A wrong password leaves both places untouched.
restored
v132_state published
setup_job wrong-password resume "$other_password" reuse
expect cmp "$tmp/legacy-key" "$key"
expect [ ! -e "$published_key" ]
expect diff -r -- "$original" "$usb_folder"
setup_job set-up resume "$old_password" reuse
expect cmp "$tmp/legacy-key" "$published_key"
both_open "$usb_folder" "$old_password" "$usb_folder"

restored
v132_state published
printf 'done\n' >"$state/key"
setup_job refused resume "$new_password" move
expect cmp "$tmp/legacy-key" "$key"
expect [ ! -e "$published_key" ]
expect diff -r -- "$original" "$usb_folder"

restored
v132_state
mv -- "$usb_folder" "$test_folder/kept-by-hand"
setup_job set-up resume "$other_password"
expect compare_files "$test_folder/kept-by-hand"
expect cmp "$tmp/legacy-key" "$key"

restored
printf '%s\n' "$other_installation" >"$usb_folder/.lesson3-installation"
setup_job drive-in-use "$usb_id" "$old_password" reuse
setup_job drive-in-use "$usb_id" "$new_password" move
expect [ ! -e "$normal_stage" ] && expect [ ! -e "$replacement_stage" ]
expect [ "$(cat "$usb_folder/.lesson3-installation")" == "$other_installation" ]

restored
rm -- "$usb_folder/school-recovery-key.age"
printf '\n%s\n' "$legacy_recipient" >"$usb_folder/files/.recipients"
setup_job usb-no-recovery-key "$usb_id" "$new_password"
setup_job usb-no-recovery-key "$usb_id" "$new_password" move
expect [ ! -e "$normal_stage" ] && expect [ ! -e "$replacement_stage" ]

restored
mkdir -p "$school/disk/files"
cp -- "$original/.lesson3-installation" "$school/disk/"
cp -- "$original/files/.recipients" "$school/disk/files/"
setup_job disk-keys-conflict none "$new_password"
pool_recipient_stamp "$legacy_recipient" '' >"$school/disk/files/.recipients"
setup_job disk-keys-conflict none "$new_password"
expect [ ! -e "$key" ] && expect [ ! -e "$normal_stage" ]

restored
pool_recipient_stamp "$ares" "$legacy_recipient" >"$usb_folder/files/.recipients"
setup_job earlier-key-mismatch "$usb_id" "$old_password" reuse
expect [ ! -e "$key" ] && expect [ ! -e "$replacement_stage" ]

restored
printf 'BACKUP_AGE_RECIPIENT=%s\n' "$legacy_recipient" >>"$school/.env"
setup_job usb-ares-key-changed "$usb_id" "$old_password" reuse
setup_job set-up "$usb_id" "$new_password" move
archive_is_complete

# Kill the real command immediately after publishing the named file. A retry starts a new job
# process, reads the durable state and must keep the same locked key and (for a move) dated folder.
for command in mv perl rm; do
  cat >"$bin/$command" <<'STUB'
#!/usr/bin/env bash
set -eu
command="${0##*/}"
PATH=/usr/bin:/bin "$command" "$@"
if [[ -n "${TEST_CUT:-}" && ( "${!#}" == $TEST_CUT || "$command:${!#}" == "$TEST_CUT" ) ]]; then
  touch "$TEST_CUT_REACHED"
  kill -KILL "$PPID"
fi
STUB
  chmod +x "$bin/$command"
done
cut_setup() {
  local target="$1" choice="$2" secret="$3" drive="${4:-$usb_id}"
  rm -f -- "$TEST_CUT_REACHED"
  if TEST_CUT="$target" "$BASH" "$school/scripts/school/backup-job.sh" \
    < <(printf 'setup %s %s\n%s\n%s\n' "$drive" "$choice" "$secret" "$secret") \
    >"$tmp/output" 2>"$tmp/log"; then
    echo "Setup unexpectedly survived the cut at $target" >&2
    exit 1
  fi
  if [[ ! -e "$TEST_CUT_REACHED" ]]; then
    echo "Setup never reached $target" >&2
    cat "$tmp/output" "$tmp/log" >&2
    exit 1
  fi
  status_is resume
  setup_job set-up resume "$secret"
}
for step in "$replacement_stage" "$key" "$state/key" "$state/recipient" "$state/backup" "$state/drill" "$receipt"; do
  restored
  cut_setup "$step" reuse "$old_password"
  both_open "$usb_folder" "$old_password" "$usb_folder"
done
for step in "$state/move-usb" "$replacement_stage" '*/.lesson3-setup-moving' '*/.lesson3-setup-move-*' \
  '*/a file with a space' '*/lesson3-backups-old-*/.lesson3-installation' "$state/usb-moved" \
  "$key" "$state/key" "$state/recipient" "$state/backup" "$state/drill" "$receipt"; do
  restored
  cut_setup "$step" move "$new_password"
  archive_is_complete
done
for step in "$state/move-usb" "$replacement_stage" "rm:$key" "$key"; do
  restored "$original_without_pool"
  v132_state published
  cut_setup "$step" move "$new_password" resume
  expect cmp "$tmp/legacy-key" "$published_key"
  archive_is_complete "$original_without_pool"
done
for step in "$state/move-disk" "$school/disk/.lesson3-setup-moving" '*/disk-old-*/files' \
  '*/disk-old-*/.lesson3-installation' "$state/disk-moved"; do
  updated_from_v132
  cut_setup "$step" reuse "$old_password" resume
  disk_archive_is_complete
  both_open "$usb_folder" "$old_password" "$usb_folder"
done

printf 'Backup jobs shell checks passed.\n'
