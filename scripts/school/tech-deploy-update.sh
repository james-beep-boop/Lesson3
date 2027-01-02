#!/usr/bin/env bash
# Update Content Manager from the ARES USB stick, without internet. Run it on the school server:
#
#   sudo bash /media/ares/*/tech-deploy-update.sh
#
# It stands beside the school setup program of the server image (ares-school-setup) and changes nothing
# of it. Order at a new school: the setup program up to Lockdown, this script, the school's own backups
# in the browser, then Lockdown. At a school that is already set up, run only this script.
#
# The stick holds the three files of one release (the .tar, .tar.sha256 and .tar.sig for this server's
# processor) in ARES/lesson3-updates, where the update page in the browser looks too, or beside this
# script. While an update runs, the server keeps its own copy of the files and of this script, so a
# power cut can be finished without the stick: sudo bash /var/lib/lesson3-update/finish-update.sh
#
# ⚑ THE update.sh OF THE NEW RELEASE DOES THE UPDATE, once its ARES signature is checked with the key this
# server already trusts. Not the installed one: the updaters of v1.33 to v1.36 can keep a go-back copy
# that is cut short, without noticing (found 2027-01-02). It checks the signature again, makes the backup, keeps the
# go-back copy, goes back by itself and carries on after a power cut. This script only finds the files,
# checks what a technician can put right, and says in plain words what happened. It never passes
# ALLOW_UNSIGNED_UPDATE or ALLOW_UNBACKED_UPDATE, and it never changes Lockdown, the network or accounts.
#
# Exit status: 0 updated or already up to date, 3 the new version did not start and the server went
# back, 1 anything else.
set -uo pipefail
umask 077
export LC_ALL=C
unset ALLOW_UNSIGNED_UPDATE ALLOW_UNBACKED_UPDATE UPDATE_TEST_INTERRUPT_AFTER
unset BACKUP_AGE_RECIPIENT BACKUP_DISK_DIR BACKUP_RCLONE_REMOTE

# ⚑ RUN FROM MEMORY, NOT FROM THE STICK. Bash reads a script as it runs it and holds the file open, so
# the stick could not be ejected ("busy") or pulled out during the update. Started again with -c, where
# BASH_SOURCE is empty, it needs the stick only for copying the update. $0 stays the script's path.
if [[ -n "${BASH_SOURCE[0]:-}" ]]; then
  text="$(cat -- "${BASH_SOURCE[0]}")" || exit 1
  exec bash -c "$text" "${BASH_SOURCE[0]}" "$@"
fi

# Shown on the screen, so an old copy on a stick is easy to spot. The file name never changes: technicians
# type it. Put today's date here with every change, and "second version" for another one on the same day.
SCRIPT_DATE='2 January 2027, fifth version'
# The first release whose updater checks its go-back copy, and after which the school's backups can be
# set up. An older one is refused.
FIRST_RELEASE=v1.37
# Room for the copy of the file, the updater's two (and its 2 GB), the new program (about 7 GB) and the
# 5 GiB a backup leaves free. The updater checks each disk exactly.
NEED_FREE_GB=20
version_pattern='v[0-9]{1,6}\.[0-9]{1,6}(\.[0-9]{1,6})?'

say() { printf '%s\n' "$*" 2>/dev/null || true; }
stop() { # what is wrong, then what to do
  say_all "" "STOPPED. $1" "${@:2}"
  exit 1
}
say_all() { local line; for line in "$@"; do say "$line"; done; }
photo='Send a photo of this screen to ARES.'

