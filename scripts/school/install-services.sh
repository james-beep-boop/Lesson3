#!/usr/bin/env bash
# Install Maandalio's school services into systemd, for the installation folder this script is in (#978).
#
# Run it with sudo from the installation folder, for example:
#   sudo scripts/school/install-services.sh --school --backups --backup-timer --updates --backup-login LOGIN
# Run --help for the choices.
#
# The unit files beside this script name the Rock's folder, /srv/lesson3. systemd cannot read a setting
# inside those paths, so each unit is written to /etc/systemd/system with the real folder in its place.
# Run it again after an update (to pick up changed units) or after moving the folder. In /srv/lesson3 the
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

Other choices:
  --backup-login LOGIN  the desktop login that owns the backups. Needed with --backups and
                        --backup-timer. With --school it also runs the "Start fresh" backup.
  --start               start the sockets and timers now. Leave it out on an image builder.
                        The boot services always wait for the next start of the server.
EOF
}

school=0 backups=0 timer=0 updates=0 start=0 login=
while (( $# )); do
  case "$1" in
    --school) school=1 ;;
    --backups) backups=1 ;;
    --backup-timer) timer=1 ;;
    --updates) updates=1 ;;
    --start) start=1 ;;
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
(( school + backups + timer + updates )) || die "Choose at least one group of services. Run it with --help to see them."
if (( backups || timer )) && [[ -z "$login" ]]; then
  die "Name the backup login with --backup-login LOGIN. The backups run as that login."
fi

here="$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
root="${here%/scripts/school}"
[[ "$root/scripts/school" == "$here" && -n "$root" ]] \
  || die "Run the copy in the installation folder: <installation folder>/scripts/school/install-services.sh."
[[ -f "$root/compose.yaml" && -x "$root/install.sh" && -f "$here/lesson3-first-start.service" ]] \
  || die "$root is not a complete Maandalio installation. Unpack the whole release there first."
# systemd reads a space as a separator and % as a code, so the folder name stays plain.
[[ "$root" =~ ^/[A-Za-z0-9._/-]+$ ]] \
  || die "The services cannot use the folder name $root. Use only letters, numbers, dots, dashes and underscores, for example /srv/maandalio."

# Tests run as an ordinary user and write to a scratch folder. sudo drops this setting, and only root can
# write the real /etc/systemd/system, so it cannot weaken a real run. "root" then also means the test's
# user, and the check of the folders above stops at the scratch folder's parent.
systemd_dir=/etc/systemd/system root_uid=0 top=/
if [[ -n "${LESSON3_SERVICES_TEST_DIR:-}" ]]; then
  systemd_dir="$LESSON3_SERVICES_TEST_DIR"
  root_uid="$(id -u)"
  top="$(dirname -- "$systemd_dir")"
fi
[[ "$(id -u)" == "$root_uid" ]] || die "Run it with sudo, for example: sudo $here/install-services.sh --help"
[[ -d "$systemd_dir" ]] || die "Cannot find $systemd_dir. This server does not use systemd."

# ⚑ ONLY ROOT MAY CHANGE WHAT THE SERVICES RUN AS ROOT (#978). systemd runs first-start.sh, the update
# job and their helpers as root, from this folder. Anyone else who could change them, or swap this folder
# or one above it, could run anything as root. .env and out/ are left alone: on a school server they
# belong to the backup login on purpose, and no unit runs them.
root_only() { # path: owned by root and writable by nobody else
  local owner mode
  read -r owner mode < <(stat -c '%u %a' -- "$1") || return 1
  [[ "$owner" == 0 || "$owner" == "$root_uid" ]] && (( (8#$mode & 8#022) == 0 ))
}
fix_hint() { # path [-R]
  local all="${2:+$2 }"
  die "$1 can be changed by a login other than root. systemd runs these files as root, so only root may change them. Fix it with: sudo chown ${all}root:root $1 && sudo chmod ${all}go-w $1 (then run this again)."
}
path="$root"
while :; do
  root_only "$path" || fix_hint "$path"
  [[ "$path" != / && "$path" != "$top" ]] || break
  path="$(dirname -- "$path")"
done
shortcut() { die "$1 is a shortcut (symlink). The program's files must be real files. Unpack the release again."; }
for name in install.sh update.sh go-back.sh compose.yaml update-signers; do
  [[ ! -L "$root/$name" ]] || shortcut "$root/$name"
  [[ ! -e "$root/$name" ]] || root_only "$root/$name" || fix_hint "$root/$name"
done
bad="$(find "$root/scripts" \( -type l -o \( ! -uid 0 ! -uid "$root_uid" \) -o -perm /022 \) -print -quit)"
if [[ -n "$bad" ]]; then
  [[ ! -L "$bad" ]] || shortcut "$bad"
  fix_hint "$root/scripts" -R
fi

# Refuse a web server's folder and the other unsafe places. install.sh owns that list.
"$root/install.sh" --check-folder "$root" >/dev/null || exit 1

# Backups run as the existing desktop login that mounts the USB drive. It needs Docker.
if [[ -n "$login" ]]; then
  login_uid="$(id -u -- "$login" 2>/dev/null)" || login_uid=
  [[ "$login" =~ ^[a-zA-Z_][a-zA-Z0-9_-]*$ && "$login_uid" =~ ^[1-9][0-9]*$ ]] \
    || die "The backup login '$login' must be an existing login other than root."
  login_groups=" $(id -nG -- "$login") "
  if [[ "$login_groups" != *" docker "* ]]; then
    usermod -aG docker -- "$login"
    echo "install-services: added $login to the docker group."
  fi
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
# Every unit is made before the first one is written, so a missing or odd unit changes nothing.
declare -A text=()
for unit in "${units[@]}"; do
  [[ -f "$here/$unit" ]] || die "$here/$unit is missing. Update the whole program; do not copy single files into it."
  # The path is replaced only where it is a whole folder name, so /srv/lesson3-other stays as it is.
  text[$unit]="$(sed -E "s#/srv/lesson3(/|[[:space:]]|\$)#$root\\1#g" "$here/$unit")"
  if [[ "$root" != /srv/lesson3 && "${text[$unit]//"$root"/}" == */srv/lesson3* ]]; then
    die "$here/$unit names /srv/lesson3 in a way this script cannot change. Nothing was changed."
  fi
done
for unit in "${units[@]}"; do
  publish "$systemd_dir/$unit" "# Written by $here/install-services.sh. Run it again after an update or a move.
${text[$unit]}
"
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

systemctl daemon-reload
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
