#!/usr/bin/env bash
#
# The repo's fast checks, run from app/ without Docker: format, lint, types, unit tests.
#
# The coder runs this before it finishes (spark-agents #415), after .agentd/coder-setup.sh has
# prepared app/. It stops at the first failing step, says which step failed, and exits with that
# step's exit code. It never installs anything: if app/node_modules is missing or was not made from
# the current lockfile, it stops and says to run the setup.
#
# These four do not need Postgres or Docker. The integration, HTTP, e2e and restore tests still run
# only in CI.

# agentd may run this with `sh`, which may be dash. `pipefail` below needs bash, so hand over to bash.
if [ -z "${BASH_VERSION:-}" ]; then exec bash "$0" "$@"; fi
set -euo pipefail

# True when $1 (for example 24.22.3) is inside app/package.json's engines range >=24.22.3 <25.
node_version_ok() {
  case "$1" in
    24.*.*) ;;
    *) return 1 ;;
  esac
  minor=${1#24.}
  minor=${minor%%.*}
  patch=${1##*.}
  [ "$minor" -gt 22 ] || { [ "$minor" -eq 22 ] && [ "$patch" -ge 3 ]; }
}

# Prints the bin directory of the first acceptable Node 24, else returns non-zero.
node24_bin() {
  if command -v node >/dev/null 2>&1 && node_version_ok "$(node -v | sed 's/^v//')"; then
    dirname "$(command -v node)"
    return 0
  fi
  for dir in "${NVM_DIR:-$HOME/.nvm}"/versions/node/v24.*/bin; do
    if [ -x "$dir/node" ] && node_version_ok "$("$dir/node" -v | sed 's/^v//')"; then
      echo "$dir"
      return 0
    fi
  done
  return 1
}

if ! bin=$(node24_bin); then
  echo "coder-check: no Node 24 found. app/package.json needs node >=24.22.3 <25 (see .nvmrc)." >&2
  echo "coder-check: put it on PATH or in an nvm install, then run sh .agentd/coder-setup.sh." >&2
  exit 1
fi
export PATH="$bin:$PATH"

root=$(git rev-parse --show-toplevel)
app="$root/app"
lock="$app/package-lock.json"
stamp="$app/node_modules/.agentd-coder-setup"
want="$(node -v) $(uname -m) $(sha256sum "$lock" | cut -d' ' -f1)"
if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$want" ]; then
  echo "coder-check: app/node_modules is missing or was not made from the current lockfile." >&2
  echo "coder-check: run sh .agentd/coder-setup.sh first." >&2
  exit 1
fi

# Runs one step; on failure names it and exits with its code.
step() {
  name=$1
  shift
  echo "coder-check: $name"
  rc=0
  "$@" || rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "coder-check: FAILED at $name (exit $rc)" >&2
    exit "$rc"
  fi
}

cd "$app"
step format:check npm run format:check
step lint npm run lint
step typecheck npm run typecheck
step test:unit npm run test:unit
echo "coder-check: all four passed (format:check, lint, typecheck, test:unit)"
