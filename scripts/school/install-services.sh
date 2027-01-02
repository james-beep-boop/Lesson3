#!/usr/bin/env bash
# Install Lesson3's school services into systemd, for the installation folder this script is in
# (#978).
#
# Run it with sudo from the installation folder, for example:
#   sudo scripts/school/install-services.sh --school --backups --backup-timer --updates --backup-login LOGIN
# Run --help for the choices.
#
# The unit files beside this script name the Rock's folder, /srv/lesson3. systemd cannot read a setting
# inside those paths, so each unit is written to /etc/systemd/system with the real folder in its place.
# The updater refreshes these copies. Run the script again after moving the folder. In /srv/lesson3 the
# units are the shipped ones with one comment line added. Unit, volume and container names never change.
set -Eeuo pipefail
umask 022
export LC_ALL=C

die() { printf 'install-services: %s\n' "$*" >&2; exit 1; }
trap 'die "Stopped at line $LINENO. Fix the problem above and run it again."' ERR

usage() {
  cat <<'EOF'
Usage: sudo scripts/school/install-services.sh [choices]

Choose one or more groups of services:
  --school        first start, the boot check and the backup before "Start fresh" (ARES image)
  --backups       backups from the browser, and the daily clean-up of data kept to undo a restore
  --backup-timer  the school backup schedule (checks once an hour)
  --updates       updates from the browser

Or, on its own with --backup-login:
  --navigator-access  let the backup login read Classroom Navigator's backups, when Navigator was
                      installed after Content Manager. It changes no service.

Other choices:
  --backup-login LOGIN  the desktop login that owns the backups. Needed with --backups and
                        --backup-timer. With --school it also runs the "Start fresh" backup.
  --start               start the sockets and timers now. Leave it out on an image builder.
                        The boot services always wait for the next start of the server.
  --rock-test           trust your own Rock test folder. Your sudo login must own the folder
                        and already be in the docker group. For --backups and --updates only.
EOF
}

school=0 backups=0 timer=0 updates=0 start=0 refresh=0 rock_test=0 navigator=0 login=
while (( $# )); do
  case "$1" in
    --school) school=1 ;;
    --backups) backups=1 ;;
    --backup-timer) timer=1 ;;
    --updates) updates=1 ;;
    --start) start=1 ;;
    --refresh) refresh=1 ;;
    --rock-test) rock_test=1 ;;
    --navigator-access) navigator=1 ;;
    --backup-login)
      [[ -n "${2:-}" ]] || die "Write the login after --backup-login."
      login="$2"
      shift
      ;;
    -h|--help) usage; exit 0 ;;
    *) die "Unknown choice '$1'. Run it with --help to see the choices." ;;
  esac
  shift
