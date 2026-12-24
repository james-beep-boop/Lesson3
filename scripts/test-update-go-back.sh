#!/usr/bin/env bash
# The single-quoted scripts below run in the tools container, which expands their variables.
# shellcheck disable=SC2016
#
# Going back to the previous version (#848) against a REAL, isolated stack: Postgres 16.16, the migrate
# and app images built from this checkout, and Gotenberg, installed from signed release bundles in a
# throwaway directory. update.sh, go-back.sh and restore-db.sh run exactly as on a school server; only
# the release bundles are fixtures:
#
#   v9.0.0  release A, built from this checkout.
#   v9.1.0  a bad release B: its "migration" really changes the database (a new table, changed titles,
#           and a files-folder key of another type, which release A cannot read), and its app then works
#           only in part: /login fails, every other page answers.
#   v9.2.0  a good release B: release A's images, with a marker in the app's environment.
#
# Scenarios: an update to the bad B goes back by itself and ends on A with the data exactly as before
# (also after a power cut inside the restore), and nobody could reach the bad B while it was checked
# (it had no published port); the restore files stay the backup account's; a go-back folder root does
# not own is refused; an update to the good B succeeds and keeps its go-back copy private; work added
# after it; go-back.sh without --confirm changes nothing; with it (also after a power cut once the
# restore finished), A is back with the data from before the update; the same update can then be made
# again.
#
# ⚑ NEVER A LIVE INSTALLATION. Everything runs under its own Compose project (lesson3-goback-probe)
# with its own volumes and only a random port on 127.0.0.1, from a sandbox with its own .env, keys,
# backups and go-back folder. It refuses to start if anything already runs under that name.
#
# USAGE (images as for scripts/test-restore-db-stack.sh; CI reuses its own):
#   docker build --target builder -t lesson3-restore-probe-migrate ./app
#   docker build -t lesson3-restore-probe-app ./app
#   scripts/test-update-go-back.sh
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="lesson3-goback-probe"
APP_IMAGE="${RESTORE_PROBE_APP_IMAGE:-lesson3-restore-probe-app}"
MIGRATE_IMAGE="${RESTORE_PROBE_MIGRATE_IMAGE:-lesson3-restore-probe-migrate}"
TOOLS_IMAGE="lesson3-restore-probe-tools"
A=v9.0.0 BAD=v9.1.0 GOOD=v9.2.0
pass=0 fail=0
OUTPUT="" EXIT=0

say() { echo "── $*"; }
die() { echo "test-update-go-back: ERROR: $*" >&2; exit 1; }
up_or_die() {
  local message="$1" out; shift
  out="$("$@" 2>&1)" && return 0
  printf '%s\n' "$out" | tail -n 40 | sed 's/^/     /' >&2
  die "$message"
}
check() {
  local name="$1"; shift
  if "$@"; then pass=$((pass + 1)); echo "ok   $name"
  else fail=$((fail + 1)); echo "FAIL $name"; printf '%s\n' "$OUTPUT" | tail -n 60 | sed 's/^/     /'; fi
}
has() { [[ "$OUTPUT" == *"$1"* ]]; }
eq() { [[ "$1" == "$2" ]] || { echo "     expected '$2', got '$1'"; return 1; }; }
exit_is() { eq "$EXIT" "$1"; }

docker image inspect "$APP_IMAGE" >/dev/null 2>&1 || die "image $APP_IMAGE not found (see USAGE)"
docker image inspect "$MIGRATE_IMAGE" >/dev/null 2>&1 || die "image $MIGRATE_IMAGE not found (see USAGE)"
[[ -z "$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")" ]] \
  || die "containers already exist under project $PROJECT; remove them first (docker compose -p $PROJECT down -v)"
docker build -q -t "$TOOLS_IMAGE" -f "$ROOT/scripts/lib/restore-probe-tools.Dockerfile" "$ROOT/scripts/lib" >/dev/null \
  || die "could not build the tools image"
# ⚑ THE RELEASES NAME THE IMAGES WITH A TAG THAT IS NOT "latest". update.sh downloads a release's images
# with `docker compose pull`, which pulls a :latest image even under pull_policy: missing. The images
# built above are untagged (:latest) and exist only here, so the download would fail and every update
# would stop before its backup. Real releases pin a version tag and a digest.
PROBE_APP_REF="lesson3-goback-probe-app:probe"
PROBE_MIGRATE_REF="lesson3-goback-probe-migrate:probe"
docker tag "$APP_IMAGE" "$PROBE_APP_REF" || die "could not tag $APP_IMAGE"
docker tag "$MIGRATE_IMAGE" "$PROBE_MIGRATE_REF" || die "could not tag $MIGRATE_IMAGE"
POSTGRES_IMAGE="$(sed -n 's/^    image: \(postgres:.*\)$/\1/p' "$ROOT/deploy/online/compose.template.yaml")"
[[ -n "$POSTGRES_IMAGE" ]] || die "cannot find the Postgres image in the compose template"

# A real path (macOS /var → /private/var), so the daemon and the tools container agree on it.
SANDBOX="$(cd "$(mktemp -d)" && pwd -P)"
# The backup login (below) must reach the installation inside it, as on a server.
chmod 0755 "$SANDBOX"
INSTALL="$SANDBOX/lesson3"
GO_BACK_DIR="$SANDBOX/var/lesson3-update/go-back"
# ⚑ THE SCHOOL'S BACKUP LOGIN (review 2026-12-16): uid 1000 ("node" in the tools image) owns out/ops, .env
# and the disk backup folder, and may use Docker, as on a school server (its group gets the socket's
# group here, through this copy of the image's /etc/group). update.sh, run as root, takes its pre-update
# backup as that login.
BACKUP_UID=1000
socket_gid="$(docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$TOOLS_IMAGE" stat -c %g /var/run/docker.sock)" \
  || die "cannot read the Docker socket's group"
