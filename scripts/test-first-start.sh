#!/usr/bin/env bash
# Test the shipped school bundle without a Docker daemon, a reboot, or network access.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# In the checkout, not in /tmp: install.sh refuses to install in /tmp (#978).
tmp="$(mktemp -d "$root/.test-first-start.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
fail() { echo "test-first-start: $*" >&2; exit 1; }
trap 'fail "check failed at line $LINENO"' ERR

mkdir "$tmp/bin"
"$root/scripts/build-local-deploy-bundle.sh" v0.0.0 "$tmp" \
  sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb >/dev/null
tar -C "$tmp" -xzf "$tmp/lesson3-online-deploy.tar.gz"
bundle="$tmp/lesson3-deploy"
for file in "$root/deploy/school/"*; do cmp "$file" "$bundle/scripts/school/${file##*/}"; done
grep -Fxq 'ConditionPathExists=!/srv/lesson3/.env' "$bundle/scripts/school/lesson3-first-start.service"
grep -Fxq 'After=docker.service lesson3-first-start.service' "$bundle/scripts/school/lesson3-school-boot.service"
grep -Fxq 'Type=oneshot' "$bundle/scripts/school/lesson3-school-boot.service"
grep -Fxq 'TimeoutStartSec=2h' "$bundle/scripts/school/lesson3-school-boot.service"
grep -Fxq 'Restart=on-failure' "$bundle/scripts/school/lesson3-school-boot.service"
grep -Fxq 'RestartSec=30s' "$bundle/scripts/school/lesson3-school-boot.service"
grep -Fxq 'StartLimitIntervalSec=0' "$bundle/scripts/school/lesson3-school-boot.service"
grep -Fxq 'RestartPreventExitStatus=78' "$bundle/scripts/school/lesson3-school-boot.service"
grep -Fxq 'Type=oneshot' "$bundle/scripts/school/lesson3-first-start.service"
grep -Fxq 'TimeoutStartSec=15min' "$bundle/scripts/school/lesson3-first-start.service"
grep -Fxq 'Restart=on-failure' "$bundle/scripts/school/lesson3-first-start.service"
grep -Fxq 'RestartSec=30s' "$bundle/scripts/school/lesson3-first-start.service"
grep -Fxq 'StartLimitIntervalSec=0' "$bundle/scripts/school/lesson3-first-start.service"
grep -Fxq 'RestartPreventExitStatus=78' "$bundle/scripts/school/lesson3-first-start.service"
if rg -n --glob '!test-first-start.sh' '(^|[[:space:]])start[[:space:]].*--wait' "$root/deploy" "$root/scripts"; then
  fail 'Docker Compose start must not use --wait'
fi
[[ -x "$bundle/scripts/school/backup-job.sh" ]]
[[ -x "$bundle/scripts/school/update-job.sh" ]]
grep -Fxq 'MaxConnections=2' "$bundle/scripts/school/lesson3-update-jobs.socket"
grep -Fxq 'User=root' "$bundle/scripts/school/lesson3-update-jobs@.service"
# The preceding release's updater treats every uncommented setting as a required existing key.
grep -Fxq '# UPDATE_BROWSER_CONTROL=0' "$bundle/.env.example"
if grep -q '^UPDATE_BROWSER_CONTROL=' "$bundle/.env.example"; then
  fail 'UPDATE_BROWSER_CONTROL must be commented out in the release template'
fi
grep -Fxq 'MaxConnections=2' "$bundle/scripts/school/lesson3-backup-jobs.socket"
grep -Fxq 'OnCalendar=hourly' "$bundle/scripts/school/lesson3-school-backups.timer"
# The timer makes no backup until setup has written its receipt (the school key exists by then).
grep -Fxq 'ConditionPathExists=/srv/lesson3/out/ops/backup-setup.json' "$bundle/scripts/school/lesson3-school-backups.service"
grep -Fxq 'OnCalendar=daily' "$bundle/scripts/school/lesson3-restore-retention.timer"
grep -Fxq 'Persistent=true' "$bundle/scripts/school/lesson3-restore-retention.timer"
grep -Fxq 'ExecStart=/bin/bash /srv/lesson3/scripts/restore-db.sh --discard-previous --older-than 30d' \
  "$bundle/scripts/school/lesson3-restore-retention.service"