done
script_dir="$(dirname -- "${BASH_SOURCE[0]}")"
here="$(realpath -e -- "$script_dir")"
[[ "$script_dir" == /* ]] || script_dir="$PWD/$script_dir"
requested_here="$(realpath -ms -- "$script_dir")"
root="${here%/scripts/school}"
[[ "$root/scripts/school" == "$here" && -n "$root" ]] \
  || die "Run the copy in the installation folder: <installation folder>/scripts/school/install-services.sh."
[[ -f "$root/compose.yaml" && -x "$root/install.sh" && -f "$here/lesson3-first-start.service" ]] \
  || die "$root is not a complete Content Manager installation. Unpack the whole release there first."

# Tests run as an ordinary user and write to a scratch folder. sudo drops this setting, and only root can
# write the real /etc/systemd/system, so it cannot weaken a real run. "root" then also means the test's
# user, and the check of the folders above stops at the scratch folder's parent.
systemd_dir=/etc/systemd/system root_uid=0 top=/ old_backups=/var/lib/lesson3-backups-old
if [[ -n "${LESSON3_SERVICES_TEST_DIR:-}" ]]; then
  systemd_dir="$LESSON3_SERVICES_TEST_DIR"
  root_uid="$(id -u)"
  top="$(dirname -- "$systemd_dir")"
  old_backups="$top/lesson3-backups-old"
fi
# The updater matches this header to the canonical folder, before it touches any unit.
header="# Written by $here/install-services.sh."
owner_header='# Trusted owner UID: '
trusted_uid=0
if (( navigator )); then
  if (( school + backups + timer + updates + start + refresh + rock_test )) || [[ -z "$login" ]]; then
    die "Use --navigator-access with --backup-login LOGIN and nothing else."
  fi
elif (( refresh )); then
  if (( school + backups + timer + updates + start + rock_test )) || [[ -n "$login" ]]; then
    die "Use --refresh on its own."
  fi
  # Only refresh the groups already installed for this folder. Times, enabled state and login
  # drop-ins are left alone. In particular, a separate test installation cannot claim these units.
  for group in school backups timer updates; do
    case "$group" in
      school) marker=lesson3-first-start.service ;;
      backups) marker=lesson3-backup-jobs.socket ;;
      timer) marker=lesson3-school-backups.timer ;;
      updates) marker=lesson3-update-jobs.socket ;;
    esac
    file="$systemd_dir/$marker"
    [[ -f "$file" && ! -L "$file" ]] || continue
    {
      IFS= read -r installed_header
      IFS= read -r installed_owner
    } <"$file" || continue
    [[ "$installed_header" == "$header" ]] || continue
    uid=0
    if [[ "$installed_owner" == "$owner_header"* ]]; then
      uid="${installed_owner#"$owner_header"}"
      [[ "$uid" =~ ^[1-9][0-9]*$ ]] || die "The installed services have an invalid Rock test folder owner. Run the setup again."
    fi
    if (( school + backups + timer + updates )) && [[ "$trusted_uid" != "$uid" ]]; then
      die "The installed services disagree about the Rock test folder owner. Run the setup again."
    fi
    trusted_uid="$uid"
    printf -v "$group" '%d' 1
  done
  (( school + backups + timer + updates )) || exit 0
else
  (( school + backups + timer + updates )) || die "Choose at least one group of services. Run it with --help to see them."
  if (( backups || timer )) && [[ -z "$login" ]]; then
    die "Name the backup login with --backup-login LOGIN. The backups run as that login."
  fi
  if (( rock_test )); then
    [[ "${SUDO_UID:-}" =~ ^[1-9][0-9]*$ ]] || die "Run --rock-test from your own login with sudo."
    trusted_uid="$SUDO_UID"
  fi
fi
[[ "$(id -u)" == "$root_uid" ]] || die "Run it with sudo, for example: sudo $here/install-services.sh --help"
[[ -d "$systemd_dir" ]] || die "Cannot find $systemd_dir. This server does not use systemd."

[[ "$root" != *[[:cntrl:]]* ]] \
  || die "The services cannot use a folder name with a line break or control character. Try /srv/content-manager."
if [[ "$trusted_uid" != 0 ]]; then
  # Docker already gives this specific operator root on the test host. Never give root services
  # to a different login or to an operator who only has permission to sudo this installer.
  (( ! school && ! timer )) || die "Use --rock-test only with --backups or --updates."
  [[ " $(id -nG -- "$trusted_uid") " == *' docker '* ]] \
    || die "The Rock test folder owner must already be in the docker group."
  [[ "$(stat -c %u -- "$root")" == "$trusted_uid" ]] \
    || die "The Rock test folder must belong to the same login that ran sudo."
fi

# ⚑ ONLY ROOT MAY CHANGE WHAT THE SERVICES RUN AS ROOT (#978). systemd runs first-start.sh, the update
# job and their helpers as root, from this folder. Someone who could swap these scripts or the folders
# above them would inherit that authority. The Rock test operator is already a Docker administrator.
trusted_only() { # path: owned by root or the Rock test operator, and writable by nobody else
  local owner mode
  read -r owner mode < <(stat -c '%u %a' -- "$1") || return 1
  [[ "$owner" == 0 || "$owner" == "$root_uid" || "$owner" == "$trusted_uid" ]] && (( (8#$mode & 8#022) == 0 ))
}
fix_hint() { # path [-R]
  local all="${2:+$2 }" quoted
  printf -v quoted '%q' "$1"
  if [[ "$trusted_uid" != 0 ]]; then
    die "Cannot install services for $root. $1 must belong to root or the Rock test login. Remove group and other write access with sudo chmod ${all}go-w $quoted."
  fi
  die "Cannot install services for $root. $1 can be changed by a login other than root. Fix it with sudo chown ${all}root:root $quoted && sudo chmod ${all}go-w $quoted, or choose a folder such as /srv/content-manager."
}
path="$root"
while :; do
  trusted_only "$path" || fix_hint "$path"
  [[ "$path" != / && "$path" != "$top" ]] || break
  path="$(dirname -- "$path")"
done
shortcut() { die "$1 is a shortcut (symlink). The program's files must be real files. Unpack the release again."; }
for name in install.sh update.sh go-back.sh compose.yaml update-signers; do
  [[ ! -L "$root/$name" ]] || shortcut "$root/$name"
  [[ ! -e "$root/$name" ]] || trusted_only "$root/$name" || fix_hint "$root/$name"
done
bad="$(find "$root/scripts" \( -type l -o \( ! -uid 0 ! -uid "$root_uid" ! -uid "$trusted_uid" \) -o -perm /022 \) -print -quit)"
if [[ -n "$bad" ]]; then
  [[ ! -L "$bad" ]] || shortcut "$bad"
  fix_hint "$root/scripts" -R
fi

# Refuse a web server's folder and the other unsafe places. install.sh owns that list.
"$root/install.sh" --check-folder "${requested_here%/scripts/school}" >/dev/null || exit 1

# Backups run as the existing desktop login that mounts the USB drive. It needs Docker.
if [[ -n "$login" ]]; then
  login_uid="$(id -u -- "$login" 2>/dev/null)" || login_uid=
  [[ "$login" =~ ^[a-zA-Z_][a-zA-Z0-9_-]*$ && "$login_uid" =~ ^[1-9][0-9]*$ ]] \
    || die "The backup login '$login' must be an existing login other than root."
fi

# Classroom Navigator's installer makes the ares-backup group. Its members may read Navigator's own backups,
# which backup-db.sh copies. A service reads its login's groups each time it starts.
add_navigator_access() {
  if [[ " $(id -nG -- "$login") " != *" ares-backup "* ]] && getent group ares-backup >/dev/null; then
    usermod -aG ares-backup -- "$login"
    echo "install-services: added $login to the ares-backup group."
  fi
}
if (( navigator )); then
  # Only the group. A technician may have turned a service off on purpose, so no unit is written or enabled.
  getent group ares-backup >/dev/null \
    || die "There is no ares-backup group. Install Classroom Navigator first, then run this again. Nothing was changed."
  add_navigator_access
  echo "install-services: $login can read Classroom Navigator's backups. No service was changed."
  exit 0
fi

# Each group: the units it writes, the units it enables, and those that run as the backup login.
units=() enable=() as_login=() boot=()
if (( school )); then
  units+=(lesson3-first-start.service lesson3-school-boot.service lesson3-copied-school-backup@.service lesson3-copied-school-backup.socket)
  enable+=(lesson3-first-start.service lesson3-school-boot.service lesson3-copied-school-backup.socket)
  as_login+=(lesson3-copied-school-backup@.service)
  boot+=(lesson3-first-start.service lesson3-school-boot.service)
fi
if (( backups )); then
  units+=(lesson3-backup-jobs@.service lesson3-backup-jobs.socket lesson3-restore-retention.service lesson3-restore-retention.timer)
  enable+=(lesson3-backup-jobs.socket lesson3-restore-retention.timer)
  as_login+=(lesson3-backup-jobs@.service lesson3-restore-retention.service)
fi
if (( timer )); then
  units+=(lesson3-school-backups.service lesson3-school-backups.timer)
  enable+=(lesson3-school-backups.timer)
  as_login+=(lesson3-school-backups.service)
fi
if (( updates )); then
  units+=(lesson3-update-jobs@.service lesson3-update-jobs.socket)
  enable+=(lesson3-update-jobs.socket)
fi

staged=''
trap '[[ -z "$staged" ]] || rm -f -- "$staged"' EXIT
# Writes $2 to $1 in one step. A shortcut left by an older "systemctl link" is replaced, never followed,
# so the shipped unit it points to is not changed.
publish() {
  staged="$(mktemp "$(dirname -- "$1")/.lesson3-unit.XXXXXX")"
  printf '%s' "$2" >"$staged"
  chmod 0644 "$staged"
  mv -fT -- "$staged" "$1"
  staged=''
}
unit_word() {
  local word="$1"
  if [[ "$word" =~ ^[A-Za-z0-9._/=%-]+$ ]]; then
    printf '%s' "$word"
  else
    word="${word//\\/\\\\}"
    printf '"%s"' "${word//\"/\\\"}"
  fi
}

render_unit() {
  local unit="$1" line old path replacement address link
  local root_spec="${root//%/%%}" old_path='(/srv/lesson3(/[^[:space:]]*)?)($|[[:space:]])'
  while IFS= read -r line; do
    if [[ "$line" =~ $old_path ]]; then
      old="${BASH_REMATCH[1]}"
      path="$root_spec${old#/srv/lesson3}"
      case "$line" in
        RequiresMountsFor=*) replacement="$(unit_word "$path")" ;;
        Environment=LESSON3_INSTALL_DIR=*)
          line="Environment=$(unit_word "LESSON3_INSTALL_DIR=$path")"
          old= ;;
        ExecStart=*)
          replacement="$(unit_word "$path")"
          # A colon tells systemd to pass a literal dollar sign in a command argument.
          if [[ "$path" == *'$'* ]]; then line="ExecStart=:${line#ExecStart=}"; fi ;;
        ConditionPathExists=*) replacement="$path" ;;
        ListenStream=*)
          address="$root${old#/srv/lesson3}"
          replacement="$path"
          # Linux gives a Unix socket path 107 bytes. A link in root-owned /run shortens what
          # systemd binds while the socket inode still lands in out/ops for the app.
          if (( ${#address} > 107 )); then
            link="/run/${unit%.socket}-install"
            printf 'ExecStartPre=:/usr/bin/ln -sfnT -- %s %s\n' "$(unit_word "$root_spec")" "$link"
            replacement="$link${old#/srv/lesson3}"
          fi ;;
        *) die "$here/$unit names /srv/lesson3 in a way this script cannot change. Nothing was changed." ;;
      esac
      if [[ -n "$old" ]]; then line="${line/"$old"/"$replacement"}"; fi
    fi
    printf '%s\n' "$line"
  done <"$here/$unit"
}

# Every unit is made before the first one is written, so a missing or odd unit changes nothing.
declare -A text=()
for unit in "${units[@]}"; do
  [[ -f "$here/$unit" ]] || die "$here/$unit is missing. Update the whole program; do not copy single files into it."
  text[$unit]="$(render_unit "$unit")"
done
# The sockets name SocketUser=1001, the app container's user. systemd must find a user with that number,
# or every socket fails with "status=217/USER". A new server has none, so make the system user the
# sockets need. Only when a socket is written: the groups that write one are the school, backups and
# updates groups.
if (( school || backups || updates )); then
  if app_entry="$(getent passwd lesson3-app)"; then
    app_uid="$(cut -d: -f3 <<<"$app_entry")"
    [[ "$app_uid" == 1001 ]] || die "A user lesson3-app exists with uid $app_uid, but the sockets need uid 1001. Rename or remove that user, then run the script again. Nothing was written."
  fi
  if ! getent passwd 1001 >/dev/null; then
    useradd --system --uid 1001 --no-create-home --shell /usr/sbin/nologin -- lesson3-app
    echo "install-services: created the system user lesson3-app with uid 1001, for the sockets."
  fi
fi
if [[ -n "$login" ]]; then
  login_groups=" $(id -nG -- "$login") "
  if [[ "$login_groups" != *" docker "* ]]; then
    usermod -aG docker -- "$login"
    echo "install-services: added $login to the docker group."
  fi
  add_navigator_access
fi
for unit in "${units[@]}"; do
  contents="$header"$'\n'
  if [[ "$trusted_uid" != 0 ]]; then contents+="$owner_header$trusted_uid"$'\n'; fi
  publish "$systemd_dir/$unit" "$contents${text[$unit]}"$'\n'
done
if [[ -n "$login" ]]; then
  # Same drop-in name as the hand steps before #978, so running this replaces them.
  for unit in "${as_login[@]}"; do
    install -d -m 0755 -- "$systemd_dir/$unit.d"
    publish "$systemd_dir/$unit.d/backup-login.conf" "[Service]
User=$login
"
  done
  for unit in "${boot[@]}"; do
    install -d -m 0755 -- "$systemd_dir/$unit.d"
    publish "$systemd_dir/$unit.d/backup-login.conf" "[Service]
Environment=LESSON3_BACKUP_USER=$login
"
  done
fi

# The backup login cannot make a folder in /var/lib. backup-db.sh (move_old) moves old backups into this
# one. Like first-start.sh's disk folder, it appears under its name only once it belongs to the login.
if (( backups )) && [[ ! -e "$old_backups" && ! -L "$old_backups" ]]; then
  owner="$login"
  [[ -n "$owner" ]] || owner="$(sed -n 's/^User=//p' "$systemd_dir/lesson3-backup-jobs@.service.d/backup-login.conf")"
  made="$(mktemp -d -- "$old_backups.XXXXXX")"
  chown -- "$owner" "$made"
  mv -T -- "$made" "$old_backups"
fi
systemctl daemon-reload
if (( refresh )); then
  # ⚑ REPAIRS WHAT AN OLDER UPDATER LEFT. Up to v1.34 an update from a file, started in the browser, left
  # compose.yaml readable by root only, so the backup login could not run a backup. That older updater
  # also installs this release, and this command is the first of this release's own that it runs.
  chmod a+r "$root/compose.yaml"
  for unit in "${enable[@]}"; do
    case "$unit" in
      *.socket|*.timer)
        state="$(systemctl show --property=ActiveState --value -- "$unit")"
        # Accept=yes workers keep their accepted connection when the listening socket restarts.
        # A failed listener is retried, including when the technician resumes a failed refresh.
        case "$state" in active|activating|reloading|failed) systemctl restart -- "$unit" ;; esac
        ;;
    esac
  done
  exit 0
fi
# reenable replaces older links, also those to a previous folder, with links to the units just written.
systemctl reenable -- "${enable[@]}"
if (( start )); then
  for unit in "${enable[@]}"; do
    case "$unit" in
      *.socket|*.timer) systemctl restart -- "$unit" ;;
    esac
  done
  echo "install-services: the sockets and timers run now. The boot services run at the next start."
else
  echo "install-services: enabled. They start with the next start of the server."
fi
echo "install-services: services installed for $root: ${units[*]}"
