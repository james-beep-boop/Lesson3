#!/usr/bin/env bash
# From a separate checkout on the Rock containing #675, #676 and #678.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

bash -n scripts/bench-full-grade.sh
shellcheck scripts/bench-full-grade.sh app/scripts/test-bench-full-grade.sh
bash app/scripts/test-bench-full-grade.sh

report="$(mktemp)"
trap 'rm -f -- "$report"' EXIT
benchmark() {
  scripts/bench-full-grade.sh "$@" | tee "$report"
  local run leftovers
  run="$(sed -n 's/^Full-grade benchmark .* (run \(lesson3-perf-[a-z0-9-]*\))$/\1/p' "$report")"
  [[ -n "$run" ]] || { echo "Missing benchmark run ID" >&2; return 1; }
  leftovers="$(
    docker ps -aq --filter "name=$run" &&
    docker image ls -q --filter "reference=$run-*" &&
    docker network ls -q --filter "name=$run" &&
    docker volume ls -q --filter "name=$run" &&
    docker volume ls -q --filter "label=com.docker.compose.project=$run"
  )"
  [[ -z "$leftovers" ]] || { printf 'Resources still present for %s\n%s\n' "$run" "$leftovers" >&2; return 1; }
  printf 'Docker cleanup verified for %s\n' "$run"
}

benchmark --units 2 --lessons 3 --picture-mb 0.5 --max-minutes 10
benchmark