docker run --rm "$TOOLS_IMAGE" cat /etc/group | awk -F: -v OFS=: -v gid="$socket_gid" '
  $3 == gid { found = 1; $4 = ($4 == "" ? "node" : $4 ",node") } { print }
  END { if (!found) print "dockersocket:x:" gid ":node" }' >"$SANDBOX/etc-group" || die "cannot write the probe's /etc/group"
teardown() {
  T docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  # Files written by containers belong to root; remove them from inside one.
  docker run --rm -v "$SANDBOX:$SANDBOX" "$TOOLS_IMAGE" rm -rf "$SANDBOX" >/dev/null 2>&1 || true
  rm -rf "$SANDBOX" 2>/dev/null || true
  # Only the probe tags; the images themselves stay under their own names.
  docker image rm "$PROBE_APP_REF" "$PROBE_MIGRATE_REF" >/dev/null 2>&1 || true
}
trap teardown EXIT

# T <command…>: run in the tools container, in the installation folder, as root, as on a school server.
# --init so the script is not PID 1 (PID 1 ignores the SIGKILL the interruption test relies on).
T() {
  # T_ENV holds extra docker run options, split into words on purpose.
  # shellcheck disable=SC2086
  docker run --rm -i --init \
    -v /var/run/docker.sock:/var/run/docker.sock -v "$SANDBOX:$SANDBOX" -v "$ROOT:$ROOT:ro" -w "$INSTALL" \
    -v "$SANDBOX/etc-group:/etc/group:ro" \
    -e COMPOSE_PROJECT_NAME="$PROJECT" -e LESSON3_GO_BACK_DIR="$GO_BACK_DIR" \
    -e RESTORE_APP_WAIT_SECONDS=240 -e RESTORE_APP_POLL_SECONDS=1 \
    ${T_ENV:+$T_ENV} "$TOOLS_IMAGE" "$@"
}
dc() { T docker compose "$@"; }
sql() { dc exec -T postgres psql -U lesson3 -d "$1" -tAc "$2" 2>&1; }
# The app has no published port: the updater reaches it on the stack's own network.
ON_STACK="--network ${PROJECT}_default -e UPDATE_HEALTH_URL=http://app:3000/login"
run_update() { # ready-seconds version [extra docker run options]
  OUTPUT="$(T_ENV="$ON_STACK -e UPDATE_READY_SECONDS=$1 ${3:-}" \
    T bash "$INSTALL/update.sh" --bundle "$SANDBOX/updates/$2/lesson3-online-deploy.tar.gz" "$INSTALL" 2>&1)"; EXIT=$?
}
run_go_back() { # go-back.sh arguments… (GO_BACK_ENV: extra docker run options)
  OUTPUT="$(T_ENV="$ON_STACK -e UPDATE_READY_SECONDS=240 ${GO_BACK_ENV:-}" T bash "$INSTALL/go-back.sh" "$@" 2>&1)"; EXIT=$?
}
in_install() { T sh -c "$1" sh "${@:2}"; }
installed() { in_install 'tr -d "[:space:]" <VERSION'; }
status_result() { in_install 'sed -nE "s/.*\"result\":\"([^\"]*)\".*/\\1/p" out/ops/update/status.json'; }
copies() { in_install 'ls -A "$1" 2>/dev/null' "$GO_BACK_DIR"; }
plans() { sql lesson3 "SELECT string_agg(title, ' | ' ORDER BY title) FROM lesson_plans;"; }
# Only the good B sets PROBE_RELEASE in the app's environment.
app_release() { dc exec -T app printenv PROBE_RELEASE 2>/dev/null || echo none; }
# The bad B's app is a small server that fails /login only; release A's runs the image's own command.
app_partial() { dc exec -T app sh -c 'tr "\\0" " " </proc/1/cmdline' 2>/dev/null | grep -q partial-release; }
# The app's published port, as "127.0.0.1:<port>", or nothing.
app_port() { dc port app 3000 2>/dev/null; }
same_compose() { in_install 'cmp -s compose.yaml "$1"' "$SANDBOX/compose-$1.yaml"; }

