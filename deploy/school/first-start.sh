#!/usr/bin/env bash
# First start and subsequent boots of an offline ARES school server.
set -Eeuo pipefail
umask 022
export LC_ALL=C

die() { printf 'first-start: %s\n' "$*" >&2; exit 1; }
# The boot units set LESSON3_INSTALL_DIR. Run by hand, this script's own installation is used: it lives
# in <installation>/scripts/school/.
cd "${LESSON3_INSTALL_DIR:-$(dirname -- "${BASH_SOURCE[0]}")/../..}" || die "Cannot open the Lesson3 installation folder."
[[ -x install.sh && -f compose.yaml && -f .env.example ]] || die "The Lesson3 release bundle is incomplete."
ops=out/ops
pending=.first-start-pending
kept=.first-start-kept
default_volume=lesson3_lesson3_pgdata
volume_pattern="^${default_volume}(_[0-9a-f]{32})?$"
school_volume_pattern='^lesson3_lesson3_(pgdata|artifact_cache)(_[0-9a-f]{32})?$'
uuid_pattern='^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
mac_pattern='^[0-9a-f][02468ace](:[0-9a-f]{2}){5}$'
hardware_pattern='^(dmi:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|mac:[0-9a-f]{2}(:[0-9a-f]{2}){5})$'

mkdir -p "$ops" out/resource-library
log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | tee -a "$ops/first-start.log"; }
fail() { log "$*" >&2 || true; exit 1; }
fail_permanent() { log "$* Automatic retries have stopped. A technician must fix this." >&2 || true; exit 78; }
trap 'fail "First start stopped at line $LINENO. Check this installation and run the boot service again."' ERR
exec 9>.first-start.lock
flock 9
# ⚑ AND THE UPDATERS' LOCK, UNTIL THE APP HAS STARTED (#848, review 2026-12-17). update.sh and go-back.sh
# hold .update.lock while they work. Checked under it, an update journal cannot move on between the
# check below and the start of the app: otherwise an update resumed meanwhile could stop the app and
# take its go-back copy, and this service would then start the old app again, so work saved before the
# new version took over would be lost if it went back. An update that runs now is waited for (it starts
# the app itself, or leaves a journal that is checked here once it is done). Released once the app was
# started (see the end), so an update can begin while this service waits for the app to answer.
exec 7>>.update.lock
flock 7

# Ignore inherited values for settings owned by this installation's .env.
unset LESSON3_PGDATA_VOLUME LESSON3_ARTIFACT_VOLUME LESSON3_APP_RESTART POSTGRES_PASSWORD PAYLOAD_SECRET DATABASE_URI
compose() { docker compose -p lesson3 -f compose.yaml --env-file .env "$@"; }
quiet_compose() { compose "$@" >/dev/null 2>&1; }
key() { sed -n "s/^$1=//p" "$2"; }
cache_volume() { printf '%s' "${1/lesson3_pgdata/lesson3_artifact_cache}"; }

