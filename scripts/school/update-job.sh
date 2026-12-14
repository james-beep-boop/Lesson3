#!/usr/bin/env bash
# One fixed command on stdin. Only tab-separated protocol records go to the app.
{ set +xa; } 2>/dev/null
set -euo pipefail
umask 077
trap '' PIPE
export LC_ALL=C
unset ALLOW_UNSIGNED_UPDATE ALLOW_UNBACKED_UPDATE UPDATE_TEST_INTERRUPT_AFTER
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/lib.sh
source "$here/lib.sh"

row() { (IFS=$'\t'; printf '%s\n' "$*") 2>/dev/null || true; }
fail() { row result "$1"; exit 1; }
[[ "$(env_get UPDATE_BROWSER_CONTROL)" == 1 ]] || fail refused
read_status=0
IFS= read -r -d '' -n 256 -t 5 request || read_status=$?
run_pattern='[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}'
version_pattern='v[0-9]{1,6}\.[0-9]{1,6}(\.[0-9]{1,6})?'
[[ "$read_status" == 1 && "$request" == *$'\n' ]] || fail refused
command_line="${request%$'\n'}"
arg=
case "$command_line" in
  status|find|check-online|go-back) job="$command_line" ;;
  *)
    if [[ "$command_line" =~ ^(verify|update)\ ([0-9a-f]{64})$ ]]; then
      job="${BASH_REMATCH[1]}"; arg="${BASH_REMATCH[2]}"
    elif [[ "$command_line" =~ ^download\ ($version_pattern)$ ]]; then
      job=download; arg="${BASH_REMATCH[1]}"
    else
      fail refused
    fi ;;
esac
exec </dev/null

state="${LESSON3_UPDATE_STATE_DIR:-/var/lib/lesson3-update}"
usb="${LESSON3_UPDATE_USB_DIR:-/run/lesson3-usb}"
private="$state/browser"
holding="$state/incoming"
incoming="$holding/phone"
offline="$holding/verified"
image="$state/image"
ops="$REPO_DIR/out/ops/update"
mkdir -p "$private/candidates" "$private/audit"
chmod 0700 "$private"
exec 7>>"$private/lock"
installed() {
  local version
  version="$(cat "$REPO_DIR/VERSION" 2>/dev/null)" || return 1
  [[ "$version" =~ ^$version_pattern$ ]] && printf '%s\n' "$version"
}
json_text() { sed -nE 's/.*"'"$1"'":"([^"]*)".*/\1/p' "$2" 2>/dev/null; }
hash() { sha256sum | cut -d' ' -f1; }
regular() { [[ -f "$1" && ! -L "$1" ]]; }
date_pattern='[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z'
now() { date -u +%FT%TZ; }
compose=(docker compose --project-directory "$REPO_DIR" --env-file "$REPO_DIR/.env")

previous() {
  local receipt="$ops/previous.json" from="$1" to at path copy images digest
  local -a pins
  [[ ! -e "$REPO_DIR/.update-pending" && ! -e "$REPO_DIR/.go-back-pending" ]] || return 1
  digest="$(hash <"$receipt")" || return 1
  to="$(json_text version "$receipt")"; at="$(json_text goBackAt "$receipt")"
  path="$(json_text path "$receipt")"; copy="$(json_text goBack "$receipt")"
  [[ "$to" =~ ^$version_pattern$ && "$at" =~ ^$date_pattern$ &&
    "$path" == "releases/$to-to-$from/previous" && -f "$REPO_DIR/$path/scripts/restore-db.sh" &&
    "$copy" =~ ^/[A-Za-z0-9._/-]+/lesson3-go-back-[0-9a-f]{16}-[0-9]{8}T[0-9]{6}Z\.tar$ &&
    -s "$copy" ]] || return 1
  images="$(timeout 2 "${compose[@]}" -f "$REPO_DIR/$path/compose.yaml" config --no-env-resolution --images)" ||
    return 1
  [[ -n "$images" ]] || return 1
  mapfile -t pins <<<"$images"
  timeout 2 docker image inspect --format '{{.Id}}' "${pins[@]}" >/dev/null || return 1
  row previous "$to" "$at" "$digest"
}

