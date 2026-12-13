#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'chmod -R u+w -- "$tmp"; rm -rf -- "$tmp"' EXIT
export BACKUP_REPO_DIR="$tmp" BACKUP_DISK_DIR="$tmp/disk" BACKUP_BROWSER_CONTROL=1
export BACKUP_RCLONE_REMOTE=
mkdir -p "$tmp/scripts/school" "$tmp/scripts/lib" "$tmp/disk/daily"
cp "$here/school/backup-job.sh" "$tmp/scripts/school/"
cp "$here/lib.sh" "$tmp/scripts/"
cp "$here/lib/"backup-{common,password,destinations}.sh "$tmp/scripts/lib/"
backup=lesson3-20261130T070000Z.dump.age
id="disk/daily/$backup"
printf archive >"$tmp/disk/daily/$backup"
ln -s "$tmp/disk/daily/$backup" "$tmp/disk/daily/alias-20261130T070000Z.dump.age"
mkdir "$tmp/disk/daily/folder-20261130T070000Z.dump.age"
printf archive >"$tmp/disk/daily/not-a-dated-backup.dump.age"
printf archive >"$tmp/disk/daily/lesson3..old-20261130T070000Z.dump.age"
printf '%s\n' '-----BEGIN AGE ENCRYPTED FILE-----' >"$tmp/disk/school-recovery-key.age"
secret='a school test password'
cat >"$tmp/scripts/backup-db.sh" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$#" == 1 && "$1" == --browser ]]
printf 'backup\n' >>"$BACKUP_REPO_DIR/calls"
printf 'result\tdisk\n'
STUB
cat >"$tmp/scripts/restore-db.sh" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$#" == 5 && "$1" == --local-file && -r "$2" && "$3" == --into &&
  "$4" == lesson3_restore_check && "$5" == --discard-check && -r "$AGE_IDENTITY" ]]
printf 'Enter passphrase: ' >/dev/tty
IFS= read -r answer </dev/tty
[[ "$answer" == 'a school test password' ]] || exit 1
# The PTY child and its parent shell are both visible in /proc while the password is in use.
for pid in "$$" "$PPID"; do
  ! grep -aFq -- "$answer" /proc/"$pid"/cmdline /proc/"$pid"/environ || exit 2
done
printf 'restore\n' >>"$BACKUP_REPO_DIR/calls"
# Even raw restore output is private. This would expose a password if the wrapper printed its PTY.
printf '%s\n' "$answer"
exit "${CHECK_EXIT:-0}"
STUB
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
}
run disk < <(printf 'backup-now\n')
run listed < <(printf 'list\n')
[[ "$(cat "$tmp/output")" == $'backup\t'"$id"$'\t7\nresult\tlisted' ]]
run checked < <(printf 'check %s\n%s\n' "$id" "$secret")
CHECK_EXIT=1 run check-failed < <(printf 'check %s\n%s\n' "$id" "$secret")
[[ "$(cat "$tmp/calls")" == $'backup\nrestore\nrestore' ]]

for frame in 'unknown\n' 'backup-now extra\n' 'list\nextra\n' 'l\000ist\n' \
  "check /tmp/$backup\n%s\n" "check disk/../$backup\n%s\n" \
  "check disk/daily/$backup extra\n%s\n" "check $id\n%s\nextra\n" \
  "check $id\n%s" "check $id\n%s\r\n" \
  'check disk/daily/lesson3-20261130T080000Z.dump.age\n%s\n'; do
  run refused < <(printf '%b' "${frame//%s/$secret}")
done
run refused < <(printf 'check disk/daily/alias-20261130T070000Z.dump.age\n%s\n' "$secret")
BACKUP_BROWSER_CONTROL=0 run refused < <(printf 'backup-now\n')
(
  flock -n 9
  run busy < <(printf 'list\n')
) 9>"$tmp/out/ops/backup/.lock"
[[ "$(cat "$tmp/calls")" == $'backup\nrestore\nrestore' ]]

# Browser backup setup (#829) through the same socket script, with stubbed host tools. The
# installation folder is read-only, like a school image's root-owned /srv/lesson3.
school="$tmp/school"
media="$tmp/media/u"
# lib.sh puts $HOME/bin first on PATH, so the stubbed host tools live there.
bin="$tmp/home/bin"
mkdir -p "$school/scripts/school" "$school/scripts/lib" "$school/scripts/vendor" "$school/out/ops" \
  "$school/disk" "$bin" "$media"/{SCHOOLUSB,ROOTFOLDER,FAKEROOT,SATADISK}
