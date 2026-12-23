#!/usr/bin/env bash
#
# Branch cover for scripts/deploy.sh's sidecar and readiness decisions, with external commands stubbed.
#
# Why this exists: that decision has shipped three defects in three days — a git-history comparison that
# silently reused a stale image after a failed build, an `unknown == unknown` match that asserted
# provenance it did not have, and a `up -d` that would build a missing sidecar after announcing it would
# not. Every one was a wrong BRANCH, and none was reachable by any existing test: CI runs
# `docker compose up -d --build` and never invokes deploy.sh at all.
#
# It runs the REAL scripts/deploy.sh — not a copy — so edits to it are actually covered. Isolation:
#   * stubs live in $HOME/bin because lib.sh prepends /usr/bin to PATH and would otherwise shadow them;
#   * BACKUP_REPO_DIR points lib.sh's `cd` at an empty temp dir, so no real .env is read, no real
#     backup-db.sh runs (a stub stands in for it), and nothing touches the working repo;
#   * the stubs only log and echo — they never reach a daemon or a remote.
#
#   ./scripts/test-deploy-sidecar.sh          (prints one line per case)
set -uo pipefail

DEPLOY="${DEPLOY_SH:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/deploy.sh}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TREE_MATCH="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
TREE_OTHER="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
pass=0 fail=0
STOP_LINE='deploy: stopped before building or migrating: the pre-update backup failed (see the message above). The site is still running the previous version.'

# Runs deploy.sh once in a throwaway sandbox.
#   $1 what `git rev-parse --verify -q HEAD:gotenberg` prints ("" = unresolvable, exit 1)
#   $2 what the image's provenance label prints ("" = unlabelled, "NOIMAGE" = inspect fails)
#   rest: extra env assignments
# TEST_BACKUP_CONFIGURED=1 writes the backup settings deploy.sh needs before it takes the pre-update
# snapshot. The stub backup-db.sh exits with $BACKUP_FAIL (0 = success) and logs its arguments.
run_case() {
  local tree="$1" label="$2"; shift 2
  SANDBOX="$(mktemp -d)"
  mkdir -p "$SANDBOX/home/bin" "$SANDBOX/repo/scripts"
  if [[ -n "${TEST_ENV_PORT:-}" ]]; then
    printf 'LESSON3_HTTP_PORT=%s\n' "$TEST_ENV_PORT" >"$SANDBOX/repo/.env"
  fi
  if [[ -n "${TEST_BACKUP_CONFIGURED:-}" ]]; then
    if [[ "${TEST_NO_RECIPIENT:-}" != 1 ]]; then
      printf 'BACKUP_AGE_RECIPIENT=age1testrecipient\n' >>"$SANDBOX/repo/.env"
    fi
    if [[ "${TEST_BACKUP_REMOTE:-1}" == 1 ]]; then
      printf 'BACKUP_RCLONE_REMOTE=drive:lesson3-backups\n' >>"$SANDBOX/repo/.env"
    fi
  fi
  cat >"$SANDBOX/repo/scripts/backup-db.sh" <<EOF
#!/usr/bin/env bash
echo "backup-db \$*" >>"$SANDBOX/calls"
if [[ "\${BACKUP_FAIL:-0}" != 0 ]]; then
  echo "backup-db: ERROR: stub failure (exit \${BACKUP_FAIL})" >&2
  exit "\${BACKUP_FAIL}"
fi
EOF
  chmod +x "$SANDBOX/repo/scripts/backup-db.sh"

  cat >"$SANDBOX/home/bin/git" <<EOF
#!/usr/bin/env bash
echo "git \$*" >>"$SANDBOX/calls"
# Matched on the ARGUMENT, not the flag spelling, so the stub is not coupled to how deploy.sh happens
# to invoke rev-parse today — that coupling would quietly weaken it if the call form changed.
if [[ "\$*" == *"HEAD:gotenberg"* ]]; then
  [[ -n "$tree" ]] || exit 1
  echo "$tree"; exit 0
fi
[[ "\$*" == *"--short"* ]] && { echo "deadbee"; exit 0; }
if [[ "\$1" == describe ]]; then echo "\${SOURCE_TAG:-}"; exit 0; fi
exit 0   # pull etc. — succeed silently
EOF

  cat >"$SANDBOX/home/bin/docker" <<EOF
#!/usr/bin/env bash
echo "docker \$*" >>"$SANDBOX/calls"
echo "version \${APP_RELEASE_VERSION:-}" >>"$SANDBOX/calls"
if [[ "\$1 \$2" == "compose config" ]]; then echo "lesson3-gotenberg"; exit 0; fi
if [[ "\$1 \$2" == "image inspect" ]]; then
  [[ "$label" == "NOIMAGE" ]] && exit 1
  echo "$label"; exit 0
fi
if [[ "\$1 \$2 \$3" == "compose logs app" ]]; then
  tail_count=106
  if [[ "\$4" == "--tail" ]]; then tail_count="\$5"; fi
  {
    if [[ "\${BOOT_REFUSAL:-}" == 1 ]]; then
      echo 'app-1 | refusing to boot. Set ALLOW_FIRST_USER_BOOTSTRAP=1 for one boot.'
    fi
    printf 'app-1 | startup log %s\n' {001..105}
  } | tail -n "\$tail_count" >&2
fi
exit 0
EOF
  cat >"$SANDBOX/home/bin/curl" <<EOF
#!/usr/bin/env bash
echo "curl \$*" >>"$SANDBOX/calls"
[[ "\${HEALTH_FAIL:-}" != 1 ]]
EOF

  cat >"$SANDBOX/home/bin/sleep" <<EOF
#!/usr/bin/env bash
echo "sleep \$*" >>"$SANDBOX/calls"
exit 0
EOF

  chmod +x "$SANDBOX/home/bin/git" "$SANDBOX/home/bin/docker" \
    "$SANDBOX/home/bin/curl" "$SANDBOX/home/bin/sleep"
  : >"$SANDBOX/calls"

  env -i HOME="$SANDBOX/home" BACKUP_REPO_DIR="$SANDBOX/repo" ALLOW_UNBACKED_DEPLOY=1 \
      PATH="$SANDBOX/home/bin:/usr/bin:/bin" "$@" \
      bash "$DEPLOY" >"$SANDBOX/out" 2>"$SANDBOX/err"
  EXIT=$?
  CALLS="$(cat "$SANDBOX/calls")"
  ERR="$(cat "$SANDBOX/err")"
  # OUT holds both streams, as before; ERR holds stderr alone, for the cases that must say what went to it.
  OUT="$(cat "$SANDBOX/out" "$SANDBOX/err")"
  rm -rf "$SANDBOX"
}

