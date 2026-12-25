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

# What app/node_modules is made from: Node, OS and CPU, package files, the postinstall patch
# script (it changes the installed tree without changing the lockfile), and install path. Same in
# coder-setup.sh.
install_stamp() {
  hash=$({
    cat "$app/package.json"
    cat "$app/package-lock.json"
    if [ -f "$app/scripts/patch-payload-ui.mjs" ]; then cat "$app/scripts/patch-payload-ui.mjs"; fi
  } | sha256sum | cut -d' ' -f1)
  echo "$(node -v) $(uname -sm) $install_path $hash"
}

if ! bin=$(node24_bin); then
  echo "coder-check: no Node 24 found. app/package.json needs node >=24.22.3 <25 (see .nvmrc)." >&2
  echo "coder-check: put it on PATH or in an nvm install, then run sh .agentd/coder-setup.sh." >&2
  exit 1
fi
export PATH="$bin:$PATH"

root=$(git rev-parse --show-toplevel)
app="$root/app"
stamp="$app/node_modules/.agentd-coder-setup"
base=$(git symbolic-ref -q --short refs/remotes/origin/HEAD || echo origin/main)
if ! fork=$(git merge-base HEAD "$base"); then
  echo "coder-check: cannot find where this branch left $base, so its install path cannot be checked" >&2
  exit 1
fi
install_path=full
if ! git diff --quiet --no-ext-diff --no-textconv "$fork" -- app/package.json app/package-lock.json; then
  install_path=scripts-off
fi
if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$(install_stamp)" ]; then
  echo "coder-check: app/node_modules is missing, or was not made from the current lockfile and" >&2
  echo "coder-check: postinstall patch and install path. Nothing was checked. Run sh" >&2
  echo "coder-check: .agentd/coder-setup.sh outside the sandbox. Under agentd: setup runs once per" >&2
  echo "coder-check: worktree, so a later round needs clean_keep = [\"app/node_modules\"]." >&2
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