# ⚑ "THE DATA IS IDENTICAL": every row of every table, compared as text. Left out, and only these:
# supporting_files_storage (a restored database always gets a fresh storage key, restore-db.sh says
# why; the files themselves are compared below), and the app's own bookkeeping it writes when it
# starts or is asked something: queued background jobs and rate-limit counters.
FINGERPRINT_SQL="SELECT string_agg(format(
    'SELECT %L || '' '' || coalesce(md5(string_agg(t::text, ''|'' ORDER BY t::text)), ''empty'') FROM public.%I t',
    c.relname, c.relname), ' UNION ALL ' ORDER BY c.relname) || ' ORDER BY 1'
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    AND c.relname NOT IN ('supporting_files_storage', 'rate_limit_counters')
    AND c.relname NOT LIKE 'payload\\_jobs%';"
fingerprint() { local query; query="$(sql lesson3 "$FINGERPRINT_SQL")" && sql lesson3 "$query"; }
same_data() { # expected fingerprint
  local now; now="$(fingerprint)"
  [[ "$now" == "$1" ]] && return 0
  echo "     tables that differ:"; diff <(printf '%s\n' "$1") <(printf '%s\n' "$now") | sed 's/^/     /'
  return 1
}
STORAGE_KEY_SQL='SELECT storage_key FROM supporting_files_storage;'
in_files() { # shell command, args… — run in the supporting-files directory of the app's volume
  dc run --rm --no-deps -T --entrypoint sh app -ec \
    'mkdir -p "$ARTIFACT_CACHE_DIR/supporting-files"; cd "$ARTIFACT_CACHE_DIR/supporting-files"; '"$1" sh "${@:2}"
}
supporting_bytes() { in_files 'cat "$1/probe.pdf"' "$(sql lesson3 "$STORAGE_KEY_SQL")"; }
app_booted() {
  local waited=0
  until dc exec -T app node -e \
    "fetch('http://localhost:3000/api/users/me').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))" \
    >/dev/null 2>&1; do
    (( waited < 240 )) || return 1
    sleep 1; waited=$((waited + 1))
  done
}
seed() { # title
  dc run --rm --no-deps -T -v "$SANDBOX/probe-seed.ts:/app/scripts/probe-seed.ts:ro" \
    -e PROBE_TITLE="$1" -e NODE_ENV=production migrate npx payload run scripts/probe-seed.ts >/dev/null 2>&1
}
# A restore keeps the database it replaced, refusing connections; read it for a moment.
read_kept() { # database sql
  sql postgres "ALTER DATABASE \"$1\" ALLOW_CONNECTIONS true;" >/dev/null
  sql "$1" "$2"
  sql postgres "ALTER DATABASE \"$1\" ALLOW_CONNECTIONS false;" >/dev/null
}
# Every second until killed: the app container's id, command and published ports; the first time the
# bad release's app runs, also what it answers on /login and on another page (proof that it works in part).
watch_app() { # log
  local line id
  while :; do
    while IFS= read -r line; do
      printf '%s\n' "$line" >>"$1"
      id="${line%%|*}"
      if [[ "$line" == *partial-release* && ! -s "$1.answers" ]]; then
        docker exec "$id" node -e 'Promise.all(["/login", "/admin/collections/lesson-plans"].map((p) =>
          fetch("http://127.0.0.1:3000" + p).then((r) => r.status))).then((s) => console.log(s.join(" ")))' >"$1.answers" 2>/dev/null || true
      fi
    done < <(docker ps --no-trunc --filter "label=com.docker.compose.project=$PROJECT" \
      --filter label=com.docker.compose.service=app --format '{{.ID}}|{{.Command}}|{{.Ports}}' 2>/dev/null)
    sleep 1
  done
}
# The account that owns out/ops on a school server (the backup login, BACKUP_UID above); the restore
# files must stay its own.
restore_files_owned() { # files not owned by the backup account, or nothing
  in_install 'find out/ops/.restore.lock out/ops/restore-journal.json out/ops/restore.log out/ops/restore-retained \
    ! -user "$1" 2>/dev/null; true' "$BACKUP_UID"
}
# What the backup login's browser jobs do with them: open the lock for writing, hard-link the journal.
as_backup_login() {
  docker run --rm --user "$BACKUP_UID:$BACKUP_UID" -v "$SANDBOX:$SANDBOX" -w "$INSTALL" "$TOOLS_IMAGE" sh -ec '
    exec 9>>out/ops/.restore.lock; flock -n 9
    mkdir -p out/ops/restore-retained
    ln out/ops/restore-journal.json out/ops/restore-retained/probe-link.json
    rm out/ops/restore-retained/probe-link.json' >/dev/null 2>&1
}
journal_key() { in_install 'sed -n "s/^  \"$1\": \"\\(.*\\)\",\\{0,1\\}\$/\\1/p" out/ops/restore-journal.json' "$1"; }

