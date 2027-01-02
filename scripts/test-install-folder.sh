#!/usr/bin/env bash
# Test the installation folder check (install.sh) and scripts/school/install-services.sh (#978), without
# root, systemd changes or network access. systemctl, usermod, getent (users 1001 and lesson3-app) and
# useradd are stubs; units go to a scratch folder.
set -euo pipefail
export LC_ALL=C
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fail() { echo "test-install-folder: $*" >&2; exit 1; }
trap 'fail "check failed at line $LINENO"' ERR
# The scratch folder is in the checkout, not in /tmp: install.sh refuses /tmp on purpose.
work="$(cd "$(mktemp -d "$root/.test-install-folder.XXXXXX")" && pwd -P)"
trap 'rm -rf "$work"' EXIT
chmod 0755 "$work"

"$root/scripts/build-local-deploy-bundle.sh" v0.0.0 "$work/assets" \
  sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb >/dev/null
tar -C "$work/assets" -xzf "$work/assets/lesson3-online-deploy.tar.gz"
bundle="$work/assets/lesson3-deploy"
[[ -x "$bundle/scripts/school/install-services.sh" ]] || fail 'the bundle must ship install-services.sh'
# shellcheck source=deploy/online/go-back-steps.sh
source "$bundle/scripts/lib/go-back-steps.sh"

# Runs "$@" and expects it to fail with a message holding every later argument given after --.
refused() {
  local output args=()
  while [[ "$1" != -- ]]; do args+=("$1"); shift; done
  shift
  if output="$("${args[@]}" 2>&1)"; then fail "accepted: ${args[*]}"; fi
  for want in "$@"; do
    [[ "$output" == *"$want"* ]] || fail "'${args[*]}' said: $output (expected '$want')"
  done
}
check_folder() { "$bundle/install.sh" --check-folder "$1"; }

# ── The folder check ──────────────────────────────────────────────────────────────────────────────
# A web server's folder, also reached through a shortcut, as Mark's /mnt/sda3/var/www/lesson3-deploy was.
mkdir -p "$work/srv/ares/resources/var/www/lesson3-deploy" "$work/mnt" "$work/site/htdocs" \
  "$work/site/public_html/x" "$work/site/HTML" "$work/site/WWW/x"
ln -s "$work/srv/ares/resources" "$work/mnt/sda3"
mkdir -p "$work/opt/private"
ln -s "$work/opt/private" "$work/site/htdocs/published"
refused check_folder "$work/site/htdocs/published" -- "web server's folder" /srv/content-manager
refused check_folder "$work/mnt/sda3/var/www/lesson3-deploy" -- \
  "$work/mnt/sda3/var/www/lesson3-deploy (really $work/srv/ares/resources/var/www/lesson3-deploy)" \
  "web server's folder" /srv/content-manager
for dir in "$work/site/htdocs" "$work/site/public_html/x" "$work/site/HTML" "$work/site/WWW/x" \
  /var/www /var/www/lesson3 /srv/www/content-manager /srv/http/content-manager /usr/share/nginx/html/m /usr/share/httpd/m; do
  refused check_folder "$dir" -- "cannot be installed in $dir" "web server's folder" /srv/content-manager
done
for place in /tmp /var/tmp /dev/shm /run /media /proc /sys /boot /var/lib/docker; do
  for dir in "$place" "$place/content-manager-test-$$"; do
    # A place this user cannot open (such as /var/lib/docker) is refused as unopenable instead.
    refused check_folder "$dir" -- "$dir" /srv/content-manager
  done
done
refused check_folder /tmp/content-manager-test-$$ -- "It is inside /tmp, which the system empties"
refused check_folder /root -- /root /srv/content-manager # this user may not be able to open it
for dir in / /home /home/someone-$$ "$HOME"; do
  refused check_folder "$dir" -- "top of the disk or a home folder" /srv/content-manager
