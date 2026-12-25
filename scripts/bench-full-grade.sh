#!/usr/bin/env bash
# Full-grade benchmark for the Rock. Only the temporary Compose project is started or backed up.
set -euo pipefail

die() { printf 'bench-full-grade: %s\n' "$*" >&2; exit 1; }
say() { printf 'bench-full-grade: %s\n' "$*" >&2; }

usage() {
  cat <<'USAGE'
Usage: scripts/bench-full-grade.sh [--units 26] [--lessons 271] [--picture-mb 2.3]
                                  [--max-minutes N] [--web-upload] [--dry-run]
--lessons is the total across all units. The time limit applies to background preparation.
--web-upload imports the grade as one ZIP through Upload ARES files instead of the server folder.
USAGE
}

units=26 lessons=271 picture_mb=2.3 max_minutes=0 dry_run=0 web_upload=0
while (( $# )); do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --dry-run) dry_run=1; shift; continue ;;
    --web-upload) web_upload=1; shift; continue ;;
    --units|--lessons|--picture-mb|--max-minutes)
      [[ -n "${2:-}" && "$2" != --* ]] || die "$1 needs a value"
      case "$1" in
        --units) units="$2" ;;
        --lessons) lessons="$2" ;;
        --picture-mb) picture_mb="$2" ;;
        --max-minutes)
          [[ "$2" =~ ^[1-9][0-9]{0,8}$ ]] || die "--max-minutes must be a positive whole number"
          max_minutes="$2" ;;
      esac
      shift 2 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done
if ! [[ "$units" =~ ^[1-9][0-9]{0,14}$ && "$lessons" =~ ^[1-9][0-9]{0,14}$ ]] ||
  ! (( lessons >= units )); then
  die "choose positive whole numbers with at least one lesson per unit"