read_hardware() {
  local sys="${LESSON3_SYS_DIR:-/sys}" id='' nic
  if [[ -r "$sys/class/dmi/id/product_uuid" ]]; then
    read -r id <"$sys/class/dmi/id/product_uuid" || true
    id="${id,,}"
    if [[ "$id" =~ $uuid_pattern && "$id" != 00000000-0000-0000-0000-000000000000 &&
      "$id" != ffffffff-ffff-ffff-ffff-ffffffffffff ]]; then
      printf 'dmi:%s\n' "$id"
      return
    fi
  fi
  for nic in "$sys"/class/net/*; do
    [[ -e "$nic/device" && ! -d "$nic/wireless" && ! -e "$nic/phy80211" &&
      -r "$nic/address" && -r "$nic/type" && "$(<"$nic/type")" == 1 ]] || continue
    id="$(<"$nic/address")"
    id="${id,,}"
    if [[ "$id" =~ $mac_pattern && "$id" != 00:00:00:00:00:00 ]]; then
      printf 'mac:%s\n' "$id"
      return
    fi
  done
  return 1
}

list_volumes() {
  docker volume ls --format '{{.Name}}' 2>/dev/null || fail "Cannot read Docker's list of volumes."
}

# Create the whole plan before changing either .env or the running database. The old Docker
# volume keeps its name. The database and render cache each get a fresh volume on a clean copy,
# since otherwise the app could serve cached documents keyed by IDs reused in the new database.
plan_start() {
  local previous="${1:-}" next="$default_volume" stage
  if [[ -n "$previous" ]]; then
    next="${default_volume}_$(openssl rand -hex 16)"
  fi
  stage="$(mktemp -d .first-start-stage.XXXXXX)"
  printf '%s\n' "$next" >"$stage/volume"
  printf '%s\n' "$hardware" >"$stage/hardware-id"
  printf '%s\n' "$previous" >"$stage/previous-volume"
  mv -T "$stage" "$pending"
  sync -f .
}

check_images() {
  # The installer prints a plain error naming the missing pin. Its check reads local metadata.
  local result
  if ! result="$(./install.sh --check-images 2>&1)"; then
    fail "$result"
  fi
}

postgres_mount() {
  docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}|{{.State.Health.Status}}' "$1" 2>/dev/null
}

wait_for_postgres() {
  local expected="$1" container mount
  container="$(compose ps --all -q postgres 2>/dev/null)" || fail "Cannot find the Postgres container."
  if [[ -z "$container" ]]; then
    quiet_compose up -d --no-build --pull never --wait --wait-timeout 600 postgres \
      || fail "Postgres did not start. Check Docker on this server."
    container="$(compose ps --all -q postgres 2>/dev/null)" || fail "Cannot find the Postgres container."
  fi
  mount="$(postgres_mount "$container")" || fail "Cannot check the volume attached to Postgres."
  [[ "${mount%%|*}" == "$expected" ]] || fail_permanent "Postgres is attached to an unexpected database volume. Check the .env volume setting and ask your technician to restore the expected database volume."
  if [[ "$mount" != *'|healthy' ]]; then
    quiet_compose up -d --no-build --pull never --wait --wait-timeout 600 postgres || fail "Postgres did not become ready after 10 minutes. Check Docker and the database disk."
  fi
}

psql() {
  compose exec -T -e PGOPTIONS='-c search_path=pg_catalog -c statement_timeout=30000 -c lock_timeout=10000' postgres \
    psql -X -qAt -U lesson3 -d lesson3 -v ON_ERROR_STOP=1 "$@" 2>/dev/null
}

backup_login_ok() {
  local backup_uid
  [[ "$1" =~ ^[a-zA-Z_][a-zA-Z0-9_-]*$ ]] && backup_uid="$(id -u "$1" 2>/dev/null)" &&
    [[ "$backup_uid" =~ ^[1-9][0-9]*$ ]]
}

# Browser backup setup runs as the backup login, which cannot create root-owned places. Prepare the
# disk backup folder for it and copy the ARES recovery key that the image supplies. Neither step stops
# the school server: setup reports what is missing.
prepare_backups() {
  local disk="${LESSON3_BACKUP_DISK_DIR:-/var/lib/lesson3-backups}"
  local ares="${LESSON3_ARES_RECIPIENT_FILE:-/etc/ares/lesson3-backup-recipient}" recipient
  local partial="${disk%/*}/.${disk##*/}.partial" made=''
  if [[ -n "${LESSON3_BACKUP_USER:-}" && ! -e "$disk" && ! -L "$disk" ]]; then
    # The folder appears only once it belongs to the backup login: it is made and given away under
    # another name first. A power cut in between leaves only that empty folder, removed here.
    rmdir -- "$partial".* 2>/dev/null || true
    if backup_login_ok "$LESSON3_BACKUP_USER" && made="$(mktemp -d -- "$partial.XXXXXX")" &&
      chown -- "$LESSON3_BACKUP_USER" "$made" && mv -T -- "$made" "$disk"; then
      sync -f "$disk" || true
      log "Created the disk backup folder $disk for $LESSON3_BACKUP_USER."
    else
      if [[ -n "$made" ]]; then rmdir -- "$made" 2>/dev/null || true; fi
      log "Could not create the disk backup folder $disk."
    fi
  fi
  if [[ -f "$ares" && -z "$(key BACKUP_AGE_RECIPIENT .env | tail -n1)" ]]; then
    recipient="$(head -c 256 "$ares" | tr -d '[:space:]')"
    if [[ "$recipient" =~ ^age1[0-9a-z]{40,200}$ ]]; then
      # Append, like a manual edit: the file keeps its owner and mode, and no other line changes.
      if [[ -n "$(tail -c1 .env)" ]]; then printf '\n' >>.env; fi
      printf 'BACKUP_AGE_RECIPIENT=%s\n' "$recipient" >>.env
      sync -f .env
      log "Saved the ARES recovery key for backups."
    else
      log "The ARES recovery key in $ares is not a valid age public key. It was not used."
    fi
  fi
}