done
mkdir -p "$work/custom-home" "$work/home-bin"
cat >"$work/home-bin/getent" <<'STUB'
#!/usr/bin/env bash
printf 'test-login:x:2000:2000:,,,:%s:/bin/bash\n' "$TEST_CUSTOM_HOME"
STUB
chmod +x "$work/home-bin/getent"
PATH="$work/home-bin:$PATH" TEST_CUSTOM_HOME="$work/custom-home" \
  refused check_folder "$work/custom-home" -- 'top of the disk or a home folder' /srv/content-manager
refused check_folder "$work/new/../x" -- "cannot open the folder" /srv/content-manager
for dir in /srv/content-manager /opt/x /srv/lesson3 "$HOME/content-manager" "$work/srv/content-manager"; do
  check_folder "$dir" >/dev/null || fail "refused the safe folder $dir"
done

# install.sh refuses before it writes anything.
cp -R "$bundle/." "$work/srv/ares/resources/var/www/lesson3-deploy/"
refused "$work/mnt/sda3/var/www/lesson3-deploy/install.sh" --prepare-only -- "web server's folder" /srv/content-manager
[[ ! -e "$work/srv/ares/resources/var/www/lesson3-deploy/.env" ]] || fail 'install.sh wrote .env in a web folder'
cp -R "$bundle/." "$work/opt/private/"
refused "$work/site/htdocs/published/install.sh" --prepare-only -- "web server's folder" /srv/content-manager
[[ ! -e "$work/opt/private/.env" ]] || fail 'install.sh wrote .env through a shortcut in a web folder'
# --check-signing writes nothing in the folder, so it still runs there: an update runs it from where
# the new release was unpacked, which may be in /tmp.
if command -v ssh-keygen >/dev/null 2>&1; then
  "$work/mnt/sda3/var/www/lesson3-deploy/install.sh" --check-signing >/dev/null
fi

# ── install-services.sh ───────────────────────────────────────────────────────────────────────────
mkdir "$work/bin"
cat >"$work/bin/systemctl" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$TEST_CALLS"
[[ "${TEST_FAULT:-}" != systemctl && "${TEST_FAULT:-}" != "$1" ]] || exit 1
if [[ "$1" == show ]]; then
  if [[ "${*: -1}" == "${TEST_STOPPED_UNIT:-}" ]]; then
    echo inactive
  else
    echo "${TEST_ACTIVE_STATE:-active}"
  fi
fi
STUB
cat >"$work/bin/usermod" <<'STUB'
#!/usr/bin/env bash
printf 'usermod %s\n' "$*" >>"$TEST_CALLS"
STUB
# getent passwd 1001 and getent passwd lesson3-app read TEST_USERS (passwd format). Classroom Navigator's group
# exists when TEST_NAVIGATOR_GROUP is set. Other lookups are real.
cat >"$work/bin/getent" <<'STUB'
#!/usr/bin/env bash
if [[ "$1" == passwd && $# == 2 && ( "$2" == 1001 || "$2" == lesson3-app ) ]]; then
  awk -F: -v k="$2" '$1 == k || $3 == k { print; found = 1; exit } END { exit !found }' "$TEST_USERS"
  exit
fi
if [[ "$*" == 'group ares-backup' ]]; then
  [[ -n "${TEST_NAVIGATOR_GROUP:-}" ]] || exit 2
  echo 'ares-backup:x:990:'
  exit
fi
exec /usr/bin/getent "$@"
STUB
# useradd adds to TEST_USERS. The script must make the user before it writes any unit.
cat >"$work/bin/useradd" <<'STUB'
#!/usr/bin/env bash
printf 'useradd %s\n' "$*" >>"$TEST_CALLS"
[[ -z "$(find "$LESSON3_SERVICES_TEST_DIR" -mindepth 1 -print -quit)" ]] \
  || { echo 'useradd ran after a unit was written' >&2; exit 1; }
uid= name=
while (( $# )); do
  case "$1" in
    --uid) uid="$2"; shift ;;
    --shell) shift ;;
    -*) ;;
    *) name="$1" ;;
  esac
  shift
