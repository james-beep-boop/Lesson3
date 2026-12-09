# Shared configuration and JSON encoding for the backup and setup scripts.
# Unlike ordinary options, an explicit empty destination disables it, including in the environment.
destination_setting() {
  local key="$1" fallback="$2"
  if [[ -v "$key" ]]; then printf '%s' "${!key}"
  elif [[ -f .env ]] && grep -qE "^${key}=" .env; then env_get "$key"
  else printf '%s' "$fallback"; fi
}

# Free space kept back on a local destination, and for staging, unless configured: 256 MiB.
RESERVE_BYTES=268435456

POOL_MANIFEST=supporting-files-v1.tsv
POOL_HASH_RE='^[0-9a-f]{64}$'
POOL_NAME_RE='^[[:alnum:]_][[:alnum:]_.-]*$'
POOL_SIZE_RE='^(0|[1-9][0-9]{0,14})$'

sha256_file() {
  local result
  result="$(sha256sum <"$1")" || return 1
  printf '%s' "${result%% *}"
}

pool_recipient_stamp() { printf '%s\n' "$1" "$2" | LC_ALL=C sort; }

# USB or cloud for BACKUP_RCLONE_REMOTE: an rclone remote is `name:path`; anything else is a local
# (USB) path. ⚑ The ONE rule for the scripts; the Manage page's reader matches it (lib/backupStatus.ts).
external_kind() { [[ "$1" != /* && "$1" == *:* ]] && printf remote || printf usb; }

positive_int() { [[ "$2" =~ ^[1-9][0-9]*$ ]] || die "$1 must be a positive integer (got '$2')"; }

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
