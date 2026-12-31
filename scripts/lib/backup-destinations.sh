# Shared destination guards for backup and school setup. Requires lib.sh, backup-common.sh,
# die/need and KIND, DEST_ROOT, TMP; callers never bypass identity, mount or free-space checks.
# What a USB destination is mounted from, recorded once and compared before every write and prune.
# Raw output: device numbers are never padded, so they compare equal to root_device's.
mount_identity() { findmnt -T "$DEST_ROOT" -rn -o TARGET,SOURCE,FSTYPE,MAJ:MIN; }
root_device() { findmnt -T / -rn -o MAJ:MIN; }

# Publish a complete file ($1) under its final name ($2) without ever replacing a file already there.
# A hard link does that in one step. FAT and exFAT drives have no hard links; there a rename that
# refuses an existing name (mv -n, RENAME_NOREPLACE) does the same. Succeeds only if $2 is now $1's
# file; on failure $1 is left for the caller.
publish_new() {
  if ln -- "$1" "$2" 2>/dev/null; then rm -f -- "$1"; return 0; fi
  mv -n -T -- "$1" "$2" 2>/dev/null || true
  [[ ! -e "$1" ]]
}

# Linux's open directory fd anchors local writes, even if a mount is lazily removed during a copy.
open_local() {
  [[ "$DEST_ROOT" == /* ]] || die 'local backup destination must be an absolute path'
  [[ ! -L "$DEST_ROOT" ]] || die 'local backup destination must not be a symlink'
  if [[ "$KIND" == disk ]]; then
    (umask 077; mkdir -p "$DEST_ROOT") || die 'cannot create the disk backup directory'
    MOUNT_INFO=''
  else
    [[ -d "$DEST_ROOT" ]] || not_connected
    [[ ! -L "$DEST_ROOT/.lesson3-backup-volume" ]] || die 'USB sentinel must not be a symlink'
    need findmnt
    local mount_target root
    mount_target="$(findmnt -T "$DEST_ROOT" -rn -o TARGET)" || not_connected
    if [[ -z "$mount_target" || "$mount_target" == / ]]; then
      [[ ! -e "$DEST_ROOT/.lesson3-backup-volume" ]] || die 'USB destination is on the root filesystem'
      not_connected
    fi
    [[ -f "$DEST_ROOT/.lesson3-backup-volume" || "${PREPARE_USB:-0}" == 1 ]] || die 'USB destination needs a regular .lesson3-backup-volume sentinel'
    MOUNT_INFO="$(mount_identity)" || die 'cannot identify the USB filesystem'
    root="$(root_device)" || die 'cannot identify the root filesystem'
    [[ -n "$MOUNT_INFO" && -n "$root" && "${MOUNT_INFO##* }" != "$root" ]] || die 'USB destination is backed by the root filesystem'
  fi
  exec 9<"$DEST_ROOT" || die 'cannot hold the backup directory open'
  WRITE_ROOT=/proc/self/fd/9
}

verify_mount() {
  [[ "$KIND" == usb ]] || return 0
  local current
  current="$(mount_identity)" || die 'backup filesystem disappeared'
  [[ "$current" == "$MOUNT_INFO" ]] || die "local backup destination's mounted filesystem changed during backup"
}

# A restored school's move keeps its matching installation marker until all old files have moved.
check_setup_move() {
  local guard="$WRITE_ROOT/.lesson3-setup-moving"
  if [[ "$KIND" != remote && ( -e "$guard" || -L "$guard" ) ]]; then
    [[ -n "${SETUP_MOVE_CODE:-}" && -f "$guard" && ! -L "$guard" ]] &&
      printf '%s\n' "$SETUP_MOVE_CODE" | cmp -s - "$guard" \
      || die 'Backup setup is moving the earlier backups aside. Open backup setup and carry on.'
  fi
}

usb_volume_id() {
  local device id
  device="$(findmnt -T "$1" -rn --nofsroot -o SOURCE)" || return 1
  [[ "$device" =~ ^/dev/[a-zA-Z0-9._/-]+$ ]] || return 1
  id="$(lsblk -dnro UUID -- "$device" 2>/dev/null | head -n1)" || return 1
  [[ "$id" =~ ^[[:xdigit:]-]{8,64}$ ]] || return 1
  printf '%s' "${id,,}"
}

check_marker() {
  check_setup_move
  local marker="$WRITE_ROOT/.lesson3-installation" stored current detail shown setting=BACKUP_RCLONE_REMOTE
  [[ "$KIND" != disk ]] || setting=BACKUP_DISK_DIR
  if [[ "$KIND" == remote ]]; then
    rclone cat "$marker" --count 38 >"$TMP/read-marker-$KIND" || die 'cannot read the destination installation marker'
    marker="$TMP/read-marker-$KIND"
  else
    [[ -f "$marker" && ! -L "$marker" ]] || die 'installation marker must be a regular, non-symlink file'
  fi
  if ! cmp -s "$TMP/marker/.lesson3-installation" "$marker"; then
    # This text also becomes the Manage status record's reason (backup-db.sh keeps 1000 characters). A long
    # folder or remote is shortened in the middle, so the setting and the fix at the end always fit.
    shown="$DEST_ROOT"
    (( ${#shown} <= 160 )) || shown="${shown:0:100}...${shown: -50}"
    stored="$(head -c 80 "$marker")"
    current="$(head -c 36 "$TMP/marker/.lesson3-installation")"
    if [[ "$stored" =~ ^[[:xdigit:]-]{36}$ ]]; then
      detail="its ID $stored, this site's $current"
    else
      detail="its marker is unreadable, this site's ID is $current"
    fi
    if [[ "$KIND" == usb ]]; then
      local device volume
      device="$(findmnt -T "$DEST_ROOT" -rn --nofsroot -o SOURCE)" || device=''
      volume=''
      if [[ "$device" =~ ^/dev/[a-zA-Z0-9._/-]+$ ]]; then
        volume="$(lsblk -dnro UUID -- "$device" 2>/dev/null | head -n1)" || volume=''
      fi
      [[ "$volume" =~ ^[[:xdigit:]-]{8,64}$ ]] || die 'cannot identify the USB backup volume'
      detail="$detail, USB volume $volume"
    fi
    if [[ "${OFFSITE:-0}" == 1 ]]; then
      die "The Kenya Lessons backup folder belongs to another installation ($detail). Ask ARES to check the folder."
    fi
    # Moving only the backups would leave the marker, and the refusal would stay. The marker moves with them.
    die "Backup folder $shown belongs to another installation ($detail). Use a new folder (change $setting in .env), or move the old backups and the .lesson3-installation file out of the folder. Then run again."
  fi
}

claim_marker() {
  check_setup_move
  local marker="$WRITE_ROOT/.lesson3-installation" listing temporary
  if [[ "$KIND" == remote ]]; then
    rclone mkdir "$WRITE_ROOT" || die 'cannot open the remote backup destination'
    listing="$(rclone lsf "$WRITE_ROOT" --max-depth 1 --files-only --include '/.lesson3-installation')" || die 'cannot list the destination installation marker'
    if [[ -z "$listing" ]]; then
      # Directory copy, not copyto: copyto bypasses --immutable in the installed rclone.
      rclone copy "$TMP/marker" "$WRITE_ROOT" --include '/.lesson3-installation' --immutable --checksum \
        || die 'cannot claim the remote backup destination'
    fi
  elif [[ ! -e "$marker" && ! -L "$marker" ]]; then
    temporary="$(mktemp "$WRITE_ROOT/.lesson3-installation.XXXXXX")" || die 'cannot prepare the installation marker'
    if ! cp "$TMP/marker/.lesson3-installation" "$temporary"; then rm -f "$temporary"; die 'cannot write the installation marker'; fi
    # Publish a complete marker without ever replacing another writer's claim.
    publish_new "$temporary" "$marker" || true
    rm -f "$temporary"
  fi
  check_marker
}

check_space() { # [bytes to add] [folder that receives them, when not the backup folder itself]
  [[ "$KIND" != remote ]] || return 0
  local available margin key="BACKUP_${KIND^^}_MIN_FREE_BYTES" description=disk
  [[ "$KIND" != usb ]] || description="backup drive"
  margin="$(space_margin "$KIND")"
  positive_int "$key" "$margin"
  available="$(free_kb "${2:-$WRITE_ROOT}")" || die 'cannot read free disk space'
  [[ "$available" =~ ^[0-9]+$ ]] || die 'cannot read free disk space'
  STAGE=space
  (( available * 1024 >= ${1:-0} + margin )) || die "$description nearly full — not writing this backup"
  STAGE=destination
}

# USB drives for browser setup and recovery: <id> TAB <free bytes> TAB <mount point> TAB <mount ID>.
# Ubuntu's desktop mounts a plugged-in drive for its signed-in login under /media/<login>; setup never
# mounts or formats one. A drive must pass the same checks as open_local (its own mount point, not the
# root filesystem) and sit on a USB disk, the check backup-db.sh makes before it removes a drive. Names
# are limited to what .env and the job protocol keep intact. The id is a handle for this list only.
USB_LABEL_RE='^[[:alnum:]][[:alnum:] ._+-]{0,63}$'
usb_drives() {
  local media="${BACKUP_MEDIA_DIR:-}" root mount info major_minor device mount_id uuid free id disk_seq
  if [[ -z "$media" ]]; then media="/media/$(id -un)" || return 1; fi
  root="$(root_device)" || return 1
  [[ -n "$root" ]] || return 1
  for mount in "$media"/*; do
    [[ -d "$mount" && ! -L "$mount" && "${mount##*/}" =~ $USB_LABEL_RE ]] || continue
    info="$(findmnt -M "$mount" -rn -o MAJ:MIN,SOURCE,ID,UUID)" || continue
    [[ "$info" != *$'\n'* ]] || continue
    read -r major_minor device mount_id uuid <<<"$info"
    [[ -n "$major_minor" && "$major_minor" != "$root" && "$device" =~ ^/dev/[a-zA-Z0-9._/-]+$ &&
       "$mount_id" =~ ^[0-9]+$ ]] || continue
    [[ "$(lsblk -snro TYPE,TRAN,DISK-SEQ -- "$device" 2>/dev/null)" =~ (^|$'\n')disk\ usb\ ([0-9]+)($|$'\n') ]] || continue
    disk_seq="${BASH_REMATCH[2]}"
    free="$(free_kb "$mount")" || continue
    [[ "$free" =~ ^[0-9]{1,15}$ ]] || continue
    # PrivateTmp gives each socket job its own mount namespace. Mount IDs only identify a mount
    # within one job. The kernel's disk sequence number changes when a device is replaced.
    id="$(printf '%s\n' "$mount" "$major_minor" "$device" "$disk_seq" "$uuid" | sha256sum)"
    printf '%s\t%s\t%s\t%s\n' "${id:0:16}" "$((free * 1024))" "$mount" "$mount_id"
  done
}