if [[ "$job" == status ]]; then
  current="$(installed || true)"
  free="$(free_kb "$state" || true)"
  [[ -z "$current" ]] || row installed "$current"
  [[ "$free" =~ ^[0-9]{1,15}$ ]] && row free "$((free * 1024))"
  idle=no
  if flock -n 7; then
    flock -u 7
    idle=yes
    [[ -z "$current" || ! -s "$ops/previous.json" ]] || previous "$current" || true
  fi
  row idle "$idle"
  if [[ -f "$private/activity" ]]; then
    IFS=$'\t' read -r run task source from to target at actor_id actor_hex phase outcome <"$private/activity"
    # Read one atomic snapshot. An earlier terminal update can leave status.json behind when a
    # new preflight starts, so only use the record tagged by this browser job.
    if [[ "$outcome" == running && ( "$task" == update || "$task" == go-back ) && -s "$ops/status.json" ]]; then
      snapshot="$(head -c 8192 "$ops/status.json")"
      if [[ "$(json_text browserRunId /dev/stdin <<<"$snapshot")" == "$run" ]]; then
        seen="$(json_text phase /dev/stdin <<<"$snapshot")"
        case "$seen" in
          checking|loading|staging|downloading|backup|copying|activating|checking-health|opening|going-back)
            phase="$seen" ;;
        esac
      fi
    fi
    row activity "$run" "$task" "$source" "$from" "$to" "$target" "$at" "$actor_id" "$actor_hex" "$phase" "$outcome"
  fi
  while IFS= read -r note; do
    printf 'past\t%s\n' "$(<"$private/audit/$note")" || true
  done < <(find "$private/audit" -maxdepth 1 -type f -name '*.tsv' -printf '%f\n' | sort -r | head -n 10)
  row result ok
  exit 0
fi

flock -n 7 || fail busy
# A terminal operation also holds the updater's own lock. Its preflight checks stay authoritative
# when we call it. These short jobs must not use the deployment files while they are being swapped.
if [[ -e "$REPO_DIR/.update.lock" ]]; then
  exec 8<"$REPO_DIR/.update.lock"
  flock -n 8 || fail busy
fi
from="$(installed)" || fail unavailable
rm -rf -- "$private"/.check.* "$private"/.download.* "$holding"/.verify.*
unset mount_dir stage
# Called by the EXIT trap.
# shellcheck disable=SC2317
cleanup() {
  local code=$?
  if [[ -n "${mount_dir:-}" ]]; then
    timeout -k 5 20 umount -- "$mount_dir" >&2 || code=1
    rmdir -- "$mount_dir" 2>/dev/null || code=1
  fi
  if [[ -n "${stage:-}" ]]; then rm -rf -- "$stage"; fi
  exit "$code"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  aarch64) arch=arm64 ;;
  *) fail unavailable ;;
esac
archive_pattern="lesson3-offline-update-($version_pattern)-$arch\.tar"
online_archive=lesson3-online-deploy.tar.gz
release=https://github.com/james-beep-boop/Lesson3/releases
download_asset() {
  curl --disable -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 10 \
    --max-time "$1" --max-filesize "$2" --output "$3" "$4" >&2
}