done
printf '%s:x:%s:%s::/nonexistent:/usr/sbin/nologin\n' "$name" "$uid" "$uid" >>"$TEST_USERS"
STUB
cat >"$work/bin/id" <<'STUB'
#!/usr/bin/env bash
if [[ -n "${TEST_ROCK_DOCKER:-}" && "$*" == "-nG -- $(/usr/bin/id -u)" ]]; then
  if [[ "$TEST_ROCK_DOCKER" == yes ]]; then echo docker; fi
  exit 0
fi
if [[ -n "${TEST_LOGIN_GROUPS:-}" && "$1" == -nG ]]; then echo "$TEST_LOGIN_GROUPS"; exit 0; fi
exec /usr/bin/id "$@"
STUB
chmod +x "$work/bin/"*
export PATH="$work/bin:$PATH" TEST_CALLS="$work/calls" LESSON3_SERVICES_TEST_DIR="$work/systemd" \
  TEST_USERS="$work/users"
login="$(id -un)"
all=(lesson3-first-start.service lesson3-school-boot.service lesson3-copied-school-backup@.service
  lesson3-copied-school-backup.socket lesson3-backup-jobs@.service lesson3-backup-jobs.socket
  lesson3-restore-retention.service lesson3-restore-retention.timer lesson3-school-backups.service
  lesson3-school-backups.timer lesson3-update-jobs@.service lesson3-update-jobs.socket)
[[ "$(cd "$bundle/scripts/school" && printf '%s\n' lesson3-*)" == "$(printf '%s\n' "${all[@]}" | sort)" ]] \
  || fail 'the test must cover every unit in deploy/school'

# A fresh installation folder for a case, owned and writable only by this test's "root".
fresh() {
  rm -rf "$work/systemd" "$work/srv/$1" "$TEST_CALLS" "$work/lesson3-backups-old"
  mkdir -p "$work/systemd" "$work/srv"
  chmod 0755 "$work/srv"
  cp -R "$bundle" "$work/srv/$1"
  chmod -R go-w "$work/srv/$1"
  chmod 0755 "$work/srv/$1"
  folder="$work/srv/$1"
  touch "$TEST_CALLS"
  # The app's user 1001 exists, as on Mark's and the Rock's machines. A case changes TEST_USERS to test others.
  printf 'nextjs:x:1001:1001::/nonexistent:/usr/sbin/nologin\n' >"$TEST_USERS"
}
nothing_written() {
  [[ -z "$(find "$work/systemd" -mindepth 1 -print -quit)" ]] || fail "units were written: $(find "$work/systemd" -mindepth 1)"
  [[ ! -s "$TEST_CALLS" ]] || fail "systemctl ran: $(cat "$TEST_CALLS")"
}
services() { "$folder/scripts/school/install-services.sh" "$@"; }
refresh_services() {
  local TARGET="${1:-$folder}"
  refresh_school_services
}