cp "$here/school/backup-job.sh" "$school/scripts/school/"
cp "$here/lib.sh" "$here/setup-school-backups.sh" "$school/scripts/"
cp "$here/lib/"backup-{common,password,destinations}.sh "$school/scripts/lib/"
cp "$here/vendor/eff_large_wordlist.txt" "$school/scripts/vendor/"
installation=12345678-1234-4123-8123-123456789abc
ares="age1$(printf 'a%.0s' {1..58})"
cat >"$school/.env" <<ENV
POSTGRES_PASSWORD=not-a-real-secret
BACKUP_BROWSER_CONTROL=1
BACKUP_RCLONE_REMOTE=
BACKUP_DISK_DIR=$school/disk
BACKUP_AGE_RECIPIENT_SCHOOL=
ENV
chmod 0600 "$school/.env"
# Mount table: <mount point> <MAJ:MIN> <device>. The root filesystem is 8:1.
cat >"$tmp/mounts" <<MOUNTS
$media/SCHOOLUSB 8:17 /dev/sdb1
$media/FAKEROOT 8:1 /dev/sda1
$media/SATADISK 8:33 /dev/sdc1
MOUNTS

cat >"$bin/findmnt" <<'STUB'
#!/usr/bin/env bash
# findmnt -T <path> | -M <mount point>, -n, -r, -o <columns>
set -eu
mode='' path='' columns=''
while (($#)); do
  case "$1" in -T|-M) mode="$1"; path="$2"; shift ;; -o) columns="$2"; shift ;; esac
  shift
