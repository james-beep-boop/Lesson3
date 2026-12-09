# Shared configuration and JSON encoding for the backup and setup scripts.
# Unlike ordinary options, an explicit empty destination disables it, including in the environment.
destination_setting() {
  local key="$1" fallback="$2"
  if [[ -v "$key" ]]; then printf '%s' "${!key}"
  elif [[ -f .env ]] && grep -qE "^${key}=" .env; then env_get "$key"
  else printf '%s' "$fallback"; fi
}

# Free space kept back on the server disk (5 GiB) or USB drive (256 MiB).
DISK_RESERVE_BYTES=5368709120
USB_RESERVE_BYTES=268435456
space_margin() {
  local kind="$1" margin fallback="$DISK_RESERVE_BYTES"
  [[ "$kind" != usb ]] || fallback="$USB_RESERVE_BYTES"
  margin="$(env_get "BACKUP_${kind^^}_MIN_FREE_BYTES")"
  printf '%s' "${margin:-$fallback}"
}

# USB or cloud for BACKUP_RCLONE_REMOTE: an rclone remote is `name:path`; anything else is a local
# (USB) path. ⚑ The ONE rule for the scripts; the Manage page's reader matches it (lib/backupStatus.ts).
external_kind() { [[ "$1" != /* && "$1" == *:* ]] && printf remote || printf usb; }

# Leave room for arithmetic on settings used as counts or byte margins.
POSITIVE_INT_RE='^[1-9][0-9]{0,14}$'
positive_int() { [[ "$2" =~ $POSITIVE_INT_RE ]] || die "$1 must be a positive integer of at most 15 digits (got '$2')"; }

reject_unsupported_json_controls() {
  local value="$1" field="$2" i control
  for ((i = 1; i <= 31; i++)); do
    case "$i" in 9|10|13) continue ;; esac
    printf -v control '%b' "\\$(printf '%03o' "$i")"
    [[ "$value" != *"$control"* ]] \
      || die "$field contains an unsupported control character"
  done
}

json_escape() {
  local value="$1" field="$2"
  reject_unsupported_json_controls "$value" "$field"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  value="${value//$'\n'/\\n}"
  value="${value//$'\r'/\\r}"
  value="${value//$'\t'/\\t}"
  printf '%s' "$value"
}