check_socket() {
  local unit="$1" name="$2" address="$folder/out/ops/$2.sock" link
  if (( ${#address} > 107 )); then
    link="/run/lesson3-$name-install"
    grep -Fxq "ExecStartPre=:/usr/bin/ln -sfnT -- $folder $link" "$work/systemd/$unit"
    address="$link/out/ops/$name.sock"
  fi
  grep -Fxq "ListenStream=$address" "$work/systemd/$unit" || fail "$unit does not listen on $address"
}

fresh content-manager
services --school --backups --backup-timer --updates --backup-login "$login" --start >/dev/null
for unit in "${all[@]}"; do
  written="$work/systemd/$unit"
  [[ -f "$written" && ! -L "$written" ]] || fail "$unit was not written"
  [[ "$(stat -c %a "$written")" == 644 ]] || fail "$unit must be readable by systemd"
  if grep -n '/srv/lesson3' "$written"; then fail "$unit still names /srv/lesson3"; fi
  # Apart from socket addresses, the shipped unit changes only its folder and header.
  diff <(sed -e '1d' -e '/^ListenStream=/d' -e '/^ExecStartPre=:\/usr\/bin\/ln /d' "$written") \
    <(sed -e "s|/srv/lesson3|$folder|g" -e '/^ListenStream=/d' "$bundle/scripts/school/$unit") \
    || fail "$unit differs from the shipped unit by more than its folder"
  [[ "$(head -n1 "$written")" == "# Written by $folder/scripts/school/install-services.sh."* ]]
done
grep -Fxq "ExecStart=$folder/scripts/school/first-start.sh" "$work/systemd/lesson3-first-start.service"
grep -Fxq "ConditionPathExists=!$folder/.env" "$work/systemd/lesson3-first-start.service"
for unit in lesson3-first-start.service lesson3-school-boot.service; do
  grep -Fxq "Environment=LESSON3_INSTALL_DIR=$folder" "$work/systemd/$unit"
  grep -Fxq "RequiresMountsFor=$folder" "$work/systemd/$unit"
  [[ "$(cat "$work/systemd/$unit.d/backup-login.conf")" == $'[Service]\nEnvironment=LESSON3_BACKUP_USER='"$login" ]]
done
# The folder for old backups: the backup login's own, and no mount of its own inside the service.
[[ "$(stat -c '%a %U' "$work/lesson3-backups-old")" == "700 $login" ]] || fail 'the folder for old backups is missing or not private'
if grep -q '^StateDirectory' "$work/systemd/lesson3-backup-jobs@.service"; then fail 'systemd would mount the folder for old backups separately'; fi
check_socket lesson3-backup-jobs.socket backup-jobs
check_socket lesson3-update-jobs.socket update-jobs
check_socket lesson3-copied-school-backup.socket copied-school-backup
grep -Fxq "RequiresMountsFor=$folder /var/lib/lesson3-update" "$work/systemd/lesson3-update-jobs@.service"
grep -Fxq "ConditionPathExists=$folder/out/ops/backup-setup.json" "$work/systemd/lesson3-school-backups.service"
grep -Fxq "ExecStart=/bin/bash $folder/scripts/restore-db.sh --discard-previous --older-than 30d" \
  "$work/systemd/lesson3-restore-retention.service"
# The four backup services, the "Start fresh" one included, run as the backup login. Updates stay root's.
for unit in lesson3-copied-school-backup@.service lesson3-backup-jobs@.service lesson3-school-backups.service \
  lesson3-restore-retention.service; do
  [[ "$(cat "$work/systemd/$unit.d/backup-login.conf")" == $'[Service]\nUser='"$login" ]] || fail "$unit runs as $login"
done
[[ ! -e "$work/systemd/lesson3-update-jobs@.service.d" ]]
grep -Fxq 'User=root' "$work/systemd/lesson3-update-jobs@.service"
enabled=(lesson3-first-start.service lesson3-school-boot.service lesson3-copied-school-backup.socket
  lesson3-backup-jobs.socket lesson3-restore-retention.timer lesson3-school-backups.timer lesson3-update-jobs.socket)
expected="daemon-reload
reenable -- ${enabled[*]}"
for unit in "${enabled[@]}"; do
  case "$unit" in *.socket|*.timer) expected+=$'\n'"restart -- $unit" ;; esac
done
if [[ " $(id -nG -- "$login") " != *" docker "* ]]; then expected="usermod -aG docker -- $login"$'\n'"$expected"; fi
[[ "$(cat "$TEST_CALLS")" == "$expected" ]] || fail "unexpected systemctl calls: $(cat "$TEST_CALLS")"
[[ -z "$(find "$work/systemd" -name '.lesson3-unit*' -print -quit)" ]] || fail 'a staged unit file was left behind'

# The units pass systemd's own check where systemd-analyze can run (not in every sandbox).
verify_units() {
  local probe="$work/probe/lesson3-probe.service"
  mkdir -p "${probe%/*}"
  printf '[Service]\nType=oneshot\nExecStart=/bin/true\n' >"$probe"
  if command -v systemd-analyze >/dev/null 2>&1 && systemd-analyze verify --man=no "$probe" >/dev/null 2>&1; then
    systemd-analyze verify --man=no "${all[@]/#/$work/systemd/}" \
      || fail 'systemd-analyze verify rejected the written units'
  else
    echo 'test-install-folder: systemd-analyze cannot run here; the units were not verified by systemd'
  fi
}
verify_units

# Running it again changes nothing.
cp -R "$work/systemd" "$work/systemd-before"
: >"$TEST_CALLS"
services --school --backups --backup-timer --updates --backup-login "$login" >/dev/null
diff -r "$work/systemd-before" "$work/systemd" || fail 'a second run changed the units'
[[ "$(cat "$TEST_CALLS")" == *"reenable -- ${enabled[*]}" && "$(cat "$TEST_CALLS")" != *restart* ]] \
  || fail "without --start nothing may start: $(cat "$TEST_CALLS")"

# Classroom Navigator was installed later: one more run adds the backup login to its group and changes
# nothing else. Once the login is in the group, or when there is no such group, nothing is said or done.
: >"$TEST_CALLS"
output="$(TEST_NAVIGATOR_GROUP=1 TEST_LOGIN_GROUPS="$login docker" \
  services --school --backups --backup-timer --updates --backup-login "$login")"
diff -r "$work/systemd-before" "$work/systemd" || fail 'adding the group changed the units'
[[ "$(grep usermod "$TEST_CALLS")" == "usermod -aG ares-backup -- $login" && "$(cat "$TEST_CALLS")" != *restart* ]] \
  || fail "expected only the ares-backup group: $(cat "$TEST_CALLS")"
[[ "$output" == *"added $login to the ares-backup group"* ]] || fail "the added group was not reported: $output"
for group in 1 ''; do
  : >"$TEST_CALLS"
  output="$(TEST_NAVIGATOR_GROUP="$group" TEST_LOGIN_GROUPS="$login docker${group:+ ares-backup}" \
    services --school --backups --backup-timer --updates --backup-login "$login")"
  [[ "$(cat "$TEST_CALLS")" != *usermod* && "$output" != *ares-backup* ]] \
    || fail "the ares-backup group must be left alone: $output $(cat "$TEST_CALLS")"
done
# The repair in OPS.md adds the group and nothing else, so a service the technician turned off stays off.
for groups in "$login docker" "$login docker ares-backup"; do
  : >"$TEST_CALLS"
  output="$(TEST_NAVIGATOR_GROUP=1 TEST_LOGIN_GROUPS="$groups" services --navigator-access --backup-login "$login")"
  expected="usermod -aG ares-backup -- $login"
  if [[ "$groups" == *ares-backup ]]; then expected=''; fi
  [[ "$(cat "$TEST_CALLS")" == "$expected" && "$output" == *"No service was changed"* ]] \
    || fail "--navigator-access must only add the group: $output $(cat "$TEST_CALLS")"
done
: >"$TEST_CALLS"
for choices in "--navigator-access --backup-login $login" '--navigator-access' '--navigator-access --backup-login root' \
  "--navigator-access --backup-timer --backup-login $login" "--navigator-access --start --backup-login $login"; do
  group=1
  if [[ "$choices" == "--navigator-access --backup-login $login" ]]; then group=''; fi
  # shellcheck disable=SC2086 # The choices are separate words.
  if TEST_NAVIGATOR_GROUP="$group" TEST_LOGIN_GROUPS="$login docker" services $choices >/dev/null 2>&1; then
    fail "expected a refusal: $choices"
  fi
done
[[ ! -s "$TEST_CALLS" ]] || fail "a refused --navigator-access changed something: $(cat "$TEST_CALLS")"
diff -r "$work/systemd-before" "$work/systemd" || fail '--navigator-access changed the units'
rm -rf "$work/systemd-before"

# An update refreshes the installed groups and preserves their backup login and enabled state.
sed -i 's/TimeoutStartSec=2h/TimeoutStartSec=3h/' "$folder/scripts/school/lesson3-backup-jobs@.service"
: >"$TEST_CALLS"
# An older updater left compose.yaml for root only, and the older unit had no such folder yet.
chmod 0600 "$folder/compose.yaml"
rm -r "$work/lesson3-backups-old"
TEST_STOPPED_UNIT=lesson3-school-backups.timer refresh_services
[[ "$(stat -c %a "$folder/compose.yaml")" == 644 ]] || fail 'an update left compose.yaml unreadable for the backup login'
[[ "$(stat -c '%a %U' "$work/lesson3-backups-old")" == "700 $login" ]] || fail 'an update did not make the folder for old backups'
grep -Fxq 'TimeoutStartSec=3h' "$work/systemd/lesson3-backup-jobs@.service"
[[ "$(cat "$work/systemd/lesson3-backup-jobs@.service.d/backup-login.conf")" == $'[Service]\nUser='"$login" ]]
grep -Fxq 'restart -- lesson3-update-jobs.socket' "$TEST_CALLS"
if grep -Eq '^(reenable|restart -- lesson3-school-backups.timer)' "$TEST_CALLS"; then
  fail 'an update enabled or started a stopped unit'
fi
TEST_FAULT=restart refused refresh_services -- 'Stopped at line'
: >"$TEST_CALLS"
TEST_ACTIVE_STATE=failed refresh_services
grep -Fxq 'restart -- lesson3-update-jobs.socket' "$TEST_CALLS"
: >"$TEST_CALLS"
cp -R "$bundle" "$work/srv/unmanaged"
refresh_services "$work/srv/unmanaged"
[[ ! -s "$TEST_CALLS" ]] || fail 'an update touched the services of a separate installation'

# Exercise the Unix socket path length limit even in a short checkout path.
fresh "$(printf 'content-manager-%0100d' 0)"
services --school --backups --backup-timer --updates --backup-login "$login" >/dev/null
check_socket lesson3-backup-jobs.socket backup-jobs
check_socket lesson3-update-jobs.socket update-jobs
check_socket lesson3-copied-school-backup.socket copied-school-backup
verify_units

# An older "systemctl link" left shortcuts to the shipped units. They are replaced, and the shipped
# units they pointed to stay as they were.
fresh linked
ln -s "$folder/scripts/school/lesson3-update-jobs.socket" "$work/systemd/lesson3-update-jobs.socket"
services --updates >/dev/null
[[ -f "$work/systemd/lesson3-update-jobs.socket" && ! -L "$work/systemd/lesson3-update-jobs.socket" ]]
cmp "$folder/scripts/school/lesson3-update-jobs.socket" "$bundle/scripts/school/lesson3-update-jobs.socket"
[[ "$(cd "$work/systemd" && printf '%s\n' *)" == $'lesson3-update-jobs.socket\nlesson3-update-jobs@.service' ]]

# Moving the folder: the same units now name the new folder only.
fresh moved-from
services --backups --backup-login "$login" >/dev/null
mv "$folder" "$work/srv/moved-to"
folder="$work/srv/moved-to"
services --backups --backup-login "$login" >/dev/null
check_socket lesson3-backup-jobs.socket backup-jobs
if grep -r moved-from "$work/systemd"; then fail 'a unit still names the old folder'; fi
rm -rf "$folder"

# ── install-services.sh refusals: each one before any unit is written ─────────────────────────────
fresh refusals
refused services -- 'Choose at least one group'
refused services --school --nonsense -- "Unknown choice '--nonsense'"
refused services --backups -- 'Name the backup login with --backup-login'
refused services --backup-timer -- 'Name the backup login with --backup-login'
refused services --school --backup-login -- 'Write the login after --backup-login'
refused services --school --backup-login root -- "The backup login 'root' must be an existing login other than root"
refused services --school --backup-login no-such-login-$$ -- 'must be an existing login other than root'
refused services --school --backup-login 'x;y' -- 'must be an existing login other than root'
refused env -u SUDO_UID "$folder/scripts/school/install-services.sh" --updates --rock-test -- 'from your own login with sudo'
refused services --refresh --updates -- 'Use --refresh on its own'
nothing_written

# Only root may change what the services run as root: the folder, a folder above it, and the scripts.
for target in "$folder" "$work/srv" "$folder/scripts/school/first-start.sh" "$folder/scripts/lib" \
  "$folder/install.sh" "$folder/compose.yaml"; do
  for mode in g+w o+w; do
    chmod "$mode" "$target"
    case "$target" in
      "$folder/scripts/"*) shown="$folder/scripts" ;;
      *) shown="$target" ;;
    esac
    refused services --school -- "$shown can be changed by a login other than root" "sudo chmod"
    nothing_written
    chmod go-w "$target"
  done
