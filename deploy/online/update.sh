#!/usr/bin/env bash
# Apply this release bundle to an existing bundle-based Lesson3 installation.
set -euo pipefail
# ⚑ THE INSTALLED FILES MUST STAY READABLE FOR THE BACKUP LOGIN, whoever starts this. The browser worker
# and the technician's USB script run with umask 077; an update then left compose.yaml readable by root
# only, and every school backup stopped (found 2027-01-02). What must be private (the go-back copy, the
# staging folders) gets its own mode where it is made.
umask 022

die() { failure_message="$*"; echo "update: ERROR: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "'$1' is required"; }
# ⚑ AFTER A POWER CUT, THE TECHNICIAN MAY BE QUICKER THAN DOCKER. An unfinished update carried on before
# Docker answers looks like a new version that does not start, and would go back (seen 2027-01-01). So
# wait up to 10 minutes. A new update does not wait: it has changed nothing yet, and stops by itself.
wait_for_docker() {
  local tries
  for ((tries = 120; tries > 0; tries--)); do
    timeout 20 docker info >/dev/null 2>&1 && return 0
    (( tries < 120 )) || echo 'update: waiting for Docker to start'
    sleep 5
  done
  die "Docker does not answer yet. Nothing was changed by this attempt. Wait 10 minutes, then run the same update command again to carry on."
}
atomic_copy() {
  cp -p "$1" "$2.update-tmp"
  mv -f "$2.update-tmp" "$2"
}
set_phase() {
  local dir="$1" phase="$2"
  printf '%s\n' "$phase" >"$dir/phase.tmp"
  mv -f "$dir/phase.tmp" "$dir/phase"
  sync -f "$dir/phase"
  # ⚑ TEST-ONLY: stop dead once this phase is on disk, as a power cut would (no EXIT trap runs).
  if [[ -n "${UPDATE_TEST_INTERRUPT_AFTER:-}" && "$UPDATE_TEST_INTERRUPT_AFTER" == "$phase" ]]; then
    echo "update: TEST: interrupted after '$phase'"
    kill -KILL $$
  fi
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
  echo "If the new version does not start, the updater goes back to the installed one by itself"
  echo "(exit status 3). To go back later on purpose: go-back.sh --confirm GO-BACK."
  echo "Run it with sudo: only an update run as root keeps the copy it goes back to."
}
offline_file=
bundle_file=
browser_from="${LESSON3_BROWSER_UPDATE_FROM:-}"
TARGET=
while (( $# )); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --from|--bundle)
      [[ -n "${2:-}" && -z "$offline_file$bundle_file" ]] || die "$1 needs one update file"
      file="$2"
      [[ "$file" == /* ]] || file="$PWD/$file"
      if [[ "$1" == --bundle || ( -n "$browser_from" && "${file##*/}" == lesson3-online-deploy.tar.gz ) ]]; then
        bundle_file="$file"
      else
        offline_file="$file"
      fi
      shift
      ;;
    -*) die "unknown argument '$1'" ;;
    *) [[ -z "$TARGET" ]] || die "pass one installation folder"; TARGET="$1" ;;
  esac
  shift
done
[[ -n "$TARGET" ]] || { usage; exit 2; }
update_file="$offline_file$bundle_file"

SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[[ "$TARGET" == /* ]] || die "installation path must be absolute"
TARGET="$(cd "$TARGET" 2>/dev/null && pwd)" || die "installation directory not found"
# ⚑ THE HELPERS ARE ONLY READ HERE, NEVER MOVED (review 2026-12-14). A go-back that a power cut stopped
# between its two renames of the scripts folder (go_back_files) left no scripts folder: the set that
# was installed is then complete in .go-back-replaced, and this updater reads its helpers from there.
# The rename itself is finished only by the go-back carrying on, which holds the update lock; repairing
# it here, before the lock, could pull the folder from under a go-back that is still running.
helpers_of() {
  if [[ ! -e "$1/scripts" && -d "$1/.go-back-replaced" ]]; then printf '%s/.go-back-replaced' "$1"
  else printf '%s/scripts' "$1"; fi
}
SOURCE_SCRIPTS="$(helpers_of "$SOURCE")"
# The go-back steps come from this updater's own scripts folder, read now, before an update replaces
# them. They are there, not beside update.sh, because an updater from before #848 installs a release's
# scripts folder but not a new file at the top (see go-back-steps.sh).
[[ -f "$SOURCE_SCRIPTS/lib/go-back-steps.sh" ]] || die "this updater is incomplete: missing scripts/lib/go-back-steps.sh"
# shellcheck source=deploy/online/go-back-steps.sh disable=SC1091
source "$SOURCE_SCRIPTS/lib/go-back-steps.sh"
# An installation that trusts a key updates only through its own updater and a signed file. Say so
# before anything else, so nobody is told to unpack and run a download before its signature is checked.
signed_usage="This installation accepts only signed updates. Download lesson3-online-deploy.tar.gz with its .sha256 and .sig files into a new folder, then run: $TARGET/update.sh --bundle /path/to/lesson3-online-deploy.tar.gz $TARGET"
if [[ -z "$offline_file$bundle_file" && -e "$TARGET/update-signers" && "${ALLOW_UNSIGNED_UPDATE:-}" != 1 ]]; then
  die "$signed_usage"
fi
[[ -n "$offline_file$bundle_file" || "$TARGET" != "$SOURCE" ]] \
  || die "pass the update file: $TARGET/update.sh --bundle /path/to/lesson3-online-deploy.tar.gz $TARGET"
[[ -f "$TARGET/compose.yaml" && -f "$TARGET/.env" && -f "$TARGET/.env.example" \
  && -f "$TARGET/VERSION" && -x "$(helpers_of "$TARGET")/backup-db.sh" ]] \
  || die "target is not a bundle-based Content Manager installation"
# Refuse a server whose Compose is too old now, before the lock and before anything is written (#1166).
[[ -f "$SOURCE_SCRIPTS/lib/compose-check.sh" ]] || die "this updater is incomplete: missing scripts/lib/compose-check.sh"
# shellcheck source=scripts/lib/compose-check.sh disable=SC1091
source "$SOURCE_SCRIPTS/lib/compose-check.sh"
require_compose_no_env_resolution "$TARGET/compose.yaml"

# Resolve relative mounts and env_file against the installation, not the staged bundle directory.
# Use the same .env precedence and destination defaults as the backup script.
for file in lib.sh lib/backup-common.sh; do
  [[ -f "$SOURCE_SCRIPTS/$file" ]] || die "new release bundle is incomplete: missing scripts/$file"
done
# shellcheck source=scripts/lib.sh disable=SC1091
BACKUP_REPO_DIR="$TARGET" source "$SOURCE_SCRIPTS/lib.sh"
# shellcheck source=scripts/lib/backup-common.sh disable=SC1091
source "$SOURCE_SCRIPTS/lib/backup-common.sh"
compose=(docker compose --project-directory "$TARGET" --env-file "$TARGET/.env")

# The lock protects both the snapshot and phase transitions from concurrent updaters and go-back.sh.
# ⚑ A KERNEL LOCK (flock), NOT A FOLDER (#848). The kernel releases it when the holder and every child
# that inherited it (Compose, restore-db.sh) have exited, for any reason, so a power cut leaves nothing
# to judge and the same command simply runs again. Updaters before #848 used the folder .update-lock.
PENDING="$TARGET/.update-pending"
# The new version's Compose file without the app's published port, for its first start (see the end).
PRIVATE_COMPOSE="$TARGET/.update-private-compose.yaml"
LOCK="$TARGET/.update.lock"
need flock
need timeout
[[ ! -d "$TARGET/.update-lock" ]] \
  || die "an older updater's lock exists at $TARGET/.update-lock; confirm no updater is running before removing it"
exec 8>>"$LOCK" || die "cannot open the update lock at $LOCK"
flock -n 8 || die "another update or go-back is running, or the server is still starting (it holds $LOCK); wait for it to finish"
if [[ -n "$browser_from" ]]; then
  # The browser may retry the same signed update while the installed version still answers.
  # After the go-back copy, a technician uses the original terminal recovery command.
  unset ALLOW_UNSIGNED_UPDATE ALLOW_UNBACKED_UPDATE
  [[ -s "$TARGET/update-signers" && "$(tr -d '[:space:]' <"$TARGET/VERSION")" == "$browser_from" ]] ||
    die "The installation changed. Refresh the Update Content Manager page or call ARES."
  if [[ -e "$PENDING" ]]; then
    case "$(cat "$PENDING/phase" 2>/dev/null)" in
      staged|backed-up) ;;
      *) die "An update is unfinished. Call ARES to finish it." ;;
    esac
    [[ "$(cat "$PENDING/signature" 2>/dev/null)" == verified ]] ||
      die "An update without a verified signature is unfinished. Call ARES."
  fi
fi
[[ ! -e "$TARGET/.go-back-pending" ]] \
  || die "Going back to the previous version has not finished. Run $TARGET/go-back.sh --confirm GO-BACK to finish it first. Nothing was changed."
# Only an updater killed outright leaves these behind (and a go-back.sh whose last step a power cut
# interrupted, the .go-back-finished one); with the lock held, none is in use.
rm -rf -- "$TARGET"/.update-file.* "$TARGET"/.update-stage.* "$TARGET"/.go-back-finished.*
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
went_back=0
# The go-back copy for this update (#848), or empty when the installed version cannot go back.
go_back_copy=
save_status() {
  local result="$1" message finished=null from=null to=null signature=null browser_run='' tmp
  message="$(json_escape "$2" 'update message')" || return
  [[ "$result" == running ]] || finished="\"$(date -u +%FT%TZ)\""
  [[ -z "$old_version" ]] || from="\"$(json_escape "$old_version" version)\""
  [[ -z "$new_version" ]] || to="\"$(json_escape "$new_version" version)\""
  [[ -z "$signature_status" ]] || signature="\"$signature_status\""
  if [[ "${LESSON3_BROWSER_UPDATE_RUN_ID:-}" =~ ^[a-f0-9-]{36}$ ]]; then
    browser_run=',"browserRunId":"'${LESSON3_BROWSER_UPDATE_RUN_ID}'"'
  fi
  tmp="$(mktemp "$status_dir/.status.XXXXXX")" || return
  if printf '{"phase":"%s","fromVersion":%s,"toVersion":%s,"source":"%s","started":"%s","finished":%s,"result":"%s","message":"%s","signature":%s%s}\n' \
    "$status_phase" "$from" "$to" "$status_source" "$started" "$finished" "$result" "$message" "$signature" "$browser_run" >"$tmp" &&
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
  if [[ "$status" != 0 && "$went_back" == 0 ]]; then
    write_status failed "${failure_message:-The update stopped unexpectedly. Check the terminal for details.}"
  fi
  if [[ "$status" != 0 && -d "$PENDING" ]]; then
    echo "update: pending update retained at $PENDING; run the same update command with the same files to resume." >&2
    case "$(cat "$PENDING/phase" 2>/dev/null)" in
      activating|publishing)
        if [[ -z "$go_back_copy" ]]; then
          echo "update: a migration may have run. No rollback was attempted; restore the paired pre-migration database before using old images." >&2
        fi ;;
      opening)
        echo "update: $new_version is installed and may hold new work, so it was not taken back by itself; call ARES." >&2 ;;
      going-back|restoring|restored|went-back)
        echo "update: going back to $old_version has not finished; the same update command carries on going back." >&2 ;;
    esac
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The app needs to traverse every newly created folder under the read-only ops mount.
(umask 022; mkdir -p "$status_dir")
# ⚑ No restore of a backup may start while an update runs, nor run when one starts (go-back-steps.sh,
# go_back_take_restore_lock): taken before the restore journal is read, held until this updater exits.
go_back_take_restore_lock || die "$GO_BACK_LOCK_ERROR The update did not start; Content Manager was not changed."
# Keep the last success visible until a new attempt passes the read-only checks.
if grep -Fq ',"result":"success","message":' "$status_dir/status.json" 2>/dev/null; then
  publish_status=0
fi
old_version="$(tr -d '[:space:]' <"$TARGET/VERSION")"
[[ "$old_version" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] \
  || die "installed release has an invalid version"

# The files every release bundle has at the top. A pending update keeps its own copy in bundle/.
bundle_files=(compose.yaml .env.example VERSION DEPLOYMENT.md OPS.md NOTICE install.sh update.sh go-back.sh update-signers)
# True when the files being installed are the ones the pending update ($1) recorded.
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

# ─── Going back (#848) ───────────────────────────────────────────────────────────────────────────────
go_back_failed() {
  failure_message="Version $new_version did not start, and going back to version $old_version did not finish ($1). Call ARES. Nothing has been deleted. Running the same update command again carries on going back."
  echo "update: ERROR: $failure_message" >&2
  exit 1
}
# Runs (or carries on) the go-back steps (go-back-steps.sh), then closes the update as went-back.
go_back_after_failure() {
  go_back_run "$PENDING" "$PENDING/previous" "$go_back_copy"
  went_back=1
  status_phase=went-back
  publish_status=1
  write_status went-back "Version $new_version did not start, so Content Manager went back to version $old_version. Nothing was lost."
  # The go-back copy stays until a later update succeeds (go_back_retire). The newer database is kept
  # by restore-db.sh as lesson3_before_restore_<id>.
  # ⚑ THE CLOSE IS JOURNALED TOO (review 2026-12-18). Archiving the pending update removes the record a
  # rerun carries on from, so everything left to do is done BEFORE it, while the update is still pending
  # at "went-back" (a rerun repeats these steps). Then one rename archives it, and "closed" in the record
  # says the close is done. A power cut between the two leaves a record at "went-back", which the next
  # run finishes (below, before anything else), instead of taking it for a new update and trying the
  # version that did not start once more.
  # The files the previous version did not have can go now: the command that carries on is update.sh,
  # which every version has (see go_back_files).
  rm -f -- "$PRIVATE_COMPOSE"
  go_back_drop_new_files "$PENDING/previous" \
    || echo "update: could not remove the files version $old_version did not have; this does not affect it" >&2
  mkdir -p "$TARGET/releases"
  # ⚑ A NAME NOT YET TAKEN, AND -T. The record's name is to the second, like the go-back copy's; two
  # attempts of the same update can go back within one second, and a plain mv onto an existing
  # record would put this one inside it, unseen. A taken second moves to the next free one.
  local record at
  at="$(date -u +%s)"
  while record="$TARGET/releases/$old_version-to-$new_version.went-back-$(date -u -d "@$at" +%Y%m%dT%H%M%SZ)"
    [[ -e "$record" || -L "$record" ]]; do
    at=$((at + 1))
  done
  mv -T -- "$PENDING" "$record"
  sync -f "$TARGET/releases"
  # ⚑ TEST-ONLY: a power cut right after the update is archived, before it is marked closed.
  if [[ "${UPDATE_TEST_INTERRUPT_AFTER:-}" == archived ]]; then kill -KILL $$; fi
  went_back_closed "$record"
}
# Marks the archived update $1 closed and ends the command: the new version did not start, and the
# previous one runs again.
went_back_closed() {
  set_phase "$1" closed
  echo "update: version $new_version did not start, so Content Manager went back to version $old_version. Nothing was lost."
  exit 3
}
# A new version that does not start: go back when this update has a go-back copy, else stop as before.
activation_failed() {
  if [[ -z "$go_back_copy" || ! -f "$go_back_copy" ]]; then die "$1"; fi
  echo "update: $new_version did not start ($1); going back to $old_version" >&2
  set_phase "$PENDING" going-back
  go_back_after_failure
}
# An update that went back and was archived, but a power cut stopped before it was marked closed
# (go_back_after_failure): this run only finishes that close, whatever it was asked to install. Everything
# else was done before the archive; the record says which versions.
for went_back_record in "$TARGET/releases/"v*-to-v*.went-back-*; do
  [[ -f "$went_back_record/phase" && "$(<"$went_back_record/phase")" == went-back ]] || continue
  record_versions="${went_back_record##*/}"
  record_versions="${record_versions%.went-back-*}"
  old_version="${record_versions%%-to-*}"
  new_version="${record_versions#*-to-}"
  [[ "$old_version" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ && "$new_version" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] \
    || die "the record $went_back_record has an invalid name; inspect it"
  went_back=1
  echo "update: finishing the last update, which went back to $old_version before a power cut stopped it"
  went_back_closed "$went_back_record"
done
# ⚑ CARRYING ON GOING BACK NEEDS ONLY WHAT IS ALREADY ON THIS DISK (#848): the pending update, the
# previous version's files and the go-back copy. So a go-back interrupted by a power cut carries on
# before the update file is checked or unpacked again: those checks need free space the first attempt
# may have used up, and the file plays no part in going back. It must still be the same update
# command: the method and the checksum the first attempt verified, or the same folder.
# ⚑ THE SAME FROM THE GO-BACK COPY ON (review 2026-12-17): from "copied" the app is stopped, the new images
# are loaded (or downloaded) and the copy takes room, so unpacking the file, loading its images, pulling,
# or checking for room again could stop the resume before it reaches either the new version or going
# back, and leave the school with no running version. Such a resume uses the files the first attempt
# verified and kept in the pending update: bundle/ and activation-compose.yaml (the Compose file it
# activates, for a file update with the verified local image names).
on_disk=0
pending_phase="$(cat "$PENDING/phase" 2>/dev/null || true)"
case "$pending_phase" in
  copied|activating|publishing|opening|going-back|restoring|restored|went-back)
    pending_needs=(previous/VERSION bundle/VERSION update-file)
    case "$pending_phase" in
      copied|activating|publishing|opening) pending_needs+=(activation-compose.yaml) ;;
      *) pending_needs+=(go-back) ;;
    esac
    for file in "${pending_needs[@]}"; do
      [[ -f "$PENDING/$file" ]] || die "pending update state is incomplete; missing $file"
    done
    if [[ -n "$update_file" ]]; then
      # shellcheck source=deploy/online/offline-update.sh disable=SC1091
      source "$SOURCE_SCRIPTS/lib/offline-update.sh"
      read_update_checksum
      identity="$status_source $update_checksum"
    else
      identity=folder
    fi
    [[ "$identity" == "$(<"$PENDING/update-file")" ]] \
      || die "conflicting bundle: retry with the same release files and update method"
    # From a folder (no update file), its files are compared directly, as on any resume.
    [[ -n "$update_file" ]] || same_bundle "$PENDING" \
      || die "conflicting bundle: retry with the same release files and update method"
    # The signature outcome of the attempt that staged this update (written when it was staged).
    # (Missing only if somebody removed it: the update still goes on, the status then says null.)
    signature_status="$(cat "$PENDING/signature" 2>/dev/null || true)"
    case "$signature_status" in verified|override|no-trusted-key) ;; *) signature_status= ;; esac
    on_disk=1
    case "$pending_phase" in copied|activating|publishing|opening) ;; *)
      previous_version="$(tr -d '[:space:]' <"$PENDING/previous/VERSION")"
      [[ "$old_version" == "$previous_version" ]] || die "installed VERSION conflicts with the pending update"
      new_version="$(tr -d '[:space:]' <"$PENDING/bundle/VERSION")"
      go_back_copy="$(<"$PENDING/go-back")"
      [[ "$go_back_copy" =~ $GO_BACK_COPY_RE ]] || die "the pending update records an invalid go-back copy; inspect $PENDING"
      need docker
      need curl
      wait_for_docker
      health_probe=(curl -fsS)
      [[ -z "$offline_file" ]] || health_probe+=(--noproxy '*')
      publish_status=1
      echo "update: carrying on going back to $old_version"
      go_back_after_failure ;;
    esac ;;
