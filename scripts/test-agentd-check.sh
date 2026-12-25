#!/usr/bin/env bash
#
# Tests scripts/agentd-check.sh without Docker. A copy of it runs in a temporary folder beside a stub
# scripts/in-deps.sh that only records its arguments. Run from anywhere: scripts/test-agentd-check.sh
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

exit "$fail"