check() { # name, condition-description, 0/1 result
  if [[ "$3" == "0" ]]; then printf '  ok   %s\n' "$1"; pass=$((pass+1));
  else printf '  FAIL %s — %s\n' "$1" "$2"; printf '       exit=%s\n       calls:\n%s\n' "$EXIT" "$CALLS"; fail=$((fail+1)); fi
}
built()     { grep -q "compose build gotenberg" <<<"$CALLS"; }
not_built() { ! built; }

static_check() { # name, condition-description, command...
  local name="$1" description="$2"; shift 2
  if "$@"; then printf '  ok   %s\n' "$name"; pass=$((pass+1));
  else printf '  FAIL %s — %s\n' "$name" "$description"; fail=$((fail+1)); fi
}

echo "deploy.sh branch decisions:"

# The sidecar is an internal file-conversion service, not a general Gotenberg API. Keep the browser
# dependency out of the final image and keep every unused request surface disabled in Compose.
static_check "Arial image uses the LibreOffice-only base" "expected the pinned -libreoffice base" \
  grep -Fq 'FROM gotenberg/gotenberg:9.13.0-libreoffice@sha256:a38a3414a8b22b78eb8f912a6160907907a6c9fd66db0bd2c0295089b469d33a' \
  "$ROOT/gotenberg/Dockerfile"
static_check "font download tools stay in the builder" "expected a multi-stage font copy" \
  grep -Fq 'COPY --from=fonts' "$ROOT/gotenberg/Dockerfile"
static_check "runtime image asserts wget is absent" "expected a final-image wget postcondition" \
  grep -Fq "if command -v wget" "$ROOT/gotenberg/Dockerfile"
static_check "runtime image asserts cabextract is absent" "expected a final-image cabextract postcondition" \
  grep -Fq "if command -v cabextract" "$ROOT/gotenberg/Dockerfile"
static_check "runtime image asserts the installer is absent" "expected a final-image package postcondition" \
  grep -Fq "if dpkg-query -s ttf-mscorefonts-installer" "$ROOT/gotenberg/Dockerfile"
static_check "runtime image asserts Arial is selected" "expected the final image to select Arial.ttf" \
  grep -Fq "fc-match Arial | grep -q '^Arial.ttf:'" "$ROOT/gotenberg/Dockerfile"
for flag in \
  '--api-disable-download-from=true' \
  '--webhook-disable=true' \
  '--pdf-disable-routes=true' \
  '--pdf-disable-stages=true'; do
  static_check "sidecar sets $flag" "expected hardened Gotenberg command" \
    grep -Fq -- "$flag" "$ROOT/docker-compose.yml"
done