done
ln -s /bin/true "$folder/scripts/school/extra.sh"
refused services --school -- "$folder/scripts/school/extra.sh is a shortcut"
rm "$folder/scripts/school/extra.sh"
mv "$folder/install.sh" "$folder/install.sh.real"
ln -s "$folder/install.sh.real" "$folder/install.sh"
refused services --school -- "$folder/install.sh is a shortcut"
rm "$folder/install.sh"
mv "$folder/install.sh.real" "$folder/install.sh"
rm "$folder/scripts/school/lesson3-update-jobs.socket"
refused services --updates -- 'lesson3-update-jobs.socket is missing'
nothing_written
services --school >/dev/null # the other groups still install
[[ ! -e "$work/systemd/lesson3-copied-school-backup@.service.d" ]] || fail 'no login, no drop-in'

fresh rock-test
if [[ "$(id -u)" != 0 ]]; then
  refused env SUDO_UID="$(id -u)" TEST_ROCK_DOCKER=yes "$folder/scripts/school/install-services.sh" \
    --school --rock-test -- 'only with --backups or --updates'
  refused env SUDO_UID="$(id -u)" TEST_ROCK_DOCKER=no "$folder/scripts/school/install-services.sh" \
    --updates --rock-test -- 'owner must already be in the docker group'
  nothing_written
  SUDO_UID="$(id -u)" TEST_ROCK_DOCKER=yes services --updates --rock-test >/dev/null
  grep -Fxq "# Trusted owner UID: $(id -u)" "$work/systemd/lesson3-update-jobs.socket"
  TEST_ROCK_DOCKER=yes services --refresh
  grep -Fxq "# Trusted owner UID: $(id -u)" "$work/systemd/lesson3-update-jobs@.service"