mount_usb() {
  # The worker's umask keeps the mount directory and any missing parents private.
  mkdir -p -- "$usb" || return 1
  mount_dir="$(mktemp -d "$usb/partition.XXXXXX")" || return 1
  local filesystem mounted options=ro,nosuid,nodev,noexec
  # A desktop may already have opened the drive. Read that mount through a read-only bind in
  # this service's private namespace, without changing the desktop's existing mount flags.
  mounted="$(findmnt --first-only --noheadings --output TARGET --source "$1" || true)"
  if [[ "$mounted" == /* && "$mounted" != *$'\n'* ]]; then
    if timeout -k 5 20 mount -o "bind,$options" -- "$mounted" "$mount_dir" >&2; then return 0; fi
    rmdir -- "$mount_dir"
    unset mount_dir
    return 1
  fi
  filesystem="$(lsblk -dnro FSTYPE -- "$1")" || filesystem=
  case "$filesystem" in
    ext3|ext4) options+=,noload ;;
    xfs) options+=,norecovery ;;
    btrfs) options+=,nologreplay ;;
    ntfs) options+=,norecover; filesystem=ntfs-3g ;;
    vfat|exfat|ext2) ;;
    *) rmdir -- "$mount_dir"; unset mount_dir; return 1 ;;
  esac
  if ! timeout -k 5 20 mount -t "$filesystem" -o "$options" -- "$1" "$mount_dir" >&2; then
    rmdir -- "$mount_dir"
    unset mount_dir
    return 1
  fi
}
unmount_usb() {
  timeout -k 5 20 umount -- "$mount_dir" >&2 || return 1
  rmdir -- "$mount_dir" || return 1
  unset mount_dir
}
usb_devices() {
  local device
  while read -r device; do
    [[ "$device" =~ ^/dev/[a-zA-Z0-9._-]+$ ]] || continue
    [[ "$(lsblk -snro TYPE,TRAN -- "$device")" =~ (^|$'\n')disk\ usb($|$'\n') ]] || continue
    printf '%s\n' "$device"
  done < <(lsblk -pnro NAME,TYPE | awk '$2 == "part" {print $1}')
}

# The only names eligible for discovery are the release's filenames for this server's CPU.
# Sidecars must exist before a file is offered. Verification copies all three and uses the
# installed signing key. Mount data and phone uploads never supply shell commands or paths.
list_candidates() {
  local place="$1" device="$2" folder="$3" file name identity bytes modified at id version
  [[ -d "$folder" && ! -L "$folder" ]] || return 0
  for file in "$folder"/lesson3-offline-update-*.tar; do
    name="${file##*/}"
    [[ "$name" =~ ^$archive_pattern$ ]] || continue
    version="${BASH_REMATCH[1]}"
    if ! regular "$file" || ! regular "$file.sig" || ! regular "$file.sha256"; then
      continue
    fi
    identity="$(stat -c '%s %Y' -- "$file")" || continue
    read -r bytes modified <<<"$identity"
    at="$(date -u -d "@$modified" +%FT%TZ)" || continue
    id="$(printf '%s\n' "$place" "$device" "$name" "$identity" | hash)"
    printf '%s\t%s\t%s\t%s\t%s\n' "$place" "$device" "$name" "$bytes" "$modified" >"$candidate_dir/$id"
    row candidate "$id" "$place" "$version" "$at" "$bytes"
  done
}

if [[ "$job" == find ]]; then
  # Rebuild the registry while holding the job lock. Keep a downloaded internet file until replaced.
  candidate_dir="$private/candidates"
  find "$candidate_dir" -maxdepth 1 -type f ! -name online -delete
  while IFS= read -r device; do
    mount_usb "$device" || continue
    if [[ ! -L "$mount_dir/ARES" ]]; then
      list_candidates usb "$device" "$mount_dir/ARES/lesson3-updates"
    fi
    unmount_usb || fail unavailable
  done < <(usb_devices)
  list_candidates image - "$image"
  list_candidates phone - "$incoming"
  if [[ -f "$offline/candidate" ]]; then
    IFS=$'\t' read -r kept_id _ <"$offline/candidate"
    if [[ ! -f "$candidate_dir/$kept_id" ]]; then
      printf 'candidate\t%s\n' "$(<"$offline/candidate")" || true
    fi
  fi
  if [[ -f "$candidate_dir/online" ]]; then
    printf 'candidate\t%s\n' "$(<"$candidate_dir/online")" || true
    touch "$candidate_dir/online-listed"
  fi
  row result ok
  exit 0
fi

if [[ "$job" == check-online ]]; then
  stage="$(mktemp -d "$private/.check.XXXXXX")"
  rm -f "$private/online"
  download_asset 20 4096 "$stage/version" "$release/latest/download/lesson3-update-version.txt" || fail network
  IFS=' ' read -r version released bundle_bytes amd64_bytes arm64_bytes extra <"$stage/version" || fail network
  size_pattern='^[1-9][0-9]{0,11}$'
  [[ "$version" =~ ^$version_pattern$ && "$released" =~ ^$date_pattern$ && -z "$extra" &&
    "$bundle_bytes" =~ $size_pattern && "$amd64_bytes" =~ $size_pattern && "$arm64_bytes" =~ $size_pattern ]] ||
    fail network
  estimate="$amd64_bytes"
  [[ "$arch" != arm64 ]] || estimate="$arm64_bytes"
  printf '%s\t%s\t%s\t%s\n' "$version" "$released" "$bundle_bytes" "$estimate" >"$private/online"
  row online "$version" "$released" "$bundle_bytes" "$estimate"
  row result ok
  exit 0
fi

verify_signature() {
  local file="$1" expected
  [[ -s "$REPO_DIR/update-signers" && -s "$file.sig" && -s "$file.sha256" ]] || return 1
  ssh-keygen -Y verify -f "$REPO_DIR/update-signers" -I ares-lesson3 -n lesson3-update \
    -s "$file.sig" <"$file" >&2 || return 1
  read -r expected _ <"$file.sha256" || return 1
  [[ "$expected" =~ ^[0-9a-f]{64}$ && "$(hash <"$file")" == "$expected" ]]
}

# The app writes a short, one-use audit ticket after checking the password. It carries only the
# caller and what they confirmed. Keeping it out of the socket preserves the fixed command grammar.
actor_id=-; actor_hex=-; target="${arg:--}"; source=-; to=-; phase=checking
run="$(cat /proc/sys/kernel/random/uuid)"
take_ticket() {
  local ticket="$incoming/.intent-$job-$target" raw
  if ! regular "$ticket" || [[ -z "$(find "$ticket" -maxdepth 0 -mmin -2 -print)" ]]; then
    fail refused
  fi
  raw="$(dd if="$ticket" iflag=nofollow,nonblock,count_bytes count=2048 status=none)" || fail refused
  rm -f -- "$ticket"
  IFS=' ' read -r run actor_id actor_hex expected_from approved <<<"$raw"
  [[ "$raw" == "$run $actor_id $actor_hex $expected_from $approved" &&
    "$run" =~ ^$run_pattern$ && "$actor_id" =~ ^[1-9][0-9]{0,15}$ &&
    "${#actor_hex}" -le 1024 && "$actor_hex" =~ ^([0-9a-f]{2})+$ &&
    "$from" == "$expected_from" ]] || fail refused
}
write_activity() {
  local data file
  data="$(row "$run" "$job" "$source" "$from" "$to" "$target" "$at" "$actor_id" "$actor_hex" "$phase" "$1")"
  if [[ "$job" == update || "$job" == go-back ]]; then
    file="$private/audit/$audit_stamp-$run.tsv"
    printf '%s\n' "$data" >"$private/audit.tmp"
    mv -fT -- "$private/audit.tmp" "$file"
  fi
  printf '%s\n' "$data" >"$private/activity.tmp"
  mv -fT -- "$private/activity.tmp" "$private/activity"
  sync -f "$private"
}
start_job() {
  at="$(now)"
  audit_stamp="$(date -u +%Y%m%dT%H%M%S%NZ)"
  write_activity running
  row progress "$run"
}
finish_job() {
  write_activity "$1"
  row result "$1"
  exit 0
}

# Only a file the server listed can be verified. Recheck the source metadata when it is copied.
if [[ "$job" == verify ]]; then
  if [[ -f "$offline/$arg" ]]; then
    IFS=$'\t' read -r source to name <"$offline/$arg"
    start_job
    verify_signature "$offline/$name" || finish_job unsigned
    finish_job verified
  fi
  if [[ -f "$private/candidates/online" && -f "$private/candidates/online-listed" ]]; then
    IFS=$'\t' read -r online_id _ <"$private/candidates/online"
    if [[ "$arg" == "$online_id" && -f "$private/verified/$arg" ]]; then
      IFS=$'\t' read -r source to name <"$private/verified/$arg"
      start_job
      verify_signature "$private/verified/$name" || finish_job unsigned
      finish_job verified
    fi
  fi
  [[ -f "$private/candidates/$arg" && ! -e "$REPO_DIR/.update-pending" ]] || fail refused
  IFS=$'\t' read -r source device name bytes modified <"$private/candidates/$arg"
  [[ "$name" =~ ^$archive_pattern$ ]] || fail refused
  to="${BASH_REMATCH[1]}"
  start_job
  case "$source" in
    usb)
      usb_devices | grep -Fx "$device" >/dev/null || finish_job missing
      mount_usb "$device" || finish_job missing
      [[ ! -L "$mount_dir/ARES" ]] || finish_job missing
      folder="$mount_dir/ARES/lesson3-updates" ;;
    image) folder="$image" ;;
    phone) folder="$incoming" ;;
    *) finish_job missing ;;
  esac
  file="$folder/$name"
  if ! { [[ -d "$folder" && ! -L "$folder" ]] && regular "$file" && regular "$file.sha256" &&
    regular "$file.sig" && [[ "$(stat -c '%s %Y' -- "$file")" == "$bytes $modified" ]]; }; then
    finish_job missing
  fi
  free="$(free_kb "$holding")"
  if [[ ! "$free" =~ ^[0-9]{1,15}$ ]] || (( free * 1024 <= bytes + 8192 )); then
    finish_job space
  fi
  # Only root sees this holding subfolder. Copy by bounded, no-follow reads even if the app changes
  # an incoming file during the copy. The verified bytes never come from that writable folder again.
  stage="$(mktemp -d "$holding/.verify.XXXXXX")"
  for suffix in '' .sha256 .sig; do
    limit=4096
    [[ "$suffix" ]] || limit=$((bytes + 1))
    dd if="$file$suffix" of="$stage/$name$suffix" iflag=nofollow,nonblock,count_bytes \
      count="$limit" status=none || finish_job missing
  done
  [[ -z "${mount_dir:-}" ]] || unmount_usb || finish_job unavailable
  [[ "$(stat -c %s -- "$stage/$name")" == "$bytes" ]] || finish_job missing
  verify_signature "$stage/$name" || finish_job unsigned
  manifest="$(tar -xOf "$stage/$name" MANIFEST | head -n 1)" || finish_job unsigned
  [[ "$manifest" == "version $to" ]] || finish_job unsigned
  printf '%s\t%s\t%s\n' "$source" "$to" "$name" >"$stage/$arg"
  row "$arg" "$source" "$to" "$(date -u -d "@$modified" +%FT%TZ)" "$bytes" >"$stage/candidate"
  # Keep the one offline file that was just verified. Internet has its own small downloaded bundle.
  rm -rf -- "$offline"
  mv -T -- "$stage" "$offline"
  unset stage
  finish_job verified
