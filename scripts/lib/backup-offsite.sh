# The backup login owns this separate rclone config. Its presence enables the managed remote.
# The existing BACKUP_RCLONE_REMOTE setting still selects the USB or technician-managed remote.
OFFSITE_REMOTE=kenya-lessons:
OFFSITE_CONFIG_DIR="$HOME/.config/rclone/lesson3-offsite"

offsite_store() {
  # Only the isolated store test uses loopback HTTP. The production URL cannot come from a request.
  local port="${BACKUP_OFFSITE_TEST_PORT:-}"
  if [[ "$port" =~ ^[1-9][0-9]{0,4}$ ]] && ((port < 65536)); then
    printf 'http://127.0.0.1:%s' "$port"
  else
    printf 'https://backups.kenyalessons.org'
  fi
}

offsite_sql() {
  local db="${1:-lesson3}" user="${2:-lesson3}"
  timeout -k 1s 6s docker compose exec -T -e "PGDATABASE=$db" -e PGCONNECT_TIMEOUT=4 \
    -e 'PGOPTIONS=-c statement_timeout=4000' postgres psql -X -q -U "$user" -tA -v ON_ERROR_STOP=1 \
    -c "$3" 2>/dev/null
}

OFFSITE_ONLINE_WHERE='features_online_school IS TRUE AND copied_hardware_id IS NULL'
offsite_online_id() {
  local id
  id="$(offsite_sql "${DB_NAME:-}" "${DB_USER:-}" \
    "SELECT lower(installation_id::text) FROM public.system_settings WHERE $OFFSITE_ONLINE_WHERE LIMIT 1;")" &&
    [[ "$id" =~ $STORAGE_KEY_RE ]] || return 1
  printf '%s' "$id"
}

offsite_config() {
  local path="$OFFSITE_CONFIG_DIR/$1.conf"
  [[ "$1" =~ $STORAGE_KEY_RE && -d "$OFFSITE_CONFIG_DIR" && ! -L "$OFFSITE_CONFIG_DIR" &&
     -O "$OFFSITE_CONFIG_DIR" && "$(stat -c %a "$OFFSITE_CONFIG_DIR")" == 700 &&
     -f "$path" && ! -L "$path" && -O "$path" && "$(stat -c '%a %h' "$path")" == '600 1' ]] || return 1
  printf '%s' "$path"
}

offsite_has_config() { compgen -G "$OFFSITE_CONFIG_DIR/*.conf" >/dev/null; }

offsite_reachable() {
  curl --disable --silent --fail --connect-timeout 4 --max-time 6 \
    -o /dev/null "$(offsite_store)/health"
}

offsite_enrol() (
  # One-time code on stdin. Never trace it, pass it in argv or emit a remote error body.
  { set +xa; } 2>/dev/null
  umask 077
  ulimit -c 0
  local code id config metadata reply status login user pass base temp pattern
  export -n code reply login user pass
  if ! IFS= read -r code || [[ ! "$code" =~ ^[A-Za-z0-9_-]{43}$ ]]; then
    echo offsite-code; return
  fi
  id="$(offsite_online_id)" || { echo offsite-offline; return; }
  config="$OFFSITE_CONFIG_DIR/$id.conf"
  if offsite_config "$id" >/dev/null; then echo offsite-enrolled; return; fi
  if [[ -e "$config" || -L "$config" ]] ||
     ! command rclone help backend chunker >/dev/null 2>&1; then
    echo offsite-config; return
  fi
  if ! metadata="$(offsite_sql "${DB_NAME:-}" "${DB_USER:-}" \
    "SELECT json_build_object('installationId', lower(installation_id::text), 'schoolName', school_name,
      'schoolCode', ares_school_code) FROM public.system_settings WHERE $OFFSITE_ONLINE_WHERE
      AND lower(installation_id::text) = '$id' AND btrim(school_name) <> ''
      AND ares_school_code ~ '^ARES-S[0-9]{4,6}$' LIMIT 1;")" || [[ -z "$metadata" ]]; then
    echo offsite-school; return
  fi

  if ! mkdir -p -- "$OFFSITE_CONFIG_DIR" || [[ -L "$OFFSITE_CONFIG_DIR" || ! -O "$OFFSITE_CONFIG_DIR" ||
    "$(stat -c %a "$OFFSITE_CONFIG_DIR")" != 700 ]]; then
    echo offsite-config; return
  fi
  temp="$(mktemp "$OFFSITE_CONFIG_DIR/.enrol.XXXXXX")" || { echo offsite-config; return; }
  trap 'rm -f -- "$temp"' EXIT
  base="$(offsite_store)"
  # Recheck after local preparation. The two confidential values reach curl and rclone via pipes.
  [[ "$(offsite_online_id)" == "$id" ]] || { echo offsite-offline; return; }
  reply="$(printf 'header = "Authorization: Bearer %s"\n' "$code" |
    curl --disable --config - --silent --connect-timeout 5 --max-time 20 --max-filesize 4096 \
      --header 'Content-Type: application/json' --data-binary @/dev/fd/7 7<<<"$metadata" \
      --write-out $'\n%{http_code}' "$base/enrol" 2>/dev/null)" ||
    { echo offsite-connection; return; }
  status="${reply##*$'\n'}"
  case "$status" in
    201) ;;
    400) echo offsite-school; return ;;
    401|403) echo offsite-code; return ;;
    409) echo offsite-conflict; return ;;
    507) echo offsite-quota; return ;;
    *) echo offsite-connection; return ;;
  esac
  login="${reply%$'\n'*}"
  pattern='^([0-9a-f]{32})'$'\t''([A-Za-z0-9_-]{43})'$'\t'"/dav/$id/"'$'
  [[ "$login" =~ $pattern ]] || { echo offsite-config; return; }
  user="${BASH_REMATCH[1]}"
  if ! pass="$(printf '%s\n' "${BASH_REMATCH[2]}" | command rclone --config /dev/null obscure - 2>/dev/null)" ||
    [[ ! "$pass" =~ ^[A-Za-z0-9_-]+$ ]]; then
    echo offsite-config; return
  fi

  if ! cat >"$temp" <<CONFIG
