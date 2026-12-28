#!/usr/bin/env bash
#
# Tests scripts/agentd-check.sh without Docker. A copy of it runs in a temporary folder beside a stub
# scripts/in-deps.sh that only records its arguments. Also tests .agentd/coder-check.sh in a small fake
# repo, and that scripts/in-deps.sh mounts the files in DEV_DEPS_RO_FILES. Run from anywhere:
# scripts/test-agentd-check.sh
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/test-agentd-check.XXXXXX")
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/scripts" "$work/pg"
cp "$root/scripts/agentd-check.sh" "$work/scripts/"
cat >"$work/scripts/in-deps.sh" <<'EOF'
#!/usr/bin/env bash
echo "in-deps $*" >>"$LOG"
if [ -n "${FAIL_ON:-}" ] && [ "$*" = "$FAIL_ON" ]; then exit 3; fi
EOF
chmod +x "$work/scripts/in-deps.sh"

export LOG="$work/log"
fail=0

# expect NAME EXPECTED_LINES... : the recorded calls must be exactly these, in this order.
expect() {
  name=$1
  shift
  if diff -u <(printf '%s\n' "$@") "$LOG" >"$work/diff"; then
    echo "ok: $name"
  else
    echo "FAIL: $name"
    cat "$work/diff"
    fail=1
  fi
}

unit_checks=(
  "in-deps npm run lint"
  "in-deps npx tsc --noEmit -p tsconfig.json"
  "in-deps --network none -- npm run test:unit"
)

# 1. No agentd database: exactly today's three checks, no integration tests.
: >"$LOG"
(unset AGENTD_DATABASE_URL PGHOST; bash "$work/scripts/agentd-check.sh" >/dev/null)
expect "without a database runs the three checks only" "${unit_checks[@]}"

# 2. With agentd's database: the same checks, then test:int with the socket folder mounted.
: >"$LOG"
out=$(AGENTD_DATABASE_URL="postgres://postgres@/lesson3?host=$work/pg" PGHOST="$work/pg" \
  bash "$work/scripts/agentd-check.sh")
expect "with a database also runs test:int on the socket folder" "${unit_checks[@]}" \
  "in-deps --network none -e AGENTD_DATABASE_URL -v $work/pg:$work/pg -- npm run test:int"
if echo "$out" | grep -q "agentd-check: test:int took [0-9]* s"; then
  echo "ok: prints how long test:int took"
else
  echo "FAIL: prints how long test:int took"
  echo "$out"
  fail=1
fi

# 3. A failing unit test stops the check before test:int runs.
: >"$LOG"
rc=0
(unset AGENTD_DATABASE_URL PGHOST
  FAIL_ON="--network none -- npm run test:unit" AGENTD_DATABASE_URL=x PGHOST="$work/pg" \
    bash "$work/scripts/agentd-check.sh" >/dev/null) || rc=$?
if [ "$rc" -ne 0 ] && ! grep -q "test:int" "$LOG"; then
  echo "ok: a failing unit test stops before test:int"
else
  echo "FAIL: a failing unit test stops before test:int (exit $rc)"
  cat "$LOG"
  fail=1
fi

# 4. A failing test:int makes the check fail, and still prints the time.
: >"$LOG"
rc=0
out=$(FAIL_ON="--network none -e AGENTD_DATABASE_URL -v $work/pg:$work/pg -- npm run test:int" \
  AGENTD_DATABASE_URL=x PGHOST="$work/pg" bash "$work/scripts/agentd-check.sh") || rc=$?
if [ "$rc" -eq 3 ] && echo "$out" | grep -q "test:int took"; then
  echo "ok: a failing test:int fails the check and prints the time"
else
  echo "FAIL: a failing test:int fails the check and prints the time (exit $rc)"
  fail=1
fi