done
[[ "$path" != /proc/self/fd/* ]] || path="$(readlink -f "$path")"
best='/ 8:1 /dev/sda1' size=0
while read -r mount majmin device; do
  if [[ "$mode" == -M && "$path" == "$mount" ]] ||
    [[ "$mode" == -T && ( "$path" == "$mount" || "$path" == "$mount"/* ) && "${#mount}" -gt "$size" ]]; then
    best="$mount $majmin $device"; size="${#mount}"
  fi
done <"$TEST_MOUNTS"
if [[ "$mode" == -M && "$size" == 0 ]]; then exit 1; fi
read -r mount majmin device <<<"$best"
out=()
IFS=, read -ra wanted <<<"$columns"
for column in "${wanted[@]}"; do
  case "$column" in TARGET) out+=("$mount") ;; SOURCE) out+=("$device") ;; FSTYPE) out+=(vfat) ;; MAJ:MIN) out+=("$majmin") ;; esac
done
echo "${out[*]}"
STUB
cat >"$bin/lsblk" <<'STUB'
#!/usr/bin/env bash
if [[ "${*: -1}" == /dev/sdb1 ]]; then printf 'part \ndisk usb\n'; else printf 'part \ndisk sata\n'; fi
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
# No backup place has a file pool yet.
[[ "$1" == lsf ]]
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
cat >"$school/scripts/backup-db.sh" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$#" == 0 ]]
echo backup >>"$TEST_CALLS"
[[ "${TEST_BACKUP_FAIL:-0}" == 0 ]] || exit 1
mkdir -p "$BACKUP_REPO_DIR/out/ops/backup/disk" "$BACKUP_REPO_DIR/disk/daily"
printf archive >"$BACKUP_REPO_DIR/disk/daily/lesson3-20261213T070000Z.dump.age"
printf '{\n  "lastSuccess": {"filename": "lesson3-20261213T070000Z.dump.age"}\n}\n' \
  >"$BACKUP_REPO_DIR/out/ops/backup/disk/daily.json"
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
export BACKUP_REPO_DIR="$school"
unset BACKUP_DISK_DIR BACKUP_RCLONE_REMOTE BACKUP_BROWSER_CONTROL
printf '30 3 * * * /elsewhere/prune-db.sh\n' >"$TEST_CRONTAB"
: >"$TEST_CALLS"
chmod 0555 "$school"
drive_id() { printf '%s' "$1" | sha256sum | cut -c1-16; }
usb_id="$(drive_id "$media/SCHOOLUSB")"
usb_folder="$media/SCHOOLUSB/lesson3-backups"
key="$school/disk/school-recovery-key.age"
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
}
no_password() {
  if grep -rFq -- "$1" "$tmp/output" "$tmp/log" "$school" "$media" "$TEST_CRONTAB" "$TEST_CALLS"; then
    printf 'The backup password escaped.\n' >&2
    exit 1
  fi
}
expect() { if ! "$@"; then printf 'Setup check failed: %s\n' "$*" >&2; exit 1; fi; }

# Only the mounted USB drive is offered: never a folder on the root filesystem or a non-USB disk.
job usb-listed 'usb-list\n'
expect [ "$(cut -f1,2,4 "$tmp/output")" == "drive"$'\t'"$usb_id"$'\t'"$usb_folder"$'\n'"result"$'\t'usb-listed ]
expect grep -qE '^drive	[0-9a-f]{16}	[1-9][0-9]*	' "$tmp/output"

# Without the ARES recovery key nothing starts and nothing is made.
job recipient-missing 'setup-start\n'
job recipient-missing 'setup %s\n%s\n%s\n' "$usb_id" 'paper password 1' 'paper password 1'
expect [ ! -e "$school/out/ops/.school-backup-setup" ]
chmod 0755 "$school"
printf 'BACKUP_AGE_RECIPIENT=%s' "$ares" >>"$school/.env" # no final newline: the append must add one
chmod 0555 "$school"

job setup-ready 'setup-start\n'
grep -qxF "state"$'\t'"new" "$tmp/output"
grep -qxF "disk"$'\t'"$school/disk" "$tmp/output"
grep -qxF "schedule"$'\t'"cron" "$tmp/output"
if grep -q '^chosen' "$tmp/output"; then echo 'a new setup has no chosen drive' >&2; exit 1; fi
password="$(sed -n 's/^password\t//p' "$tmp/output")"
expect [ "$(grep -o -- - <<<"$password" | wc -l)" -ge 3 ]
expect [ ! -e "$key" ]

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
expect [ -z "$(find "$school/out/ops/.school-backup-setup" -type f ! -name .lock)" ]

# A power cut stand-in: the first backup fails after the key is saved.
TEST_BACKUP_FAIL=1 job backup-failed 'setup %s\n%s\n%s\n' "$usb_id" "$password" "$password"
grep -qxF "progress"$'\t'"key" "$tmp/output"
expect [ -f "$key" ] && expect cmp -s "$key" "$usb_folder/school-recovery-key.age"
locked="$(sha256sum <"$key")"
expect grep -qxF "BACKUP_RCLONE_REMOTE=$usb_folder" "$school/.env"
expect grep -qxF "BACKUP_AGE_RECIPIENT=$ares" "$school/.env"
expect grep -qxF "POSTGRES_PASSWORD=not-a-real-secret" "$school/.env"
no_password "$password"

job setup-ready 'setup-start\n'
grep -qxF "state"$'\t'"resume" "$tmp/output"
grep -qxF "chosen"$'\t'"usb"$'\t'"$usb_folder" "$tmp/output"
if grep -q '^password' "$tmp/output"; then echo 'resume must not suggest a new password' >&2; exit 1; fi
# A drive id after a drive was chosen is stale; a different password never replaces the saved key.
job refused 'setup %s\n%s\n%s\n' "$usb_id" "$password" "$password"
job wrong-password 'setup resume\n%s\n%s\n' 'another paper password' 'another paper password'
expect [ "$(sha256sum <"$key")" == "$locked" ]
no_password 'another paper password'

: >"$TEST_CALLS"
job set-up 'setup resume\n%s\n%s\n' "$password" "$password"
expect [ "$(sha256sum <"$key")" == "$locked" ]
expect [ "$(grep -c '^progress' "$tmp/output")" == 3 ]
grep -qxF "progress"$'\t'"check" "$tmp/output"
expect [ "$(grep -v '^compose exec' "$TEST_CALLS")" == $'backup\ndrill\ncompose up -d --no-deps --no-build --pull never --wait app' ]
expect grep -qE '^BACKUP_AGE_RECIPIENT_SCHOOL=age1[0-9a-f]{58}$' "$school/.env"
expect [ -f "$school/out/ops/backup-setup.json" ] && expect [ -f "$usb_folder/.lesson3-backup-volume" ]
expect [ "$(stat -c %a "$school/.env")" == 600 ]
cron_line() { grep -F -- "$school/scripts/backup-db.sh" "$TEST_CRONTAB" | sed -n "${1}p" | cut -d' ' -f1-5; }
expect [ "$(cron_line 1)" == '0 2 * * *' ] && expect [ "$(cron_line 2)" == '10 2 * * 0' ] && expect [ "$(cron_line 3)" == '20 2 1 * *' ]
expect grep -qxF '30 3 * * * /elsewhere/prune-db.sh' "$TEST_CRONTAB"
if grep -q sudo "$TEST_CALLS"; then echo 'browser setup must never call sudo' >&2; exit 1; fi
no_password "$password"

job setup-ready 'setup-start\n'
grep -qxF "state"$'\t'"done" "$tmp/output"
grep -qxF "time"$'\t'"02:00" "$tmp/output"

# The backup time: only HH:MM, only where this login's crontab holds the schedule.
job time-set 'set-time 23:55\n'
expect [ "$(cron_line 1)" == '55 23 * * *' ] && expect [ "$(cron_line 2)" == '5 0 * * 0' ] && expect [ "$(cron_line 3)" == '15 0 1 * *' ]
expect [ "$(grep -cF -- "$school/scripts/backup-db.sh" "$TEST_CRONTAB")" == 3 ]
expect grep -qxF '30 3 * * * /elsewhere/prune-db.sh' "$TEST_CRONTAB"
cp "$TEST_CRONTAB" "$tmp/crontab.saved"
for frame in 'set-time 24:00\n' 'set-time 7:00\n' 'set-time 07:00 \n' 'set-time 07:00\nextra\n'; do
  job refused "$frame"
done
TEST_TIMER=1 job refused 'set-time 07:00\n'
TEST_CRONTAB_FAULT=1 job time-failed 'set-time 07:00\n'
expect cmp -s "$TEST_CRONTAB" "$tmp/crontab.saved"
TEST_TIMER=1 job setup-ready 'setup-start\n'
grep -qxF "schedule"$'\t'"timer" "$tmp/output"
if grep -q '^time' "$tmp/output"; then echo 'the timer has no backup time' >&2; exit 1; fi
chmod 0755 "$school"

printf 'Backup jobs shell checks passed.\n'