newer() { [[ "$1" != "$2" && "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" == "$1" ]]; }
installed() { tr -d '[:space:]' <"$target/VERSION" 2>/dev/null; }
checksum_in() { local sum=; read -r sum _ <"$1.sha256" 2>/dev/null; [[ "$sum" =~ ^[0-9a-f]{64}$ ]] && printf '%s' "$sum"; }
complete() { [[ -f "$1" && -s "$1.sha256" && -s "$1.sig" ]]; }
version_of() { [[ "${1##*/}" =~ ^lesson3-offline-update-($version_pattern)-$arch\.tar$ ]] && printf '%s' "${BASH_REMATCH[1]}"; }
free_gb() { df -Pk "$1" 2>/dev/null | awk 'NR==2 {print int($4 / 1000000)}'; }
answers() { curl -fsS --noproxy 127.0.0.1,localhost --max-time 10 -o /dev/null "${UPDATE_HEALTH_URL:-http://127.0.0.1:3001/login}" 2>/dev/null; }
# ⚑ AN UPDATER RUN BEFORE DOCKER IS UP TAKES THAT FOR A NEW VERSION THAT DOES NOT START, AND GOES BACK.
# After a power cut the technician may be quicker than Docker, so wait for it (seen 2027-01-01).
wait_for_docker() {
  local tries
  for ((tries = 60; tries > 0; tries--)); do
    timeout 20 docker info >/dev/null 2>&1 && return 0
    sleep 5
  done
  stop "The server is not ready yet." "Nothing was changed. Wait 10 minutes and run the same command again." "If you see this twice: $photo"
}
answers_within() {
  local tries
  for ((tries = $1 / 5; tries > 0; tries--)); do
    answers && return 0
    sleep 5
  done
  answers
}

# The update files in the folders given, one path on each line.
update_files() {
  local folder file
  for folder in "$@"; do
    for file in "$folder"/lesson3-offline-update-*.tar; do
      [[ -n "$(version_of "$file")" ]] && printf '%s\n' "$file"
    done
  done
}
# The file with checksum $1: our copy on the server, the update page's copy, or the stick.
file_with_checksum() {
  local file
  while IFS= read -r file; do
    if complete "$file" && [[ "$(checksum_in "$file")" == "$1" ]]; then
      printf '%s' "$file"
      return 0
    fi
  done < <(update_files "$saved" "$state/incoming/verified" "${stick[@]}")
  return 1
}
# A finished update whose last notes a power cut left undone: the same command completes them.
update_to_finish() {
  local record file current
  current="$(installed)"
  for record in "$target/releases/"v*-to-"$current"; do
    [[ -d "$record/bundle" && -f "$record/phase" && "$(<"$record/phase")" != completed ]] || continue
    while IFS= read -r file; do
      if complete "$file" && [[ "$(version_of "$file")" == "$current" ]]; then
        printf '%s' "$file"
        return 0
      fi
    done < <(update_files "$saved" "$state/incoming/verified" "${stick[@]}")
  done
  return 1
}

# One setting from the installation, read by the installed backup scripts' own rules.
backup_ready() {
  # shellcheck disable=SC2016
  HOME=/root BACKUP_REPO_DIR="$target" bash -c '
    source "$1/scripts/lib.sh" && source "$1/scripts/lib/backup-common.sh" || exit 1
    [[ -n "$(env_get BACKUP_AGE_RECIPIENT)" ]] || exit 1
    [[ -n "$(destination_setting BACKUP_DISK_DIR /var/lib/lesson3-backups)" ]] && exit 0
    other="$(destination_setting BACKUP_RCLONE_REMOTE "")"
    [[ -n "$other" && "$(external_kind "$other")" != remote ]]
  ' _ "$target" >/dev/null 2>&1
}
school_name() {
  # shellcheck disable=SC2016
  timeout 20 docker compose --project-directory "$target" --env-file "$target/.env" -f "$target/compose.yaml" \
    exec -T postgres sh -c 'psql -X -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT school_name FROM system_settings LIMIT 1"' \
    </dev/null 2>/dev/null | tr -d '\000-\037\177' | cut -c1-80
}