finish_start() {
  local planned_hardware previous result
  volume="$(cat "$pending/volume")"
  planned_hardware="$(cat "$pending/hardware-id")"
  previous="$(cat "$pending/previous-volume")"
  [[ "$volume" =~ $volume_pattern && "$planned_hardware" =~ $hardware_pattern ]] \
    || fail "First start has an invalid saved plan."
  if [[ -n "$previous" ]]; then
    [[ "$previous" =~ $volume_pattern && "$previous" != "$volume" ]] \
      || fail "First start has an invalid saved database volume."
  fi
  check_images

  if [[ -n "$previous" && ! -f "$pending/previous.env" ]]; then
    [[ -f .env && "$(key LESSON3_PGDATA_VOLUME .env)" == "$previous" ]] \
      || fail_permanent "The previous database's .env is missing. Ask your technician to recover it before starting Lesson3."
    quiet_compose stop app postgres || fail "Cannot stop the previous Lesson3 installation."
    mv -T .env "$pending/previous.env"
    sync -f .
  fi
  if [[ ! -e .env && ! -L .env ]]; then
    local volumes
    volumes="$(list_volumes)" || exit 1
    if grep -Fxq -e "$volume" -e "$(cache_volume "$volume")" <<<"$volumes"; then
      fail_permanent "A database or cache volume already exists without its .env. Ask your technician to recover its settings before starting Lesson3."
    fi
    LESSON3_URL=http://ares.local:3001 LESSON3_SCHOOL_VOLUME="$volume" \
      ./install.sh --prepare-only >/dev/null 2>&1 || fail "Could not prepare the school's .env."
    log "Saved the school's settings."
  fi
  [[ -f .env && "$(key LESSON3_PGDATA_VOLUME .env)" == "$volume" &&
    "$(key LESSON3_ARTIFACT_VOLUME .env)" == "$(cache_volume "$volume")" &&
    "$(key LESSON3_APP_RESTART .env)" == on-failure ]] || fail "The .env does not match the saved first-start plan."
  if [[ "$(key BACKUP_BROWSER_CONTROL .env)" != 1 ]]; then
    sed -i '/^BACKUP_BROWSER_CONTROL=/d' .env
    printf '\nBACKUP_BROWSER_CONTROL=1\n' >>.env
  fi
  if [[ "$(key UPDATE_BROWSER_CONTROL .env)" != 1 ]]; then
    sed -i '/^UPDATE_BROWSER_CONTROL=/d' .env
    printf '\nUPDATE_BROWSER_CONTROL=1\n' >>.env
  fi
  if [[ -z "$(key LESSON3_UPDATE_PHONE_DIR .env)" ]]; then
    printf 'LESSON3_UPDATE_PHONE_DIR=%s\n' "${LESSON3_UPDATE_STATE_DIR:-/var/lib/lesson3-update}/incoming/phone" >>.env
  fi
  install -d -m 0755 "${LESSON3_UPDATE_STATE_DIR:-/var/lib/lesson3-update}/incoming"
  install -d -m 0700 -o 1001 -g 1001 "${LESSON3_UPDATE_STATE_DIR:-/var/lib/lesson3-update}/incoming/phone"
  if [[ -n "${LESSON3_BACKUP_USER:-}" ]]; then
    backup_login_ok "$LESSON3_BACKUP_USER" || fail "The backup login must be an existing non-root user."
    chown -- "$LESSON3_BACKUP_USER" .env "$ops"
    chmod 0755 "$ops"
  fi
  sync -f .

  # This is the only path that can switch a Postgres container to a different volume. It is
  # still private while migrations mint the Installation ID and we bind it to the saved hardware.
  quiet_compose up -d --no-build --pull never --wait --wait-timeout 600 postgres \
    || fail "Postgres did not start. The saved settings will be used on the next attempt."
  wait_for_postgres "$volume"
  quiet_compose run --rm --no-deps -T --pull never migrate || fail "Database setup did not finish."
  if ! result="$(psql -v "hardware=$planned_hardware" <<'SQL'
UPDATE public.system_settings SET hardware_id = :'hardware'
WHERE (hardware_id IS NULL OR hardware_id = :'hardware') AND installation_id IS NOT NULL
RETURNING 'recorded';
SQL
)" || [[ "$result" != recorded ]]; then
    fail "Could not record the hardware ID beside the Installation ID."
  fi

  # Retire the plan before the app can accept setup. A reboot after this point follows the
  # normal hardware check, even if the app had enough time to accept a setup request.
  install -d -m 700 "$kept"
  [[ ! -e "$kept/$volume" ]] || fail "The saved database record already exists."
  mv -T "$pending" "$kept/$volume"
  sync -f .
  if [[ -n "$previous" ]]; then log "Kept the previous database volume $previous and its settings."; fi
}

