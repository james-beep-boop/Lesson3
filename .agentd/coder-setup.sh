#!/usr/bin/env bash
#
# Prepares app/ so the coder's fast checks (.agentd/coder-check.sh) can run without Docker.
#
# agentd runs this with `sh`, from a copy of the base branch's file, in the task's worktree, once per
# worktree, outside the coder's sandbox (spark-agents #415). It is also safe to run by hand.
#
#   1. Node: needs the Node 24 that app/package.json's engines allows (>=24.22.3 <25; see .nvmrc).
#      It takes the node on PATH if that is 24.22.3 or later, else an nvm install of it. If neither
#      exists it fails. It never downloads Node.
#   2. npm ci in app/, from app/package-lock.json (never npm install). This runs the postinstall
#      step (scripts/patch-payload-ui.mjs). It is skipped when app/node_modules was already made from
#      this lockfile, by this Node version, on this CPU.
#   3. The native packages must have their linux-arm64 binaries installed, or the setup fails.

# agentd runs this with `sh`, which may be dash. `pipefail` below needs bash, so hand over to bash.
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
  echo "coder-setup: no Node 24 found. app/package.json needs node >=24.22.3 <25 (see .nvmrc)." >&2
  echo "coder-setup: put it on PATH, or install it with nvm (nvm install 24.22.3). Nothing was downloaded." >&2
  exit 1
fi
export PATH="$bin:$PATH"

root=$(git rev-parse --show-toplevel)
app="$root/app"
lock="$app/package-lock.json"
stamp="$app/node_modules/.agentd-coder-setup"
[ -f "$lock" ] || { echo "coder-setup: $lock not found" >&2; exit 1; }

want="$(node -v) $(uname -m) $(sha256sum "$lock" | cut -d' ' -f1)"
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ]; then
  echo "coder-setup: app/node_modules matches app/package-lock.json; npm ci skipped"
  exit 0
fi

echo "coder-setup: npm ci in app/ ($(node -v), $(uname -m))"
(cd "$app" && npm ci --no-audit --no-fund)

# Native packages: the lockfile lists the linux-arm64 builds as optional packages, and npm installs
# them only if it chose them. A missing one would fail later, far from here, so check now. (The
# Spark is glibc, so the gnu canvas build is the one that matters.)
case "$(uname -m)" in
  aarch64 | arm64)
    for pkg in @img/sharp-linux-arm64 @napi-rs/canvas-linux-arm64-gnu; do
      if [ ! -d "$app/node_modules/$pkg" ]; then
        echo "coder-setup: $pkg is not installed, so its linux-arm64 binary is missing" >&2
        exit 1
      fi
    done
    ;;
esac

printf '%s\n' "$want" > "$stamp"
echo "coder-setup: done; app/ is ready for sh .agentd/coder-check.sh"