fi

# A web server's folder reached through a shortcut, as on Mark's first server.
rm -rf "$work/srv/ares/resources/var/www/lesson3-deploy"
fresh web-shortcut
mkdir -p "$work/srv/ares/resources/var/www"
mv "$folder" "$work/srv/ares/resources/var/www/lesson3-deploy"
chmod 0755 "$work/srv/ares" "$work/srv/ares/resources" "$work/srv/ares/resources/var" "$work/srv/ares/resources/var/www"
folder="$work/mnt/sda3/var/www/lesson3-deploy"
refused services --school -- "$work/srv/ares/resources/var/www/lesson3-deploy" "web server's folder" /srv/content-manager
nothing_written
fresh private
ln -s "$folder" "$work/site/htdocs/private"
refused "$work/site/htdocs/private/scripts/school/install-services.sh" --school -- "web server's folder" /srv/content-manager
nothing_written

# Quoting must keep the real folder through systemd's parsing and specifier expansion.
fresh "content-manager #% \${with space}"
services --school --backups --backup-timer --updates --backup-login "$login" >/dev/null
quoted_path="${folder//%/%%}"
grep -Fxq "RequiresMountsFor=\"$quoted_path\" /var/lib/lesson3-update" "$work/systemd/lesson3-update-jobs@.service"
grep -Fxq "ExecStart=:\"$quoted_path/scripts/school/first-start.sh\"" "$work/systemd/lesson3-first-start.service"
grep -Fxq "Environment=\"LESSON3_INSTALL_DIR=$quoted_path\"" "$work/systemd/lesson3-school-boot.service"
grep -Fxq "ConditionPathExists=!$quoted_path/.env" "$work/systemd/lesson3-first-start.service"
verify_units
fresh $'line\nbreak'
refused services --school -- 'cannot use a folder name with a line break' /srv/content-manager
nothing_written