# A disk-only setup has the encryption recipient but no rclone remote. deploy.sh must still invoke
# backup-db.sh and leave destination validation to that script.
TEST_BACKUP_CONFIGURED=1 TEST_BACKUP_REMOTE=0 run_case "$TREE_MATCH" "$TREE_MATCH"
check "recipient without rclone remote attempts the pre-update snapshot" "expected the premigrate snapshot call" \
  "$(grep -q '^backup-db --label premigrate-deadbee$' <<<"$CALLS" && echo 0 || echo 1)"
check "successful disk-only snapshot proceeds to build" "expected app build after snapshot" \
  "$(grep -q '^docker compose build app migrate$' <<<"$CALLS" && echo 0 || echo 1)"

TEST_BACKUP_CONFIGURED=1 TEST_BACKUP_REMOTE=0 run_case "$TREE_MATCH" "$TREE_MATCH" BACKUP_FAIL=1
check "failed disk-only snapshot stops before build" "expected non-zero exit and no build" \
  "$([[ $EXIT -ne 0 ]] && ! grep -Eq '^docker compose (build|up)|^curl ' <<<"$CALLS" && echo 0 || echo 1)"
check "failed disk-only snapshot prints the stop line" "expected the existing stop message" \
  "$(grep -qxF "$STOP_LINE" <<<"$ERR" && echo 0 || echo 1)"

# No recipient cannot produce an encrypted backup. The explicit override remains the only bypass.
run_case "$TREE_MATCH" "$TREE_MATCH" ALLOW_UNBACKED_DEPLOY=
check "missing recipient refuses without override" "expected refusal before build" \
  "$([[ $EXIT -ne 0 ]] && ! grep -Eq '^docker compose (build|up)|^backup-db ' <<<"$CALLS" && echo 0 || echo 1)"
check "missing-recipient refusal names only the recipient" "expected no rclone requirement" \
  "$(grep -q 'BACKUP_AGE_RECIPIENT' <<<"$ERR" && ! grep -q 'BACKUP_RCLONE_REMOTE' <<<"$ERR" && echo 0 || echo 1)"
run_case "$TREE_MATCH" "$TREE_MATCH" ALLOW_UNBACKED_DEPLOY=1
check "missing recipient proceeds only with ALLOW_UNBACKED_DEPLOY=1" "expected explicit override warning" \
  "$(grep -q 'ALLOW_UNBACKED_DEPLOY=1' <<<"$ERR" && ! grep -q '^backup-db ' <<<"$CALLS" && echo 0 || echo 1)"
static_check "sidecar has no Chromium flag" "the LibreOffice-only image must not be configured as Chromium" \
  sh -c '! grep -Fq -- "--chromium-" "$1"' sh "$ROOT/docker-compose.yml"

# 1. Provenance matches → the whole point: no font build on an unchanged sidecar.
run_case "$TREE_MATCH" "$TREE_MATCH"
check "matching label skips the build" "expected no gotenberg build" "$(not_built && echo 0 || echo 1)"

check "untagged source reports its commit" "expected build-deadbee" \
  "$(grep -q '^version build-deadbee$' <<<"$CALLS" && echo 0 || echo 1)"
run_case "$TREE_MATCH" "$TREE_MATCH" SOURCE_TAG=v1.2.3
check "tagged source reports its release" "expected v1.2.3" \
  "$(grep -q '^version v1.2.3$' <<<"$CALLS" && echo 0 || echo 1)"

# 2. Sidecar genuinely changed → must rebuild.
run_case "$TREE_OTHER" "$TREE_MATCH"
check "mismatched label rebuilds" "expected a gotenberg build" "$(built && echo 0 || echo 1)"

# 3. THE RETRY CASE. A failed build writes no label, so an unlabelled image must rebuild — this is the
#    defect the first implementation had (it compared git history, saw no diff on the retry, and skipped).
run_case "$TREE_MATCH" ""
check "unlabelled image rebuilds (failed-build retry)" "expected a gotenberg build" "$(built && echo 0 || echo 1)"

# 4. No image at all (fresh box or pruned) → must rebuild.
run_case "$TREE_MATCH" "NOIMAGE"
check "missing image rebuilds" "expected a gotenberg build" "$(built && echo 0 || echo 1)"

# 5. Force flag overrides a match.
run_case "$TREE_MATCH" "$TREE_MATCH" FORCE_SIDECAR_BUILD=1
check "FORCE_SIDECAR_BUILD rebuilds a matching image" "expected a gotenberg build" "$(built && echo 0 || echo 1)"

# 6. Unresolvable tree must ABORT, not compare two "unknown"s as equal — the provenance hole where a
#    hand-built `unknown` label matched an `unknown` tree and skipped while claiming proof.
run_case "" "unknown"
check "unresolvable tree aborts" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "unresolvable tree builds nothing" "expected no gotenberg build" "$(not_built && echo 0 || echo 1)"

