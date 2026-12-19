#!/usr/bin/env bash
# Test the installation folder check (install.sh) and scripts/school/install-services.sh (#978), without
# root, systemd changes or network access. systemctl and usermod are stubs; units go to a scratch folder.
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
refused check_folder "$work/mnt/sda3/var/www/lesson3-deploy" -- \
  "$work/mnt/sda3/var/www/lesson3-deploy (really $work/srv/ares/resources/var/www/lesson3-deploy)" \
  "web server's folder" /srv/maandalio
for dir in "$work/site/htdocs" "$work/site/public_html/x" "$work/site/HTML" "$work/site/WWW/x" \
  /var/www /var/www/lesson3 /srv/www/maandalio /srv/http/maandalio /usr/share/nginx/html/m /usr/share/httpd/m; do
  refused check_folder "$dir" -- "cannot be installed in $dir" "web server's folder" /srv/maandalio
done
for place in /tmp /var/tmp /dev/shm /run /media /proc /sys /boot /var/lib/docker; do
  for dir in "$place" "$place/maandalio-test-$$"; do
    # A place this user cannot open (such as /var/lib/docker) is refused as unopenable instead.
    refused check_folder "$dir" -- "$dir" /srv/maandalio
  done
done
refused check_folder /tmp/maandalio-test-$$ -- "It is inside /tmp, which the system empties"
refused check_folder /root -- /root /srv/maandalio # this user may not be able to open it
for dir in / /home /home/someone-$$ "$HOME"; do
  refused check_folder "$dir" -- "top of the disk or a home folder" /srv/maandalio
done
refused check_folder "$work/new/../x" -- "cannot open the folder" /srv/maandalio
for dir in /srv/maandalio /opt/x /srv/lesson3 "$HOME/maandalio" "$work/srv/maandalio"; do
  check_folder "$dir" >/dev/null || fail "refused the safe folder $dir"
done

# install.sh refuses before it writes anything.
cp -R "$bundle/." "$work/srv/ares/resources/var/www/lesson3-deploy/"
refused "$work/mnt/sda3/var/www/lesson3-deploy/install.sh" --prepare-only -- "web server's folder" /srv/maandalio
[[ ! -e "$work/srv/ares/resources/var/www/lesson3-deploy/.env" ]] || fail 'install.sh wrote .env in a web folder'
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
[[ "${TEST_FAULT:-}" != systemctl ]]
STUB
cat >"$work/bin/usermod" <<'STUB'
#!/usr/bin/env bash
printf 'usermod %s\n' "$*" >>"$TEST_CALLS"
STUB
chmod +x "$work/bin/"*
export PATH="$work/bin:$PATH" TEST_CALLS="$work/calls" LESSON3_SERVICES_TEST_DIR="$work/systemd"
login="$(id -un)"
all=(lesson3-first-start.service lesson3-school-boot.service lesson3-copied-school-backup@.service
  lesson3-copied-school-backup.socket lesson3-backup-jobs@.service lesson3-backup-jobs.socket
  lesson3-restore-retention.service lesson3-restore-retention.timer lesson3-school-backups.service
  lesson3-school-backups.timer lesson3-update-jobs@.service lesson3-update-jobs.socket)
[[ "$(cd "$bundle/scripts/school" && printf '%s\n' lesson3-*)" == "$(printf '%s\n' "${all[@]}" | sort)" ]] \
  || fail 'the test must cover every unit in deploy/school'

# A fresh installation folder for a case, owned and writable only by this test's "root".
fresh() {
  rm -rf "$work/systemd" "$work/srv/$1" "$TEST_CALLS"
  mkdir -p "$work/systemd" "$work/srv"
  chmod 0755 "$work/srv"
  cp -R "$bundle" "$work/srv/$1"
  chmod -R go-w "$work/srv/$1"
  chmod 0755 "$work/srv/$1"
  folder="$work/srv/$1"
  touch "$TEST_CALLS"
}
nothing_written() {
  [[ -z "$(find "$work/systemd" -mindepth 1 -print -quit)" ]] || fail "units were written: $(find "$work/systemd" -mindepth 1)"
  [[ ! -s "$TEST_CALLS" ]] || fail "systemctl ran: $(cat "$TEST_CALLS")"
}
services() { "$folder/scripts/school/install-services.sh" "$@"; }

fresh maandalio
services --school --backups --backup-timer --updates --backup-login "$login" --start >/dev/null
for unit in "${all[@]}"; do
  written="$work/systemd/$unit"
  [[ -f "$written" && ! -L "$written" ]] || fail "$unit was not written"
  [[ "$(stat -c %a "$written")" == 644 ]] || fail "$unit must be readable by systemd"
  if grep -n '/srv/lesson3' "$written"; then fail "$unit still names /srv/lesson3"; fi
  # Exactly the shipped unit, with the folder in place of /srv/lesson3 and one comment line on top.
  diff <(tail -n +2 "$written") <(sed "s|/srv/lesson3|$folder|g" "$bundle/scripts/school/$unit") \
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
grep -Fxq "ListenStream=$folder/out/ops/backup-jobs.sock" "$work/systemd/lesson3-backup-jobs.socket"
grep -Fxq "ListenStream=$folder/out/ops/update-jobs.sock" "$work/systemd/lesson3-update-jobs.socket"
grep -Fxq "ListenStream=$folder/out/ops/copied-school-backup.sock" "$work/systemd/lesson3-copied-school-backup.socket"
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
probe="$work/probe/lesson3-probe.service"
mkdir -p "${probe%/*}"
printf '[Service]\nType=oneshot\nExecStart=/bin/true\n' >"$probe"
if command -v systemd-analyze >/dev/null 2>&1 && systemd-analyze verify --man=no "$probe" >/dev/null 2>&1; then
  (cd "$work/systemd" && systemd-analyze verify --man=no "${all[@]/#/$work/systemd/}") \
    || fail 'systemd-analyze verify rejected the written units'
else
  echo 'test-install-folder: systemd-analyze cannot run here; the units were not verified by systemd'
fi

# Running it again changes nothing.
cp -R "$work/systemd" "$work/systemd-before"
: >"$TEST_CALLS"
services --school --backups --backup-timer --updates --backup-login "$login" >/dev/null
diff -r "$work/systemd-before" "$work/systemd" || fail 'a second run changed the units'
[[ "$(cat "$TEST_CALLS")" == *"reenable -- ${enabled[*]}" && "$(cat "$TEST_CALLS")" != *restart* ]] \
  || fail "without --start nothing may start: $(cat "$TEST_CALLS")"
rm -rf "$work/systemd-before"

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
grep -Fxq "ListenStream=$folder/out/ops/backup-jobs.sock" "$work/systemd/lesson3-backup-jobs.socket"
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

# A web server's folder reached through a shortcut, as on Mark's first server.
rm -rf "$work/srv/ares/resources/var/www/lesson3-deploy"
fresh web-shortcut
mkdir -p "$work/srv/ares/resources/var/www"
mv "$folder" "$work/srv/ares/resources/var/www/lesson3-deploy"
chmod 0755 "$work/srv/ares" "$work/srv/ares/resources" "$work/srv/ares/resources/var" "$work/srv/ares/resources/var/www"
folder="$work/mnt/sda3/var/www/lesson3-deploy"
refused services --school -- "$work/srv/ares/resources/var/www/lesson3-deploy" "web server's folder" /srv/maandalio
nothing_written

# A folder name systemd would read wrongly.
fresh 'with space'
refused services --school -- 'The services cannot use the folder name' /srv/maandalio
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