read_database() {
  local value
  value="$(psql <<'SQL'
SELECT coalesce(hardware_id, ''), coalesce(copied_hardware_id, ''),
  CASE WHEN setup_by IS NOT NULL OR setup_at IS NOT NULL
    OR EXISTS (SELECT FROM public.users) THEN 'set-up' ELSE 'empty' END
FROM public.system_settings
WHERE installation_id IS NOT NULL;
SQL
)" || fail "Cannot read the database's installation and setup records."
  IFS='|' read -r recorded copied setup <<<"$value"
  [[ "$value" != *$'\n'* && "$recorded" =~ $hardware_pattern &&
    ( -z "$copied" || "$copied" =~ $hardware_pattern ) && "$setup" =~ ^(empty|set-up)$ ]] \
    || fail "The database has no valid hardware record. Check this installation before continuing."
}

hardware="$(read_hardware)" || fail "Cannot find a hardware ID. Check the system UUID or wired network adapter."
if [[ ! -e "$pending" && ! -e .env && ! -L .env ]]; then
  volumes="$(list_volumes)" || exit 1
  if grep -Eq "$school_volume_pattern" <<<"$volumes"; then
    fail "A Lesson3 database or cache volume already exists. Recover its .env before starting Lesson3."
  fi
  check_images
  plan_start
fi
if [[ -e "$pending" ]]; then
  finish_start
fi

[[ -f .env && "$(key LESSON3_APP_RESTART .env)" == on-failure ]] \
  || fail "An existing .env belongs to an installation outside this first-start process."
volume="$(key LESSON3_PGDATA_VOLUME .env)"
[[ "$volume" =~ $volume_pattern ]] || fail_permanent "The .env names an unexpected database volume. Ask your technician to correct .env."
[[ "$(key LESSON3_ARTIFACT_VOLUME .env)" == "$(cache_volume "$volume")" ]] \
  || fail "The .env names an unexpected render cache volume."
# ⚑ AN UPDATE OR A GO-BACK THAT STOPPED THE APP IS FINISHED BY ITS OWN COMMAND, NEVER BY A REBOOT (#848).
# From the go-back copy on, the app stays stopped: work saved now would be missing from the copy, and
# going back would remove it while saying nothing was lost; while going back, it would start the
# previous version on the newer database. Before the copy (staged, backed-up) the update has not
# stopped anything for good: it stops the app again and takes the copy then. Once it went back
# (went-back), the previous version already runs on its own database.
for journal in .update-pending .go-back-pending; do
  [[ -e "$journal" ]] || continue
  case "$(cat "$journal/phase" 2>/dev/null || true)" in
    staged|backed-up) [[ "$journal" == .update-pending ]] || fail "An update or a go-back was interrupted. Ask your technician to run the same command again; the app starts when it finishes." ;;
    went-back) ;;
    *) fail "An update or a go-back was interrupted. Ask your technician to run the same command again; the app starts when it finishes." ;;
  esac