fi

if [[ "$job" == download ]]; then
  [[ -f "$private/online" && ! -e "$REPO_DIR/.update-pending" ]] || fail refused
  IFS=$'\t' read -r to released bytes estimate <"$private/online"
  [[ "$arg" == "$to" ]] || fail refused
  source=internet; phase=downloading
  start_job
  stage="$(mktemp -d "$private/.download.XXXXXX")"
  for suffix in '' .sha256 .sig; do
    limit=4096
    [[ "$suffix" ]] || limit="$bytes"
    download_asset 120 "$limit" "$stage/$online_archive$suffix" "$release/download/$to/$online_archive$suffix" ||
      finish_job network
  done
  verify_signature "$stage/$online_archive" || finish_job unsigned
  [[ "$(tar -xOzf "$stage/$online_archive" lesson3-deploy/VERSION)" == "$to" ]] || finish_job unsigned
  tar -xOzf "$stage/$online_archive" lesson3-deploy/compose.yaml >"$stage/compose.yaml" || finish_job unsigned
  download_images="$("${compose[@]}" -f "$stage/compose.yaml" config --no-env-resolution --images)" ||
    finish_job unavailable
  [[ -n "$download_images" ]] || finish_job unavailable
  while IFS= read -r pin; do
    [[ "$pin" =~ @sha256:[0-9a-f]{64}$ ]] || finish_job unsigned
  done <<<"$download_images"
  timeout 90m "${compose[@]}" -f "$stage/compose.yaml" pull >&2 || finish_job network
  target="$(printf '%s\n' internet "$to" "$released" "$bytes" | hash)"
  printf '%s\t%s\t%s\n' "$source" "$to" "$online_archive" >"$stage/$target"
  rm -rf -- "$private/verified"
  mv -T -- "$stage" "$private/verified"
  unset stage
  rm -f "$private/candidates/online-listed"
  row "$target" "$source" "$to" "$released" "$bytes" >"$private/candidates/online"
  finish_job downloaded