# ─── Release fixtures ────────────────────────────────────────────────────────────────────────────────
# compose.yaml for a probe release: this project's name, a random port on 127.0.0.1 only (so a new
# version's port, or its absence, can be seen), the probe images (tagged, see above), and
# pull_policy: missing, so the updater's image download finds them already here.
probe_compose() { # a | bad | good
  sed -E \
    -e "s#^name: lesson3\$#name: $PROJECT#" \
    -e "s#image: ghcr.io/james-beep-boop/lesson3-migrate:.*#image: $PROBE_MIGRATE_REF#" \
    -e "s#image: ghcr.io/james-beep-boop/lesson3-app:.*#image: $PROBE_APP_REF#" \
    -e 's#- "[^" ]*:3000"#- "127.0.0.1::3000"#' -e '/- "127\.0\.0\.1:13001:13001"/d' \
    "$ROOT/deploy/online/compose.template.yaml" |
    awk -v variant="$1" -v pg="$POSTGRES_IMAGE" '
      /^  [a-z]+:$/ { service = $1 }
      variant == "bad" && service == "migrate:" && /^    image: / { print "    image: " pg; print "    pull_policy: missing"; next }
      variant == "bad" && service == "migrate:" && /^    command: / {
        print "    command: [\"psql\", \"-v\", \"ON_ERROR_STOP=1\", \"-d\", \"postgresql://lesson3:probe_password@postgres:5432/lesson3\", \"-c\", \"CREATE TABLE bad_release_probe (ran_at timestamptz DEFAULT now()); INSERT INTO bad_release_probe DEFAULT VALUES; UPDATE lesson_plans SET title = title || '"'"' (changed by the bad release)'"'"'; ALTER TABLE supporting_files_storage ALTER COLUMN storage_key TYPE text;\"]"
        next
      }
      { print }
      /^    image: / { print "    pull_policy: missing" }
      variant == "bad" && service == "app:" && /^    image: / { print "    entrypoint: [\"node\", \"-e\", \"require(`http`).createServer((q, s) => { s.statusCode = q.url.startsWith(`/login`) ? 500 : 200; s.end(`partial-release`) }).listen(3000)\"]" }
      variant == "good" && /^      SCHOOL_INCOMING_DIR: / { print "      PROBE_RELEASE: good" }
    '
}
say "sandbox $SANDBOX"
mkdir -p "$SANDBOX/keys" "$SANDBOX/updates"
for variant in a bad good; do probe_compose "$variant" >"$SANDBOX/compose-$variant.yaml"; done
grep -q "^name: $PROJECT\$" "$SANDBOX/compose-a.yaml" || die "probe compose did not take the probe project name"
if grep -q '3001' "$SANDBOX/compose-a.yaml" || ! grep -q '"127.0.0.1::3000"' "$SANDBOX/compose-a.yaml"; then
  die "probe compose must publish a random port on 127.0.0.1 only"
fi
grep -q 'bad_release_probe' "$SANDBOX/compose-bad.yaml" || die "the bad release fixture has no migration"
grep -q 'PROBE_RELEASE: good' "$SANDBOX/compose-good.yaml" || die "the good release fixture has no marker"
# Every image must carry a tag other than "latest", or the updater's download step tries to pull it.
while IFS= read -r image; do
  tag="${image%%@*}"; tag="${tag##*/}"
  [[ "$tag" == *:* && "${tag##*:}" != latest ]] \
    || die "probe image '$image' has no version tag; docker compose pull would try to download it"
done < <(sed -nE 's/^    image: //p' "$SANDBOX"/compose-{a,bad,good}.yaml)

# A throwaway signing key stands in for ARES's: the installation trusts it and every bundle is signed with it.
T ssh-keygen -q -t ed25519 -N '' -C 'go-back probe only' -f "$SANDBOX/keys/signer" || die "could not make a signing key"
printf 'ares-lesson3 namespaces="lesson3-update" %s\n' "$(cut -d' ' -f1,2 "$SANDBOX/keys/signer.pub")" \
  >"$SANDBOX/keys/update-signers"