[kenya-lessons-dav]
type = webdav
url = $base/dav/$id/
vendor = rclone
user = $user
pass = $pass

[kenya-lessons]
type = chunker
remote = kenya-lessons-dav:
chunk_size = 90000000B
fail_hard = true
CONFIG
  then
    echo offsite-config; return
  fi
  # One atomic publication. A refusal or a partial response cannot enable uploads.
  if ! sync -f "$temp" || ! mv -T -- "$temp" "$config" || ! sync -f "$OFFSITE_CONFIG_DIR"; then
    echo offsite-config; return
  fi
  echo offsite-enrolled
)

# The browser reads only this receipt and the ordinary per-stream evidence. Keep config and
# credential material outside out/ops (which is mounted read-only into the app container).
offsite_record_dir() { printf '%s/out/ops/backup/offsite/%s' "$REPO_DIR" "$1"; }
offsite_receipt() (
  local dir temp
  dir="$(offsite_record_dir "$1")"
  mkdir -p -- "$dir" && chmod 0755 "${dir%/*}" "$dir" || return 1
  temp="$(mktemp "$dir/.enrolled.XXXXXX")" || return 1
  trap 'rm -f -- "$temp"' EXIT
  printf '{"enrolled":true}\n' >"$temp" && chmod 0644 "$temp" &&
    mv -f -- "$temp" "$dir/enrolled.json" && sync -f "$dir"
)

offsite_diagnostics() {
  # Discard every rclone message except numeric stats and fixed error categories, even under bash -x.
  { set +x; } 2>/dev/null
  local line sent rate bytes elapsed started="$SECONDS"
  local bytes_field='"stats":\{"bytes":([0-9]{1,15}),'
  while IFS= read -r line; do
    if [[ -n "${OFFSITE_ERROR_FILE:-}" ]]; then
      case "$line" in
        *'507 Insufficient Storage'*) printf '%s\n' quota >"$OFFSITE_ERROR_FILE" ;;
        *'connection refused'*|*'connection reset by peer'*|*'no route to host'*|*'i/o timeout'*)
          if [[ ! -s "$OFFSITE_ERROR_FILE" ]]; then printf '%s\n' connection >"$OFFSITE_ERROR_FILE"; fi ;;
      esac
    fi
    if [[ "${OFFSITE_TOTAL:-0}" -gt 0 && "$line" =~ $bytes_field ]]; then
      bytes="${BASH_REMATCH[1]}"
      sent=$((OFFSITE_SENT + bytes))
      elapsed=$((SECONDS - started))
      rate=0
      if ((elapsed > 0)); then rate=$((bytes / elapsed)); fi
      ((sent <= OFFSITE_TOTAL)) || sent=$OFFSITE_TOTAL
      printf 'transfer\t%s\t%s\t%s\n' "$OFFSITE_TOTAL" "$sent" "$rate" >&3 || true
    fi
  done
}

offsite_rclone() {
  local id diagnostic_fd diagnostic_pid child watcher status=0
  local -a deadline=()
  if [[ -n "${OFFSITE_RCLONE_LIMIT:-}" ]]; then
    deadline=(timeout --foreground -k 1s "$OFFSITE_RCLONE_LIMIT")
  fi
  local OFFSITE_TOTAL="${OFFSITE_TOTAL:-0}"
  if [[ "$1" != copy && "$1" != copyto ]]; then OFFSITE_TOTAL=0; fi
  id="$(offsite_online_id)" && [[ "$id" == "$OFFSITE_ID" ]] || return 1
  exec {diagnostic_fd}> >(offsite_diagnostics)
  diagnostic_pid=$!
  command "${deadline[@]}" rclone --config "$OFFSITE_CONFIG" --transfers 1 --checkers 1 \
    --contimeout 5s --timeout 30s --retries 1 --low-level-retries 2 --use-json-log --stats 2s --stats-one-line \
    --stats-log-level NOTICE --log-file '' --syslog=false --dump '' --no-check-certificate=false \
    "$@" </dev/null 2>&"$diagnostic_fd" &
  child=$!
  exec {diagnostic_fd}>&-
  # Stop a transfer if the site switches to Offline or the database identity changes.
  # The watcher must not hold the browser socket or backup locks open after rclone exits.
  (
    exec 3>&- 6>&- 8>&- 9>&-
    while sleep 5 && kill -0 "$child" 2>/dev/null; do
      if [[ "$(offsite_online_id)" != "$OFFSITE_ID" ]]; then
        kill "$child" 2>/dev/null || true
        break
      fi
    done
  ) </dev/null >/dev/null 2>&1 &
  watcher=$!
  wait "$child" || status=$?
  kill "$watcher" 2>/dev/null || true
  wait "$watcher" 2>/dev/null || true
  wait "$diagnostic_pid" || true
  return "$status"
}

offsite_activate() {
  offsite_has_config && OFFSITE_ID="$(offsite_online_id)" &&
    OFFSITE_CONFIG="$(offsite_config "$OFFSITE_ID")" || return 1
  rclone() { offsite_rclone "$@"; }
}

offsite_check_marker() {
  local marker
  # Retain the trailing newline in command substitution for the same exact check as backup-db.sh.
  marker="$(rclone cat "${OFFSITE_REMOTE}/.lesson3-installation" --count 38 && printf .)" &&
    [[ "$marker" == "$OFFSITE_ID"$'\n.' ]]
}
