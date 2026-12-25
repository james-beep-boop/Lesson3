#!/usr/bin/env bash
# DB-free benchmark checks. Run from any directory with Bash and jq.
set -euo pipefail

scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
benchmark="$scripts/../../scripts/bench-full-grade.sh"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT

# A dry run must work before Docker or the folder importer is available.
printf '#!/bin/sh\ntouch "%s/docker-called"\nexit 1\n' "$work" >"$work/docker"
chmod +x "$work/docker"
default="$(PATH="$work:$PATH" "$benchmark" --dry-run)"
[[ "$default" == *'--units 26 --lessons 271 --picture-mb 2.3'* ]]
[[ "$default" == *'Wait for background preparation to finish.'* ]]
small="$(PATH="$work:$PATH" "$benchmark" --units 2 --lessons 3 --picture-mb .5 --max-minutes 8 --dry-run)"
[[ "$small" == *'--units 2 --lessons 3 --picture-mb .5'* ]]
[[ "$small" == *'up to 8 minutes'* ]]
[[ "$small" == *'import-lessons.ts --yes'* ]]
web="$(PATH="$work:$PATH" "$benchmark" --web-upload --units 67 --lessons 728 --dry-run)"
[[ "$web" == *'--units 67 --lessons 728 --picture-mb 2.3'* ]]
[[ "$web" == *'Send the ZIP in 8 MB parts'* && "$web" != *'import-lessons.ts'* ]]
for option in --units --max-minutes --picture-mb; do
  if "$benchmark" --dry-run "$option" 0 > /dev/null 2>&1; then
    echo "Expected dry run to reject $option 0" >&2
    exit 1
  fi
done
[[ ! -e "$work/docker-called" ]]

cat >"$work/prep.log" <<'LOG'
Next.js ready
{"route":"prewarmDeckArtifacts","deckVersionId":1,"outcome":"prepared","pptxReady":true,"pdfReady":true,"phases":{"pptx":1000,"pdf":8000}}
{"route":"prewarmDeckArtifacts","deckVersionId":2,"outcome":"prepared","pptxReady":true,"pdfReady":true,"phases":{"pptx":2000,"pdf":6000}}
{"route":"prewarmDeckArtifacts","deckVersionId":2,"outcome":"cached","pptxReady":false,"pdfReady":false,"phases":{}}
{"route":"prewarmDeckArtifacts","deckVersionId":3,"outcome":"cache-full","pptxReady":false,"pdfReady":false,"phases":{}}
{"route":"prewarmDeckArtifacts","deckVersionId":4,"outcome":"failed","pptxReady":true,"pdfReady":false,"phases":{"pptx":4000,"pdf":120000}}
{"msg":"prewarmDeckArtifacts failed","err":{"message":"PDF converter unreachable or timed out at http://gotenberg:3000: fetch failed"}}
{"msg":"generateVersionArtifact failed","err":{"message":"PDF converter unreachable or timed out at http://gotenberg:3000: The operation was aborted due to timeout"}}
{"msg":"generateVersionArtifact failed","err":{"message":"PDF converter returned 503 Service Unavailable: Service Unavailable"}}
{"msg":"generateVersionArtifact failed","err":{"message":"A lesson was missing"}}
LOG
cat >"$work/manage.log" <<'LOG'
{"route":"/manage","msg":"render timings","phases":{"decks":15,"presentations.versions":25,"plans.versions":7}}
{"route":"/","msg":"render timings","phases":{"decks":999}}
{"route":"/manage","msg":"render timings","phases":{"decks":10,"presentations.versions":20,"plans.versions":6}}
{"route":"/manage","msg":"render timings","phases":{"decks":12,"presentations.versions":18,"plans.versions":5}}
LOG
report="$(jq -nr --argjson lessons 4 --rawfile prep "$work/prep.log" --rawfile manage "$work/manage.log" \
  -f "$scripts/bench-full-grade-report.jq")"
expected='| Decks prepared | 2 / 4 |
| Deck jobs skipped for cache space / failed | 1 / 1 |
| PowerPoint median / p95 | 2 / 4 s (3 samples) |
| PDF median / p95 | 7 / 8 s (2 samples) |
| Preparation jobs with Gotenberg failures / timeouts | 3 / 2 |
| Manage read presentations.versions | 25 ms, 20 ms, 18 ms |
| Manage read decks | 15 ms, 10 ms, 12 ms |
| Manage read plans.versions | 7 ms, 6 ms, 5 ms |'
if [[ "$report" != "$expected" ]]; then
  printf 'Unexpected benchmark report\n%s\n' "$report" >&2
  exit 1
fi
empty="$(jq -nr --argjson lessons 4 --rawfile prep /dev/null --rawfile manage "$work/manage.log" \
  -f "$scripts/bench-full-grade-report.jq")"
[[ "$empty" == *'| PowerPoint median / p95 | n/a (0 samples) |'* ]]
if jq -nr --argjson lessons 4 --rawfile prep /dev/null --rawfile manage /dev/null \
  -f "$scripts/bench-full-grade-report.jq" > /dev/null 2>&1; then
  echo 'Expected a report without Manage timings to fail' >&2
  exit 1
fi
echo 'Benchmark dry-run and report checks passed.'