# build_release version variant — the real bundle builder, then the probe compose and signer, signed.
build_release() {
  T bash -ec '
    version="$1" variant="$2" sandbox="$3" root="$4" zero="sha256:$(printf "%064d" 0)"
    work="$sandbox/build/$version"; out="$sandbox/updates/$version"
    mkdir -p "$work" "$out"
    bash "$root/scripts/build-local-deploy-bundle.sh" "$version" "$work" "$zero" "$zero" >/dev/null
    tar -C "$work" -xzf "$work/lesson3-online-deploy.tar.gz"
    cp "$sandbox/compose-$variant.yaml" "$work/lesson3-deploy/compose.yaml"
    cp "$sandbox/keys/update-signers" "$work/lesson3-deploy/update-signers"
    tar -C "$work" -czf "$out/lesson3-online-deploy.tar.gz" lesson3-deploy
    (cd "$out" && sha256sum lesson3-online-deploy.tar.gz >lesson3-online-deploy.tar.gz.sha256)
    ssh-keygen -q -Y sign -f "$sandbox/keys/signer" -n lesson3-update "$out/lesson3-online-deploy.tar.gz"
  ' bash "$1" "$2" "$SANDBOX" "$ROOT"
}
build_release "$A" a || die "could not build release A"
build_release "$BAD" bad || die "could not build the bad release"
build_release "$GOOD" good || die "could not build the good release"

# ─── Install release A, with data ────────────────────────────────────────────────────────────────────
T age-keygen -o "$SANDBOX/keys/identity" 2>/dev/null
RECIPIENT="$(T age-keygen -y "$SANDBOX/keys/identity")"
cat >"$SANDBOX/env.overrides" <<EOF
DATABASE_URI=postgres://lesson3:probe_password@postgres:5432/lesson3
POSTGRES_PASSWORD=probe_password
PAYLOAD_SECRET=go_back_probe_only_throwaway_secret
JOBS_AUTORUN_CRON=0 0 1 1 *
BACKUP_AGE_RECIPIENT=$RECIPIENT
BACKUP_DISK_DIR=$SANDBOX/disk-backups
BACKUP_RCLONE_REMOTE=
SCHOOL_INCOMING_DIR=$SANDBOX/incoming
EOF
T bash -ec '
  mkdir -p "$2"
  tar -C "$1/build/v9.0.0" -cf - lesson3-deploy | tar -C "$2" --strip-components=1 -xf -
  keys="$(sed -nE "s/^([A-Z][A-Z0-9_]*)=.*/\\1/p" "$1/env.overrides" | paste -sd "|")"
  { grep -vE "^($keys)=" "$2/.env.example"; cat "$1/env.overrides"; } >"$2/.env"
  chmod 0600 "$2/.env"
' bash "$SANDBOX" "$INSTALL" || die "could not lay out release A"
check "release A is installed with the probe compose and the throwaway signer" eq \
  "$(installed) $(same_compose a && echo same) $(in_install 'cmp -s update-signers "$1" && echo trusted' "$SANDBOX/keys/update-signers")" \
  "$A same trusted"

cat >"$SANDBOX/probe-seed.ts" <<'EOF'
// One lesson plan with an Official version, plus (first time only) a Site Administrator.
import config from '@payload-config'
import { getPayload } from 'payload'
import { createUserVerified, minimalBundleContent } from '../tests/helpers/fixtures'

const payload = await getPayload({ config })
const title = process.env.PROBE_TITLE || 'Probe plan'
const find = async (collection: 'subjects' | 'subject-grades', where: object, data: object) =>
  (await payload.find({ collection, where: where as never, limit: 1, overrideAccess: true })).docs[0] ??
  (await payload.create({ collection, data: data as never, overrideAccess: true }))
const subject = await find('subjects', { name: { equals: 'Biology' } }, { name: 'Biology' })
const sg = await find('subject-grades', { subject: { equals: subject.id } }, { subject: subject.id, grade: 10 })
if ((await payload.count({ collection: 'users' })).totalDocs === 0) {
  await createUserVerified(payload, {
    name: 'Probe admin', email: 'probe-admin@go-back.test', password: 'probe-only-1234', roles: ['siteAdmin'],
  } as never)
}
const plan = await payload.create({ collection: 'lesson-plans', data: { title, subjectGrade: sg.id }, overrideAccess: true })
const content = minimalBundleContent()
const version = await payload.create({
  collection: 'lesson-bundle-versions',
  data: { lessonPlan: plan.id, subjectGrade: sg.id, semver: '1.0.0', title: `${title} v1.0.0`, ...content,
    meta: { ...content.meta, subject: 'Biology', grade: 10, substrand_name: title } } as never,
  overrideAccess: true,
})
await payload.update({ collection: 'lesson-plans', id: plan.id, data: { officialVersion: version.id }, overrideAccess: true })
process.exit(0)
EOF