# ── The app's user 1001: the sockets name it, so systemd must find a user with that number ──────────
# A new server has no user 1001. lesson3-app is made once, before any unit is written.
fresh no-user-1001
printf 'operator:x:1000:1000::/home/operator:/bin/bash\n' >"$TEST_USERS"
services --school >"$work/uid-out"
grep -Fxq 'useradd --system --uid 1001 --no-create-home --shell /usr/sbin/nologin -- lesson3-app' "$TEST_CALLS" \
  || fail "no user 1001 was made: $(cat "$TEST_CALLS")"
[[ "$(grep -c '^useradd' "$TEST_CALLS")" == 1 ]] || fail 'useradd ran more than once'
[[ "$(grep -c 'created the system user lesson3-app' "$work/uid-out")" == 1 ]] \
  || fail "the script did not say it made the user: $(cat "$work/uid-out")"
# Running it again (and --refresh) changes nothing.
: >"$TEST_CALLS"
services --school >"$work/uid-out"
! grep -q '^useradd' "$TEST_CALLS" || fail "a second run made the user again: $(cat "$TEST_CALLS")"
! grep -q 'created the system user' "$work/uid-out" || fail 'a second run said it made the user'
: >"$TEST_CALLS"
services --refresh >/dev/null
! grep -q '^useradd' "$TEST_CALLS" || fail "--refresh made the user again: $(cat "$TEST_CALLS")"
# Uid 1001 exists under another name: nothing is made.
fresh uid-1001-taken
services --school >"$work/uid-out"
! grep -q '^useradd' "$TEST_CALLS" || fail "made a user although uid 1001 exists: $(cat "$TEST_CALLS")"
! grep -q 'created the system user' "$work/uid-out" || fail 'said it made a user although uid 1001 exists'
# lesson3-app exists with another number: refused before anything is written.
fresh app-user-other-uid
printf 'lesson3-app:x:1002:1002::/nonexistent:/usr/sbin/nologin\n' >"$TEST_USERS"
refused services --school -- 'lesson3-app exists with uid 1002' 'uid 1001'
nothing_written
printf 'nextjs:x:1001:1001::/nonexistent:/usr/sbin/nologin\nlesson3-app:x:1002:1002::/nonexistent:/usr/sbin/nologin\n' \
  >"$TEST_USERS"
refused services --updates -- 'lesson3-app exists with uid 1002' 'uid 1001'
nothing_written

# A failing systemctl stops the script with a message.
fresh systemctl-fails
TEST_FAULT=systemctl refused services --school -- 'Stopped at line'

# Without the test setting the script wants root.
if [[ "$(id -u)" != 0 ]]; then
  fresh not-root
  refused env -u LESSON3_SERVICES_TEST_DIR "$folder/scripts/school/install-services.sh" --school -- 'Run it with sudo'
fi

echo 'test-install-folder: PASS'
