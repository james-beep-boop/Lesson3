#!/usr/bin/env bash
# Compare the two production builds on Spark with the full docs/TESTING.md big-school fixture.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

label=label=com.docker.compose.project=lesson3-ci-probe
existing=$(
  docker ps -aq --filter "$label" &&
  docker network ls -q --filter "$label" &&
  docker volume ls -q --filter "$label"
)
if [[ -n "$existing" ]]; then
  echo "lesson3-ci-probe already exists. Use an idle Spark probe for this benchmark." >&2
  exit 1
fi

work=$(mktemp -d)
reports=$(mktemp -d)
server="lesson3-issue1021-$$"
image="lesson3-e2e-issue1021:$$"
mkdir "$work/baseline" "$work/merged"
git archive e154abf | tar -x -C "$work/baseline"
git archive HEAD | tar -x -C "$work/merged"
"$work/merged/scripts/create-env.sh"
compose=(docker compose -p lesson3-ci-probe -f "$work/merged/docker-compose.yml"
  --env-file "$work/merged/.env")
volume="lesson3-issue1021-files-$$"
cleanup() {
  docker stop "$server" >/dev/null 2>&1 || true
  "${compose[@]}" down -v --remove-orphans || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT

echo "Benchmark reports will be written to $reports"
docker build --target e2e -t "$image" "$work/merged/app"
export POSTGRES_PASSWORD BIG_SCHOOL_PASSWORD BENCH_PASSWORD
POSTGRES_PASSWORD=$(sed -n 's/^POSTGRES_PASSWORD=//p' "$work/merged/.env")
"${compose[@]}" up -d --wait postgres
BIG_SCHOOL_PASSWORD=$(openssl rand -hex 16)
BENCH_PASSWORD="$BIG_SCHOOL_PASSWORD"

for variant in baseline merged; do
  # Fresh databases and files for each revision so neither run inherits the other's caches.
  database="lesson3_issue1021_$variant"
  "${compose[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 -U lesson3 -d postgres \
    -c "CREATE DATABASE $database;"
  docker volume create "$volume"
  deps="$work/$variant/scripts/in-deps.sh"
  big=(--network lesson3-ci-probe_default --env-file "$work/merged/.env"
    -e NODE_ENV=production -e SERVER_URL= -e PUBLIC_LIBRARY_ENABLED=
    -v "$volume:/var/cache/lesson3" -e ARTIFACT_CACHE_DIR=/var/cache/lesson3
    -e "DATABASE_URI=postgres://lesson3:${POSTGRES_PASSWORD}@postgres:5432/$database")
  "$deps" "${big[@]}" -- npx payload migrate
  "$deps" "${big[@]}" -e BIG_SCHOOL_PASSWORD -- npx payload run scripts/make-big-school.ts
  "$deps" "${big[@]}" -e SERVER_URL=http://localhost:3000 -e QUERY_COUNT=1 \
    --init --name "$server" -- sh -c 'npm run build && exec npm run start' \
    > "$reports/$variant-server.log" 2>&1 &
  app_pid=$!
  ready=false
  for (( attempt=0; attempt<120; attempt++ )); do
    if docker exec "$server" node -e 'fetch("http://localhost:3000/login").then(r => { if (!r.ok) process.exit(1) })' >/dev/null 2>&1; then
      ready=true
      break
    fi
    kill -0 "$app_pid" 2>/dev/null || break
    sleep 5
  done
  if [[ "$ready" != true ]]; then
    echo "The $variant production build did not start. See $reports/$variant-server.log." >&2
    exit 1
  fi

  # Run the same browser and harness against both revisions.
  bench=(docker run --rm --network "container:$server" -e BENCH_PASSWORD
    -v "$work/merged/app/scripts:/app/scripts:ro" -v "$reports:/bench" -w /app)
  "${bench[@]}" -e BENCH_PARTS=pages -e "BENCH_SERVER_LOG=/bench/$variant-server.log" \
    -e "BENCH_OUT=/bench/$variant-pages.json" "$image" node scripts/bench-pages.mjs \
    | tee "$reports/$variant-pages.md"
  "${bench[@]}" -e BENCH_TARGET=lessons -e BENCH_EMAIL=siteadmin@big-school.test \
    -e BENCH_RATES=1,4 -e "BENCH_LABEL=$variant" "$image" node scripts/bench-typing.mjs \
    | tee "$reports/$variant-typing.json"
  docker stop "$server" >/dev/null
  wait "$app_pid" || true
  docker volume rm "$volume" >/dev/null
done

docker run --rm -v "$reports:/bench:ro" "$image" node -e '
  const { readFileSync } = require("node:fs")
  console.log("| Build | CPU | Median (ms) | p95 (ms) |")
  console.log("| --- | ---: | ---: | ---: |")
  for (const variant of ["baseline", "merged"]) {
    const result = JSON.parse(readFileSync(`/bench/${variant}-typing.json`, "utf8"))
    for (const rate of [1, 4]) {
      const pass = result[`cpu${rate}x`]
      console.log(`| ${variant} | ${rate}× | ${pass.medianMs} | ${pass.p95Ms} |`)
    }
  }
'