# The server's own copies go when the update is over and Content Manager answers, or the server went back.
forget_copies() { rm -rf -- "$saved" "$finish_script" "$finish_script.new"; }
copy_to_server() {
  local from="$1" name="${1##*/}" suffix
  say "Copying the update to the server. Leave the stick in."
  rm -rf -- "$saved"
  mkdir -p "$saved/.copying" || stop "The server could not make a folder for the update." "Nothing was changed. $photo"
  for suffix in .sha256 .sig ''; do
    cp -- "$from$suffix" "$saved/.copying/$name$suffix" 2>>"$log" || {
      rm -rf -- "$saved"
      stop "The update could not be copied from the stick." "Nothing was changed. Put the stick in again and run the same command." \
        "If you see this twice, get a fresh copy of the files from ARES."
    }
  done
  sync "$saved/.copying/"* 2>/dev/null || sync
  if [[ "$(sha256sum <"$saved/.copying/$name" | cut -d' ' -f1)" != "$(checksum_in "$saved/.copying/$name")" ]]; then
    rm -rf -- "$saved"
    stop "The update on this stick is incomplete or damaged." "Nothing was changed. Get a fresh copy of all three files from ARES."
  fi
  # The .tar moves last: a copy that a power cut stopped is never taken for a complete one. The folders
  # are synced too, so the files are still there after a power cut.
  if ! mv -- "$saved/.copying/$name.sha256" "$saved/.copying/$name.sig" "$saved/" ||
    ! mv -- "$saved/.copying/$name" "$saved/" || ! sync "$saved" "$state"; then
    stop "The update could not be kept on the server." "Nothing was changed. $photo"
  fi
  rmdir "$saved/.copying"
  file="$saved/$name"
}

# For a power cut: this script as it is running now (bash keeps the text given to -c). It takes its
# name only when it is complete on the disk.
keep_command() {
  printf '%s\n' "$BASH_EXECUTION_STRING" >"$finish_script.new" && sync "$finish_script.new" &&
    [[ "$(<"$finish_script.new")" == "$BASH_EXECUTION_STRING" ]] &&
    mv -- "$finish_script.new" "$finish_script" && sync "$state"
}

# ⚑ REPAIRS AN EARLIER UPDATE. The first copies of this script, and an update from a file on the update
# page up to v1.34, left compose.yaml readable by root only: the school's backups failed, and with them
# the next update. The file holds no secrets; .env does, and is not touched. Folders of scripts are
# repaired the same way.
repair_permissions() {
  local wrong
  wrong="$(find "$target/compose.yaml" "$target/scripts" \( -type f ! -perm -044 -o -type d ! -perm -055 \) -print 2>>"$log")"
  [[ -n "$wrong" ]] || return 0
  printf 'repaired permissions:\n%s\n' "$wrong" >>"$log"
  if find "$target/compose.yaml" "$target/scripts" \( -type f ! -perm -044 -exec chmod go+r {} + \) -o \( -type d ! -perm -055 -exec chmod go+rx {} + \) 2>>"$log"; then
    say_all "" "REPAIRED: an earlier update had stopped the school's backups from working. They can work again now."
  else
    stop "The school's backups cannot read Content Manager's files." "$photo"
  fi
}

# ⚑ REPAIRS THE BACKUP SERVICE OF v1.34. Its StateDirectory= line makes systemd mount the folder for old
# backups separately, and the service then cannot move the update's own backup there: "Set up backups"
# stops with a message about other recovery keys. Later releases have no such line, and make the folder
# when they are installed, as is done here. A server that needs nothing is left as it is. This never
# stops an update: Content Manager itself works.
repair_backup_service() {
  local units="${LESSON3_TECH_UPDATE_UNITS:-/etc/systemd/system}" old="${LESSON3_TECH_UPDATE_OLD_BACKUPS:-/var/lib/lesson3-backups-old}"
  local unit="$units/lesson3-backup-jobs@.service" login made
  [[ -f "$unit" && ! -L "$unit" ]] && grep -q '^StateDirectory=lesson3-backups-old$' "$unit" &&
    grep -qF "# Written by $target/scripts/school/install-services.sh." "$unit" || return 0
  login="$(sed -n 's/^User=//p' "$unit.d/backup-login.conf" 2>>"$log")"
  if [[ -n "$login" ]] && id -u -- "$login" >/dev/null 2>&1 && {
    [[ -d "$old" && ! -L "$old" ]] ||
      { made="$(mktemp -d -- "$old.XXXXXX")" && chown -- "$login" "$made" && mv -T -- "$made" "$old"; }
  } && sed '/^StateDirectory/d' "$unit" >"$unit.new" && chmod 644 "$unit.new" && mv -- "$unit.new" "$unit" &&
    systemctl daemon-reload; then
    say_all "" "REPAIRED: a fault in this version that stopped the setup of the school's backups."
  else
    rm -f -- "$unit.new"
    say_all "" "WARNING: setting up the school's backups may not work yet. Restart the server, wait 10 minutes and run the same command again." "If you see this twice: $photo"
  fi 2>>"$log"
}