say "stack up on release $A (postgres, gotenberg, migrate, app)"
up_or_die "postgres did not start" dc up -d --wait postgres
up_or_die "gotenberg did not start" dc up -d gotenberg
dc run --rm --no-deps -T migrate >/dev/null 2>&1 || die "initial migrate failed"
seed "Probe plan A" || die "seeding plan A failed"
sql lesson3 "INSERT INTO supporting_files (title, lesson_plan_id, kind, filename, filesize, uid, origin_installation)
SELECT 'Probe file', id, 'quick-check', 'probe.pdf', 14, gen_random_uuid()::text,
  (SELECT installation_id FROM system_settings ORDER BY id LIMIT 1) FROM lesson_plans;" >/dev/null
in_files 'mkdir -p "$1"; printf "%s" "supporting PDF" >"$1/probe.pdf"' "$(sql lesson3 "$STORAGE_KEY_SQL")" >/dev/null \
  || die "supporting file seed failed"
up_or_die "app did not start" dc up -d app
app_booted || die "release A did not boot"
check "release A holds plan A and its supporting file" eq "$(plans) / $(supporting_bytes)" "Probe plan A / supporting PDF"

check "release A is open on its port" eq "$(app_port | sed -E 's/:[0-9]+$//')" 127.0.0.1
# ⚑ R7 (review 2026-12-16): .env.example names the school's real incoming folder (/srv/lesson3/incoming).
# The probe's app must bind no host folder outside its sandbox: not a school's, and none left behind.
host_mounts_outside() {
  docker inspect --format '{{range .Mounts}}{{if eq .Type "bind"}}{{println .Source}}{{end}}{{end}}' \
    "$(dc ps -q app)" | grep -v -e '^$' -e "^$SANDBOX/" || true
}
check "the app binds no host folder outside the sandbox" eq "$(host_mounts_outside)" ""

# ─── 1. A bad release goes back by itself ───────────────────────────────────────────────────────────
say "update to the bad release $BAD: its migration runs, its app fails /login and answers everything else"
BEFORE_BAD="$(fingerprint)"
[[ "$BEFORE_BAD" == *lesson_plans* ]] || die "could not take the data fingerprint: $BEFORE_BAD"
# On a school server out/ops belongs to the backup login, whose browser jobs use the restore files; so do
# .env and the disk backup folder (deploy/school/first-start.sh).
in_install 'chown -R "$1:$1" out/ops .env && mkdir -p "$2" && chown "$1:$1" "$2"' "$BACKUP_UID" "$SANDBOX/disk-backups" \
  || die "could not give out/ops, .env and the disk backup folder to the backup account"
check "the tools image can switch to the backup login (runuser)" eq \
  "$(in_install 'command -v runuser >/dev/null && stat -c %U out/ops')" node
# ⚑ A power cut inside the restore that goes back: restore-db.sh dies right after the swap, so the
# updater stops and says so. The same command then carries on (restore-db.sh --resume) to the end.
watch_app "$SANDBOX/watch.log" &
WATCHER=$!
run_update 60 "$BAD" "-e RESTORE_TEST_INTERRUPT_AFTER=swapped"
kill "$WATCHER" 2>/dev/null; wait "$WATCHER" 2>/dev/null
# ⚑ R2: users must not reach a new version before it has answered, or going back would lose their work.
check "[partial] the bad release's app ran during the update" grep -q partial-release "$SANDBOX/watch.log"
check "[partial] and worked in part: /login failed, another page answered" eq "$(cat "$SANDBOX/watch.log.answers" 2>/dev/null)" "500 200"
check "[partial] but never had a published port, so nobody could save work on it" eq \
  "$(grep partial-release "$SANDBOX/watch.log" | grep -c -- '->' || true)" 0
check "[cut] the updater stops when the restore that goes back is cut off" exit_is 1
check "[cut] and says going back did not finish, to call ARES, and that the same command carries on" \
  has "going back to version $A did not finish"
check "[cut] the update is still pending in a going-back step" eq \
  "$(in_install 'cat .update-pending/phase')" restoring
check "[cut] the go-back copy is kept" eq "$(copies | wc -l | tr -d ' ')" 1
check "[cut] the restore journal stopped after the swap" eq "$(journal_key state)" swapped
check "[cut] the bad release's migration really ran on the database it left" eq \
  "$(read_kept "$(journal_key previous)" 'SELECT count(*) FROM bad_release_probe;')" 1
check "[cut] the restore files are still the backup account's" eq "$(restore_files_owned)" ""
# ⚑ R5 (review 2026-12-17): the bad release also changed how its database records its files folder, in a
# way release A cannot read. Going back must not depend on that: it goes on, and keeps those files.
check "[cut] going back did not depend on the bad release's files layout" has "its database and files are kept as they are"
check "[cut] the bad release's changed files layout is in the database it left" eq \
  "$(read_kept "$(journal_key previous)" "SELECT data_type FROM information_schema.columns WHERE table_name = 'supporting_files_storage' AND column_name = 'storage_key';")" text