# The script gives the copied-school backup service the login (scripts/test-install-folder.sh checks it),
# when the image instructions run it with the school services and the backup login.
awk '
  /^### Enable browser backups and the school timer$/ { section = 1; next }
  section && /^### / { exit }
  section && /^sudo scripts\/school\/install-services\.sh .*--school .*--backup-login / { found = 1 }
  END { exit !found }
' "$bundle/OPS.md" || fail 'the image instructions must give the copied-school backup service the backup login'

cat >"$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
state="$LESSON3_INSTALL_DIR/mock"
fault="${TEST_FAULT:-}"
[[ "$1" != compose || "$2" != -p ]] || set -- compose "${@:8}"
[[ "$1" != compose || "$2" != -f ]] || set -- compose "${@:4}"
echo "$*" >>"$state/calls"
volume() { sed -n 's/^LESSON3_PGDATA_VOLUME=//p' .env; }
database() { printf '%s/volumes/%s' "$state" "$(<"$state/mounted")"; }

case "$*" in
  'compose version') ;;
  'compose config --no-env-resolution --images') awk '$1 == "image:" {print $2}' compose.yaml ;;
  'image inspect '*)
    ref="${*: -1}"
    case "$fault" in
      missing-image) exit 1 ;;
      wrong-digest) printf '%s@sha256:%064d\n' "${ref%@*}" 0 ;;
      *) printf '%s\n' "$ref" ;;
    esac ;;
  'volume ls '*)
    [[ "$fault" != list-volumes ]] || exit 1
    for item in "$state"/volumes/*; do
      if [[ -d "$item" ]]; then basename "$item"; fi
    done ;;
  'compose ps --all -q postgres')
    if [[ -f "$state/mounted" ]]; then echo postgres-container; fi ;;
  'inspect '*)
    if [[ "$fault" == wrong-mount ]]; then echo 'someone-elses-volume|healthy'
    elif [[ "$fault" == delayed-postgres && ! -f "$state/postgres-healthy" ]]; then
      touch "$state/postgres-was-starting"
      echo "$(<"$state/mounted")|starting"
    else printf '%s|healthy\n' "$(<"$state/mounted")"; fi ;;
  'compose up -d --no-build --pull never --wait --wait-timeout 600 postgres')
    test_volume="$(volume)"
    [[ -n "$test_volume" ]]
    mkdir -p "$state/volumes/$test_volume"
    printf '%s\n' "$test_volume" >"$state/mounted"
    if [[ "$fault" == delayed-postgres ]]; then
      count=0
      [[ ! -f "$state/postgres-up-count" ]] || count="$(<"$state/postgres-up-count")"
      count=$((count + 1))
      printf '%s\n' "$count" >"$state/postgres-up-count"
      # Compose's health wait models the slow disk becoming ready after the first check.
      touch "$state/postgres-healthy"
    fi
    if [[ "$fault" == postgres-up ]]; then
      cat .env >&2 # Simulate a diagnostic that includes secret values.
      exit 1
    fi ;;
  'compose run --rm --no-deps -T --pull never migrate')
    if [[ ! -f "$(database)/installation-id" ]]; then openssl rand -hex 16 >"$(database)/installation-id"; fi ;;
  'compose exec '*)
    sql="$(cat)"
    db="$(database)"
    [[ -f "$db/installation-id" ]]
    case "$sql" in
      'UPDATE public.system_settings SET hardware_id '*)
        [[ ! -f "$state/app-running" ]]
        id="${*: -1}"
        [[ ! -f "$db/hardware" || "$(<"$db/hardware")" == "${id#hardware=}" ]]
        printf '%s\n' "${id#hardware=}" >"$db/hardware"
        echo recorded ;;
      'SELECT coalesce(hardware_id, '*)
        [[ "$fault" != read-database ]] || exit 1
        [[ "$sql" == *'setup_by IS NOT NULL OR setup_at IS NOT NULL'* && "$sql" == *'FROM public.users'* ]]
        setup=empty
        [[ ! -f "$db/setup-by" && ! -f "$db/setup-at" && ! -f "$db/users" ]] || setup=set-up
        copied=''
        if [[ -f "$db/copied" ]]; then copied="$(<"$db/copied")"; fi
        printf '%s|%s|%s\n' "$(<"$db/hardware")" "$copied" "$setup" ;;
      'UPDATE public.system_settings SET copied_hardware_id '*)
        id="${*: -3:1}"
        printf '%s\n' "${id#hardware=}" >"$db/copied"
        echo flagged ;;
      *) exit 99 ;;
    esac ;;
  'compose ps --status running --services app')
    if [[ -f "$state/app-running" ]]; then echo app; fi ;;
  'compose stop app'|'compose stop app postgres')
    rm -f "$state/app-running"
    if [[ "$fault" == setup-race ]]; then touch "$(database)/setup-by"; fi ;;
  'compose up -d --no-deps --no-build --pull never gotenberg app')
    [[ "$fault" != delayed-postgres || -f "$state/postgres-healthy" ]] || exit 1
    [[ -s "$(database)/hardware" && -s out/ops/hardware-id ]]
    [[ "$fault" != app-up ]] || exit 1
    current="$(cat out/ops/hardware-id)"
    if [[ "$current" != "$(<"$(database)/hardware")" ]]; then
      [[ "$current" == "$(<"$(database)/copied")" ]]
    fi
    cache="$(sed -n 's/^LESSON3_ARTIFACT_VOLUME=//p' .env)"
    [[ -n "$cache" ]]
    mkdir -p "$state/volumes/$cache"
    touch "$state/app-running" ;;
  'compose up -d --no-build --pull never') touch "$state/app-running" ;; # install.sh --offline
  *) exit 99 ;;
esac
STUB

cat >"$tmp/bin/curl" <<'STUB'
#!/usr/bin/env bash
[[ "$*" == *'http://127.0.0.1:3001/login' && -f "$LESSON3_INSTALL_DIR/mock/app-running" ]]
STUB
cat >"$tmp/bin/openssl" <<'STUB'
#!/usr/bin/env bash
if [[ "${TEST_FAULT:-}" == prepare && "$*" == 'rand -hex 32' ]]; then exit 1; fi
exec "$TEST_OPENSSL" "$@"
STUB
chmod +x "$tmp/bin/"*
TEST_OPENSSL="$(command -v openssl)"
export TEST_OPENSSL
export PATH="$tmp/bin:$PATH"
old_id=aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa
new_id=bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb
default_volume=lesson3_lesson3_pgdata
export LESSON3_BACKUP_DISK_DIR="$tmp/backup-disk" LESSON3_ARES_RECIPIENT_FILE="$tmp/ares-recipient"
fresh() {
  export LESSON3_INSTALL_DIR="$tmp/$1" LESSON3_SYS_DIR="$tmp/$1/sys"
  export LESSON3_UPDATE_STATE_DIR="$tmp/$1/update-state"
  cp -R "$bundle" "$LESSON3_INSTALL_DIR"
  cd "$LESSON3_INSTALL_DIR"
  mkdir -p mock/volumes "$LESSON3_SYS_DIR/class/dmi/id"
  touch mock/calls
  printf '%s\n' "$old_id" >"$LESSON3_SYS_DIR/class/dmi/id/product_uuid"
}
cat >"$tmp/bin/install" <<'STUB'
#!/usr/bin/env bash
if [[ "$*" == "-d -m 0700 -o 1001 -g 1001 $LESSON3_UPDATE_STATE_DIR/incoming/phone" ]]; then
  mkdir -p -m 0700 -- "${@: -1}"
else
  /usr/bin/install "$@"
fi
STUB
chmod +x "$tmp/bin/install"
boot() { ./scripts/school/first-start.sh >mock/output 2>&1 || { cat mock/output >&2; fail "boot failed"; }; }
refused() {
  local reason="$1"
  shift
  if "$@" >mock/output 2>&1; then fail "unexpected success ($reason)"; fi
  grep -Fq "$reason" mock/output || fail "the error did not mention $reason"
}
refused_with_status() {
  local reason="$1" expected="$2" status=0
  shift 2
  "$@" >mock/output 2>&1 || status=$?
  [[ "$status" == "$expected" ]] || fail "expected exit status $expected, got $status ($reason)"
  grep -Fq "$reason" mock/output || fail "the error did not mention $reason"
}
new_hardware() { printf '%s\n' "$new_id" >"$LESSON3_SYS_DIR/class/dmi/id/product_uuid"; }
secret() { sed -n "s/^$1=//p" "${2:-.env}"; }
no_secret() {
  local file value key
  for file in "$@"; do
    for key in POSTGRES_PASSWORD PAYLOAD_SECRET; do
      value="$(secret "$key" "$file")"
      [[ "$value" =~ ^[0-9a-f]{64}$ ]] || fail "missing generated $key"
      if grep -Fq "$value" mock/output out/ops/first-start.log mock/calls; then fail "$key leaked"; fi
    done
  done
}
no_start_or_stop() {
  if grep -Eq '^compose (up|stop|start|run) ' mock/calls; then fail "running services changed"; fi
}

fresh first
boot
cp .env "$tmp/first.env"
cp "mock/volumes/$default_volume/installation-id" "$tmp/first.id"
[[ "$(stat -c '%a' .env)" == 600 && "$(secret ADMIN_URL)" == http://ares.local:3001 ]]
[[ "$(secret BACKUP_BROWSER_CONTROL)" == 1 ]]
[[ "$(stat -c '%a' .first-start-kept)" == 700 ]] || fail "new first-start records directory must have mode 700"
[[ "$(cat out/ops/hardware-id)" == "dmi:$old_id" ]]
no_secret .env
cp out/ops/first-start.log "$tmp/first.log"
: >mock/calls
boot
cmp .env "$tmp/first.env"
cmp out/ops/first-start.log "$tmp/first.log"
no_start_or_stop

# An existing container can still be starting after boot. Compose up --wait waits for its health.
rm -f mock/app-running mock/postgres-healthy mock/postgres-was-starting mock/postgres-up-count
: >mock/calls
TEST_FAULT=delayed-postgres boot
grep -Fxq 'compose up -d --no-build --pull never --wait --wait-timeout 600 postgres' mock/calls
[[ -f mock/postgres-was-starting && -f mock/postgres-healthy && -f mock/app-running &&
  "$(<mock/postgres-up-count)" -ge 1 ]] || \
  fail 'the boot did not wait for initially unhealthy Postgres to become healthy'

cat >"$tmp/bin/id" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$#" == 2 && "$1" == -u ]]
printf '%s\n' "$2" >>"$LESSON3_INSTALL_DIR/mock/uid-lookups"
case "$2" in
  school-backup) echo 1000 ;;
  root-alias) echo 0 ;;
  missing-login) exit 1 ;;
  lookup-failed) echo 1000; exit 1 ;;
  *) exit 99 ;;
esac
STUB
cat >"$tmp/bin/chown" <<'STUB'
#!/usr/bin/env bash
# TEST_CHOWN_FAIL: a power cut stand-in, between making the disk backup folder and giving it away.
[[ -z "${TEST_CHOWN_FAIL:-}" || "$*" != *.partial.* ]] || exit 1
printf '%s\n' "$*" >>"$LESSON3_INSTALL_DIR/mock/ownership"
STUB
chmod +x "$tmp/bin/id" "$tmp/bin/chown"

fresh backup-login
for login in 'school/backup' '-root' root-alias missing-login lookup-failed; do
  LESSON3_BACKUP_USER="$login" refused 'The backup login must be an existing non-root user.' ./scripts/school/first-start.sh
  [[ ! -e mock/ownership ]] || fail "invalid backup login reached chown"
  no_start_or_stop
done
[[ "$(cat mock/uid-lookups)" == $'root-alias\nmissing-login\nlookup-failed' ]]
LESSON3_BACKUP_USER=school-backup boot
grep -Fxq -- '-- school-backup .env out/ops' mock/ownership
grep -Fxq 'UPDATE_BROWSER_CONTROL=1' .env
grep -Fxq "LESSON3_UPDATE_PHONE_DIR=$LESSON3_UPDATE_STATE_DIR/incoming/phone" .env
[[ -d "$LESSON3_UPDATE_STATE_DIR/incoming/phone" ]]
[[ "$(stat -c '%a' .env)" == 600 && "$(stat -c '%a' out/ops)" == 755 ]]
# First start makes the root-owned disk backup folder for the backup login, once. The folder is
# given away before it appears under its own name.
grep -Eq -- "^-- school-backup ${tmp//./\\.}/\\.backup-disk\\.partial\\.[A-Za-z0-9]{6}\$" mock/ownership
[[ "$(stat -c '%a' "$LESSON3_BACKUP_DISK_DIR")" == 700 ]]
[[ -z "$(find "$tmp" -maxdepth 1 -name '.backup-disk.partial.*')" ]]
: >mock/ownership
LESSON3_BACKUP_USER=school-backup boot
[[ ! -s mock/ownership ]] || fail "an existing disk backup folder was changed"

# Power fails after the folder is made and before it is given away: no root-owned backup folder is
# left, and the next start makes it properly, removing the leftover.
rmdir "$LESSON3_BACKUP_DISK_DIR"
TEST_CHOWN_FAIL=1 LESSON3_BACKUP_USER=school-backup boot
[[ ! -e "$LESSON3_BACKUP_DISK_DIR" ]] || fail "a disk backup folder appeared before it was given away"
grep -Fq "Could not create the disk backup folder" mock/output
mkdir -m 0700 "$tmp/.backup-disk.partial.left01"
LESSON3_BACKUP_USER=school-backup boot
[[ -d "$LESSON3_BACKUP_DISK_DIR" && "$(stat -c '%a' "$LESSON3_BACKUP_DISK_DIR")" == 700 ]]
grep -Fq "Created the disk backup folder" mock/output
[[ -z "$(find "$tmp" -maxdepth 1 -name '.backup-disk.partial.*')" ]] || fail "a leftover folder stayed"

# A browser operation interrupted with the app down must resume on the same hardware before
# opening the database or starting writers. A copied server and a disabled switch must refuse.
cat >"$tmp/bin/runuser" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$*" == '-u school-backup -- bash scripts/restore-db.sh --resume --browser-id 0123456789abcdef0123456789abcdef' ]]
printf 'restore resumed\n' >>mock/calls
sed -i 's/"state": "swapped"/"state": "provisional"/' out/ops/restore-journal.json
STUB
chmod +x "$tmp/bin/runuser"
cat >out/ops/restore-journal.json <<'JOURNAL'
{
  "state": "swapped",
  "browserId": "0123456789abcdef0123456789abcdef",
  "version": "1"
}
JOURNAL
rm -f mock/app-running
: >mock/calls
new_hardware
LESSON3_BACKUP_USER=school-backup refused 'A restore was interrupted' ./scripts/school/first-start.sh
no_start_or_stop
printf '%s\n' "$old_id" >"$LESSON3_SYS_DIR/class/dmi/id/product_uuid"
sed -i 's/^BACKUP_BROWSER_CONTROL=1$/BACKUP_BROWSER_CONTROL=0/' .env
LESSON3_BACKUP_USER=school-backup refused 'A restore was interrupted' ./scripts/school/first-start.sh
no_start_or_stop
[[ "$(grep -c '^restore resumed$' mock/calls || true)" == 0 ]]
sed -i 's/^BACKUP_BROWSER_CONTROL=0$/BACKUP_BROWSER_CONTROL=1/' .env
: >mock/calls
LESSON3_BACKUP_USER=school-backup boot
awk '/^restore resumed$/ { resumed = 1 } /^compose exec / { exit !resumed } END { if (!resumed) exit 1 }' mock/calls
[[ -f mock/app-running ]]

# The image's ARES recovery key reaches .env once; a bad file is reported and never used.
fresh ares-key
ares_key="age1$(printf 'q%.0s' {1..58})"
printf '%s\n' "$ares_key" >"$LESSON3_ARES_RECIPIENT_FILE"
boot
[[ "$(secret BACKUP_AGE_RECIPIENT)" == "$ares_key" && "$(stat -c '%a' .env)" == 600 ]]
no_secret .env
cp .env "$tmp/ares.env"
boot
cmp .env "$tmp/ares.env"
fresh ares-key-invalid
printf 'not-an-age-key\n' >"$LESSON3_ARES_RECIPIENT_FILE"
boot
[[ -z "$(secret BACKUP_AGE_RECIPIENT)" ]]
grep -Fq 'not a valid age public key' out/ops/first-start.log
rm "$LESSON3_ARES_RECIPIENT_FILE"

fresh second
printf '00000000-0000-0000-0000-000000000000\n' >"$LESSON3_SYS_DIR/class/dmi/id/product_uuid"
mkdir -p "$LESSON3_SYS_DIR/class/net"/{en1/device,en0/device,en0/wireless,ethvirtual}
for nic in en1 en0 ethvirtual; do printf '1\n' >"$LESSON3_SYS_DIR/class/net/$nic/type"; done
printf '02:00:00:00:00:01\n' >"$LESSON3_SYS_DIR/class/net/en1/address"
printf '02:00:00:00:00:02\n' >"$LESSON3_SYS_DIR/class/net/en0/address"
printf '02:00:00:00:00:03\n' >"$LESSON3_SYS_DIR/class/net/ethvirtual/address"
boot
[[ "$(cat out/ops/hardware-id)" == 'mac:02:00:00:00:00:01' ]]
[[ "$(secret PAYLOAD_SECRET)" != "$(secret PAYLOAD_SECRET "$tmp/first.env")" ]]
[[ "$(secret POSTGRES_PASSWORD)" != "$(secret POSTGRES_PASSWORD "$tmp/first.env")" ]]
if cmp -s "$tmp/first.id" "mock/volumes/$default_volume/installation-id"; then fail "Installation ID was reused"; fi
no_secret .env

fresh interrupted
TEST_FAULT=postgres-up refused 'saved settings' ./scripts/school/first-start.sh
cp .env "$tmp/interrupted.env"
[[ -d "mock/volumes/$default_volume" && ! -f mock/app-running ]]
no_secret .env
boot
cmp .env "$tmp/interrupted.env"
[[ ! -e .first-start-pending && -f mock/app-running ]]

fresh app-interrupted
TEST_FAULT=app-up refused 'app did not start' ./scripts/school/first-start.sh
cp .env "$tmp/app-interrupted.env"
[[ ! -e .first-start-pending && ! -e mock/app-running ]]
boot
cmp .env "$tmp/app-interrupted.env"

fresh clean-copy
boot
cp .env "$tmp/old.env"
# Simulate loose permissions on the existing directory before resuming.
chmod 755 .first-start-kept
touch "mock/volumes/$default_volume/old-data"
old_cache="$(secret LESSON3_ARTIFACT_VOLUME)"
touch "mock/volumes/$old_cache/old-document"
new_hardware
TEST_FAULT=prepare refused 'prepare the school' ./scripts/school/first-start.sh
[[ ! -e .env && ! -f mock/app-running ]]
cmp "$tmp/old.env" .first-start-pending/previous.env
TEST_FAULT=postgres-up refused 'saved settings' ./scripts/school/first-start.sh
cp .env "$tmp/copy.env"
replacement="$(secret LESSON3_PGDATA_VOLUME)"
[[ "$replacement" != "$default_volume" ]]
no_secret .env "$tmp/old.env"
boot
cmp .env "$tmp/copy.env"
cmp "$tmp/old.env" ".first-start-kept/$replacement/previous.env"
[[ "$(stat -c '%a' .first-start-kept)" == 700 ]] || fail "existing first-start records directory must have mode 700"
[[ "$(stat -c '%a' ".first-start-kept/$replacement/previous.env")" == 600 ]]
[[ -f "mock/volumes/$default_volume/old-data" ]]
[[ ! -e "mock/volumes/$replacement/old-data" ]]
[[ -f "mock/volumes/$old_cache/old-document" ]]
replacement_cache="$(secret LESSON3_ARTIFACT_VOLUME)"
[[ "$replacement_cache" != "$old_cache" && -d "mock/volumes/$replacement_cache" ]]
[[ "$(secret PAYLOAD_SECRET)" != "$(secret PAYLOAD_SECRET "$tmp/old.env")" ]]
[[ "$(secret POSTGRES_PASSWORD)" != "$(secret POSTGRES_PASSWORD "$tmp/old.env")" ]]
if cmp -s "mock/volumes/$default_volume/installation-id" "mock/volumes/$replacement/installation-id"; then
  fail "the replacement database kept the old Installation ID"
fi
[[ "$(cat out/ops/hardware-id)" == "dmi:$new_id" ]]
[[ "$(cat "mock/volumes/$replacement/hardware")" == "dmi:$new_id" ]]
no_secret .env ".first-start-kept/$replacement/previous.env"

for evidence in setup-by setup-at users setup-race; do
  fresh "set-up-$evidence"
  boot
  cp .env "$tmp/set-up.env"
  db="mock/volumes/$default_volume"
  if [[ "$evidence" != setup-race ]]; then touch "$db/$evidence"; fi
  touch "$db/school-data"
  new_hardware
  if [[ "$evidence" == setup-by ]]; then rm mock/app-running; fi
  : >mock/calls
  TEST_FAULT="$evidence" boot
  if [[ "$evidence" == users ]]; then no_start_or_stop; fi
  cmp .env "$tmp/set-up.env"
  [[ "$(cat "$db/copied")" == "dmi:$new_id" && "$(cat "$db/hardware")" == "dmi:$old_id" ]]
  [[ -f "$db/school-data" && ! -e .first-start-pending ]]
  no_secret .env
done

for fault in read-database wrong-mount; do
  fresh "$fault"
  boot
  cp .env "$tmp/protected.env"
  new_hardware
  : >mock/calls
  if [[ "$fault" == wrong-mount ]]; then
    TEST_FAULT="$fault" refused_with_status 'unexpected database volume' 78 ./scripts/school/first-start.sh
  else
    TEST_FAULT="$fault" refused 'database' ./scripts/school/first-start.sh
  fi
  cmp .env "$tmp/protected.env"
  no_start_or_stop
  [[ ! -e .first-start-pending ]]
done

fresh existing-volume
mkdir "mock/volumes/$default_volume"
refused 'already exists' ./scripts/school/first-start.sh
[[ ! -e .env ]]
no_start_or_stop

fresh existing-env
./install.sh --prepare-only >/dev/null
cp .env "$tmp/existing.env"
refused 'existing .env' ./scripts/school/first-start.sh
cmp .env "$tmp/existing.env"
no_start_or_stop

fresh no-hardware
rm "$LESSON3_SYS_DIR/class/dmi/id/product_uuid"
refused 'Cannot find a hardware ID' ./scripts/school/first-start.sh
[[ ! -e .env ]]
no_start_or_stop

# Run by hand without LESSON3_INSTALL_DIR (#978), it works in its own installation, not /srv/lesson3.
fresh own-folder
rm "$LESSON3_SYS_DIR/class/dmi/id/product_uuid"
if (cd / && env -u LESSON3_INSTALL_DIR "$LESSON3_INSTALL_DIR/scripts/school/first-start.sh") >mock/output 2>&1; then
  fail 'first start ran without a hardware ID'
fi
grep -Fq 'Cannot find a hardware ID' out/ops/first-start.log || fail 'first start did not use its own folder'
[[ ! -e .env ]]
no_start_or_stop

fresh offline
for fault in wrong-digest missing-image; do
  TEST_FAULT="$fault" refused 'missing or has the wrong digest' ./install.sh --offline
  TEST_FAULT="$fault" refused 'missing or has the wrong digest' ./scripts/school/first-start.sh
  [[ ! -e .env ]]
done
no_start_or_stop
./install.sh --offline >mock/output 2>&1
grep -Fxq 'compose up -d --no-build --pull never' mock/calls
no_secret .env

# A reboot in the middle of an update or a go-back (#848). From the go-back copy on, the boot service
# must leave the app stopped and say who finishes it; before the copy it starts the app as usual.
fresh update-reboot
boot
for phase in copied activating going-back restoring restored; do
  mkdir -p .update-pending
  printf '%s\n' "$phase" >.update-pending/phase
  rm -f mock/app-running
  : >mock/calls
  refused 'An update or a go-back was interrupted' ./scripts/school/first-start.sh
  no_start_or_stop
  [[ ! -f mock/app-running ]] || fail "a reboot started the app during an update ($phase)"
done
rm -rf .update-pending
for phase in going-back restoring restored staged; do
  mkdir -p .go-back-pending
  printf '%s\n' "$phase" >.go-back-pending/phase
  refused 'An update or a go-back was interrupted' ./scripts/school/first-start.sh
  no_start_or_stop
done
printf '%s\n' went-back >.go-back-pending/phase
rm -f mock/app-running
boot
[[ -f mock/app-running ]] || fail "a reboot after going back on purpose left the previous version stopped"
rm -rf .go-back-pending
for phase in staged backed-up went-back; do
  mkdir -p .update-pending
  printf '%s\n' "$phase" >.update-pending/phase
  rm -f mock/app-running
  boot
  [[ -f mock/app-running ]] || fail "a reboot at '$phase' (before the copy, or after going back) left the app stopped"
done
rm -rf .update-pending

# ⚑ The boot service and an update resumed at the same time (review 2026-12-17). The boot service finds an
# update at "backed-up" (app may start), but the update holds its lock and, meanwhile, stops the app and
# takes its go-back copy ("copied"). The boot service must wait for the lock and then judge the journal as
# it is: it must not start the old app after the copy was taken.
mkdir -p .update-pending
printf '%s\n' backed-up >.update-pending/phase
rm -f mock/app-running
: >mock/calls
exec {update_lock}>>.update.lock
flock "$update_lock"
# (Without the test's own lock descriptor, which would hold the lock for the boot service too.)
./scripts/school/first-start.sh >mock/output 2>&1 {update_lock}>&- &
boot_pid=$!
waited=0
while kill -0 "$boot_pid" 2>/dev/null && ((waited < 30)); do
  [[ ! -f mock/app-running ]] || fail "the boot service started the app while an update held its lock"
  sleep 0.1
  waited=$((waited + 1))
done
kill -0 "$boot_pid" 2>/dev/null || fail "the boot service did not wait for the update's lock"
printf '%s\n' copied >.update-pending/phase
exec {update_lock}>&-
if wait "$boot_pid"; then fail "the boot service started after the update took its go-back copy"; fi
grep -Fq 'An update or a go-back was interrupted' mock/output || fail "the boot service did not say an update is unfinished"
[[ ! -f mock/app-running ]] || fail "the boot service started the old app after the go-back copy was taken"
no_start_or_stop
rm -rf .update-pending

if grep -Eq '^(compose pull|pull)( |$)' "$tmp"/*/mock/calls; then fail "the offline path attempted a pull"; fi
echo 'test-first-start: PASS'