status_text() { sed -nE 's/.*"'"$1"'":"([^"]*)".*/\1/p' "$target/out/ops/update/status.json" 2>/dev/null; }

# Unpacks the new release's updater from $file, once the signature is good. Sets reason when it cannot.
unpack_updater() {
  rm -rf -- "$updater"
  reason='This update is damaged or not from ARES.'
  ssh-keygen -Y verify -f "$target/update-signers" -I ares-lesson3 -n lesson3-update -s "$file.sig" <"$file" >>"$log" 2>&1 || return 1
  reason='The update could not be unpacked.'
  (unset TAR_OPTIONS; umask 022; mkdir -- "$updater" && chmod 700 "$updater" &&
    tar -xOf "$file" lesson3-online-deploy.tar.gz | tar -xzf - --no-same-owner --no-same-permissions -C "$updater") 2>>"$log" &&
    [[ -s "$updater/lesson3-deploy/update.sh" ]]
}

# Runs the new release's updater on $file, showing its steps. Sets code and reason.
run_updater() {
  local start pid shown='' text before
  printf '\n=== %s  %s -> %s\n' "$(date '+%F %T')" "$(installed)" "$(version_of "$file")" >>"$log"
  start="$(stat -c %s "$log")"
  before="$(status_text started)"
  if ! unpack_updater; then
    rm -rf -- "$updater"
    code=1
    return
  fi
  # ⚑ A CLOSED WINDOW OR CTRL+C MUST NOT STOP AN UPDATE. The updater gets its own session, ignores both,
  # and keeps this script's lock (descriptor 9) until it has ended.
  trap '' INT HUP QUIT
  # --wait: its own exit status comes back to this script, also if setsid has to fork.
  # ⚑ umask 022, NOT OURS: with 077 the updater installs compose.yaml for root only, and the school's
  # backups, which run as another login, all fail (found 2027-01-02; fixed in update.sh after v1.34).
  (umask 022 && HOME=/root exec setsid --wait bash "$updater/lesson3-deploy/update.sh" --from "$file" "$target") </dev/null >>"$log" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [[ "$(status_text started)" != "$before" ]]; then
      text="$(status_text message)"
      if [[ -n "$text" && "$text" != "$shown" && "$(status_text result)" == running ]]; then
        say "  $(date +%H:%M)  $text"
        shown="$text"
      fi
    fi
    sleep 1
  done
  wait "$pid"
  code=$?
  trap - INT HUP QUIT
  rm -rf -- "$updater"
  reason="$(tail -c "+$((start + 1))" "$log" | sed -n 's/^update: ERROR: //p' | tail -n 1)"
}

# The setup program without "lockdown" skips Lockdown for good once a technician has answered n to it.
next_steps() {
  local lockdown=
  if command -v ares-school-setup >/dev/null 2>&1 && ! nft list table inet ares_internet_lockdown >/dev/null 2>&1; then
    lockdown=yes
  fi
  if [[ ! -s "$target/out/ops/backup-setup.json" ]]; then
    say_all "" "NEXT: in Content Manager open Manage, then Backups, and set up the school's backups." \
      "You need a USB drive for the backups. Do not use this stick."
    [[ -z "$lockdown" ]] || say "After that, turn on Lockdown. Type  sudo ares-school-setup lockdown"
  elif [[ -n "$lockdown" ]]; then
    say_all "" "NEXT: turn on Lockdown. Type  sudo ares-school-setup lockdown"
  fi
}

# Carrying on needs the files until the end, so the stick may leave only when the server has its own.
resume_notes() {
  if [[ "$file" != "$state/"* ]] || ! keep_command; then say "Leave the stick in until you see DONE."; fi
  say ""
}

finish() {
  local wanted
  wanted="$(version_of "$file")"
  repair_permissions
  repair_backup_service
  case "$code" in
    0)
      if [[ "$(installed)" == "$wanted" ]] && answers_within 60; then
        forget_copies
        say_all "" "DONE. Content Manager is now $wanted." "You can take out the stick."
        next_steps
        exit 0
      fi
      stop "The update ended, but Content Manager does not answer." "Wait 5 minutes and run the same command again." "If you see this twice: $photo" ;;
    3)
      forget_copies
      say_all "" "$wanted DID NOT START. The server went back to $(installed). Nothing was lost." "Do not try again. $photo"
      exit 3 ;;
  esac
  if [[ -e "$target/.update-pending" ]]; then
    stop "THE UPDATE IS NOT FINISHED." "The server said: ${reason:-no reason given}" "" \
      "Run the same command again. It carries on where it stopped." "If you see this twice: $photo"
  fi
  forget_copies
  stop "The update did not start. Content Manager is still $(installed)." "The server said: ${reason:-no reason given}" "$photo"
}

