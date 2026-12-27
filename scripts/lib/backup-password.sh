# Run age's terminal-only prompts over a private PTY. The caller keeps PASSWORD in shell memory,
# never exports it, and never puts it in argv. script's transcript is /dev/null and echo is disabled
# before a single byte is sent. AGE_OUTPUT contains tool output only; callers must not log it.
# Needs util-linux script and bash (the same Linux host requirements as backup-db.sh).
with_backup_password() {
  local command character buffer='' pid input output original_in original_out result=0 sent=0
  printf -v command '%q ' "$@"
  coproc AGE_TOOL { exec script -q -e --echo never -c "$command" /dev/null; }
  pid=$AGE_TOOL_PID; original_in=${AGE_TOOL[1]}; original_out=${AGE_TOOL[0]}
  exec {input}>&"$original_in" {output}<&"$original_out"
  exec {original_in}>&- {original_out}<&-
  AGE_OUTPUT=''
  while IFS= read -r -N 1 -t "${BACKUP_PTY_IDLE_SECONDS:-120}" -u "$output" character; do
    buffer+="$character"
    # The restore verifier may be verbose. Keep only bounded output, not a transcript on disk;
    # trimming at twice the limit keeps the copy cost off every byte.
    AGE_OUTPUT+="$character"
    if (( ${#AGE_OUTPUT} > 32768 )); then AGE_OUTPUT="${AGE_OUTPUT: -16384}"; fi
    # A prompt ends in a colon, so only a colon can complete one.
    if [[ "$character" == : && ( "$buffer" == *'Enter passphrase'*: || "$buffer" == *'Confirm passphrase'*: ) ]]; then
      if [[ "$sent" == 0 || "${BACKUP_PTY_SINGLE_PROMPT:-0}" != 1 ]]; then
        printf '%s\n' "$PASSWORD" >&"$input"
        sent=1
      fi
      buffer=''
    fi
    if (( ${#buffer} > 2048 )); then buffer="${buffer: -256}"; fi
  done
  exec {input}>&- {output}<&-
  wait "$pid" || result=$?
  return "$result"
}

# Four random words from the EFF long list ($1), joined by hyphens, in SUGGESTION. Uses the OS random
# source, never bash RANDOM; rejection sampling avoids modulo bias. The terminal and browser setup share it.
# shellcheck disable=SC2034 # SUGGESTION is read by the caller.
suggest_backup_password() {
  local words number i
  mapfile -t words < <(cut -f2 "$1")
  [[ "${#words[@]}" -eq 7776 ]] || return 1
  SUGGESTION=''
  for ((i = 0; i < 4; i++)); do
    while :; do
      number="$(od -An -N4 -tu4 /dev/urandom)"; number="${number//[[:space:]]/}"
      (( number < 4294967296 / 7776 * 7776 )) && break
    done
    SUGGESTION+="${SUGGESTION:+-}${words[number % 7776]}"
  done
}

# Unlocks one copy of Classroom Navigator's backup with the school's backup password (OPS.md, "Restore
# Classroom Navigator's backup"). The technician runs this file for it; every other script sources it.
#   bash scripts/lib/backup-password.sh unlock-navigator BACKUP_FOLDER FILE OUTPUT_FOLDER
# ⚑ THE FILE HOLDS LEARNERS' NAMES AND MARKS. It is written to a private folder, and gets its name only when age
# has checked all of it. A wrong password, a damaged copy or Ctrl-C leaves nothing behind.
unlock_navigator() {
  local root="$1" name="${2%.age}" output="$3" key copy
  [[ "$name" =~ ^navigator-[0-9]{8}T[0-9]{6}Z\.tar\.gz$ ]] \
    || stop "'$2' is not the name of a copy. Use a name such as navigator-20261227T100000Z.tar.gz.age."
  key="$root/school-recovery-key.age"
  copy="$root/navigator/$name.age"
  [[ -f "$key" && ! -L "$key" ]] || stop "cannot find the school's key: $key. Check the backup folder."
  [[ -f "$copy" && ! -L "$copy" ]] || stop "cannot find the copy: $copy"
  [[ -d "$output" ]] || stop "cannot find the folder $output"
  [[ ! -e "$output/$name" && ! -L "$output/$name" ]] || stop "$output/$name is already there. Move or delete it first."
  UNLOCK_WORK="$(mktemp -d "$output/navigator-unlock.XXXXXX")" || stop "cannot write in $output"
  IFS= read -r -s -p 'Backup password: ' PASSWORD || stop 'no password was typed'
  echo >&2
  # A large file gives no output for a long time. That is not a stopped tool.
  BACKUP_PTY_IDLE_SECONDS=7500
  BACKUP_PTY_SINGLE_PROMPT=1
  with_backup_password age -d -i "$key" -o "$UNLOCK_WORK/$name" "$copy" \
    || stop 'could not unlock the copy. Check the password, or try another copy. Nothing was saved.'
  [[ -s "$UNLOCK_WORK/$name" ]] || stop 'the copy is empty. Try another copy.'
  mv -n -T -- "$UNLOCK_WORK/$name" "$output/$name" || stop "could not save $output/$name"
  [[ ! -e "$UNLOCK_WORK/$name" ]] || stop "$output/$name is already there. Move or delete it first."
  echo "The file is ready: $output/$name"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  { set +xa; } 2>/dev/null
  set -euo pipefail
  umask 077
  unset PASSWORD AGE_OUTPUT
  export PATH="$HOME/bin:/usr/local/bin:$PATH" # where lib.sh also looks for age
  stop() { printf 'unlock-navigator: %s\n' "$*" >&2; exit 1; }
  if [[ "$#" != 4 || "$1" != unlock-navigator ]]; then
    stop 'use: bash scripts/lib/backup-password.sh unlock-navigator BACKUP_FOLDER FILE OUTPUT_FOLDER'
  fi
  UNLOCK_WORK=''
  trap '[[ -z "$UNLOCK_WORK" ]] || rm -rf -- "$UNLOCK_WORK"' EXIT
  trap 'exit 1' HUP INT TERM
  unlock_navigator "${@:2}"
fi
