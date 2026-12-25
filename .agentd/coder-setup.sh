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
#   2. npm ci in app/, from app/package-lock.json (never npm install), with dev and optional packages.
#      Dependency-only changes use --ignore-scripts, then run Lesson3's own patch explicitly. Other
#      branches keep the normal scripts-enabled install. It is skipped when app/node_modules was
#      already made from the same inputs and install path (see install_stamp).
#   3. npm ci can run code from app/scripts/ and use app/.npmrc settings with agentd's permissions.
#      A change to either stops setup. Package-only changes are installed with scripts disabled.
#   4. On Linux arm64 (the Spark), the native packages must have their linux-arm64 binaries.
#
# Operator prerequisite: agentd's [repos.lesson3] needs clean_keep = ["app/node_modules"], or agentd
# deletes what this installs before the next coder round (see AGENTS.md "Writing agentd issues").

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

# What app/node_modules is made from: Node, OS and CPU, package files, the postinstall patch script
# (it changes the installed tree without changing the lockfile), and install path. Same in check.
install_stamp() {
  hash=$({
    cat "$app/package.json"
    cat "$app/package-lock.json"
    if [ -f "$app/scripts/patch-payload-ui.mjs" ]; then cat "$app/scripts/patch-payload-ui.mjs"; fi
  } | sha256sum | cut -d' ' -f1)
  echo "$(node -v) $(uname -sm) $install_path $hash"
}

if ! bin=$(node24_bin); then
  echo "coder-setup: no Node 24 found. app/package.json needs node >=24.22.3 <25 (see .nvmrc)." >&2
  echo "coder-setup: put it on PATH, or install it with nvm (nvm install 24.22.3). Nothing was downloaded." >&2
  exit 1
fi
export PATH="$bin:$PATH"

root=$(git rev-parse --show-toplevel)
app="$root/app"
stamp="$app/node_modules/.agentd-coder-setup"
[ -f "$app/package-lock.json" ] || { echo "coder-setup: $app/package-lock.json not found" >&2; exit 1; }

# Everything npm ci reads from the worktree that can run code or choose what it installs.
base=$(git symbolic-ref -q --short refs/remotes/origin/HEAD || echo origin/main)
if ! fork=$(git merge-base HEAD "$base"); then
  echo "coder-setup: cannot find where this branch left $base, so its npm inputs cannot be trusted" >&2
  exit 1
fi
cd "$root"
if ! git diff --quiet --no-ext-diff --no-textconv "$fork" -- app/.npmrc app/scripts ||
  [ -n "$(git ls-files --others --exclude-standard -- app/.npmrc app/scripts)" ]; then
  echo "coder-setup: app/.npmrc or app/scripts differs from $base; setup stops because npm ci could use or run those inputs outside the coder's sandbox:" >&2
  git diff --stat --no-ext-diff "$fork" -- app/.npmrc app/scripts >&2 || true
  git ls-files --others --exclude-standard -- app/.npmrc app/scripts >&2 || true
  exit 1
fi

install_path=full
if ! git diff --quiet --no-ext-diff --no-textconv "$fork" -- app/package.json app/package-lock.json; then
  install_path=scripts-off
fi
want=$(install_stamp)
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ]; then
  echo "coder-setup: $install_path install already matches its inputs; npm ci skipped"
  exit 0
fi

if [ "$install_path" = scripts-off ]; then
  echo "coder-setup: changed package.json/package-lock.json; npm ci scripts-off in app/ ($(node -v), $(uname -sm))"
  (cd "$app" && npm ci --no-audit --no-fund --include=dev --include=optional --ignore-scripts)
  echo "coder-setup: running Lesson3 postinstall patch explicitly"
  (cd "$app" && node scripts/patch-payload-ui.mjs)
else
  echo "coder-setup: unchanged install inputs; npm ci with scripts in app/ ($(node -v), $(uname -sm))"
  # --include and --ignore-scripts=false undo any NODE_ENV=production or npm config that would drop
  # the dev tools, native packages or postinstall patch the checks need.
  (cd "$app" && npm ci --no-audit --no-fund --include=dev --include=optional --ignore-scripts=false)
fi

# Native packages: the lockfile lists the linux-arm64 builds as optional packages, and npm installs
# them only if it chose them. A missing one would fail later, far from here, so check now. (The
# Spark is glibc, so the gnu canvas build is the one that matters.)
if [ "$(uname -s)" = Linux ]; then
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
fi

printf '%s\n' "$want" > "$stamp"
echo "coder-setup: done; app/ is ready for sh .agentd/coder-check.sh"