esac

# ⚑ Signed updates (#847). An update file must carry a signature made by a key in the INSTALLED
# update-signers; the incoming file's own copy is never consulted. An installation from before
# signing has no such file: it checks checksums as before and trusts the new release's key once that
# update has finished. ALLOW_UNSIGNED_UPDATE=1 is a terminal-only override for ARES staff. The
# browser update path must never set it.
signers="$TARGET/update-signers"
not_from_ares="This update is damaged or not from ARES. Nothing was changed."
[[ -z "$update_file" || ( -f "$update_file" && -r "$update_file" ) ]] || die "Cannot read the update file."
if [[ "$on_disk" == 1 ]]; then
  # Checked by the attempt that staged this update; its outcome was read above. Its files are used
  # from the pending update, never from the file again.
  :
elif [[ "${ALLOW_UNSIGNED_UPDATE:-}" == 1 ]]; then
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
if [[ "$on_disk" == 1 && -n "$update_file" ]]; then
  # (From a folder, SOURCE stays that folder: nothing is unpacked, and same_bundle compares it below.)
  SOURCE="$PENDING/bundle"
elif [[ -n "$offline_file" ]]; then
  need docker
  unpack_offline_update
elif [[ -n "$bundle_file" ]]; then
  unpack_release_bundle
fi
for file in "${bundle_files[@]}" scripts/backup-db.sh scripts/restore-db.sh \
  scripts/prune-db.sh scripts/heartbeat.sh scripts/lib.sh scripts/lib/offline-update.sh scripts/lib/go-back-steps.sh; do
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
finish_update() {
  local record
  atomic_copy "$recovery_dir/previous.json" "$status_dir/previous.json"
  # Once this update is recorded, every older go-back copy is retired: the last success's, and those
  # kept after going back. This update's own copy (in its record, also on a resumed finish) stays.
  go_back_retire "$(cat "$recovery_dir/go-back" 2>/dev/null || true)"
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
  write_status success "Content Manager $new_version is ready."
  set_phase "$recovery_dir" completed
}
phase=staged
if [[ -e "$PENDING" ]]; then
  if [[ -n "$browser_from" && "$(cat "$PENDING/update-file" 2>/dev/null)" != "$status_source $update_checksum" ]]; then
    die "An update is unfinished. Choose the same update file to try again."
  fi
  for file in phase previous/VERSION previous/compose.yaml previous/.env.example; do
    [[ -f "$PENDING/$file" ]] || die "pending update state is incomplete; missing $file"
  done
  # (A resume from the files on disk already matched the update file to the one recorded, above.)
  [[ "$SOURCE" == "$PENDING/bundle" ]] || same_bundle "$PENDING" \
    || die "conflicting bundle: retry with the same release files and update method"
  phase="$(cat "$PENDING/phase")"
  case "$phase" in staged|backed-up|copied|activating|publishing|opening) ;;
    *) die "invalid pending phase '$phase'" ;;
  esac
  [[ "$phase" == staged || -f "$PENDING/backup.log" ]] \
    || die "pending backup evidence is missing; inspect $PENDING before proceeding"
  previous_version="$(tr -d '[:space:]' <"$PENDING/previous/VERSION")"
  [[ "$previous_version" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] \
    || die "invalid previous VERSION in pending update"
  [[ "$old_version" == "$previous_version" || ( ( "$phase" == activating || "$phase" == publishing || "$phase" == opening ) && "$old_version" == "$new_version" ) ]] \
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
      echo "update: Content Manager $new_version is ready."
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
[[ ! -e "$PENDING" ]] || wait_for_docker
health_probe=(curl -fsS)
[[ -z "$offline_file" ]] || health_probe+=(--noproxy '*')

# ⚑ An unfinished restore of a backup would block going back (go_back_restore_conflict). Refuse while
# the running version is still untouched: before the copy stops it, and before any image is loaded.
if [[ "$phase" == staged || "$phase" == backed-up ]]; then
  conflict="$(go_back_restore_conflict)" || die "$conflict The update did not start; Content Manager was not changed."
fi
if [[ -f "$PENDING/go-back" ]]; then
  go_back_copy="$(<"$PENDING/go-back")"
  [[ "$go_back_copy" =~ $GO_BACK_COPY_RE ]] || die "the pending update records an invalid go-back copy; inspect $PENDING"
fi
if [[ -n "$offline_file" && "$on_disk" == 0 ]]; then
  verify_offline_archive_images
fi
publish_status=1
if [[ -n "$offline_file" && "$on_disk" == 0 ]]; then
  progress loading "Loading and checking the update images."
  load_offline_images
fi
if [[ -n "$browser_from" && -n "$bundle_file" ]]; then
  # The separate browser download has pulled these pins. Check them before staging, so a
  # missing image can be downloaded again without opening a pending update.
  pins="$("${compose[@]}" -f "$SOURCE/compose.yaml" config --no-env-resolution --images)" ||
    die "Cannot read the downloaded image list."
  [[ -n "$pins" ]] || die "The downloaded image list is empty."
  while IFS= read -r pin; do
    if [[ ! "$pin" =~ @sha256:[0-9a-f]{64}$ ]] || ! docker image inspect "$pin" >/dev/null; then
      die "A downloaded image is missing. Download the update again."
    fi
  done <<<"$pins"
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
  for file in DEPLOYMENT.md OPS.md NOTICE install.sh update.sh go-back.sh update-signers; do
    [[ ! -f "$TARGET/$file" ]] || cp -p "$TARGET/$file" "$STAGE/previous/"
  done
  [[ -z "$offline_file" ]] || cp "$OFFLINE_STAGE/MANIFEST" "$STAGE/"
  # Which update this is, for carrying on going back without unpacking it again: the method and the
  # checksum just verified, or "folder" (the files themselves are compared then).
  if [[ -n "$update_file" ]]; then
    printf '%s %s\n' "$status_source" "$update_checksum" >"$STAGE/update-file"
  else
    printf 'folder\n' >"$STAGE/update-file"
  fi
  # ⚑ How this update's signature was judged (verified, override, no-trusted-key), for status.json when
  # a go-back that a power cut stopped carries on: that run checks no signature (see above), and must not
  # erase, say, an ARES technician's recorded ALLOW_UNSIGNED_UPDATE=1 (review 2026-12-16).
  printf '%s\n' "$signature_status" >"$STAGE/signature"
  printf '%s\n' staged >"$STAGE/phase"
  mv "$STAGE" "$PENDING"
  STAGE=""
fi

# ⚑ GO-BACK COPY, DECIDED ONCE (#848). Only a release whose restore-db.sh knows --go-back can restore
# the copy, and it is the previous release's restore that must do it (go-back.sh). Older releases go on
# as before: a failed start stops and waits for ARES. The decision is written before the backup, so
# every later step and every resume reads the same answer.
# ⚑ ONLY AN UPDATE RUN AS ROOT KEEPS ONE (review 2026-12-15): the copy is the whole school database
# without a password, and only root may be able to read it. An update run by another login (a test
# server set up in its owner's home) goes on as releases before #848 did, and says so.
if [[ ! -f "$PENDING/go-back" && ( "$phase" == staged || "$phase" == backed-up ) ]]; then
  if ! BACKUP_REPO_DIR="$PENDING/previous" bash "$PENDING/previous/scripts/restore-db.sh" --can-go-back </dev/null >/dev/null 2>&1; then
    echo "update: the installed version $old_version cannot go back by itself; if $new_version does not start, call ARES" >&2
  elif [[ "$(id -u)" != 0 ]]; then
    echo "update: this update does not run as root, so it keeps no copy to go back to (only root may read one); if $new_version does not start, it stops and ARES must be called. School servers run updates as root." >&2
  else
    go_back_prepare_dir \
      || die "The folder $(go_back_dir) for the go-back copy cannot be used: it must be a folder that only root can open (owner root, mode 0700). Nothing was changed."
    go_back_copy="$(go_back_new_copy_name || true)"
    [[ "$go_back_copy" =~ $GO_BACK_COPY_RE ]] \
      || die "The go-back folder $(go_back_dir) has characters this updater does not accept. Nothing was changed."
    printf '%s\n' "$go_back_copy" >"$PENDING/go-back.tmp"
    mv -f "$PENDING/go-back.tmp" "$PENDING/go-back"
  fi
fi

activation_compose="$PENDING/activation-compose.yaml"
if [[ "$on_disk" == 0 ]]; then
  if [[ -n "$offline_file" ]]; then
    verified_compose="$OFFLINE_STAGE/compose.yaml"
  else
    verified_compose="$PENDING/bundle/compose.yaml"
    if [[ -z "$browser_from" ]]; then
      progress downloading "Downloading the update images."
      echo "update: downloading $new_version images before activation"
      "${compose[@]}" -f "$verified_compose" pull || die "Downloading the update images failed."
    fi
  fi
  # Kept before the go-back copy, so a resume from it needs nothing more (see on_disk above).
  if ! { cp -p "$verified_compose" "$activation_compose.tmp" \
    && mv -f "$activation_compose.tmp" "$activation_compose" \
    && sync -f "$activation_compose"; }; then
    die "Cannot keep the verified Compose file of version $new_version."
  fi
fi

# ⚑ NOBODY USES A NEW VERSION BEFORE IT HAS ANSWERED (review 2026-12-14). It first starts WITHOUT its
# published port, from a copy of its Compose file without the app's ports (private_compose), and is
# asked on /login from inside its own container. Only once it answers does it get its port
# ("opening"). Going back by itself puts back the work from before the update, so it is allowed only
# while nobody could have saved anything on the new version: a release whose /login fails while
# other pages work must not take a teacher's changes during the wait, only to lose them when it is
# taken back. After "opening" a failure stops and waits for ARES; it never goes back by itself.
# ⚑ ANSWERING PRIVATELY IS NOT YET BEING OPEN (review 2026-12-18). Between the two ("publishing") the app
# is given its port, and that can fail before anyone reaches it: another program holds the port, so
# Docker never starts the app with it. Nobody could save anything then, so it still goes back by itself
# (app_was_opened tells the two apart). "opening" is written only once the app runs with its port.
# Prints Compose file $1 without the app's published ports (a block list under a two-space service).
private_compose() {
  awk '
    /^[^ #]/ { service = "" }
    /^  [A-Za-z0-9_.-]+:[[:space:]]*$/ { service = $1 }
    service == "app:" && /^    ports:[[:space:]]*$/ { skip = 1; next }
    skip && /^      - / { next }
    { skip = 0; print }
  ' "$1"
}
# ⚑ JUDGED ON WHAT COMPOSE MAKES OF THE FILE, NOT ON ITS TEXT (review 2026-12-15). YAML can say the same
# thing in many ways (another indentation, a flow list, an anchor, extends, a merge key), and a port
# the text edit above missed would let people use the new version during its check. Compose resolves
# the file exactly as it will start it; nothing in that may publish a port (a "ports" entry publishes
# one even without a host port) or share another network ("network_mode", the host's or a container's
# that has a port). Keys only: an escaped quote inside a value cannot match. When in doubt, refuse.
private_compose_closed() {
  local resolved
  resolved="$("${compose[@]}" -f "$PRIVATE_COMPOSE" config --format json </dev/null)" || return 1
  [[ "$resolved" == *'"services"'* ]] || return 1
  ! grep -Eq '(^|[^\\])"(ports|network_mode)"[[:space:]]*:' <<<"$resolved"
}
# Prepared and checked before the app is stopped for the go-back copy, so a release that cannot be
# started privately leaves the running version untouched.
if [[ "$phase" != publishing && "$phase" != opening ]]; then
  if ! private_compose "$activation_compose" >"$PRIVATE_COMPOSE.tmp" || ! mv -f "$PRIVATE_COMPOSE.tmp" "$PRIVATE_COMPOSE" ||
    ! private_compose_closed; then
    rm -f "$PRIVATE_COMPOSE.tmp" "$PRIVATE_COMPOSE"
    unchanged=
    [[ "$phase" != staged && "$phase" != backed-up ]] || unchanged=' Content Manager was not changed.'
    die "The Compose file of version $new_version could not be prepared for a first start without its port.$unchanged Call ARES."
  fi
fi

if [[ "$phase" != activating && "$phase" != publishing && "$phase" != opening ]]; then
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
    # ⚑ THE BACKUP RUNS AS THE BACKUP LOGIN, ALSO WHEN THE UPDATE RUNS AS ROOT (review 2026-12-16). A school
    # updates as root (sudo), the only account that may keep the go-back copy; but its backups belong to
    # the backup login, which owns out/ops: its online destination is in that login's rclone settings
    # (in its home folder), and its browser jobs must still be able to use what the backup writes. Run as
    # root, the backup would look in root's home, find no such destination and stop the update. runuser
    # sets HOME (and USER, LOGNAME) to the login's and keeps the rest of the environment.
    backup_as=()
    backup_login=
    backup_owner="$(go_back_ops_owner)" || die "The owner of $TARGET/out/ops cannot be read. Content Manager was not changed."
    if [[ -n "$backup_owner" ]]; then
      backup_login="$(stat -c %U -- "$TARGET/out/ops")" || backup_login=
      [[ "$backup_login" =~ ^[A-Za-z_][A-Za-z0-9._-]*[$]?$ && "$backup_login" != UNKNOWN ]] ||
        die "The account that owns $TARGET/out/ops (the backup login) has no valid name. Content Manager was not changed."
      need runuser
      backup_as=(runuser -u "$backup_login" --)
    fi
    echo "update: taking encrypted pre-migration backup${backup_login:+ as $backup_login} (record: $PENDING/backup.log)"
    # Preserve the original backup's filename/destination, even when routine backups later run.
    if ! "${backup_as[@]}" "${backup_command[@]}" --label "premigrate-$new_version" >"$PENDING/backup.log" 2>&1; then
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
  phase=backed-up
fi

# A copy that has gone missing before activation is simply taken again: the app is stopped and the
# database has not changed since.
if [[ "$phase" == copied && -n "$go_back_copy" && ! -f "$go_back_copy" ]]; then phase=backed-up; fi
if [[ "$phase" == backed-up ]]; then
  if [[ -n "$go_back_copy" ]]; then
    # ⚑ The app is stopped FIRST, so nothing saved before the new version starts is missing from the copy.
    progress copying "Stopping Content Manager and keeping a copy to go back to."
    "${compose[@]}" -f "$TARGET/compose.yaml" stop app </dev/null \
      || die "Content Manager could not be stopped for the go-back copy. Run the same update command again."
    # The moment work stopped being saved: what a deliberate go-back later tells people it leaves out.
    # (Not the copy's name, which was chosen before the download and the backup, maybe an hour earlier.)
    date -u +%Y-%m-%dT%H:%M:%SZ >"$PENDING/go-back-at.tmp"
    mv -f "$PENDING/go-back-at.tmp" "$PENDING/go-back-at"
    if ! go_back_make_copy "$go_back_copy"; then
      "${compose[@]}" -f "$TARGET/compose.yaml" start app </dev/null || true
      die "${GO_BACK_ERROR:-The go-back copy could not be made.} Content Manager was started again and was not updated. Fix this, then run the same update command again."
    fi
    # The copy is in place and no migration has run: the last moment to find that going back would
    # not fit (go_back_room). The copy is removed again (it is taken anew on the next attempt).
    if ! room="$(go_back_room "$go_back_copy")"; then
      rm -f -- "$go_back_copy"
      "${compose[@]}" -f "$TARGET/compose.yaml" start app </dev/null || true
      die "$room Content Manager was started again and was not updated. Make room, then run the same update command again."
    fi
  fi
  set_phase "$PENDING" copied
fi

# A failure once people could use the new version: no going back by itself (see above).
opening_failed() {
  compose_logs "$TARGET/compose.yaml"
  die "Version $new_version answered, then $1 once people could use it. It was not taken back by itself, because work may already have been saved on it. Call ARES. Running the same update command again checks it again."
}
# True when an app container with a published port has ever been started, or when Docker cannot say:
# people may then have saved work on it (see "publishing" above). A container only created, never
# started, had no port anyone could reach: Docker gives it the zero StartedAt. The private one has no
# published port. ⚑ Unknown counts as used: going back must never drop saved work and say nothing was lost.
app_was_opened() {
  local ids id count started_at info
  ids="$(timeout -k 5 60 "${compose[@]}" -f "$TARGET/compose.yaml" ps -a -q app </dev/null)" || return 0
  [[ -n "$ids" ]] || return 1
  local -a list=()
  while IFS= read -r id; do
    [[ "$id" =~ ^[0-9a-f]{12,64}$ ]] || return 0
    list+=("$id")
  done <<<"$ids"
  info="$(timeout -k 5 60 docker inspect --format '{{len .HostConfig.PortBindings}} {{.State.StartedAt}}' "${list[@]}" </dev/null)" || return 0
  [[ "$(wc -l <<<"$info")" == "${#list[@]}" ]] || return 0
  while read -r count started_at; do
    [[ "$count" =~ ^[0-9]+$ && "$started_at" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T ]] || return 0
    if ((count > 0)) && [[ "$started_at" != 0001-01-01T00:00:00Z ]]; then return 0; fi
  done <<<"$info"
  return 1
}

if [[ "$phase" != publishing && "$phase" != opening ]]; then
  # Mark the conservative migration boundary BEFORE replacing anything. A retry can repair a partial
  # file activation, but must never replace the original snapshot or take a post-migration backup.
  progress activating "Updating the database and starting Content Manager."
  set_phase "$PENDING" activating
  # An attempt by an older updater may have kept this file for root only. It holds no secrets (.env does).
  chmod 0644 "$activation_compose"
  atomic_copy "$activation_compose" "$TARGET/compose.yaml"
  for file in .env.example DEPLOYMENT.md OPS.md NOTICE; do
    atomic_copy "$PENDING/bundle/$file" "$TARGET/$file"
  done
  for file in install.sh update.sh go-back.sh; do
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
  echo "update: applying migrations and starting $new_version, not yet open to anyone"
  # ⚑ ONE DEADLINE FROM HERE (review 2026-12-15): the migration and the first answer share the five
  # minutes. Compose runs the migration before it starts the app; one that hangs is given up on here.
  ready_deadline=$((SECONDS + $(ready_seconds)))
  if ! compose_up_within "$(ready_seconds)" -f "$PRIVATE_COMPOSE"; then
    activation_failed "startup failed or did not finish within five minutes (the database update may have hung); previous deployment files are in $PENDING/previous"
  fi
  progress checking-health "Waiting for Content Manager to answer."
  if ! wait_until_ready private "$((ready_deadline - SECONDS))"; then
    compose_logs "$TARGET/compose.yaml"
    activation_failed "the updated app did not become ready within five minutes; do not start the old app without evaluating migrations"
  fi
  set_phase "$PENDING" publishing
  phase=publishing
fi

progress opening "Opening Content Manager $new_version to everyone."
ready_deadline=$((SECONDS + $(ready_seconds)))
if ! compose_up_within "$(ready_seconds)" -f "$TARGET/compose.yaml"; then
  if [[ "$phase" == publishing ]]; then
    # Given its port, it never ran with it: nobody reached it, so going back loses nothing.
    if ! app_was_opened; then
      compose_logs "$TARGET/compose.yaml"
      activation_failed "it answered privately but could not be started with its port (another program may be using the port); nobody could reach it"
    fi
    # It did run with its port. Written down now: a retry could replace that container, and with it
    # the only sign that people may have saved work on it.
    set_phase "$PENDING" opening
  fi
  opening_failed "could not be started within five minutes"
fi
# From here on people can save work on the new version.
[[ "$phase" == opening ]] || set_phase "$PENDING" opening
wait_until_ready public "$((ready_deadline - SECONDS))" || opening_failed "did not answer within five minutes"
refresh_school_services || die "Content Manager $new_version is running, but its school services could not be updated. Fix the problem above and run the same update command again."
rm -f -- "$PRIVATE_COMPOSE"
admin_url="$(grep -E '^ADMIN_URL=' .env | tail -n1 | cut -d= -f2-)"
images="$("${compose[@]}" -f "$PENDING/previous/compose.yaml" config --no-env-resolution --images | sort -u)"
separator=
{
  printf '{"version":"%s","path":"releases/%s/previous","images":[' "$old_version" "${recovery_dir##*/}"
  while IFS= read -r image; do
    printf '%s"%s"' "$separator" "$(json_escape "$image" 'previous image')"
    separator=,
  done <<<"$images"
  copy_at="$(cat "$PENDING/go-back-at" 2>/dev/null || true)"
  if [[ -n "$go_back_copy" && -f "$go_back_copy" && "$copy_at" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]; then
    printf '],"goBack":"%s","goBackAt":"%s"}\n' "$go_back_copy" "$copy_at"
  else
    printf '],"goBack":null,"goBackAt":null}\n'
  fi
} >"$PENDING/previous.json"
chmod 0644 "$PENDING/previous.json"
atomic_copy "$PENDING/bundle/VERSION" "$TARGET/VERSION"
mkdir -p "$TARGET/releases"
mv "$PENDING" "$recovery_dir"
finish_update
echo "update: Content Manager $new_version is ready at ${admin_url%/}/login"
echo "update: original deployment files and backup evidence retained at $recovery_dir"
if [[ -n "$go_back_copy" ]]; then
  echo "update: to go back to $old_version on purpose until the next update: $TARGET/go-back.sh"
fi
exit 0
