#!/usr/bin/env bash
# Issue 1367, criterion 7: how long Manage takes to load while files are being prepared, before and
# after the change. Runs the full-grade benchmark on both revisions, each in its own temporary Docker
# stack, with one extra step: load Manage for a minute while the runner works. Both use a synthetic
# grade (make-full-grade.ts). The two results are printed at the end.
set -euo pipefail
umask 022
# agentd runs with umask 077; the Docker image needs readable files for the non-root benchmark step.
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/before" "$work/after"
git archive 7bd12a4b | tar -x -C "$work/before"
git archive HEAD | tar -x -C "$work/after"

cat >"$work/probe.mjs" <<'JS'
const origin = 'http://127.0.0.1:3000'
const password = process.env.BENCH_PASSWORD
const registered = await fetch(origin + '/api/users/first-register', {
  method: 'POST',
  signal: AbortSignal.timeout(30_000),
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    schoolName: 'Benchmark School',
    aresSchoolCode: 'ARES-S0000',
    onlineSchool: false,
    name: 'Benchmark Site Administrator',
    email: 'benchmark@local.test',
    password,
    passwordAgain: password,
  }),
})
const cookie = registered.headers.get('set-cookie')?.split(';')[0]
if (!registered.ok || !cookie) throw new Error('First register returned HTTP ' + registered.status)

async function load() {
  const start = performance.now()
  const response = await fetch(origin + '/manage', {
    headers: { cookie },
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new Error('Manage returned HTTP ' + response.status)
  await response.arrayBuffer()
  return Math.round(performance.now() - start)
}
await load() // the first load only warms up
const times = []
for (const end = Date.now() + 60_000; Date.now() < end; ) {
  times.push(await load())
  await new Promise((resolve) => setTimeout(resolve, 1_000))
}
times.sort((a, b) => a - b)
const median = times[Math.floor(times.length / 2)]
console.log(`${times.length} loads, median ${median} ms, slowest ${times.at(-1)} ms`)
JS

# Runs inside the benchmark, just after its background preparation starts.
cat >"$work/during.sh" <<'SH'
docker exec -i -e BENCH_PASSWORD="$admin_password" "$app" \
  node --input-type=module - <"$PROBE" >"$PROBE_OUT"
probe_left="$(pending)"
(( probe_left > 0 )) || die "preparation ended before the page timing did; use more lessons"
SH

export PROBE="$work/probe.mjs"
for variant in before after; do
  bench="$work/$variant/scripts/bench-full-grade.sh"
  # The probe registers the Site administrator, so the benchmark's own page step signs in instead.
  sed -i -e "/^prep_status='complete'\$/r $work/during.sh" \
    -e 's/BENCH_SIGN_IN="\$web_upload"/BENCH_SIGN_IN=1/' "$bench"
  # Its report expects only its own three Manage loads in the log. The probe adds more.
  report="$work/$variant/app/scripts/bench-full-grade-report.jq"
  sed -i 's/if (\$runs | length) != 3 then/if ($runs | length) < 3 then/' "$report"
  if ! grep -q '^probe_left=' "$bench" || ! grep -q 'BENCH_SIGN_IN=1 ' "$bench" ||
    ! grep -q 'length) < 3 then' "$report"; then
    echo "The full-grade benchmark has changed; the page timing could not be added." >&2
    exit 1
  fi
  export PROBE_OUT="$work/$variant.txt"
  "$bench" --units 12 --lessons 150 --max-minutes 20 | tee "$work/$variant.md"
done

printf '\nIssue 1367: Manage while files are being prepared, and the preparation itself\n'
for variant in before after; do
  printf '%s: %s\n' "$variant" "$(cat "$work/$variant.txt")"
  grep '^| Preparation ' "$work/$variant.md"
done