fi

take_ticket
if [[ "$job" == update ]]; then
  folder="$offline"
  [[ -f "$folder/$arg" ]] || folder="$private/verified"
  [[ -f "$folder/$arg" ]] || fail refused
  if [[ "$folder" == "$private/verified" ]]; then
    [[ -f "$private/candidates/online-listed" ]] || fail refused
  fi
  IFS=$'\t' read -r source to name <"$folder/$arg"
  [[ "$approved" == "$to" ]] || fail refused
  file="$folder/$name"
  [[ -f "$file" && -s "$REPO_DIR/update-signers" ]] || fail unsigned
  start_job
  # The updater takes the installation lock and checks the signature again, using the same staged
  # bytes. The browser lock stays held even when the app and socket client go away.
  exec 8<&-
  code=0
  LESSON3_BROWSER_UPDATE_FROM="$from" LESSON3_BROWSER_UPDATE_RUN_ID="$run" "$BASH" "$REPO_DIR/update.sh" --from "$file" "$REPO_DIR" >&2 || code=$?
  case "$code" in
    0) finish_job updated ;;
    3) finish_job went-back ;;
    *) finish_job failed ;;
  esac
else
  offer="$(previous "$from")" || fail refused
  IFS=$'\t' read -r _ to _ digest <<<"$offer"
  [[ "$approved" == "$digest" ]] || fail refused
  source=go-back; phase=going-back
  start_job
  exec 8<&-
  if LESSON3_BROWSER_GO_BACK_RECEIPT="$digest" LESSON3_BROWSER_UPDATE_RUN_ID="$run" "$BASH" "$REPO_DIR/go-back.sh" --confirm GO-BACK "$REPO_DIR" >&2; then
    finish_job reverted
  fi
  finish_job failed
fi
