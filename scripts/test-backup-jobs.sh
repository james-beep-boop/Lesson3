#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
export BACKUP_REPO_DIR="$tmp" BACKUP_DISK_DIR="$tmp/disk" BACKUP_BROWSER_CONTROL=1
export BACKUP_RCLONE_REMOTE=
mkdir -p "$tmp/scripts/school" "$tmp/scripts/lib" "$tmp/disk/daily"
cp "$here/school/backup-job.sh" "$tmp/scripts/school/"
cp "$here/lib.sh" "$tmp/scripts/"
cp "$here/lib/"backup-{common,password}.sh "$tmp/scripts/lib/"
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
printf 'Backup jobs shell checks passed.\n'
