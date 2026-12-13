#!/usr/bin/env bash
# Apply this release bundle to an existing bundle-based ARES Lesson Plans installation.
set -euo pipefail

die() { failure_message="$*"; echo "update: ERROR: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "'$1' is required"; }
atomic_copy() {
  cp -p "$1" "$2.update-tmp"
  mv -f "$2.update-tmp" "$2"
}
set_phase() {
  local dir="$1" phase="$2"
  printf '%s\n' "$phase" >"$dir/phase.tmp"
  mv -f "$dir/phase.tmp" "$dir/phase"
}
semver_gt() {
  local a_major a_minor a_patch b_major b_minor b_patch
  IFS=. read -r a_major a_minor a_patch <<<"${1#v}"
  IFS=. read -r b_major b_minor b_patch <<<"${2#v}"
  a_patch="${a_patch:-0}"
  b_patch="${b_patch:-0}"
  ((10#$a_major > 10#$b_major)) && return 0
  ((10#$a_major < 10#$b_major)) && return 1
  ((10#$a_minor > 10#$b_minor)) && return 0
  ((10#$a_minor < 10#$b_minor)) && return 1
  ((10#$a_patch > 10#$b_patch))
}

usage() {
  echo "Usage: [ALLOW_UNBACKED_UPDATE=1] ./update.sh [--from FILE | --bundle FILE] /absolute/path/to/lesson3"
  echo "  --from FILE    an offline update file (lesson3-offline-update-<version>-<cpu>.tar)"
  echo "  --bundle FILE  a downloaded lesson3-online-deploy.tar.gz (images come from the internet)"
}
offline_file=
bundle_file=
TARGET=
while (( $# )); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --from|--bundle)
      [[ -n "${2:-}" && -z "$offline_file$bundle_file" ]] || die "$1 needs one update file"
      file="$2"
      [[ "$file" == /* ]] || file="$PWD/$file"
      if [[ "$1" == --from ]]; then offline_file="$file"; else bundle_file="$file"; fi
      shift
      ;;
    -*) die "unknown argument '$1'" ;;
    *) [[ -z "$TARGET" ]] || die "pass one installation folder"; TARGET="$1" ;;
  esac
  shift
done
[[ -n "$TARGET" ]] || { usage; exit 2; }

SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[[ "$TARGET" == /* ]] || die "installation path must be absolute"
TARGET="$(cd "$TARGET" 2>/dev/null && pwd)" || die "installation directory not found"
# An installation that trusts a key updates only through its own updater and a signed file. Say so
# before anything else, so nobody is told to unpack and run a download before its signature is checked.
signed_usage="This installation accepts only signed updates. Download lesson3-online-deploy.tar.gz with its .sha256 and .sig files into a new folder, then run: $TARGET/update.sh --bundle /path/to/lesson3-online-deploy.tar.gz $TARGET"
if [[ -z "$offline_file$bundle_file" && -e "$TARGET/update-signers" && "${ALLOW_UNSIGNED_UPDATE:-}" != 1 ]]; then
  die "$signed_usage"
fi
[[ -n "$offline_file$bundle_file" || "$TARGET" != "$SOURCE" ]] \
  || die "pass the update file: $TARGET/update.sh --bundle /path/to/lesson3-online-deploy.tar.gz $TARGET"
[[ -f "$TARGET/compose.yaml" && -f "$TARGET/.env" && -f "$TARGET/.env.example" \
  && -f "$TARGET/VERSION" && -x "$TARGET/scripts/backup-db.sh" ]] \
  || die "target is not a bundle-based ARES Lesson Plans installation"

# Resolve relative mounts and env_file against the installation, not the staged bundle directory.
# Use the same .env precedence and destination defaults as the backup script.
for file in scripts/lib.sh scripts/lib/backup-common.sh; do
  [[ -f "$SOURCE/$file" ]] || die "new release bundle is incomplete: missing $file"
done
# shellcheck source=scripts/lib.sh disable=SC1091
BACKUP_REPO_DIR="$TARGET" source "$SOURCE/scripts/lib.sh"
# shellcheck source=scripts/lib/backup-common.sh disable=SC1091
source "$SOURCE/scripts/lib/backup-common.sh"
compose=(docker compose --project-directory "$TARGET" --env-file "$TARGET/.env")

# The lock protects both the snapshot and phase transitions from concurrent updaters. A killed
# process may leave it behind; never guess that a different updater (or its Compose child) is dead.
PENDING="$TARGET/.update-pending"
LOCK="$TARGET/.update-lock"
mkdir "$LOCK" 2>/dev/null || die "update lock exists at $LOCK; confirm no updater is running before removing it"
STAGE=""
OFFLINE_STAGE=""
status_dir="$TARGET/out/ops/update"
started="$(date -u +%FT%TZ)"
status_source='internet'
[[ -z "$offline_file" ]] || status_source='file'
old_version=
new_version=
status_phase=checking
publish_status=1
failure_message=
# pending (a key is trusted, not checked yet), verified, refused, override or no-trusted-key.
signature_status=
save_status() {
  local result="$1" message finished=null from=null to=null signature=null tmp
  message="$(json_escape "$2" 'update message')" || return
  [[ "$result" == running ]] || finished="\"$(date -u +%FT%TZ)\""
  [[ -z "$old_version" ]] || from="\"$(json_escape "$old_version" version)\""
  [[ -z "$new_version" ]] || to="\"$(json_escape "$new_version" version)\""
  [[ -z "$signature_status" ]] || signature="\"$signature_status\""
  tmp="$(mktemp "$status_dir/.status.XXXXXX")" || return
  if printf '{"phase":"%s","fromVersion":%s,"toVersion":%s,"source":"%s","started":"%s","finished":%s,"result":"%s","message":"%s","signature":%s}\n' \
    "$status_phase" "$from" "$to" "$status_source" "$started" "$finished" "$result" "$message" "$signature" >"$tmp" &&
    chmod 0644 "$tmp" && mv -fT "$tmp" "$status_dir/status.json"; then
    return 0
  fi
  rm -f "$tmp"
  return 1
}
write_status() {
  if [[ "$publish_status" == 1 ]] && ! save_status "$@"; then
    echo "update: could not save update status" >&2
  fi
}
progress() {
  status_phase="$1"
  write_status running "$2"
}
# ShellCheck can miss the indirect call from the EXIT trap.
# shellcheck disable=SC2317
cleanup() {
  local status=$?
  [[ -z "$STAGE" ]] || rm -rf "$STAGE"
  [[ -z "$OFFLINE_STAGE" ]] || rm -rf "$OFFLINE_STAGE"
  if [[ "$status" != 0 ]]; then
    write_status failed "${failure_message:-The update stopped unexpectedly. Check the terminal for details.}"
  fi
  rmdir "$LOCK"
  if [[ "$status" != 0 && -d "$PENDING" ]]; then
    echo "update: pending update retained at $PENDING; run the same update command with the same files to resume." >&2
    if [[ "$(cat "$PENDING/phase" 2>/dev/null)" == activating ]]; then
      echo "update: a migration may have run. No rollback was attempted; restore the paired pre-migration database before using old images." >&2
    fi
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The app needs to traverse every newly created folder under the read-only ops mount.
(umask 022; mkdir -p "$status_dir")
# Keep the last success visible until a new attempt passes the read-only checks.
if grep -Fq ',"result":"success","message":' "$status_dir/status.json" 2>/dev/null; then
  publish_status=0
fi
old_version="$(tr -d '[:space:]' <"$TARGET/VERSION")"
[[ "$old_version" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] \
  || die "installed release has an invalid version"

# ⚑ Signed updates (#847). An update file must carry a signature made by a key in the INSTALLED
# update-signers; the incoming file's own copy is never consulted. An installation from before
# signing has no such file: it checks checksums as before and trusts the new release's key once that
# update has finished. ALLOW_UNSIGNED_UPDATE=1 is a terminal-only override for ARES staff. The
# browser update path must never set it.
signers="$TARGET/update-signers"
update_file="$offline_file$bundle_file"
not_from_ares="This update is damaged or not from ARES. Nothing was changed."
[[ -z "$update_file" || ( -f "$update_file" && -r "$update_file" ) ]] || die "Cannot read the update file."
if [[ "${ALLOW_UNSIGNED_UPDATE:-}" == 1 ]]; then
  signature_status=override
  echo "update: WARNING: not checking that this update comes from ARES (ALLOW_UNSIGNED_UPDATE=1)" >&2
  # Keep an earlier success visible (see above), but always record that this attempt used the
  # override. Once the attempt publishes its own status, "signature":"override" records it.
  if [[ "$publish_status" == 0 ]]; then
    override_tmp="$(mktemp "$status_dir/.status.XXXXXX")" || die "Cannot record the unsigned update override."
    if ! sed -E 's/,"unsignedOverride":"[^"]*"//; $ s/\}$/,"unsignedOverride":"'"$started"'"}/' \
      "$status_dir/status.json" >"$override_tmp" || ! chmod 0644 "$override_tmp" ||
      ! mv -fT "$override_tmp" "$status_dir/status.json"; then
      rm -f "$override_tmp"
      die "Cannot record the unsigned update override."
    fi
  fi
elif [[ -e "$signers" ]]; then
  signature_status=pending
  [[ -n "$update_file" ]] || die "$signed_usage"
  need ssh-keygen
  if [[ ! -f "$update_file.sig" ]]; then
    signature_status=refused
    die "The update signature file ${update_file##*/}.sig is missing. Put it next to the update file. Nothing was changed."
  fi
else
  signature_status=no-trusted-key
  echo "update: this installation does not trust an update signing key yet; checking checksums only" >&2
fi
# Called by the unpack helpers on their private copy of the update file, before anything reads it.
verify_update_signature() {
  [[ "$signature_status" == pending ]] || return 0
  if ! ssh-keygen -Y verify -f "$signers" -I ares-lesson3 -n lesson3-update -s "$update_file.sig" <"$1" >&2; then
    signature_status=refused
    die "$not_from_ares"
  fi
  signature_status=verified
}

progress checking "Checking the update."
if [[ -n "$update_file" ]]; then
  # shellcheck source=deploy/online/offline-update.sh disable=SC1091
  source "$SOURCE/scripts/lib/offline-update.sh"
fi
if [[ -n "$offline_file" ]]; then
  need docker
  unpack_offline_update
elif [[ -n "$bundle_file" ]]; then
  unpack_release_bundle
fi
bundle_files=(compose.yaml .env.example VERSION DEPLOYMENT.md OPS.md NOTICE install.sh update.sh update-signers)
for file in "${bundle_files[@]}" scripts/backup-db.sh scripts/restore-db.sh \
  scripts/prune-db.sh scripts/heartbeat.sh scripts/lib.sh scripts/lib/offline-update.sh; do
  [[ -f "$SOURCE/$file" ]] || die "new release bundle is incomplete: missing $file"
done
# Derive the backup helpers from the shipped scripts so a partial lib directory cannot pass.
while IFS= read -r file; do
  [[ -f "$SOURCE/scripts/$file" ]] || die "new release bundle is incomplete: missing scripts/$file"
done < <(grep -hoE 'lib/backup-[[:alnum:]_.-]+\.sh' "$SOURCE/scripts/"*.sh | sort -u)
new_version="$(tr -d '[:space:]' <"$SOURCE/VERSION")"
[[ "$new_version" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] \
  || die "new release has an invalid version"
# After this update the server accepts only signed updates. Check it can verify them while it can
# still install the tool, before the backup.
if [[ "$signature_status" == no-trusted-key ]]; then
  bash "$SOURCE/install.sh" --check-signing >/dev/null \
    || die "This server cannot check signed updates. Install a current OpenSSH client (ssh-keygen), then run the update again. Nothing was changed."
fi
same_bundle() {
  local dir="$1" file
  for file in "${bundle_files[@]}"; do
    cmp -s "$SOURCE/$file" "$dir/bundle/$file" || return 1
  done
  diff -qr "$SOURCE/scripts" "$dir/bundle/scripts" >/dev/null || return 1
  if [[ -n "$offline_file" ]]; then
    cmp -s "$OFFLINE_STAGE/MANIFEST" "$dir/MANIFEST"
  else
    [[ ! -e "$dir/MANIFEST" ]]
  fi
}
finish_update() {
  local record
  atomic_copy "$recovery_dir/previous.json" "$status_dir/previous.json"
  # Retire the older deployment files once the new previous release is recorded. Keep backup
  # evidence and leave any historical recovery directories created by earlier updaters alone.
  for record in "$TARGET/releases/"v*-to-"$old_version"/previous.json; do
    [[ -f "$record" && "$record" != "$recovery_dir/previous.json" ]] || continue
    rm -rf -- "${record%/*}/previous" "${record%/*}/bundle"
  done
  # Trust the new release's signing key only now that it runs. A retry after a failed start is
  # still checked against the key that accepted the first attempt (key rotation, OPS Part 2).
  atomic_copy "$recovery_dir/bundle/update-signers" "$TARGET/update-signers"
  status_phase=completed
  publish_status=1
  write_status success "ARES Lesson Plans $new_version is ready."
  set_phase "$recovery_dir" completed
}
phase=staged
if [[ -e "$PENDING" ]]; then
  for file in phase previous/VERSION previous/compose.yaml previous/.env.example; do
    [[ -f "$PENDING/$file" ]] || die "pending update state is incomplete; missing $file"
  done
  same_bundle "$PENDING" || die "conflicting bundle: retry with the same release files and update method"
  phase="$(cat "$PENDING/phase")"
  case "$phase" in staged|backed-up|activating) ;; *) die "invalid pending phase '$phase'" ;; esac
  [[ "$phase" == staged || -f "$PENDING/backup.log" ]] \
    || die "pending backup evidence is missing; inspect $PENDING before proceeding"
  previous_version="$(tr -d '[:space:]' <"$PENDING/previous/VERSION")"
  [[ "$previous_version" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] \
    || die "invalid previous VERSION in pending update"
  [[ "$old_version" == "$previous_version" || ( "$phase" == activating && "$old_version" == "$new_version" ) ]] \
    || die "installed VERSION conflicts with the pending update"
  old_version="$previous_version"
  echo "update: resuming $old_version -> $new_version (phase: $phase)"
elif [[ "$new_version" == "$old_version" ]]; then
  # A power cut after archiving can interrupt finalization even after the receipt is published.
  archived=0
  for recovery_dir in "$TARGET/releases/"v*-to-"$new_version"; do
    [[ -f "$recovery_dir/previous.json" && -d "$recovery_dir/bundle" ]] || continue
    same_bundle "$recovery_dir" || continue
    archived=1
    if [[ ! -f "$recovery_dir/phase" || "$(<"$recovery_dir/phase")" != completed ]] ||
      ! cmp -s "$recovery_dir/previous.json" "$status_dir/previous.json"; then
      old_version="$(<"$recovery_dir/previous/VERSION")"
      finish_update
      echo "update: ARES Lesson Plans $new_version is ready."
      exit 0
    fi
  done
  if [[ "$archived" == 0 ]]; then
    cmp -s "$SOURCE/compose.yaml" "$TARGET/compose.yaml" \
      || die "same version '$old_version' has different Compose/image identity; refusing replacement"
  fi
  die "target already reports version '$old_version'; no pending update to resume"
fi
semver_gt "$new_version" "$old_version" \
  || die "refusing downgrade from '$old_version' to '$new_version'"
[[ -d "$PENDING" || ! -e "$TARGET/releases/$old_version" ]] \
  || die "legacy recovery snapshot exists for $old_version; inspect the unfinished older update before proceeding"
recovery_dir="$TARGET/releases/$old_version-to-$new_version"
[[ ! -e "$recovery_dir" ]] || die "recovery record already exists at $recovery_dir; refusing to overwrite it"

missing_keys="$(comm -23 \
  <(sed -nE 's/^([A-Z][A-Z0-9_]*)=.*/\1/p' "$SOURCE/.env.example" | sort -u) \
  <(sed -nE 's/^([A-Z][A-Z0-9_]*)=.*/\1/p' "$TARGET/.env" | sort -u))"
if [[ -n "$missing_keys" ]]; then
  echo "update: the existing .env is missing keys required by the new template:" >&2
  while IFS= read -r key; do printf '  %s\n' "$key" >&2; done <<<"$missing_keys"
  die "add the missing keys from the new .env.example, then rerun the update"
fi

need docker
need curl
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required ('docker compose')"

if [[ -n "$offline_file" ]]; then
  verify_offline_archive_images
fi
publish_status=1
if [[ -n "$offline_file" ]]; then
  progress loading "Loading and checking the update images."
  load_offline_images
fi
if [[ ! -d "$PENDING" ]]; then
  progress staging "Saving the current deployment files."
  STAGE="$(mktemp -d "$TARGET/.update-stage.XXXXXX")"
  mkdir "$STAGE/bundle" "$STAGE/previous"
  for file in "${bundle_files[@]}"; do
    cp -p "$SOURCE/$file" "$STAGE/bundle/"
  done
  cp -Rp "$SOURCE/scripts" "$STAGE/bundle/scripts"
  cp -p "$TARGET/compose.yaml" "$TARGET/VERSION" "$TARGET/.env.example" "$STAGE/previous/"
  cp -Rp "$TARGET/scripts" "$STAGE/previous/scripts"
  for file in DEPLOYMENT.md OPS.md NOTICE install.sh update.sh update-signers; do
    [[ ! -f "$TARGET/$file" ]] || cp -p "$TARGET/$file" "$STAGE/previous/"
  done
  [[ -z "$offline_file" ]] || cp "$OFFLINE_STAGE/MANIFEST" "$STAGE/"
  printf '%s\n' staged >"$STAGE/phase"
  mv "$STAGE" "$PENDING"
  STAGE=""
fi

activation_compose="$PENDING/bundle/compose.yaml"
if [[ -n "$offline_file" ]]; then
  activation_compose="$OFFLINE_STAGE/compose.yaml"
else
  progress downloading "Downloading the update images."
  echo "update: downloading $new_version images before activation"
  "${compose[@]}" -f "$activation_compose" pull || die "Downloading the update images failed."
fi

if [[ "$phase" != activating ]]; then
  cmp -s "$TARGET/compose.yaml" "$PENDING/previous/compose.yaml" \
    || die "active Compose changed outside the pending update; refusing to take a misleading backup"
fi
if [[ "$phase" == staged ]]; then
  progress backup "Making a backup before updating the database."
  recipient="$(env_get BACKUP_AGE_RECIPIENT)"
  disk_destination="$(destination_setting BACKUP_DISK_DIR /var/lib/lesson3-backups)"
  external_destination="$(destination_setting BACKUP_RCLONE_REMOTE '')"
  backup_command=(scripts/backup-db.sh)
  if [[ -n "$offline_file" && -n "$external_destination" && "$(external_kind "$external_destination")" == remote ]]; then
    external_destination=
    backup_command=(env BACKUP_RCLONE_REMOTE= scripts/backup-db.sh)
  fi
  if [[ -n "$recipient" && ( -n "$disk_destination" || -n "$external_destination" ) ]]; then
    echo "update: taking encrypted pre-migration backup (record: $PENDING/backup.log)"
    # Preserve the original backup's filename/destination, even when routine backups later run.
    if ! "${backup_command[@]}" --label "premigrate-$new_version" >"$PENDING/backup.log" 2>&1; then
      cat "$PENDING/backup.log" >&2
      die "pre-migration backup failed; no activation attempted"
    fi
    cat "$PENDING/backup.log"
    # Keep each destination's record from the installed backup script before later runs replace it.
    backup_kinds=()
    [[ -z "$disk_destination" ]] || backup_kinds+=(disk)
    [[ -z "$external_destination" ]] || backup_kinds+=("$(external_kind "$external_destination")")
    for kind in "${backup_kinds[@]}"; do
      record="out/ops/backup/$kind/premigrate.json"
      [[ -f "$record" ]] || continue
      mkdir -p "$PENDING/backup/$kind"
      cp -p "$record" "$PENDING/backup/$kind/premigrate.json"
    done
    # Older installed releases write one of these layouts; retain their evidence as well.
    [[ ! -f out/ops/backup/premigrate.json ]] || cp -p out/ops/backup/premigrate.json "$PENDING/premigrate-backup.json"
    [[ ! -f out/ops/backup-status.json ]] || cp -p out/ops/backup-status.json "$PENDING/backup-status.json"
  elif [[ "${ALLOW_UNBACKED_UPDATE:-}" == "1" ]]; then
    echo "update: WARNING: proceeding without a backup (ALLOW_UNBACKED_UPDATE=1)" >&2
    printf '%s\n' 'Explicitly allowed without a backup: ALLOW_UNBACKED_UPDATE=1' >"$PENDING/backup.log"
  else
    if [[ -n "$offline_file" ]]; then
      die "Set up a disk or USB backup before updating from a file."
    fi
    die "backups are not configured; configure them first or explicitly set ALLOW_UNBACKED_UPDATE=1"
  fi
  set_phase "$PENDING" backed-up
fi

# Mark the conservative migration boundary BEFORE replacing anything. A retry can repair a partial
# file activation, but must never replace the original snapshot or take a post-migration backup.
progress activating "Updating the database and starting ARES Lesson Plans."
set_phase "$PENDING" activating
atomic_copy "$activation_compose" "$TARGET/compose.yaml"
for file in .env.example DEPLOYMENT.md OPS.md NOTICE; do
  atomic_copy "$PENDING/bundle/$file" "$TARGET/$file"
done
for file in install.sh update.sh; do
  atomic_copy "$PENDING/bundle/$file" "$TARGET/$file"
done
# Install nested helpers and the word list before activating scripts that source them.
while IFS= read -r -d '' file; do
  relative="${file#"$PENDING/bundle/scripts/"}"
  mkdir -p "$TARGET/scripts/$(dirname "$relative")"
  atomic_copy "$file" "$TARGET/scripts/$relative"
done < <(find "$PENDING/bundle/scripts" -mindepth 2 -type f -print0)
for file in "$PENDING/bundle/scripts/"*; do
  [[ -f "$file" ]] || continue
  atomic_copy "$file" "$TARGET/scripts/$(basename "$file")"
done
echo "update: applying migrations and starting $new_version"
"${compose[@]}" -f "$TARGET/compose.yaml" up -d --no-build --pull never \
  || die "startup failed; previous deployment files are in $PENDING/previous"

admin_url="$(grep -E '^ADMIN_URL=' .env | tail -n1 | cut -d= -f2-)"
health_url="http://127.0.0.1:3001/login"
health_probe=(curl -fsS)
[[ -z "$offline_file" ]] || health_probe+=(--noproxy '*')
progress checking-health "Waiting for ARES Lesson Plans to answer."
deadline=$((SECONDS + 300))
for _ in $(seq 1 60); do
  remaining=$((deadline - SECONDS))
  ((remaining > 0)) || break
  if "${health_probe[@]}" --max-time "$((remaining < 5 ? remaining : 5))" "$health_url" >/dev/null 2>&1; then
    images="$("${compose[@]}" -f "$PENDING/previous/compose.yaml" config --no-env-resolution --images | sort -u)"
    separator=
    {
      printf '{"version":"%s","path":"releases/%s/previous","images":[' "$old_version" "${recovery_dir##*/}"
      while IFS= read -r image; do
        printf '%s"%s"' "$separator" "$(json_escape "$image" 'previous image')"
        separator=,
      done <<<"$images"
      printf ']}\n'
    } >"$PENDING/previous.json"
    chmod 0644 "$PENDING/previous.json"
    atomic_copy "$PENDING/bundle/VERSION" "$TARGET/VERSION"
    mkdir -p "$TARGET/releases"
    mv "$PENDING" "$recovery_dir"
    finish_update
    echo "update: ARES Lesson Plans $new_version is ready at ${admin_url%/}/login"
    echo "update: original deployment files and backup evidence retained at $recovery_dir"
    exit 0
  fi
  remaining=$((deadline - SECONDS))
  ((remaining > 0)) || break
  sleep "$((remaining < 5 ? remaining : 5))"
done

"${compose[@]}" -f "$TARGET/compose.yaml" logs --tail 100 >&2 || true
die "the updated app did not become ready within five minutes; do not start the old app without evaluating migrations"