# ⚑ R3 (review 2026-12-16): the update ran as root; its encrypted backup ran as the backup login.
check "[cut] the pre-update backup was taken as the backup login" has "taking encrypted pre-migration backup as node"
check "[cut] and its files belong to the backup login" eq \
  "$(in_install 'n="$(find "$1" -type f -name "*premigrate*" | wc -l)"; o="$(find "$1" -type f ! -user "$2" | wc -l)"; echo "$((n > 0)) $o"' \
    "$SANDBOX/disk-backups" "$BACKUP_UID")" "1 0"

run_update 60 "$BAD"
check "the same update command carries on going back (exit 3)" exit_is 3
check "and says version $BAD did not start and it went back to $A" \
  has "version $BAD did not start, so Content Manager went back to version $A. Nothing was lost."
check "release A is installed again (VERSION and compose.yaml)" eq "$(installed) $(same_compose a && echo same)" "$A same"
check "the status says went-back" eq "$(status_result)" went-back
check "the app of release A answers" app_booted
check "the app is release A's, not the bad release's" eq "$(app_release) $(app_partial && echo partial || echo real)" "none real"
check "release A is open on its port again" eq "$(app_port | sed -E 's/:[0-9]+$//')" 127.0.0.1
# ⚑ R1: going back ran the restore as root; the backup login must still be able to use its files.
check "the restore lock, journal and log are the backup account's" eq "$(restore_files_owned)" ""
check "the backup login can take the restore lock and keep the journal" as_backup_login
check "the data is identical to before the update" same_data "$BEFORE_BAD"
check "the bad release's table is not in the database" eq \
  "$(sql lesson3 "SELECT to_regclass('public.bad_release_probe') IS NULL;")" t
check "the supporting file is back" eq "$(supporting_bytes)" "supporting PDF"
check "the restore journal is accepted and marked as a go-back" eq "$(journal_key state) $(journal_key goBack)" "accepted 1"
check "the database the bad release changed is kept for a technician" eq \
  "$(read_kept "$(journal_key previous)" "SELECT count(*) FROM bad_release_probe;")" 1
# The copy stays until a later update succeeds: it is still the one copy that needs no password.
check "the go-back copy is kept after going back" eq "$(copies | wc -l | tr -d ' ')" 1
check "no update is pending, and the attempt is recorded as went-back" eq \
  "$(in_install 'test ! -e .update-pending && ls -d releases/*.went-back-* | sed "s#.*/##; s#-[0-9TZ]*\$##"')" \
  "$A-to-$BAD.went-back"
check "no receipt offers a deliberate go-back" eq "$(in_install 'test -e out/ops/update/previous.json && echo yes || echo no')" no

# ─── 2. A good release, its private copy, and a deliberate go-back ──────────────────────────────────
# ⚑ R7 (review 2026-12-15): the copy is root's alone, so a go-back folder another account owns is refused
# before anything changes (here the backup login's, mode 0700 all the same).
say "a go-back folder that another account owns"
in_install 'chown "$2" "$1"' "$GO_BACK_DIR" "$BACKUP_UID" || die "could not give the go-back folder away"
run_update 240 "$GOOD"
in_install 'chown 0:0 "$1"' "$GO_BACK_DIR" || die "could not take the go-back folder back"
check "an update refuses a go-back folder that root does not own" exit_is 1
check "and says so, and that nothing was changed" has "only root can open (owner root, mode 0700). Nothing was changed."
check "release A still runs, open on its port" eq "$(installed) $(app_release) $(app_port | sed -E 's/:[0-9]+$//')" "$A none 127.0.0.1"

say "update to the good release $GOOD"
BEFORE_GOOD="$(fingerprint)"
run_update 240 "$GOOD"
check "the good update succeeds" exit_is 0
check "release $GOOD is installed and runs" eq "$(installed) $(app_release)" "$GOOD good"
check "release $GOOD was opened on its port once it answered" eq "$(app_port | sed -E 's/:[0-9]+$//')" 127.0.0.1
check "the private Compose file of its first start is gone" eq "$(in_install 'ls -A .update-private-compose.yaml* 2>/dev/null; true')" ""
check "the updater says how to go back on purpose" has "$INSTALL/go-back.sh"
COPY="$(in_install 'sed -nE "s/.*\"goBack\":\"([^\"]*)\".*/\\1/p" out/ops/update/previous.json')"
check "the receipt records the go-back copy, and the bad attempt's copy is retired" eq "$(copies)" "${COPY##*/}"
check "the receipt records when the app stopped for the copy" eq \
  "$(in_install 'sed -nE "s/.*\"goBackAt\":\"([0-9T:Z-]*)\".*/ok/p" out/ops/update/previous.json')" ok