# 5. The coder's check (.agentd/coder-check.sh) runs the real script in a small repo: real npm, real
#    dev-env.sh, and a stub `node` that reports Node 24. The unit step is a stub spec that reads one repo
#    file through LESSON3_REPO_ROOT, as the unit specs do.
real_node=$(command -v node)
export REAL_NODE="$real_node"
mkdir -p "$work/bin"
cat >"$work/bin/node" <<'EOF'
#!/usr/bin/env bash
# coder-check.sh needs Node 24 on PATH: report 24 for `node -v`, and run anything else with the real node.
if [ "${1:-}" = "-v" ]; then echo v24.22.3; exit 0; fi
exec "$REAL_NODE" "$@"
EOF
chmod +x "$work/bin/node"

coder="$work/coder"
mkdir -p "$coder/.agentd" "$coder/scripts/lib" "$coder/app"
cp "$root/.agentd/coder-check.sh" "$coder/.agentd/"
cp "$root/scripts/lib/dev-env.sh" "$coder/scripts/lib/"
# The real mount list: each file in it is copied from the repo, so the list itself is what is tested.
(. "$root/scripts/lib/dev-env.sh"; printf '%s\n' "${DEV_DEPS_RO_FILES[@]}") | while read -r f; do
  mkdir -p "$coder/$(dirname "$f")"
  cp "$root/$f" "$coder/$f"
done
cp "$root/scripts/bench-rock.sh" "$coder/scripts/" # a real repo file that is NOT in the list

cat >"$coder/app/package.json" <<'EOF'
{
  "name": "coder-check-test",
  "private": true,
  "scripts": {
    "format:check": "true",
    "lint": "true",
    "typecheck": "true",
    "test:unit": "node tests/unit/read-one-file.mjs"
  }
}
EOF
# Stands in for a unit spec, at app/tests/unit as the specs are. READ_VIA picks how it reaches READS:
# shared = the resolver the specs use (LESSON3_REPO_ROOT); cwd = process.cwd() then ../; meta = a path
# relative to import.meta.url, climbing three levels from app/tests/unit to the repo root.
mkdir -p "$coder/app/tests/unit"
cat >"$coder/app/tests/unit/read-one-file.mjs" <<'EOF'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.env.FAIL_ANYWAY) throw new Error('expected 1 to be 2')
const path = {
  shared: () => join(process.env.LESSON3_REPO_ROOT, process.env.READS),
  cwd: () => join(process.cwd(), '..', process.env.READS),
  meta: () => fileURLToPath(new URL(`../../../${process.env.READS}`, import.meta.url)),
}[process.env.READ_VIA ?? 'shared']()
readFileSync(path, 'utf8')
EOF
echo '{}' >"$coder/app/package-lock.json"
# The install stamp coder-check.sh requires: Node, OS and CPU, the install path, and the package files.
mkdir -p "$coder/app/node_modules"
printf '%s' "v24.22.3 $(uname -sm) full $(cat "$coder/app/package.json" "$coder/app/package-lock.json" | sha256sum | cut -d' ' -f1)" \
  >"$coder/app/node_modules/.agentd-coder-setup"
git -C "$coder" init -q
git -C "$coder" add -A
git -C "$coder" -c user.name=test -c user.email=test@example.invalid -c commit.gpgsign=false commit -q -m init
git -C "$coder" update-ref refs/remotes/origin/main HEAD

# coder_check <file the stub spec reads> [anything: make the stub spec fail some other way]
# Runs the coder's check in the repo above, with READ_VIA (default shared) as the stub reads it. Sets rc and out.
coder_check() {
  rc=0
  out=$(cd "$coder" && PATH="$work/bin:$PATH" READS="$1" FAIL_ANYWAY="${2:-}" READ_VIA="${READ_VIA:-shared}" \
    npm_config_update_notifier=false bash .agentd/coder-check.sh 2>&1) || rc=$?
}
hint="A unit test reads a repo file that agentd's check does not mount: add the file to DEV_DEPS_RO_FILES in scripts/lib/dev-env.sh (one file, never a folder)."

coder_check docker-compose.yml
if [ "$rc" -eq 0 ] && grep -q "all four passed" <<<"$out"; then
  echo "ok: the coder's check passes a spec that reads a mounted file"
else
  echo "FAIL: the coder's check passes a spec that reads a mounted file (exit $rc)"
  echo "$out"
  fail=1