main() {
  target="${LESSON3_INSTALL_DIR:-/srv/content-manager}"
  local here state current best='' candidate kind sum answer name free
  here="$(cd "$(dirname "$0")" && pwd)" || exit 1
  stick=("$here" "$here/ARES/lesson3-updates")
  say_all "" "UPDATE CONTENT MANAGER   (script of $SCRIPT_DATE)"

  [[ "$(id -u)" == 0 ]] || stop "This command needs sudo in front of it." "Type:  sudo bash '$here/${0##*/}'"
  # With two sticks in the server, * stands for both, and the second one's path arrives here.
  (($# == 0)) || stop "This command was given more than it needs." "If two sticks with this script are in the server, take one out. Then run the same command." "Nothing was changed."
  case "$(uname -m)" in
    x86_64) arch=amd64 ;;
    aarch64) arch=arm64 ;;
    *) stop "This computer has a processor that Content Manager does not support." "Nothing was changed." ;;
  esac
  local needed
  for needed in update.sh VERSION .env compose.yaml scripts/lib.sh scripts/lib/backup-common.sh update-signers; do
    [[ -s "$target/$needed" ]] || stop "Content Manager was not found on this computer." \
      "Run this on the school server itself, not on a laptop. Nothing was changed." "(Missing: $target/$needed)"
  done

  state="${LESSON3_UPDATE_STATE_DIR:-/var/lib/lesson3-update}"
  saved="$state/usb-script"
  updater="$state/usb-updater"
  finish_script="$state/finish-update.sh"
  log="${LESSON3_TECH_UPDATE_LOG:-/var/log/tech-deploy-update.log}"
  # The browser updates use this folder too, as another account, so it is open to enter. Ours is not.
  if ! (umask 022 && mkdir -p "$state") || ! { : >>"$state/usb-script.lock"; } || ! { : >>"$log"; } || ! chmod 600 "$log"; then
    stop "The server's disk cannot be written." "Nothing was changed. $photo"
  fi
  exec 9>>"$state/usb-script.lock"
  flock -n 9 || stop "This update is already running in another window." "Wait until that one has finished. Do not switch the server off."

  repair_permissions
  repair_backup_service
  current="$(installed)"
  [[ "$current" =~ ^$version_pattern$ ]] || stop "The installed version could not be read." "Nothing was changed. $photo"

  # An update that a power cut or an error stopped comes first, whatever else is on the stick.
  if [[ -e "$target/.go-back-pending" ]]; then
    stop "Going back to the previous version has not finished." "Type this, and wait until it has finished:" \
      "  sudo $target/go-back.sh --confirm GO-BACK $target"
  fi
  if [[ -e "$target/.update-pending" ]]; then
    read -r kind sum _ <"$target/.update-pending/update-file" 2>/dev/null || kind=
    if [[ "${kind:-}" != file ]] || ! file="$(file_with_checksum "${sum:-}")"; then
      stop "An earlier update is not finished, and its files are not on this stick." "Use the stick that the update was started from, and run the same command." \
        "If you do not have it: $photo"
    fi
    say_all "" "An update to $(version_of "$file") was not finished. It carries on now." "Keep the server switched on."
    resume_notes
    wait_for_docker
    run_updater
    finish
  fi
  if file="$(update_to_finish)"; then
    say_all "" "The update to $current was nearly finished. It carries on now."
    resume_notes
    wait_for_docker
    run_updater
    finish
  fi

  # The newest version decides, also when it cannot be used: an older one is never taken instead.
  while IFS= read -r candidate; do
    if [[ -z "$best" ]] || newer "$(version_of "$candidate")" "$(version_of "$best")" ||
      { ! complete "$best" && complete "$candidate" && ! newer "$(version_of "$best")" "$(version_of "$candidate")"; }; then
      best="$candidate"
    fi
  done < <(update_files "${stick[@]}" "$saved")
  if [[ -z "$best" ]]; then
    for candidate in "$here/"lesson3-offline-update-*.tar "$here/ARES/lesson3-updates/"lesson3-offline-update-*.tar; do
      [[ ! -e "$candidate" ]] || stop "The update on this stick is for another kind of server: ${candidate##*/}" \
        "This server needs the file that ends in -$arch.tar. Nothing was changed."
    done
    stop "No update was found on the stick." "These three files must be in the folder ARES/lesson3-updates. Do not rename them:" \
      "  lesson3-offline-update-VERSION-$arch.tar" "  lesson3-offline-update-VERSION-$arch.tar.sha256" \
      "  lesson3-offline-update-VERSION-$arch.tar.sig" "Nothing was changed."
  fi
  local wanted
  wanted="$(version_of "$best")"
  if ! newer "$wanted" "$current"; then
    if [[ "$wanted" == "$current" ]]; then say_all "" "This server already has $current. Nothing to do."
    else say_all "" "This server has $current. The stick has only $wanted, which is older. Nothing was changed." "If you expected a newer version, ask ARES for a new stick."; fi
    answers_within 60 || stop "But Content Manager does not answer." "Restart the server, wait 10 minutes and run the same command again." "If you see this twice: $photo"
    forget_copies
    next_steps
    exit 0
  fi

  for name in .sha256 .sig; do
    [[ -s "$best$name" ]] || stop "$wanted on this stick is not complete. This file is missing:" "  ${best##*/}$name" "Nothing was changed. Get a fresh copy of all three files from ARES."
  done

  # The image gives each copy its own identity at its first start. Updating before that would mix them.
  local seal="${ARES_READY_MADE_DIR:-/etc/ares/ready-made}" first="${ARES_READY_MADE_STATE:-/var/lib/ares/ready-made}"
  if [[ -e "$seal/master" && ! -e "$first/done" ]] || ! answers_within 30; then
    stop "Content Manager is not running yet." "If you have just switched the server on, wait 10 minutes and run the same command again." \
      "If it still does not open after a restart: $photo" "Nothing was changed."
  fi
  if newer "$FIRST_RELEASE" "$wanted"; then
    stop "$wanted is too old to be installed safely." "Use a stick with $FIRST_RELEASE or newer. Nothing was changed."
  fi
  backup_ready || stop "This server cannot make a backup yet, so it must not be updated." "Nothing was changed. $photo"
  for name in "$target" "$state"; do
    free="$(free_gb "$name")"
    [[ "$free" =~ ^[0-9]+$ ]] || stop "The free space on the server could not be read." "Nothing was changed. $photo"
    (( free >= NEED_FREE_GB )) || stop "The server has $free GB free. It needs $NEED_FREE_GB GB." "Nothing was changed. $photo"
  done

  name="$(school_name)"
  say_all "" "  School         ${name:-(no name yet)}" "  Now            $current" "  On this stick  $wanted" \
    "  Backup         ready. It is made before anything changes." "  Free space     $(free_gb "$target") GB, enough" "" \
    "New school, with no work in it yet: you can start." \
    "Teachers already have work here: make a USB backup first, every time." \
    "To do that, press Enter to stop. Then open Manage, then Backups, in a browser." "" \
    "Teachers cannot use Content Manager for some minutes." "Ask them to save their work first. Keep the server switched on." ""
  printf 'Type YES to start: '
  read -r answer || answer=
  [[ "${answer^^}" == YES ]] || { say_all "" "Not started. Nothing was changed."; exit 1; }
  say ""
  # A power cut can leave a complete copy on the server with the update not yet started.
  if [[ "$best" == "$saved/"* ]]; then file="$best"; else copy_to_server "$best"; fi
  if ! keep_command; then
    forget_copies
    stop "The server could not keep what it needs after a power cut." "Nothing was changed. $photo"
  fi
  say_all "The update is on the server now. You can take out the stick." "Updating. Do not switch the server off." "" \
    "If the power fails: switch the server on, wait 10 minutes, and type" "  sudo bash $finish_script" ""
  run_updater
  finish
}

main "$@"