check "the go-back folder is 0700 and the copy 0600, both root's" eq \
  "$(in_install 'stat -c "%u %a" "$1" "$2" | paste -sd " "' "$GO_BACK_DIR" "$COPY")" "0 700 0 600"
check "the copy holds a plain dump and the supporting files" eq \
  "$(in_install 'tar -tf "$1" | paste -sd " "' "$COPY")" "database.dump supporting-files.tar"
check "the copy holds the supporting file" eq \
  "$(in_install 'tar -xOf "$1" supporting-files.tar | tar -tf - | grep -c "probe.pdf$"' "$COPY")" 1

seed "Probe plan C (after the update)" || die "could not add work after the update"
check "work saved after the update is there" eq "$(plans)" "Probe plan A | Probe plan C (after the update)"

say "go-back.sh without the confirmation word"
run_go_back
check "without --confirm it stops (exit 1)" exit_is 1
check "it says when the update was made" has "The update to version $GOOD was made on"
check "it warns that work saved since then will be lost" has "WORK SAVED SINCE THEN WILL BE LOST"
check "it says nothing was changed and how to go back" has "Nothing was changed. To go back, run: $INSTALL/go-back.sh --confirm GO-BACK"
check "nothing changed: version, app, work and copy" eq \
  "$(installed) $(app_release) $(copies) $(in_install 'test -e .go-back-pending && echo pending || echo none')" \
  "$GOOD good ${COPY##*/} none"
check "nothing changed: the work saved after the update" eq "$(plans)" "Probe plan A | Probe plan C (after the update)"
run_go_back --confirm yes
check "a wrong confirmation word also changes nothing" eq "$EXIT $(installed) $(copies)" "1 $GOOD ${COPY##*/}"

say "go-back.sh --confirm GO-BACK, cut off after the restore finished and before its files were given back"
# ⚑ R5 (review 2026-12-15): the restore ran as root and wrote its journal "accepted"; a power cut then
# stops go-back.sh before it gives the restore files back to the backup login. The same command must
# still give them back, although the restore itself needs nothing more.
GO_BACK_ENV="-e UPDATE_TEST_INTERRUPT_AFTER=restore-returned" run_go_back --confirm GO-BACK
check "[cut] go-back.sh stopped dead right after the restore" exit_is 137
check "[cut] the restore had finished" eq "$(journal_key state) $(journal_key goBack)" "accepted 1"
check "[cut] and its journal was still root's" eq "$(in_install 'stat -c %u out/ops/restore-journal.json')" 0
run_go_back --confirm GO-BACK
check "going back succeeds" exit_is 0
check "and says so" has "Content Manager went back to version $A."
check "release A is installed again (VERSION and compose.yaml)" eq "$(installed) $(same_compose a && echo same)" "$A same"
check "release A's app answers" app_booted
check "the app is release A's" eq "$(app_release)" none
check "the data is the data from before the update" same_data "$BEFORE_GOOD"
check "work saved after the update is no longer shown" eq "$(plans)" "Probe plan A"
check "the supporting file is back" eq "$(supporting_bytes)" "supporting PDF"
check "the status says went-back, from go-back.sh" eq \
  "$(status_result) $(in_install 'grep -c "\"source\":\"go-back\"" out/ops/update/status.json')" "went-back 1"
check "the receipt and the go-back record are gone; the copy stays until a later update" eq \
  "$(copies)$(in_install 'ls -d out/ops/update/previous.json .go-back-pending .go-back-finished.* 2>/dev/null')" "${COPY##*/}"
check "the restore files are still the backup account's, also the earlier go-back's journal" eq "$(restore_files_owned)" ""
check "the backup login can still take the restore lock and keep the journal" as_backup_login
check "the work saved after the update is kept for a technician" eq \
  "$(read_kept "$(journal_key previous)" "SELECT count(*) FROM lesson_plans WHERE title LIKE 'Probe plan C%';")" 1
run_go_back --confirm GO-BACK
check "a second go-back is refused: there is nothing to go back to" eq \
  "$EXIT $(installed)" "1 $A"
check "and says so plainly" has "There is no previous version to go back to. Nothing was changed."

say "the same update can be made again"
run_update 240 "$GOOD"
check "updating to $GOOD again succeeds" eq "$EXIT $(installed) $(app_release)" "0 $GOOD good"
check "with a new go-back copy, the only one" eq "$(copies | wc -l | tr -d ' ')" 1

echo "update go-back (stack): $pass passed, $fail failed"
[[ "$fail" -eq 0 ]]