done
prepare_backups
volumes="$(list_volumes)" || exit 1
grep -Fxq "$volume" <<<"$volumes" || fail_permanent "The database volume in .env is missing. Ask your technician to restore the database volume or correct .env."
wait_for_postgres "$volume"

# If the approved operation stopped the app, the browser cannot safely take over yet. Resume on
# this same machine before starting writers or using a database whose connections may be fenced.
restore_state="$(sed -n 's/^  "state": "\([^"]*\)",$/\1/p' "$ops/restore-journal.json" 2>/dev/null || true)"
case "$restore_state" in
  approved|writers-stopped|swapped|starting|undo-approved|undo-services-stopped|undo-backed-up|undo-swapped)
    restore_id="$(sed -n 's/^  "browserId": "\([a-f0-9]\{32\}\)",$/\1/p' "$ops/restore-journal.json")"
    [[ -n "$restore_id" && "$(key BACKUP_BROWSER_CONTROL .env)" == 1 &&
       -f "$ops/hardware-id" && "$(<"$ops/hardware-id")" == "$hardware" ]] ||
      fail "A restore was interrupted. Ask your technician to finish it before the app starts."
    backup_login_ok "${LESSON3_BACKUP_USER:-}" || fail "Cannot find the backup login to finish the restore."
    log "Finishing the interrupted restore before starting the app."
    runuser -u "$LESSON3_BACKUP_USER" -- bash scripts/restore-db.sh --resume --browser-id "$restore_id" ||
      fail "The restore did not finish. Ask your technician to check the restore journal."
    ;;
esac
read_database

if [[ "$hardware" != "$recorded" && "$setup" == empty && -z "$copied" ]]; then
  check_images
  quiet_compose stop app || fail "Cannot stop the app before checking whether setup finished."
  read_database
  if [[ "$setup" == empty && -z "$copied" && "$hardware" != "$recorded" ]]; then
    log "Found a copy of an unused installation. Preparing an empty database."
    plan_start "$volume"
    finish_start
    read_database
  fi
fi
if [[ "$hardware" != "$recorded" && "$hardware" != "$copied" ]]; then
  if ! result="$(psql -v "hardware=$hardware" -v "recorded=$recorded" <<'SQL'
UPDATE public.system_settings SET copied_hardware_id = :'hardware'
WHERE hardware_id = :'recorded'
RETURNING 'flagged';
SQL
)" || [[ "$result" != flagged ]]; then
    fail "Could not flag the copied school database."
  fi
  log "Flagged a set-up school database on different hardware."
fi

if [[ ! -f "$ops/hardware-id" || "$(<"$ops/hardware-id")" != "$hardware" ]]; then
  hardware_file="$(mktemp "$ops/.hardware-id.XXXXXX")"
  printf '%s\n' "$hardware" >"$hardware_file"
  chmod 644 "$hardware_file"
  mv -T "$hardware_file" "$ops/hardware-id"
  sync -f .
fi

running="$(compose ps --status running --services app 2>/dev/null)" || fail "Cannot check whether the app is running."
if [[ "$running" != app ]]; then
  check_images
  quiet_compose up -d --no-deps --no-build --pull never gotenberg app || fail "The app did not start."
  log "Started Content Manager."
fi
exec 7>&-
deadline=$((SECONDS + 300))
while (( SECONDS < deadline )); do
  if curl --noproxy '*' -fsS --max-time 5 http://127.0.0.1:3001/login >/dev/null 2>&1; then
    if [[ "$running" != app ]]; then log "Ready at http://ares.local:3001/login"; fi
    exit 0
  fi
  sleep 5
done
fail "The app did not answer within five minutes. Check Docker and run the boot service again."