fi

coder_check scripts/bench-rock.sh
if [ "$rc" -ne 0 ] && [ "$(grep -cxF "$hint" <<<"$out")" -eq 1 ]; then
  echo "ok: the coder's check fails a spec that reads an unmounted file, with the hint once"
else
  echo "FAIL: the coder's check fails a spec that reads an unmounted file, with the hint once (exit $rc)"
  echo "$out"
  fail=1
fi

coder_check scripts/bench-rock.sh 1
if [ "$rc" -ne 0 ] && ! grep -qF "does not mount" <<<"$out"; then
  echo "ok: no hint when a unit test fails for some other reason"
else
  echo "FAIL: no hint when a unit test fails for some other reason (exit $rc)"
  echo "$out"
  fail=1
fi

# A spec that reaches the checkout by process.cwd() or by a path relative to import.meta.url must not
# find an unmounted file: the unit run has only the mounted files, as agentd's check has.
for via in cwd meta; do
  READ_VIA=$via coder_check scripts/bench-rock.sh
  if [ "$rc" -ne 0 ] && [ "$(grep -cxF "$hint" <<<"$out")" -eq 1 ]; then
    echo "ok: a spec reading an unmounted file through $via fails the coder's check, with the hint once"
  else
    echo "FAIL: a spec reading an unmounted file through $via fails the coder's check, with the hint once (exit $rc)"
    echo "$out"
    fail=1
  fi
done

# Only the shared resolver reaches /repo: a mounted file by a checkout-relative path is absent too, as in CI.
READ_VIA=cwd coder_check docker-compose.yml
if [ "$rc" -ne 0 ] && [ "$(grep -cxF "$hint" <<<"$out")" -eq 1 ]; then
  echo "ok: a spec reading a mounted file through cwd fails, as it does in CI"
else
  echo "FAIL: a spec reading a mounted file through cwd fails, as it does in CI (exit $rc)"
  echo "$out"
  fail=1
fi

# 6. scripts/in-deps.sh mounts exactly the files in DEV_DEPS_RO_FILES, each read-only at /repo. A stub
#    docker says the image is current and records the arguments of `docker run`.
stub_docker="$work/docker-bin"
mkdir -p "$stub_docker"
cat >"$stub_docker/docker" <<'EOF'
#!/usr/bin/env bash
# Stub docker: the image carries the current hash, its volume exists, and `run` records its arguments.
case "$1" in
  image) echo "$STUB_HASH" ;;
  volume) exit 0 ;;
  run) printf '%s\n' "$@" >"$RUN_ARGS" ;;
esac
EOF
chmod +x "$stub_docker/docker"
stub_hash=$(cd "$root" && . scripts/lib/dev-env.sh && dev_deps_hash)
run_args="$work/run-args"
PATH="$stub_docker:$PATH" STUB_HASH="$stub_hash" RUN_ARGS="$run_args" \
  "$root/scripts/in-deps.sh" npm run lint
count=$(cd "$root" && . scripts/lib/dev-env.sh && echo "${#DEV_DEPS_RO_FILES[@]}")
mounted=0
missing=""
while read -r f; do
  if grep -qxF "$root/$f:/repo/$f:ro" "$run_args"; then
    mounted=$((mounted + 1))
  else
    missing="$missing $f"
  fi
done < <(cd "$root" && . scripts/lib/dev-env.sh && printf '%s\n' "${DEV_DEPS_RO_FILES[@]}")
read_only=$(grep -c ':/repo/.*:ro$' "$run_args" || true)
if [ "$mounted" -eq "$count" ] && [ "$read_only" -eq "$count" ] && [ -z "$missing" ]; then
  echo "ok: in-deps.sh mounts each DEV_DEPS_RO_FILES entry read-only at /repo, and no others"
else
  echo "FAIL: in-deps.sh mounts each DEV_DEPS_RO_FILES entry read-only at /repo (mounted $mounted of $count; read-only $read_only; missing:$missing)"
  cat "$run_args"
  fail=1
fi

exit "$fail"