fi
if ! [[ "$picture_mb" =~ ^([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$ ]] ||
  ! LC_ALL=C awk -v mb="$picture_mb" 'BEGIN { exit !(mb > 0 && mb * 1000000 <= 30 * 1024 * 1024) }'; then
  die "--picture-mb must be positive and at most 31.45728"
fi

if (( dry_run )); then
  cat <<PLAN
Build the current checkout's app, builder and Gotenberg images.
Start isolated lesson3-perf-<run id>-… containers with docker-compose.yml CPU and memory limits.
Use a private network, temporary storage, no published ports and no named volumes.
Generate with --units $units --lessons $lessons --picture-mb $picture_mb.
PLAN
  if (( web_upload )); then
    cat <<'PLAN'
Zip the grade, migrate and start the app. Send the ZIP in 8 MB parts as Site administrator.
Check and import it in the background. Measure wall time and the app's peak memory.
PLAN
  else
    printf 'Migrate and import with import-lessons.ts --yes. Measure wall time and peak import memory.\n'
  fi
  if (( max_minutes )); then
    printf 'Run background preparation for up to %s minutes.\n' "$max_minutes"
  else
    printf 'Wait for background preparation to finish.\n'
  fi
  cat <<'PLAN'
Report prepared decks, PowerPoint/PDF timings, converter failures/timeouts and peak memory.
Measure disk usage and one temporary disk backup, with a supporting-files tar as fallback.
Load /manage three times as Site administrator with RENDER_TIMINGS=1 and report its slowest reads.
Remove the run's containers, images, network, volumes and temporary files. Keep Docker build cache.
PLAN
  exit 0
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
[[ "$root" != /srv/lesson3 ]] || die "run this from a separate checkout from /srv/lesson3"
[[ -f "$root/app/scripts/make-full-grade.ts" && -f "$root/app/src/ingest/aresUpload/folder.ts" ]] ||
  die "the checkout needs the synthetic grade generator (#675) and folder importer (#676)"
for tool in docker jq; do command -v "$tool" >/dev/null || die "$tool is required"; done
if (( web_upload )); then
  [[ -f "$root/app/scripts/bench-web-upload.mjs" && -f "$root/app/src/jobs/aresUpload.ts" ]] ||
    die "the checkout needs the background web upload (#794)"
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/lesson3-perf-XXXXXXXX")"
work="$(cd "$work" && pwd -P)"
# Lowercase Compose names, with the PID to distinguish directory names that only differ in case.
run="${work##*/}-$$"
run="${run,,}"
app="$run-app"
compose_file="$work/compose.json"
pg_image=''
pulled_pg=0
compose() { docker compose --env-file /dev/null -p "$run" -f "$compose_file" "$@"; }
cleanup() {
  local status=$? failed=0 ids tag
  trap - EXIT
  trap '' INT TERM
  if [[ -s "$compose_file" ]]; then
    # Include interrupted one-offs as well as the regular services, and remove their anonymous volumes.
    ids="$(docker ps -aq --filter "label=com.docker.compose.project=$run")" || failed=1
    if [[ -n "$ids" ]]; then
      local containers=()
      mapfile -t containers <<<"$ids"
      docker rm -fv "${containers[@]}" >/dev/null || failed=1
    fi
    compose down --volumes --remove-orphans >/dev/null || failed=1
    for tag in "$run-app" "$run-migrate" "$run-gotenberg"; do
      if docker image inspect "$tag" >/dev/null 2>&1; then
        docker image rm "$tag" >/dev/null || failed=1
      fi
    done
    if (( pulled_pg )) && docker image inspect "$pg_image" >/dev/null 2>&1; then
      docker image rm "$pg_image" >/dev/null || failed=1
    fi
  fi
  rm -rf -- "${work:?}" || failed=1
  if (( failed )); then
    say "cleanup of $run failed. Check Docker for resources with this run ID."
    (( status != 0 )) || status=1
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

say "run ID $run"
mkdir -p "$work/input" "$work/out/ops"
# The parent is private. The production app's non-root UID must be able to write in this bind.
mkdir -m 0777 "$work/cache"
secret="$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')"
cat >"$work/app.env" <<ENV
DATABASE_URI=postgres://lesson3:benchmark@postgres:5432/lesson3
PAYLOAD_SECRET=$secret
NODE_ENV=production
ARTIFACT_CACHE_DIR=/var/cache/lesson3
GOTENBERG_URL=http://gotenberg:3000
RENDER_TIMINGS=1
ENV

# Copy the production images/build definitions, limits and commands into a fresh project. The
# explicit allowlist keeps production ports, volumes, networks and env files outside this stack.
POSTGRES_PASSWORD=benchmark docker compose --env-file /dev/null -p "$run" \
  -f "$root/docker-compose.yml" config --no-env-resolution --format json |
  jq --arg run "$run" --arg work "$work" --argjson web "$web_upload" '
    def bind($source; $target; $readOnly):
      {type: "bind", source: ($work + $source), target: $target, read_only: $readOnly};
    {name: $run, networks: {default: {internal: true}}, services:
      (.services | with_entries(
        select(.key == "app" or .key == "migrate" or .key == "postgres" or .key == "gotenberg")
        | .key as $service
        | .value |= (
            {container_name: ($run + "-" + $service), mem_limit, cpus, logging}
            + (if .build then {build, image: ($run + "-" + $service)} else {image} end)
            + (if .command then {command} else {} end)
          )))}
    | .services.postgres.environment = {
        POSTGRES_USER: "lesson3", POSTGRES_PASSWORD: "benchmark", POSTGRES_DB: "lesson3"
      }
    | .services.app.env_file = [$work + "/app.env"]
    | .services.migrate.env_file = .services.app.env_file
    | .services.app.volumes = [
        bind("/cache"; "/var/cache/lesson3"; false), bind("/out/ops"; "/var/run/lesson3-ops"; true)
      ] + (if $web == 1 then [bind("/input"; "/bench"; true)] else [] end)
    | .services.migrate.volumes = [.services.app.volumes[0], bind("/input"; "/bench"; false)]
  ' >"$work/config.json"
mv "$work/config.json" "$compose_file"

pg_image="$(jq -er '.services.postgres.image' "$compose_file")"
docker image inspect "$pg_image" >/dev/null 2>&1 || pulled_pg=1
say "building the current checkout"
compose build app migrate gotenberg
compose up -d --no-build postgres gotenberg
wait_until() {
  local attempts="$1"
  shift
  while (( attempts-- > 0 )); do
    if "$@" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  return 1
}
wait_until 90 compose exec -T postgres pg_isready -h 127.0.0.1 -U lesson3 -d lesson3 ||
  die "Postgres did not become ready"

sql() { compose exec -T postgres psql -X -U lesson3 -d lesson3 -At -v ON_ERROR_STOP=1 -c "$1"; }
cli() { compose run --rm --no-deps -T --name "$run-cli" "$@"; }
host_user="$(id -u):$(id -g)"
cli migrate
zip_option=()
if (( web_upload )); then zip_option=(--zip); fi
cli --user "$host_user" migrate node --import tsx scripts/make-full-grade.ts \
  --out /bench/grade --units "$units" --lessons "$lessons" --picture-mb "$picture_mb" "${zip_option[@]}"

peak_cmd='cat /sys/fs/cgroup/memory.peak 2>/dev/null ||
  cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes'
start_app() {
  compose up -d --no-build "$@" app
  wait_until 120 docker exec "$app" node -e '
    fetch("http://127.0.0.1:3000/login", {signal: AbortSignal.timeout(3000)})
      .then(r => { if (!r.ok) process.exitCode = 1; }, () => { process.exitCode = 1; })
  ' || { compose logs --tail 25 app >&2; die "app did not become ready"; }
}
# The Site administrator's password for this run's temporary database.
admin_password="$(od -An -tx1 -N18 /dev/urandom | tr -d ' \n')"
if (( web_upload )); then
  say "uploading the grade as one ZIP"
  zip_bytes="$(stat -c %s "$work/input/grade.zip")"
  start_app
  docker exec -i -e BENCH_ZIP=/bench/grade.zip -e BENCH_PASSWORD="$admin_password" "$app" \
    node --input-type=module - <"$root/app/scripts/bench-web-upload.mjs" >"$work/web.json" ||
    { compose logs --tail 25 app >&2; die "the web upload failed"; }
  import_peak="$(docker exec "$app" sh -ec "$peak_cmd")"
  [[ "$import_peak" =~ ^[0-9]+$ ]] || die "could not read the app memory peak"
  import_ms="$(jq -er '.totalMs' "$work/web.json")"
else
  say "importing the grade"
  import_start="$(date +%s%3N)"
  # The inner shell expands these variables.
  # shellcheck disable=SC2016
  cli --user "$host_user" migrate sh -ec '
    node node_modules/payload/bin.js run scripts/import-lessons.ts -- /bench/grade --yes
    peak=$(sh -ec "$1")
    printf "import peak bytes: %s\n" "$peak"
  ' sh "$peak_cmd" | tee "$work/import.log"
  import_ms=$(( $(date +%s%3N) - import_start ))
  import_peak="$(sed -n 's/^import peak bytes: //p' "$work/import.log")"
  [[ "$import_peak" =~ ^[0-9]+$ ]] || die "could not read the importer memory peak"
fi
[[ "$(sql 'SELECT count(*) FROM lesson_plans WHERE official_version_id IS NOT NULL')" == "$units" &&
   "$(sql 'SELECT count(*) FROM decks WHERE official_version_id IS NOT NULL')" == "$lessons" ]] ||
  die "the import did not create all requested Official plans and presentations"

pending() {
  sql "SELECT count(*) FROM payload_jobs
       WHERE task_slug IN ('prewarmDeckArtifacts', 'generateVersionArtifact')
       AND completed_at IS NULL AND has_error IS NOT TRUE"
}
queued_decks="$(sql "SELECT count(DISTINCT input->>'deckVersionId') FROM payload_jobs
                     WHERE task_slug = 'prewarmDeckArtifacts'")"
[[ "$queued_decks" == "$lessons" ]] || die "only $queued_decks of $lessons presentations were queued"

say "running background preparation"
start_app
prep_start=$SECONDS
# A Payload REST request starts the job runner. The frontend login readiness check only starts Next.
docker exec "$app" node -e '
  fetch("http://127.0.0.1:3000/api/users/init", {signal: AbortSignal.timeout(30_000)})
    .then(r => { if (!r.ok) throw new Error("Payload init returned HTTP " + r.status); })
'

prep_status='complete'
while true; do
  remaining="$(pending)"
  [[ "$remaining" =~ ^[0-9]+$ ]] || die "could not read the preparation queue"
  (( remaining )) || break
  if (( max_minutes && SECONDS - prep_start >= max_minutes * 60 )); then
    prep_status='time limit'
    break
  fi
  [[ "$(docker inspect -f '{{.State.Running}}' "$app")" == true ]] ||
    die "the app stopped during background preparation"
  sleep 2
done
prep_seconds=$(( SECONDS - prep_start ))
gotenberg_peak="$(docker exec "$run-gotenberg" sh -ec "$peak_cmd")"
app_peak="$(docker exec "$app" sh -ec "$peak_cmd")"
[[ "$gotenberg_peak" =~ ^[0-9]+$ && "$app_peak" =~ ^[0-9]+$ ]] ||
  die "could not read app or Gotenberg memory peaks"
if [[ "$prep_status" == 'time limit' ]]; then
  docker kill "$app" >/dev/null
  remaining="$(pending)"
  say "preparation time limit reached with $remaining jobs left"
fi
docker logs "$app" >"$work/prep.log" 2>&1

say "measuring storage and backup"
files_bytes="$(du -sb "$work/cache/supporting-files" | cut -f1)"
cache_bytes="$(find "$work/cache" -maxdepth 1 -type f -name '*.bin' -printf '%s\n' |
  awk '{total += $1} END {printf "%.0f\n", total}')"
db_bytes="$(sql 'SELECT pg_database_size(current_database())')"

backup_kind='Encrypted database and supporting files'
backup_status="$work/out/ops/backup/disk/daily.json"
backup() (
  export PATH="$HOME/bin:$PATH"
  local recipient
  command -v age-keygen >/dev/null || { say "age-keygen is unavailable"; return 1; }
  recipient="$(age-keygen | age-keygen -y)" || return 1
  # backup-db.sh discovers Compose and writes its lock/status relative to BACKUP_REPO_DIR.
  # Keep only the host variables needed for the same Docker client and the local disk destination.
  env -i PATH="$PATH" HOME="$HOME" TMPDIR="$work" \
    DOCKER_HOST="${DOCKER_HOST:-}" DOCKER_CONTEXT="${DOCKER_CONTEXT:-}" DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}" \
    COMPOSE_FILE="$compose_file" COMPOSE_PROJECT_NAME="$run" COMPOSE_ENV_FILES=/dev/null \
    BACKUP_REPO_DIR="$work" BACKUP_DISK_DIR="$work/backup" BACKUP_RCLONE_REMOTE='' \
    BACKUP_AGE_RECIPIENT="$recipient" RCLONE_CONFIG=/dev/null "$root/scripts/backup-db.sh"
)
if backup >&2 && backup_name="$(jq -er '.lastSuccess.filename | strings' "$backup_status")" &&
  [[ -f "$work/backup/daily/$backup_name" ]] &&
  backup_bytes="$(find "$work/backup" -type f -printf '%s\n' | awk '{total += $1} END {printf "%.0f\n", total}')"; then
  :
else
  say "backup-db.sh could not produce a disk backup. Measuring a supporting-files tar instead."
  backup_kind='Supporting-files tar fallback'
  backup_bytes="$(tar -cf - -C "$work/cache" supporting-files | wc -c)"
fi

if [[ "$prep_status" == 'time limit' ]]; then
  # Restart Manage with the next job tick months away so it cannot resume timed-out work.
  printf 'JOBS_AUTORUN_CRON=0 0 1 %s *\n' "$(date -d '+6 months' +%-m)" >>"$work/app.env"
  start_app --force-recreate
fi
say "loading Manage three times"
docker exec -i -e BENCH_PASSWORD="$admin_password" -e BENCH_SIGN_IN="$web_upload" "$app" \
  node --input-type=module - >"$work/manage-wall.json" <<'JS'
const password = process.env.BENCH_PASSWORD
const email = 'benchmark@local.test'
// The web upload already set up the Site administrator. Otherwise this sets them up.
const result =
  process.env.BENCH_SIGN_IN === '1'
    ? await fetch('http://127.0.0.1:3000/api/users/login', {
        method: 'POST',
        signal: AbortSignal.timeout(30_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
    : await fetch('http://127.0.0.1:3000/api/users/first-register', {
        method: 'POST',
        signal: AbortSignal.timeout(30_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          schoolName: 'Benchmark School',
          aresSchoolCode: 'ARES-S0000',
          // Offline school setup (issue 897): the benchmark server has no internet.
          onlineSchool: false,
          name: 'Benchmark Site Administrator',
          email,
          password,
          passwordAgain: password,
        }),
      })
if (!result.ok) throw new Error('Site administrator sign-in returned HTTP ' + result.status)
const { user } = await result.json()
const cookie = result.headers.get('set-cookie')?.split(';')[0]
if (!user?.roles?.includes('siteAdmin') || !cookie) throw new Error('Site administrator setup failed')

const times = []
for (let i = 0; i < 3; i++) {
  const start = performance.now()
  const response = await fetch('http://127.0.0.1:3000/manage', {
    headers: { cookie },
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new Error('Manage returned HTTP ' + response.status)
  await response.arrayBuffer()
  times.push(Math.round(performance.now() - start))
}
console.log(JSON.stringify(times))
JS
docker logs "$app" >"$work/manage.log" 2>&1

details="$(jq -nr --argjson lessons "$lessons" --rawfile prep "$work/prep.log" \
  --rawfile manage "$work/manage.log" -f "$root/app/scripts/bench-full-grade-report.jq")"

printf '\nFull-grade benchmark on %s (run %s)\n\n' "$(hostname)" "$run"
printf '| Measure | Result |\n| --- | --- |\n'
row() { printf '| %s | %s |\n' "$1" "$2"; }
row 'Synthetic grade' "$units units, $lessons lessons, $picture_mb MB of pictures per lesson (target)"
if (( web_upload )); then
  row 'ZIP size' "$zip_bytes bytes"
  row 'Web upload wall time' "$(jq -r '"\(.totalMs) ms (send \(.uploadMs) ms, check \(.checkMs) ms, import \(.importMs) ms)"' "$work/web.json")"
  row 'Web upload app peak memory' "$import_peak bytes (app container, from start to receipt)"
else
  row 'Folder import wall time' "$import_ms ms"
  row 'Import app peak memory' "$import_peak bytes (folder import container)"
fi
row 'Preparation' "$prep_status after $prep_seconds s, $remaining jobs left"
row 'App / Gotenberg peak memory during preparation' "$app_peak / $gotenberg_peak bytes"
row 'Supporting-files folder' "$files_bytes bytes"
row 'Artifact cache' "$cache_bytes bytes"
row 'Postgres database' "$db_bytes bytes"
row "$backup_kind" "$backup_bytes bytes"
row 'Manage response times' "$(jq -r 'map(tostring + " ms") | join(", ")' "$work/manage-wall.json")"
printf '%s\n' "$details"