# 7. `up` must not silently build a missing image after the decision said it would not.
run_case "$TREE_MATCH" "$TREE_MATCH"
check "up -d passes --no-build" "expected 'compose up -d --no-build'" \
  "$(grep -q "compose up -d --no-build" <<<"$CALLS" && echo 0 || echo 1)"

# 8. A successful Compose start is not a successful deploy until the app answers over HTTP.
run_case "$TREE_MATCH" "$TREE_MATCH"
check "readiness probes the published login route" "expected a bounded HTTP readiness probe" \
  "$(grep -q 'curl -fsS --max-time .* http://127.0.0.1:3001/login' <<<"$CALLS" && echo 0 || echo 1)"
check "readiness success permits deploy OK" "expected the success marker" \
  "$(grep -q 'deploy: OK at deadbee' <<<"$OUT" && echo 0 || echo 1)"

# The instance's .env controls both Compose's published port and deploy.sh's readiness target.
TEST_ENV_PORT=3002 run_case "$TREE_MATCH" "$TREE_MATCH"
check "readiness uses LESSON3_HTTP_PORT from .env" "expected the .env port 3002" \
  "$(grep -q 'curl -fsS --max-time .* http://127.0.0.1:3002/login' <<<"$CALLS" && echo 0 || echo 1)"

# 9. An app that never serves must fail with logs instead of printing a false success marker.
run_case "$TREE_MATCH" "$TREE_MATCH" HEALTH_FAIL=1
check "readiness failure aborts" "expected non-zero exit" "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
check "readiness failure prints the last 20 app log lines when there is no boot refusal" \
  "expected only app log lines 086 to 105" \
  "$(grep -q 'startup log 086$' <<<"$OUT" && grep -q 'startup log 105$' <<<"$OUT" &&
     ! grep -q 'startup log 085$' <<<"$OUT" && echo 0 || echo 1)"
check "readiness failure never prints deploy OK" "unexpected success marker" \
  "$(! grep -q 'deploy: OK' <<<"$OUT" && echo 0 || echo 1)"

run_case "$TREE_MATCH" "$TREE_MATCH" HEALTH_FAIL=1 BOOT_REFUSAL=1
check "readiness failure prints the boot refusal even with newer app logs" \
  "expected the refusal and its fix in place of the log tail" \
  "$([[ $EXIT -ne 0 ]] && grep -q 'refusing to boot.*ALLOW_FIRST_USER_BOOTSTRAP=1' <<<"$OUT" &&
     ! grep -q 'startup log' <<<"$OUT" && echo 0 || echo 1)"

# 10. The pre-update snapshot protects the migration. When it fails for any reason, the deploy must say it
#     stopped, exit non-zero, and build, migrate and start nothing. The stop line goes to stderr.
for status in 1 10; do
  TEST_BACKUP_CONFIGURED=1 run_case "$TREE_MATCH" "$TREE_MATCH" BACKUP_FAIL="$status"
  check "a pre-update backup that exits $status is the snapshot that ran" "expected the premigrate snapshot call" \
    "$(grep -q '^backup-db --label premigrate-deadbee$' <<<"$CALLS" && echo 0 || echo 1)"
  check "a pre-update backup that exits $status stops the deploy" "expected non-zero exit" \
    "$([[ $EXIT -ne 0 ]] && echo 0 || echo 1)"
  check "a pre-update backup that exits $status prints the stop line on stderr" "expected the exact line on stderr" \
    "$(grep -qxF "$STOP_LINE" <<<"$ERR" && echo 0 || echo 1)"
  check "a pre-update backup that exits $status builds, migrates and starts nothing" \
    "expected no compose build, compose up or readiness probe" \
    "$(! grep -Eq '^docker compose (build|up)|^curl ' <<<"$CALLS" && echo 0 || echo 1)"
  check "a pre-update backup that exits $status never prints deploy OK" "unexpected success marker" \
    "$(! grep -q 'deploy: OK' <<<"$OUT" && echo 0 || echo 1)"
done

# The stop line is for failures only: a successful snapshot carries on to build and start.
TEST_BACKUP_CONFIGURED=1 run_case "$TREE_MATCH" "$TREE_MATCH"
check "a successful pre-update backup does not print the stop line" "unexpected stop line" \
  "$(! grep -q 'deploy: stopped' <<<"$OUT" && echo 0 || echo 1)"
check "a successful pre-update backup goes on to build and start" "expected app build and compose up" \
  "$(grep -q '^docker compose build app migrate$' <<<"$CALLS" && grep -q '^docker compose up -d --no-build$' <<<"$CALLS" && echo 0 || echo 1)"

echo
printf 'deploy.sh branches: %d passed, %d failed\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]]
