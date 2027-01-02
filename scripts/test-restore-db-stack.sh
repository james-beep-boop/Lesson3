#!/usr/bin/env bash
#
# The live-replacement restore (design A1) against a REAL, isolated stack: Postgres 16.16, the migrate
# and app images, and Gotenberg, laid out like a release-bundle installation in a throwaway directory.
# Nothing is stubbed below the scripts' own process: the renames, the terminations, the migrations, the
# Local API read and the DOCX/PDF render all happen for real.
#
# ⚑ NEVER A LIVE INSTALLATION. Everything runs under its own Compose project (lesson3-restore-probe)
# with its own volumes and no published ports (but for one check of who can reach the school key's port,
# which publishes random ones for a few seconds), from a sandbox with its own .env, compose file, keys and
# backup directory. The project name is written into the sandbox's compose file AND passed in the
# environment, and the script refuses to start if anything already runs under that name.
#
# The ops scripts run in a small tools image (scripts/lib/restore-probe-tools.Dockerfile: bash 5,
# docker compose, age, rclone) against the host's Docker daemon, so a Mac with bash 3.2 and no age
# runs them the way an Ubuntu server does.
#
# USAGE (from anywhere; images are built from this checkout's app/ first, one at a time):
#   docker build --target builder -t lesson3-restore-probe-migrate ./app
#   docker build -t lesson3-restore-probe-app ./app
#   scripts/test-restore-db-stack.sh
# Override the images with RESTORE_PROBE_APP_IMAGE / RESTORE_PROBE_MIGRATE_IMAGE (CI reuses its own).
#
# RESTORE_PROBE_PART=1 or 2 runs the shared setup (and its checks) and then only that part's scenarios;
# unset, every scenario runs. CI runs the two parts as parallel jobs. Each scenario after the setup ends
# with live holding both plans and no open journal, which is the state the next part starts from, so
# the split changes when a scenario runs, never what it checks. Keep that true when adding one.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="lesson3-restore-probe"
APP_IMAGE="${RESTORE_PROBE_APP_IMAGE:-lesson3-restore-probe-app}"
MIGRATE_IMAGE="${RESTORE_PROBE_MIGRATE_IMAGE:-lesson3-restore-probe-migrate}"
TOOLS_IMAGE="lesson3-restore-probe-tools"
PART="${RESTORE_PROBE_PART:-all}"
pass=0 fail=0
OUTPUT="" EXIT=0

say() { echo "── $*"; }
die() { echo "test-restore-db-stack: ERROR: $*" >&2; exit 1; }
# up_or_die message command…: run a stack start quietly; on failure show what Compose said, then die.
up_or_die() {
  local message="$1" out; shift
  out="$("$@" 2>&1)" && return 0
  printf '%s\n' "$out" | tail -n 40 | sed 's/^/     /' >&2
  die "$message"
}

[[ "$PART" == all || "$PART" == 1 || "$PART" == 2 ]] || die "RESTORE_PROBE_PART must be 1, 2 or unset (got '$PART')"
in_part() { [[ "$PART" == all || "$PART" == "$1" ]]; }

docker image inspect "$APP_IMAGE" >/dev/null 2>&1 || die "image $APP_IMAGE not found (see USAGE)"
docker image inspect "$MIGRATE_IMAGE" >/dev/null 2>&1 || die "image $MIGRATE_IMAGE not found (see USAGE)"
# A second installation (its own Postgres cluster and file volume) stands in for a second school site.
PROJECT2="$PROJECT-site2"
NOTES_STORE="$PROJECT-notes-store"
for p in "$PROJECT" "$PROJECT2"; do
  [[ -z "$(docker ps -aq --filter "label=com.docker.compose.project=$p")" ]] \
    || die "containers already exist under project $p; remove them first (docker compose -p $p down -v)"
done
docker build -q -t "$TOOLS_IMAGE" -f "$ROOT/scripts/lib/restore-probe-tools.Dockerfile" "$ROOT/scripts/lib" >/dev/null \
  || die "could not build the tools image"

# A real path (macOS /var → /private/var), so the daemon and the tools container agree on it.
SANDBOX="$(cd "$(mktemp -d)" && pwd -P)"
teardown() {
  docker rm -f "$PROJECT-setup-tools" >/dev/null 2>&1 || true
  docker rm -f "$NOTES_STORE" >/dev/null 2>&1 || true
  T docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$TOOLS_IMAGE" \
    docker compose -p "$PROJECT2" down -v --remove-orphans >/dev/null 2>&1 || true
  # Files written by containers may belong to other users; remove them from inside one.
  docker run --rm -v "$SANDBOX:$SANDBOX" "$TOOLS_IMAGE" rm -rf "$SANDBOX" >/dev/null 2>&1 || true
  rm -rf "$SANDBOX" 2>/dev/null || true
}
trap teardown EXIT

# T <command…>: run in the tools container, in the sandbox, as the installation's operator would.
# --init so the script is not PID 1 (PID 1 ignores the SIGKILL the interruption tests rely on).
T() {
  docker run --rm -i --init \
    -v /var/run/docker.sock:/var/run/docker.sock -v "$SANDBOX:$SANDBOX" -w "$SANDBOX" \
    -e COMPOSE_PROJECT_NAME="$PROJECT" -e RCLONE_CONFIG_PROBE_TYPE=local \
    -e AGE_IDENTITY="$SANDBOX/keys/identity" -e RESTORE_APP_WAIT_SECONDS=240 -e RESTORE_APP_POLL_SECONDS=1 \
    ${T_ENV:+$T_ENV} "$TOOLS_IMAGE" "$@"
}
dc() { T docker compose "$@"; }
sql() { dc exec -T postgres psql -U lesson3 -d "$1" "${@:3}" -tAc "$2" 2>&1; }
restore() { # stdin-answer args… — runs restore-db.sh, captures OUTPUT and EXIT
  OUTPUT="$(printf '%s\n' "$1" | T bash scripts/restore-db.sh "${@:2}" 2>&1)"; EXIT=$?
}
check() {
  local name="$1"; shift
  if "$@"; then pass=$((pass + 1)); echo "ok   $name"
  else fail=$((fail + 1)); echo "FAIL $name"; printf '%s\n' "$OUTPUT" | tail -n 40 | sed 's/^/     /'; fi
}
has() { [[ "$OUTPUT" == *"$1"* ]]; }
ok_exit() { [[ "$EXIT" -eq 0 ]]; }
bad_exit() { [[ "$EXIT" -ne 0 ]]; }
eq() { [[ "$1" == "$2" ]] || { echo "     expected '$2', got '$1'"; return 1; }; }
state() { sed -n 's/^  "state": "\(.*\)",$/\1/p' "$SANDBOX/out/ops/restore-journal.json" 2>/dev/null; }
jkey() { sed -n "s/^  \"$1\": \"\\(.*\\)\",\\{0,1\\}\$/\\1/p" "$SANDBOX/out/ops/restore-journal.json" 2>/dev/null; }
bad_lock_message() { [[ "$OUTPUT" != *"another restore-db.sh is running"* ]]; }
no_journal() { [[ ! -f "$SANDBOX/out/ops/restore-journal.json" ]]; }
count_blocked() { # db sql — read a database that refuses connections, then refuse them again
  sql postgres "ALTER DATABASE \"$1\" ALLOW_CONNECTIONS true;" >/dev/null
  sql "$1" "$2"
  sql postgres "ALTER DATABASE \"$1\" ALLOW_CONNECTIONS false;" >/dev/null
}
plans() { sql lesson3 "SELECT count(*) FROM lesson_plans;"; }
dbs() { sql postgres "SELECT string_agg(datname, ' ' ORDER BY datname) FROM pg_database WHERE datname LIKE 'lesson3%';"; }
seed() { # title
  dc run --rm --no-deps -T -v "$SANDBOX/probe-seed.ts:/app/scripts/probe-seed.ts:ro" \
    -e PROBE_TITLE="$1" -e NODE_ENV=production migrate npx payload run scripts/probe-seed.ts >/dev/null 2>&1
}

# ─── Sandbox: a bundle-shaped installation ───────────────────────────────────────────────────────────
say "sandbox $SANDBOX"
mkdir -p "$SANDBOX/scripts/lib" "$SANDBOX/out/ops" "$SANDBOX/out/resource-library" "$SANDBOX/keys" "$SANDBOX/backups"
cp "$ROOT/scripts/restore-db.sh" "$ROOT/scripts/backup-db.sh" "$ROOT/scripts/lib.sh" "$SANDBOX/scripts/"
cp "$ROOT/scripts/lib/backup-"*.sh "$SANDBOX/scripts/lib/"
cp "$ROOT/scripts/setup-school-backups.sh" "$SANDBOX/scripts/"
mkdir -p "$SANDBOX/scripts/vendor"
cp "$ROOT/scripts/vendor/eff_large_wordlist.txt" "$SANDBOX/scripts/vendor/"
cp "$ROOT/scripts/lib/setup-school-backups-probe.mjs" "$SANDBOX/scripts/lib/"
echo "v0.0.0-probe" >"$SANDBOX/VERSION"
sed -E \
  -e "s#^name: lesson3\$#name: $PROJECT#" \
  -e "s#image: ghcr.io/james-beep-boop/lesson3-migrate:.*#image: $MIGRATE_IMAGE#" \
  -e "s#image: ghcr.io/james-beep-boop/lesson3-app:.*#image: $APP_IMAGE#" \
  -e '/^    ports:$/d' -e '/- "[^" ]*:3000"/d' -e '/- "127\.0\.0\.1:13001:13001"/d' \
  "$ROOT/deploy/online/compose.template.yaml" >"$SANDBOX/compose.yaml"
grep -q "^name: $PROJECT\$" "$SANDBOX/compose.yaml" || die "sandbox compose did not take the probe project name"
! grep -q '3001' "$SANDBOX/compose.yaml" || die "sandbox compose still publishes a port"

T age-keygen -o "$SANDBOX/keys/identity" 2>/dev/null
T age-keygen -o "$SANDBOX/keys/wrong" 2>/dev/null
RECIPIENT="$(T age-keygen -y "$SANDBOX/keys/identity")"
cat >"$SANDBOX/.env" <<EOF
DATABASE_URI=postgres://lesson3:probe_password@postgres:5432/lesson3
POSTGRES_PASSWORD=probe_password
PAYLOAD_SECRET=restore_probe_only_throwaway_secret
NODE_ENV=production
BACKUP_BROWSER_CONTROL=1
ADMIN_URL=http://localhost:3001
SERVER_URL=
GOTENBERG_URL=http://gotenberg:3000
GOTENBERG_TIMEOUT_MS=120000
ARTIFACT_CACHE_DIR=/var/cache/lesson3
JOBS_AUTORUN_CRON=0 0 1 1 *
BACKUP_AGE_RECIPIENT=$RECIPIENT
BACKUP_DISK_DIR=$SANDBOX/disk-backups
BACKUP_RCLONE_REMOTE=probe:$SANDBOX/backups
EOF

cat >"$SANDBOX/probe-seed.ts" <<'EOF'
// One lesson plan with an Official version, plus (first time only) a Site Administrator.
import config from '@payload-config'
import { getPayload } from 'payload'
import { createUserVerified, minimalBundleContent } from '../tests/helpers/fixtures'
import { drawnHandout } from '../tests/helpers/drawnHandout'
import { pilotDeckSpec } from '../tests/helpers/pilotDeckSpec'
import { storeDeckAids, storeDeckSpec } from '../src/decks/storage'

const payload = await getPayload({ config })
const title = process.env.PROBE_TITLE || 'Probe plan'
const find = async (collection: 'subjects' | 'subject-grades', where: object, data: object) =>
  (await payload.find({ collection, where: where as never, limit: 1, overrideAccess: true })).docs[0] ??
  (await payload.create({ collection, data: data as never, overrideAccess: true }))
const subject = await find('subjects', { name: { equals: 'Biology' } }, { name: 'Biology' })
const sg = await find('subject-grades', { subject: { equals: subject.id } }, { subject: subject.id, grade: 10 })
if ((await payload.count({ collection: 'users' })).totalDocs === 0) {
  await createUserVerified(payload, {
    name: 'Probe admin', email: 'probe-admin@restore.test', password: 'probe-only-1234', roles: ['siteAdmin'],
  } as never)
}
const unitId = 'ARES-U-00000606'
const lessonId = 'ARES-L-00000606'
const identified = title === 'Probe plan A'
const plan = await payload.create({ collection: 'lesson-plans', data: { title, subjectGrade: sg.id,
  ...(identified ? { aresUnitId: unitId, aresLessons: [{ lessonId }] } : {}) }, overrideAccess: true })
const content = minimalBundleContent()
const version = await payload.create({
  collection: 'lesson-bundle-versions',
  data: { lessonPlan: plan.id, subjectGrade: sg.id, semver: '1.0.0', title: `${title} v1.0.0`, ...content,
    meta: { ...content.meta, subject: 'Biology', grade: 10, substrand_name: title,
      ...(identified ? { unitId } : {}) },
    lessons: content.lessons.map((lesson) => ({ ...lesson, ...(identified ? { lessonId } : {}) })) } as never,
  overrideAccess: true,
})
await payload.update({ collection: 'lesson-plans', id: plan.id, data: { officialVersion: version.id }, overrideAccess: true })
if (identified) {
  const deck = await payload.create({ collection: 'decks', data: {
    title: 'Probe handout presentation', lessonPlan: plan.id, subjectGrade: sg.id,
    lessonNumber: 1, substrandId: content.meta.substrand_id, importFingerprint: 'probe-handout',
  }, overrideAccess: true })
  const saved = await payload.create({ collection: 'deck-versions', data: {
    deck: deck.id, subjectGrade: sg.id, semver: '1.0.0',
    spec: storeDeckSpec(pilotDeckSpec()), ...storeDeckAids(drawnHandout),
  } as never, overrideAccess: true })
  await payload.update({ collection: 'decks', id: deck.id, data: { officialVersion: saved.id }, overrideAccess: true })
}
process.exit(0)
EOF

cat >"$SANDBOX/probe-replaced.ts" <<'EOF'
// Issue 770: on a restored database, who can see plan A's replaced version (the [replaced] checks).
import config from '@payload-config'
import { createLocalReq, getPayload } from 'payload'
import { listReplacedItems } from '../src/lib/replacedItems'
import { createUserVerified } from '../tests/helpers/fixtures'

const payload = await getPayload({ config })
const read = { depth: 0, pagination: false, overrideAccess: true } as const
const [plan] = (await payload.find({ collection: 'lesson-plans', where: { title: { equals: 'Probe plan A' } }, ...read })).docs
const [replaced] = (await payload.find({ collection: 'lesson-bundle-versions',
  where: { lessonPlan: { equals: plan.id }, replacedAt: { exists: true } }, ...read })).docs
const [siteAdmin] = (await payload.find({ collection: 'users',
  where: { email: { equals: 'probe-admin@restore.test' } }, ...read })).docs
const person = (name: string, assignments: object[]) => createUserVerified(payload, {
  name, email: `${name}@restore.test`, password: 'probe-only-1234', assignments } as never)
const users = {
  teacher: await person('probe-teacher', []),
  editor: await person('probe-editor', [{ subjectGrade: plan.subjectGrade, role: 'editor' }]),
  siteAdmin,
}
const out: string[] = []
for (const [role, user] of Object.entries(users)) {
  const { docs } = await payload.find({ collection: 'lesson-bundle-versions',
    where: { lessonPlan: { equals: plan.id } }, depth: 0, pagination: false, overrideAccess: false, user })
  const byId = await payload
    .findByID({ collection: 'lesson-bundle-versions', id: replaced.id, depth: 0, overrideAccess: false, user })
    .then(() => 'read', (error: { status?: number }) => String(error.status))
  out.push(`${role}:${docs.length}:${byId}`)
}
const admin = await createLocalReq({ user: { ...siteAdmin, collection: 'users' } as never }, payload)
out.push(`listed:${(await listReplacedItems(admin)).filter((item) => item.id === replaced.id).length}`)
console.log(`PROBE_RESULT ${out.join(' ')}`)
process.exit(0)
EOF

say "stack up (postgres, gotenberg, migrate, app)"
up_or_die "postgres did not start" dc up -d --wait postgres
up_or_die "gotenberg did not start" dc up -d gotenberg
dc run --rm --no-deps -T migrate >/dev/null 2>&1 || die "initial migrate failed"
seed "Probe plan A" || die "seeding plan A failed"
up_or_die "app did not start" dc up -d app

# ─── Backups to restore from ─────────────────────────────────────────────────────────────────────────
# A database's supporting files are in supporting-files/<its storage key> (scripts/lib.sh).
STORAGE_KEY_SQL='SELECT storage_key FROM supporting_files_storage;'
supporting_key() { # database — read even while it refuses connections, as a previous one does
  if [[ "$(sql postgres "SELECT datallowconn FROM pg_database WHERE datname = '$1';")" == t ]]; then
    sql "$1" "$STORAGE_KEY_SQL"
  else
    count_blocked "$1" "$STORAGE_KEY_SQL"
  fi
}
supporting_oid() { sql postgres "SELECT oid FROM pg_database WHERE datname = '$1';"; }
in_files() { # shell command, args… — run in the supporting-files directory of the app's volume
  # (A new volume has no supporting-files directory until the first upload or restore makes one.)
  dc run --rm --no-deps -T --entrypoint sh app -ec \
    'mkdir -p "$ARTIFACT_CACHE_DIR/supporting-files"; cd "$ARTIFACT_CACHE_DIR/supporting-files"; '"$1" sh "${@:2}"
}
supporting_bytes() { in_files 'cat "$1/probe.pdf"' "$(supporting_key "$1")"; }
# Answers once the app has booted Payload (the API route does; its onInit moves an old folder).
app_booted() { # [compose runner, default dc]
  local waited=0 compose="${1:-dc}"
  until "$compose" exec -T app node -e \
    "fetch('http://localhost:3000/api/users/me').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))" \
    >/dev/null 2>&1; do
    (( waited < 240 )) || return 1
    sleep 1; waited=$((waited + 1))
  done
}
# An authenticated download through the app's own route, as a signed-in user's browser makes it.
download() { # compose-runner filename — prints the file, or fails with the status
  "$1" exec -T app node -e '
const base = "http://localhost:3000/api"
fetch(base + "/users/login", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "probe-admin@restore.test", password: "probe-only-1234" }),
})
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error("login " + r.status))))
  .then(({ token }) =>
    fetch(base + "/supporting-files/file/" + process.argv[1], { headers: { Authorization: "JWT " + token } }))
  .then((r) => (r.ok ? r.text() : Promise.reject(new Error("download " + r.status))))
  .then((body) => process.stdout.write(body))
  .catch((e) => { console.error(e.message); process.exit(1) })' -- "$2" 2>&1
}
# Give the database a supporting file and put its bytes in the same directory the app uses.
sql lesson3 "INSERT INTO supporting_files (title, lesson_plan_id, kind, filename, filesize, uid, origin_installation)
SELECT 'Probe file', id, 'quick-check', 'probe.pdf', 14, gen_random_uuid()::text,
  (SELECT installation_id FROM system_settings ORDER BY id LIMIT 1) FROM lesson_plans;" >/dev/null
in_files 'mkdir -p "$1"; printf "%s" "supporting PDF" >"$1/probe.pdf"' "$(supporting_key lesson3)" >/dev/null \
  || die "supporting file seed failed"

# Hold a second file through the actual delete endpoint before the backup.
held_file() { # compose runner, delete (with numeric ID) or restore
  "$1" exec -T app node -e '
const base = "http://localhost:3000/api"
const [operation, id] = process.argv.slice(1)
async function run() {
  const login = await fetch(base + "/users/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "probe-admin@restore.test", password: "probe-only-1234" }),
  })
  if (!login.ok) throw new Error("login " + login.status)
  const headers = { Authorization: "JWT " + (await login.json()).token }
  if (operation === "delete") {
    const deleted = await fetch(base + "/supporting-files/" + id, { headers, method: "DELETE" })
    if (!deleted.ok) throw new Error("delete " + deleted.status + " " + await deleted.text())
  }
  const listed = await fetch(base + "/recently-deleted", { headers })
  if (!listed.ok) throw new Error("list " + listed.status)
  const item = (await listed.json()).items.find(item => item.title === "Held worksheet")
  if (!item) throw new Error("held worksheet is missing")
  if (operation === "restore") {
    const restored = await fetch(base + "/recently-deleted/" + item.id + "/restore", { headers, method: "POST" })
    if (!restored.ok) throw new Error("restore " + restored.status + " " + await restored.text())
  }
  process.stdout.write(item.id)
}
run().catch(error => { console.error(error.message); process.exit(1) })' -- "${@:2}" 2>&1
}
HELD_FILE_ID="$(sql lesson3 "INSERT INTO supporting_files
  (title, lesson_plan_id, kind, filename, filesize, uid, origin_installation)
  SELECT 'Held worksheet', id, 'quick-check', 'held.pdf', 14, gen_random_uuid()::text,
    (SELECT installation_id FROM system_settings ORDER BY id LIMIT 1) FROM lesson_plans
  RETURNING id;" | head -n1)"
in_files 'printf "%s" "held worksheet" >"$1/held.pdf"' "$(supporting_key lesson3)" >/dev/null \
  || die "held file seed failed"
app_booted || die "app did not boot for the held file test"
HELD_ITEM_ID="$(held_file dc delete "$HELD_FILE_ID")" || die "$HELD_ITEM_ID"

say "one-time move of a supporting files folder named by the OID (the layout before storage keys)"
LIVE_KEY="$(supporting_key lesson3)"; LIVE_OID="$(supporting_oid lesson3)"
dc stop app >/dev/null 2>&1
in_files 'mv "$1" "$2"' "$LIVE_KEY" "$LIVE_OID" >/dev/null || die "could not lay out the old folder"
# What the migration records on a database from before storage keys: the folder its files are in.
sql lesson3 "UPDATE supporting_files_storage SET legacy_folder = '$LIVE_OID';" >/dev/null \
  || die "could not record the old folder"
# This is also where a deploy stops if it is interrupted after `migrate` wrote the key and before the app
# moved the folder. Its retry must pass the premigrate backup, which needs the files from the OID folder.
# ⚑ THE PLAINTEXT PROBE (issue 533). Every age call this backup makes goes through a shim first. Before it
# runs the real age, no file in the backup's temp folder may start with the dump's magic or hold the run's key.
# The backup gets its own TMPDIR for this, and only that folder is scanned: the sandbox itself is under the
# runner's /tmp and holds the drill identity, so scanning /tmp would always find a key. The shim also records
# how many files each call saw, so the test can tell it really looked at the backup's files. Its records are in
# the sandbox, so they outlive the container. ⚑ The shim is in $HOME/bin, not on a PATH given to the container:
# lib.sh puts $HOME/bin first and /usr/bin before the caller's PATH, so a shim anywhere else never runs.
mkdir -p "$SANDBOX/probe-home/bin" "$SANDBOX/probe" "$SANDBOX/probe-tmp"
cat >"$SANDBOX/probe-home/bin/age" <<SHIM
#!/bin/sh
echo "age \$*" >>"$SANDBOX/probe/calls"
find "$SANDBOX/probe-tmp" -type f 2>/dev/null | wc -l >>"$SANDBOX/probe/files-seen"
find "$SANDBOX/probe-tmp" -type f 2>/dev/null | while IFS= read -r f; do
  if [ "\$(head -c 5 "\$f")" = PGDMP ] || grep -q AGE-SECRET-KEY "\$f"; then echo "\$f" >>"$SANDBOX/probe/plaintext-seen"; fi
done
exec /usr/bin/age "\$@"
SHIM
chmod +x "$SANDBOX/probe-home/bin/age"
OUTPUT="$(T_ENV="-e TMPDIR=$SANDBOX/probe-tmp -e HOME=$SANDBOX/probe-home" \
  T bash scripts/backup-db.sh --label premigrate-transition 2>&1)"; EXIT=$?
check "a backup between migrate and the app's move succeeds" ok_exit
check "no age call finds a plaintext dump or key as a file" test ! -s "$SANDBOX/probe/plaintext-seen"
check "the probe saw the backup's age calls (staging, reads, encryption)" \
  test "$(grep -c '^age ' "$SANDBOX/probe/calls" 2>/dev/null || true)" -ge 5
check "the probe looked at the backup's own files (its temp folder was not empty)" \
  grep -qE '^ *[1-9]' "$SANDBOX/probe/files-seen"
T chown -R "$(id -u):$(id -g)" "$SANDBOX/backups"
TRANSITION="$(ls "$SANDBOX/backups/premigrate/" | grep -E 'premigrate-transition\.dump\.age$')"
HASH="$(printf %s 'supporting PDF' | sha256sum | cut -d' ' -f1)"
HELD_HASH="$(printf %s 'held worksheet' | sha256sum | cut -d' ' -f1)"
check "the file pool holds the file from the OID folder" eq \
  "$(T age -d -i keys/identity "$SANDBOX/backups/files/$HASH.age")" "supporting PDF"
check "the file pool holds the deleted file from the OID folder" eq \
  "$(T age -d -i keys/identity "$SANDBOX/backups/files/$HELD_HASH.age")" "held worksheet"
up_or_die "app did not restart" dc up -d app
check "the app boots on the old layout" app_booted
check "the app moved the OID folder to the storage key's" eq "$(supporting_bytes lesson3)" "supporting PDF"
check "no OID folder is left" in_files 'test ! -e "$1"' "$LIVE_OID"
check "and the record of the old folder is cleared" \
  eq "$(sql lesson3 'SELECT legacy_folder IS NULL FROM supporting_files_storage;')" t
dc restart app >/dev/null 2>&1
check "the app boots again after the move" app_booted
check "a second start leaves the moved files in place" eq "$(supporting_bytes lesson3)" "supporting PDF"

say "backups: current schema (plan A only), older schema, newer schema"
HANDOUT_PROBE="SELECT json_build_array(v.aids_layout, s.figure, s.after_figure, c.figure, k.figure)
  FROM deck_versions v JOIN decks d ON d.id = v.deck_id
  JOIN deck_versions_aids a ON a._parent_id = v.id
  JOIN deck_versions_aids_sections s ON s._parent_id = a.id
  JOIN deck_versions_aids_sections_table t ON t._parent_id = s.id
  JOIN deck_versions_aids_sections_table_cells c ON c._parent_id = t.id AND c.figure IS NOT NULL
  JOIN deck_versions_aids_sections_cards k ON k._parent_id = s.id AND k.figure IS NOT NULL
  WHERE d.title = 'Probe handout presentation';"
HANDOUT_BEFORE="$(sql lesson3 "$HANDOUT_PROBE")"
[[ "$HANDOUT_BEFORE" == *'Label the drawing.'* ]] || die "could not read the handout fixture"
T bash scripts/backup-db.sh >/dev/null 2>&1 || die "backup-db.sh failed"

# Measure two consecutive backups of the same fixture at one initially empty destination.
# The weekly label gives the second run a different name even inside the same second.
measure() {
  T env BACKUP_DISK_DIR= BACKUP_RCLONE_REMOTE="probe:$SANDBOX/measure-backup" bash scripts/backup-db.sh "$@"
}
FIRST="$(measure 2>&1)" || die "first measurement backup failed: $FIRST"
SECOND="$(measure --label weekly 2>&1)" || die "second measurement backup failed: $SECOND"
first_bytes="$(sed -nE 's/.* \(([0-9]+) new bytes.*/\1/p' <<<"$FIRST")"
second_bytes="$(sed -nE 's/.* \(([0-9]+) new bytes.*/\1/p' <<<"$SECOND")"
T chown -R "$(id -u):$(id -g)" "$SANDBOX/measure-backup"
check "the two backups share the same two encrypted pool objects" eq \
  "$(find "$SANDBOX/measure-backup/files" -name '*.age' | wc -l | tr -d ' ')" 2
check "only the first backup pays for the pool" test "$first_bytes" -gt "$second_bytes"
say "Measured backup bytes added at one destination (one lesson plan, a live file and a held file): first $first_bytes, second $second_bytes"

# A direct-write destination can leave an almost complete file after a power cut. Use a real age
# object so the retry also verifies the ciphertext length calculated from the active recipients.
MEASURE_OBJECT="$SANDBOX/measure-backup/files/$HASH.age"
truncate -s -1 "$MEASURE_OBJECT" || die "could not truncate the measurement fixture"
OUTPUT="$(measure --label premigrate-pool-repair 2>&1)"; EXIT=$?
check "retry repairs one-byte truncation at a backup destination" ok_exit
check "the repaired object decrypts to the original file" eq \
  "$(T age -d -i "$SANDBOX/keys/identity" "$MEASURE_OBJECT")" "supporting PDF"

# Production backups are private (0700 directories, 0600 files). The root tools container writes
# them; hand fixture ownership back to the developer for host-side assertions and copies.
T chown -R "$(id -u):$(id -g)" "$SANDBOX/disk-backups" "$SANDBOX/backups"
B1="$(ls "$SANDBOX/backups/daily/" | grep -E '\.dump\.age$' | head -n1)"
[[ -n "$B1" ]] || die "no backup written"
check "disk and remote contain identical encrypted bytes" cmp -s "$SANDBOX/disk-backups/daily/$B1" "$SANDBOX/backups/daily/$B1"
INSTALLATION_ID="$(sql lesson3 'SELECT installation_id FROM system_settings LIMIT 1;')"
check "disk marker holds the database identity" eq "$(cat "$SANDBOX/disk-backups/.lesson3-installation")" "$INSTALLATION_ID"
check "remote marker holds the database identity" eq "$(cat "$SANDBOX/backups/.lesson3-installation")" "$INSTALLATION_ID"
check "disk has its own record" test -s "$SANDBOX/out/ops/backup/disk/daily.json"
check "remote has its own record" test -s "$SANDBOX/out/ops/backup/remote/daily.json"
restore "" --local-file "$SANDBOX/disk-backups/daily/$B1" --into probe_disk_check
check "disk copy restores through the real drill" has "RESTORE DRILL PASSED"
check "disk restore holds the supporting PDF" eq "$(supporting_bytes probe_disk_check)" "supporting PDF"
check "pooled restore keeps the held item and its bytes" eq \
  "$(sql probe_disk_check "SELECT id FROM recently_deleted WHERE title = 'Held worksheet';") $(in_files 'cat "$1/held.pdf"' "$(supporting_key probe_disk_check)")" \
  "$HELD_ITEM_ID held worksheet"
check "disk restore holds plan A" eq "$(sql probe_disk_check 'SELECT count(*) FROM lesson_plans;')" 1
check "disk restore retains the unit and lesson IDs on plan A and its Official version" eq "$(sql probe_disk_check "
  SELECT count(*) FROM lesson_plans p
  JOIN lesson_plans_ares_lessons ids ON ids._parent_id = p.id
  JOIN lesson_bundle_versions v ON v.id = p.official_version_id
  JOIN lesson_bundle_versions_lessons l ON l._parent_id = v.id
  WHERE p.title = 'Probe plan A' AND p.ares_unit_id = 'ARES-U-00000606'
    AND v.meta_unit_id = p.ares_unit_id AND ids.lesson_id = 'ARES-L-00000606'
    AND l.lesson_id = ids.lesson_id;")" 1
restore "" --from "daily/$B1" --into probe_remote_check
check "remote copy restores through the real drill" has "RESTORE DRILL PASSED"
check "remote restore holds plan A" eq "$(sql probe_remote_check 'SELECT count(*) FROM lesson_plans;')" 1
sql postgres 'DROP DATABASE probe_remote_check;' >/dev/null

say "browser check drops its own database and files and preserves a pre-existing database"
check_files_before="$(in_files 'ls -1 | sort')"
restore "" --local-file "$SANDBOX/disk-backups/daily/$B1" --into lesson3_restore_check --discard-check
check "browser check exits after successful cleanup" ok_exit
check "browser check verified the backup" has "RESTORE DRILL PASSED"
check "browser check removed its test database" eq \
  "$(sql postgres "SELECT count(*) FROM pg_database WHERE datname = 'lesson3_restore_check';")" 0
check "browser check removed its supporting files" eq "$(in_files 'ls -1 | sort')" "$check_files_before"
bad_check="$SANDBOX/browser-check-no-tables.dump.age"
dc exec -T postgres pg_dump -U lesson3 -d lesson3 -Fc --schema-only --exclude-schema=public \
  | T age -r "$RECIPIENT" -o "$bad_check" || die "could not make the incomplete browser check fixture"
restore "" --local-file "$bad_check" --into lesson3_restore_check --discard-check
check "browser check fails after restoring an incomplete schema" has "RESTORE DRILL FAILED"
check "browser check reports the failed check after cleanup" bad_exit
check "browser check removed the failed test database" eq \
  "$(sql postgres "SELECT count(*) FROM pg_database WHERE datname = 'lesson3_restore_check';")" 0
sql postgres 'CREATE DATABASE lesson3_restore_check;' >/dev/null
sql lesson3_restore_check 'CREATE TABLE keep_me (value integer); INSERT INTO keep_me VALUES (42);' >/dev/null
restore "" --local-file "$SANDBOX/disk-backups/daily/$B1" --into lesson3_restore_check --discard-check
check "browser check refuses a pre-existing database" bad_exit
check "browser check leaves that database alone" eq "$(sql lesson3_restore_check 'SELECT value FROM keep_me;')" 42
sql postgres 'DROP DATABASE lesson3_restore_check;' >/dev/null

say "second site: a plain pg_restore carries the storage key; a drill over such a copy keeps the live files"
sql postgres "CREATE DATABASE probe_second_site;" >/dev/null
T sh -c 'age -d -i keys/identity "$1" | tar -xOf - database.dump' sh "$SANDBOX/backups/daily/$B1" |
  dc exec -T postgres pg_restore -U lesson3 -d probe_second_site --no-owner >/dev/null 2>&1
check "a plain pg_restore carries the storage key with the data" eq "$(supporting_key probe_second_site)" "$LIVE_KEY"
check "and the copy has a different OID, which named the old folder" \
  test "$(supporting_oid probe_second_site)" != "$(supporting_oid lesson3)"
restore "" --local-file "$SANDBOX/backups/daily/$B1" --into probe_second_site
check "a drill over a copy sharing the live key passes" has "RESTORE DRILL PASSED"
check "it says why it kept the shared folder" has "uses the same folder"
check "the live files survive dropping the copy" eq "$(supporting_bytes lesson3)" "supporting PDF"
check "the drill gave its copy its own key" test "$(supporting_key probe_second_site)" != "$LIVE_KEY"
check "the drill copy has its own files" eq "$(supporting_bytes probe_second_site)" "supporting PDF"
sql postgres 'DROP DATABASE probe_second_site;' >/dev/null

say "the shared-folder scan runs no owner code, and lists only plain database names"
# A database owned by somebody else, whose key table is plain but has a partial index calling their
# function. Planning a SELECT on the table would evaluate it (with the restore account's rights); the
# scan reads the key with COPY, which plans nothing (scripts/lib.sh).
sql postgres "CREATE ROLE probe_owner LOGIN NOSUPERUSER;" >/dev/null
sql postgres "CREATE DATABASE probe_owned OWNER probe_owner;" >/dev/null
dc exec -T postgres psql -U probe_owner -d probe_owned -v ON_ERROR_STOP=1 -q >/dev/null 2>&1 <<'SQL' \
  || die "could not set up the owner-code database"
CREATE FUNCTION public.owner_code() RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN RAISE WARNING 'lesson3-owner-code-ran as %', current_user; RETURN true; END $$;
CREATE TABLE public.supporting_files_storage (id integer PRIMARY KEY, storage_key uuid NOT NULL, legacy_folder text);
INSERT INTO public.supporting_files_storage VALUES (1, gen_random_uuid(), NULL);
CREATE INDEX owner_code_idx ON public.supporting_files_storage (id) WHERE public.owner_code();
SQL
restore "" --local-file "$SANDBOX/backups/daily/$B1" --into probe_owner_check
OLD_COPY_KEY="$(supporting_key probe_owner_check)"
restore "" --local-file "$SANDBOX/backups/daily/$B1" --into probe_owner_check
check "owner code: a repeated drill beside it passes" has "RESTORE DRILL PASSED"
check "owner code: the scan never ran it" bash -c '[[ "$1" != *lesson3-owner-code-ran* ]]' _ "$OUTPUT"
check "owner code: its key was read, not refused" bash -c '[[ "$1" != *probe_owned* ]]' _ "$OUTPUT"
check "owner code: the old copy's files were removed" in_files 'test ! -e "$1"' "$OLD_COPY_KEY"
# A clone keeping the copy's key, named the copy's name plus a newline: a line-based list would check
# the copy (about to be dropped) instead and delete the folder the clone still uses.
COPY_KEY="$(supporting_key probe_owner_check)"
sql postgres "CREATE DATABASE \"probe_owner_check
\" TEMPLATE probe_owner_check;" >/dev/null
restore "" --local-file "$SANDBOX/backups/daily/$B1" --into probe_owner_check
check "odd name: a drill beside a newline-named clone passes" has "RESTORE DRILL PASSED"
check "odd name: it says why it kept the folder" has "not a plain identifier"
check "odd name: the clone's files survive" eq "$(in_files 'cat "$1/probe.pdf"' "$COPY_KEY")" "supporting PDF"
sql postgres "DROP DATABASE \"probe_owner_check
\";" >/dev/null
in_files 'rm -rf -- "$1"' "$COPY_KEY" >/dev/null
sql postgres 'DROP DATABASE probe_owner_check;' >/dev/null
sql postgres 'DROP DATABASE probe_owned;' >/dev/null
sql postgres 'DROP ROLE probe_owner;' >/dev/null

say "the shared-folder scan gives up on somebody's lock instead of waiting, and keeps the files"
# An open transaction in another database holds its key table. The scan runs while restore-db.sh holds
# the restore lock, so waiting for it would block every restore command, --resume included.
sql postgres "CREATE DATABASE probe_locked;" >/dev/null
sql probe_locked "CREATE TABLE supporting_files_storage (id integer PRIMARY KEY, storage_key uuid NOT NULL,
  legacy_folder text); INSERT INTO supporting_files_storage VALUES (1, gen_random_uuid(), NULL);" >/dev/null
restore "" --local-file "$SANDBOX/backups/daily/$B1" --into probe_lock_check
LOCKED_COPY_KEY="$(supporting_key probe_lock_check)"
dc exec -T postgres psql -U lesson3 -d probe_locked -c "BEGIN; LOCK TABLE supporting_files_storage IN
  ACCESS EXCLUSIVE MODE; SELECT pg_sleep(600); COMMIT;" </dev/null >/dev/null 2>&1 &
LOCKER=$!
sleep 3
restore "" --local-file "$SANDBOX/backups/daily/$B1" --into probe_lock_check
check "locked: a repeated drill beside a locked key table passes" has "RESTORE DRILL PASSED"
check "locked: the probe gave up on the lock" has "lock timeout"
check "locked: the old copy's files are kept" in_files 'test -f "$1/probe.pdf"' "$LOCKED_COPY_KEY"
check "locked: and it says why" has "the folder of 'probe_locked' could not be read"
sql postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'probe_locked';" >/dev/null
wait "$LOCKER" 2>/dev/null
in_files 'rm -rf -- "$1"' "$LOCKED_COPY_KEY" >/dev/null
sql postgres 'DROP DATABASE probe_lock_check;' >/dev/null
sql postgres 'DROP DATABASE probe_locked;' >/dev/null

# ─── A second site: a fresh cluster and its own file volume ──────────────────────────────────────────
# Exercise the documented hand restore with the older combined format and the same fixture as B1.
# Pooled backups go through restore-db.sh so the files are all verified before touching a database.
LEGACY="$SANDBOX/lesson3-20261003T000000Z-legacy-combined.dump.age"
T bash -euo pipefail -c '
  work="$(mktemp -d)"
  trap '\''rm -rf "$work"'\'' EXIT
  age -d -i keys/identity "$1" | tar -xOf - database.dump >"$work/database.dump"
  printf %s "supporting PDF" >"$work/probe.pdf"
  printf %s "held worksheet" >"$work/held.pdf"
  tar -cf "$work/supporting-files.tar" -C "$work" probe.pdf held.pdf
  tar -cf - -C "$work" database.dump supporting-files.tar | age -r "$2" -o "$3"
' _ "$SANDBOX/backups/daily/$B1" "$RECIPIENT" "$LEGACY" || die "could not make the legacy backup fixture"
restore "" --local-file "$LEGACY" --into probe_legacy_check
check "legacy combined backup still restores with restore-db.sh" has "RESTORE DRILL PASSED"
check "legacy combined backup gives the same plan and file as the pooled backup" eq \
  "$(sql probe_legacy_check 'SELECT count(*) FROM lesson_plans;') $(supporting_bytes probe_legacy_check)" "1 supporting PDF"
sql postgres 'DROP DATABASE probe_legacy_check;' >/dev/null

say "second site: plain pg_restore into a fresh cluster serves the files by the key from the dump"
SITE="$SANDBOX/site2"
mkdir -p "$SITE/out/ops" "$SITE/out/resource-library"
sed "s#^name: $PROJECT\$#name: $PROJECT2#" "$SANDBOX/compose.yaml" >"$SITE/compose.yaml"
cp "$SANDBOX/.env" "$SITE/.env"
T2() {
  docker run --rm -i --init -v /var/run/docker.sock:/var/run/docker.sock -v "$SANDBOX:$SANDBOX" -w "$SITE" \
    -e COMPOSE_PROJECT_NAME="$PROJECT2" "$TOOLS_IMAGE" "$@"
}
dc2() { T2 docker compose "$@"; }
sql2() { dc2 exec -T postgres psql -U lesson3 -d lesson3 -tAc "$1" 2>&1; }
sed -n "/^  AGE_KEY=.*<<'STEPS'\$/,/^  STEPS\$/p" "$ROOT/docs/OPS.md" | sed -e '1d' -e '$d' -e 's/^  //' \
  >"$SITE/steps.sh"
grep -q 'pg_restore' "$SITE/steps.sh" || die "could not find the documented second-site steps in docs/OPS.md"
up_or_die "the second site's postgres did not start" dc2 up -d --wait postgres
# On standard input, as the document runs them: a docker command there that reads its input would swallow
# the rest of the steps, and the run would stop early without an error.
OUTPUT="$(T2 env AGE_KEY="$SANDBOX/keys/identity" BACKUP="$SANDBOX/backups/daily/$B1" \
  bash -euo pipefail <"$SITE/steps.sh" 2>&1)"; EXIT=$?
check "site 2: hand restore directs a pooled backup to the verified restore script" has "Use restore-db.sh"
check "site 2: hand restore stops before loading a pooled backup" bad_exit
OUTPUT="$(T2 env AGE_KEY="$SANDBOX/keys/identity" BACKUP="$LEGACY" \
  bash -euo pipefail <"$SITE/steps.sh" 2>&1)"; EXIT=$?
check "site 2: the documented steps succeed" ok_exit
check "site 2: the database kept the key from the dump" eq "$(sql2 'SELECT storage_key FROM supporting_files_storage;')" "$LIVE_KEY"
up_or_die "the second site's app did not start" dc2 up -d app
check "site 2: the app boots" app_booted dc2
OUTPUT="$(download dc2 probe.pdf)"
check "site 2: a signed-in download serves the file" eq "$OUTPUT" "supporting PDF"
OUTPUT="$(held_file dc2 restore)"; EXIT=$?
check "site 2: Recently deleted lists and restores the original held item" eq "$OUTPUT" "$HELD_ITEM_ID"
check "site 2: the held file has its original database ID" eq "$(sql2 "SELECT id FROM supporting_files WHERE filename = 'held.pdf';")" "$HELD_FILE_ID"
check "site 2: the restored supporting file serves its original bytes" eq "$(download dc2 held.pdf)" "held worksheet"


# A database dumped after the migration recorded its old folder, before the app moved it, then restored
# into a new cluster on the same file volume (a Postgres major upgrade): its new OID differs, and a
# leftover folder may carry that new number. The app must move the recorded folder, not the new OID's.
say "site 2: a database moved before the app's first start keeps its recorded folder"
dc2 stop app >/dev/null 2>&1
dc2 exec -T postgres dropdb -U lesson3 lesson3 >/dev/null 2>&1 || die "could not empty the second site"
dc2 exec -T postgres createdb -U lesson3 lesson3 >/dev/null 2>&1 || die "could not recreate the second site"
T sh -c 'age -d -i keys/identity "$1" | tar -xOf - database.dump' sh "$SANDBOX/backups/premigrate/$TRANSITION" |
  dc2 exec -T postgres pg_restore -U lesson3 -d lesson3 --no-owner >/dev/null 2>&1
check "site 2: the dump recorded the old folder" eq "$(sql2 'SELECT legacy_folder FROM supporting_files_storage;')" "$LIVE_OID"
SITE_OID="$(dc2 exec -T postgres psql -U lesson3 -d postgres -tAc "SELECT oid FROM pg_database WHERE datname = 'lesson3';")"
[[ "$SITE_OID" =~ ^[0-9]+$ && "$SITE_OID" != "$LIVE_OID" ]] || die "the moved database kept its OID ($SITE_OID); the case needs a new one"
dc2 run --rm --no-deps -T --entrypoint sh app -ec '
  cd "$ARTIFACT_CACHE_DIR"; rm -rf supporting-files; mkdir -p "supporting-files/$1" "supporting-files/$2"
  printf "%s" "supporting PDF" >"supporting-files/$1/probe.pdf"
  printf "%s" "held worksheet" >"supporting-files/$1/held.pdf"
  printf "%s" "another database" >"supporting-files/$2/probe.pdf"' sh "$LIVE_OID" "$SITE_OID" >/dev/null \
  || die "could not lay out the kept volume"
up_or_die "the second site's app did not restart" dc2 up -d app
check "site 2: the app boots on the recorded folder" app_booted dc2
OUTPUT="$(download dc2 probe.pdf)"
check "site 2: it serves the recorded folder's file, not the new OID's" eq "$OUTPUT" "supporting PDF"
check "site 2: the record is cleared after the move" eq "$(sql2 'SELECT legacy_folder IS NULL FROM supporting_files_storage;')" t
OUTPUT="$(dc2 run --rm --no-deps -T --entrypoint sh app -ec \
  'cat "$ARTIFACT_CACHE_DIR/supporting-files/$1/probe.pdf"; test ! -e "$ARTIFACT_CACHE_DIR/supporting-files/$2"' \
  sh "$SITE_OID" "$LIVE_OID" 2>/dev/null)"; EXIT=$?  # stdout only: Compose reports container creation on stderr
check "site 2: the leftover folder under the new OID is untouched" eq "$OUTPUT" "another database"
check "site 2: and the recorded folder was moved, not copied" ok_exit

SITE_ID=99999999-9999-4999-8999-999999999999
sql2 "UPDATE system_settings SET installation_id = '$SITE_ID';" >/dev/null || die "could not assign the new school an ID"
FOREIGN_POOL_HASH="$(sha256sum <"$SANDBOX/disk-backups/files/$HASH.age")"
site_backup() {
  T2 env BACKUP_REPO_DIR="$SITE" BACKUP_DISK_DIR="$1" BACKUP_RCLONE_REMOTE= \
    bash "$SANDBOX/scripts/backup-db.sh"
}
OUTPUT="$(site_backup "$SANDBOX/disk-backups" 2>&1)"; EXIT=$?
check "site 2: the first school's backup folder is refused" has "belongs to another installation"
check "site 2: a refused backup exits nonzero" bad_exit
check "site 2: the first school's pool is untouched" eq "$(sha256sum <"$SANDBOX/disk-backups/files/$HASH.age")" "$FOREIGN_POOL_HASH"
OUTPUT="$(site_backup "$SITE/own-backups" 2>&1)"; EXIT=$?
check "site 2: its own backup folder succeeds" ok_exit
check "site 2: the second school's pool contains its own encrypted file" eq \
  "$(T2 age -d -i "$SANDBOX/keys/identity" "$SITE/own-backups/files/$HASH.age")" "supporting PDF"

if in_part 1; then
  say "Notes for later round trip through the real off-site store, disk and USB"
  # Use the already restored disk drill as the source so the live fixture stays untouched.
  NOTES_MARKER="learner-name-probe-$INSTALLATION_ID"
  sql probe_disk_check "
    UPDATE system_settings SET features_online_school = TRUE;
    INSERT INTO discussion_topics (title, body, author_id, uid, origin_installation)
      SELECT 'Off-site topic', 'Shared discussion', id, gen_random_uuid()::text, '$INSTALLATION_ID'
      FROM users WHERE email = 'probe-admin@restore.test';
    INSERT INTO messages (sender_id, recipient_id, body, uid, origin_installation)
      SELECT id, id, 'Shared message', gen_random_uuid()::text, '$INSTALLATION_ID'
      FROM users WHERE email = 'probe-admin@restore.test';
    WITH note AS (
      INSERT INTO feedback_notes (owner_id, client_note_id, ref_plan_id, ref_deck_id, text, written_at, source, posted_topic_id)
      SELECT u.id, 'offsite-note-probe', p.id, d.id, '$NOTES_MARKER', now(), 'classroom-manager', t.id
      FROM users u, lesson_plans p, decks d, discussion_topics t
      WHERE u.email = 'probe-admin@restore.test' AND p.title = 'Probe plan A' AND t.title = 'Off-site topic'
      RETURNING id
    )
    INSERT INTO feedback_notes_tags (\"order\", parent_id, value) SELECT 1, id, 'idea' FROM note;
    CREATE TABLE feedback_notes_future_text (note_id integer REFERENCES feedback_notes, text text);
    INSERT INTO feedback_notes_future_text SELECT id, '$NOTES_MARKER-child' FROM feedback_notes;
    CREATE TABLE _feedback_notes_v (id serial PRIMARY KEY, version_text text);
    INSERT INTO _feedback_notes_v (version_text) VALUES ('$NOTES_MARKER-version');
    CREATE TABLE _feedback_notes_v_text (version_id integer REFERENCES _feedback_notes_v, text text);
    INSERT INTO _feedback_notes_v_text SELECT id, '$NOTES_MARKER-history-child' FROM _feedback_notes_v;
  " -v ON_ERROR_STOP=1 >/dev/null || die "could not seed private notes and shared communication"

  check "no retained table references a private note table" eq "$(sql probe_disk_check "
    SELECT count(*) FROM pg_constraint k JOIN pg_class parent ON parent.oid = k.confrelid
    JOIN pg_class child ON child.oid = k.conrelid
    WHERE k.contype = 'f' AND parent.relname ~ '^_?feedback_notes'
      AND child.relname !~ '^_?feedback_notes';")" 0

  docker build -q -t "$NOTES_STORE" "$ROOT/deploy/backup-store" >/dev/null ||
    die "could not build the isolated backup store"
  docker run -d --name "$NOTES_STORE" --network "${PROJECT}_default" \
    --tmpfs /data:mode=0700,uid=1000,gid=1000 --tmpfs /tmp:mode=1777 \
    -e BACKUP_STORE_MIN_FREE_BYTES=1000000 "$NOTES_STORE" >/dev/null ||
    die "could not start the isolated backup store"
  mkdir -p "$SANDBOX/notes-copies"
  notes_probe="$(cat <<'EOF'
store="$1"; id="$2"; marker="$3"; copies="$4"
export HOME="$copies/home"
export BACKUP_DB_NAME=probe_disk_check
export BACKUP_SKIP_OFFSITE=1
export BACKUP_DISK_DIR="$copies/disk"
export BACKUP_RCLONE_REMOTE=/probe-usb
export BACKUP_USB_MIN_FREE_BYTES=1048576
umask 077
: >/probe-usb/.lesson3-backup-volume
for ((attempt=0; attempt<30; attempt++)); do
  if curl -fsS "http://$store:8080/health" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "http://$store:8080/health" >/dev/null
login="$(printf '{"installationId":"%s","schoolName":"Notes Probe","schoolCode":"ARES-S0134"}' "$id" |
  docker exec -i "$store" node admin.mjs enrol)"
read -r user password <<<"$(node - 3<<<"$login" <<'JS'
const { username, password } = JSON.parse(require('node:fs').readFileSync(3, 'utf8'))
console.log(username, password)
JS
)"
pass="$(printf '%s\n' "$password" | rclone obscure -)"
config="$HOME/.config/rclone/lesson3-offsite/$id.conf"
mkdir -p "${config%/*}"
cat >"$config" <<CONFIG
[dav]
type = webdav
url = http://$store:8080/dav/$id/
vendor = rclone
user = $user
pass = $pass
[kenya-lessons]
type = chunker
remote = dav:
chunk_size = 90000000B
fail_hard = true
CONFIG
export BACKUP_AGE_RECIPIENT_SCHOOL="$(age-keygen -y keys/wrong)"
# The retention limit applies to both old names and names that mark the omission.
mkdir -p "$copies/expired/daily"
for suffix in '' -without-notes; do
  old="$copies/expired/daily/$BACKUP_DB_NAME-20260101T000000Z$suffix.dump.age"
  printf 'expired backup' >"$old"
  : >"$old.files"
  sha256sum <"$old.files" | cut -d' ' -f1 >"$old.files.sha256"
done
rclone --config "$config" copy "$copies/expired" kenya-lessons:
BACKUP_DAILY_KEEP=1 bash scripts/backup-db.sh --offsite-now
bash scripts/backup-db.sh
rclone --config "$config" copy kenya-lessons: "$copies/download"
for old in "$copies/expired/daily/"*; do
  if [[ -e "$copies/download/daily/${old##*/}" ]]; then
    echo "Off-site retention kept expired backup or file list: ${old##*/}" >&2
    exit 1
  fi
done

dump_sql() {
  age -d -i keys/identity "$1" | tar -xOf - database.dump >"$copies/database.dump"
  docker compose exec -T postgres pg_restore --file=- <"$copies/database.dump" >"$copies/database.sql"
}
for local_root in "$BACKUP_DISK_DIR" /probe-usb; do
  dump_sql "$local_root"/daily/*.dump.age
  grep -Fq "${marker}"$'\t' "$copies/database.sql"
  grep -Fq "${marker}-child" "$copies/database.sql"
  grep -Fq "${marker}-version" "$copies/database.sql"
  grep -Fq "${marker}-history-child" "$copies/database.sql"
  grep -Fq 'COPY public.feedback_notes_tags ' "$copies/database.sql"
done

dump_sql "$copies/download"/daily/*.dump.age
docker compose exec -T postgres pg_restore --list <"$copies/database.dump" >"$copies/toc"
# A TABLE DATA entry exists even for an empty table. Catch any future notes table without
# assuming that a fixture knows the columns needed to insert a row into it.
awk '$4 == "TABLE" && $5 == "DATA" && $7 ~ /^_?feedback_notes/ { print; failed = 1 } END { exit failed }' "$copies/toc"
for object in "$copies/download/files/"*.age; do
  age -d -i keys/identity "$object" >"$copies/pool-object"
  if grep -aFq "$marker" "$copies/pool-object"; then
    echo 'Private note marker in the downloaded file pool' >&2
    exit 1
  else
    [[ $? == 1 ]]
  fi
done
if grep -aFq "$marker" "$copies/database.sql"; then
  echo 'Private note marker in the downloaded database dump' >&2
  exit 1
else
  [[ $? == 1 ]]
fi
chown -R --reference="$copies" "$copies/download"
EOF
  )"
  OUTPUT="$(T_ENV="--network ${PROJECT}_default --tmpfs /probe-usb:rw,size=128m" \
    T bash -euo pipefail -c "$notes_probe" _ "$NOTES_STORE" "$INSTALLATION_ID" "$NOTES_MARKER" \
    "$SANDBOX/notes-copies" </dev/null 2>&1)"; EXIT=$?
  check "the downloaded dump and file pool omit all notes while disk and USB keep them" ok_exit

  # A technician can bring the downloaded archive and pool to another server. The terminal
  # should show the notice even though it opens a local file.
  NOTES_NOTICE='Notes for later are kept only at the school, so they are not in this copy.'
  OUTPUT="$(T2 env BACKUP_REPO_DIR="$SITE" AGE_IDENTITY="$SANDBOX/keys/identity" bash "$SANDBOX/scripts/restore-db.sh" \
    --local-file "$SANDBOX/notes-copies/download/daily/"*.dump.age --into probe_offsite_check 2>&1)"; EXIT=$?
  check "the downloaded copy restores into a clean database on site 2" ok_exit
  check "the restore reports the omission before loading rows and after verification" eq \
    "$(awk -v notice="$NOTES_NOTICE" '
      $0 == notice { n++ }
      /restoring into/ && n == 1 { before = 1 }
      /RESTORE DRILL PASSED/ && n == 1 { restored = 1 }
      END { print before, restored, n }
    ' <<<"$OUTPUT")" "1 1 2"
  restored_sql() { dc2 exec -T postgres psql -X -U lesson3 -d probe_offsite_check -v ON_ERROR_STOP=1 -tAc "$1" 2>&1; }
  check "the off-site restore retains plans, versions, presentations, accounts, discussions and messages" eq \
    "$(restored_sql "SELECT (SELECT count(*) FROM lesson_plans), (SELECT count(*) FROM lesson_bundle_versions),
      (SELECT count(*) FROM decks), (SELECT count(*) FROM deck_versions),
      (SELECT count(*) FROM users WHERE email = 'probe-admin@restore.test'),
      (SELECT count(*) FROM discussion_topics WHERE body = 'Shared discussion'),
      (SELECT count(*) FROM messages WHERE body = 'Shared message');")" "1|1|1|1|1|1|1"
  check "the notes schema restores with every notes table empty" eq \
    "$(restored_sql "SELECT (SELECT count(*) FROM feedback_notes), (SELECT count(*) FROM feedback_notes_tags),
      (SELECT count(*) FROM feedback_notes_future_text), (SELECT count(*) FROM _feedback_notes_v),
      (SELECT count(*) FROM _feedback_notes_v_text);")" "0|0|0|0|0"
  OUTPUT="$(dc2 run --rm --no-deps -T -e DATABASE_URI=postgres://lesson3:probe_password@postgres:5432/probe_offsite_check \
    migrate npx payload run scripts/restore-check.ts 2>&1)"; EXIT=$?
  check "the app reads and renders the off-site restored content" ok_exit
  check "the app rendered a lesson version" has "RESTORE_CHECK_OK"
  docker rm -f "$NOTES_STORE" >/dev/null || die "could not stop the isolated backup store"
fi
sql postgres 'DROP DATABASE probe_disk_check;' >/dev/null
dc2 down -v --remove-orphans >/dev/null 2>&1
mkdir -p "$SANDBOX/local-copy/daily"
cp "$SANDBOX/backups/daily/$B1" "$SANDBOX/local-copy/daily/$B1"
cp -r "$SANDBOX/backups/files" "$SANDBOX/local-copy/files"
B1_PATH="$SANDBOX/local-copy/daily/$B1"
B1_DATE="$(echo "$B1" | sed -E 's/.*-([0-9]{4})([0-9]{2})([0-9]{2})T.*/\1-\2-\3/')"
seed "Probe plan B (after the backup)" || die "seeding plan B failed"
eq "$(plans)" 2 || die "expected two live plans"

if [[ "${RESTORE_PROBE_SETUP_ONLY:-0}" != 1 ]]; then
# Schema variants are database-only dumps, so remove file records from the copy before dumping it.
variant() { # file-name sql
  sql postgres "DROP DATABASE IF EXISTS probe_variant;" >/dev/null
  sql postgres "CREATE DATABASE probe_variant;" >/dev/null
  dc exec -T postgres sh -c 'pg_dump -U lesson3 -Fc lesson3 | pg_restore -U lesson3 -d probe_variant --no-owner' >/dev/null 2>&1
  local result
  result="$(sql probe_variant "DELETE FROM supporting_files; DELETE FROM recently_deleted; $2" -q)" \
    || die "preparing backup variant $1 failed: $result"
  dc exec -T postgres pg_dump -U lesson3 -Fc probe_variant | T age -r "$RECIPIENT" -o "$SANDBOX/$1"
  sql postgres "DROP DATABASE probe_variant;" >/dev/null
}
OLD="lesson3-20261001T000000Z-older-schema.dump.age"
# Behind = the NEWEST migrations undone, as one missing tail. ⚑ Update this when a newer migration lands,
# or the backup has a gap instead of a missing tail and the restore refuses it.
# This backup predates ARES identity and the migrations that followed it.
PLAN_SAVED_CHANGES_MIGRATION='20261226_213021_plan_saved_changes'
CURATION_APPROVAL_MIGRATION='20261227_145626_curation_approval'
BACKUP_SETUP_RECOVERY_CHOICES_MIGRATION='20261230_130000_backup_setup_recovery_choices'
LATEST_MIGRATION='20270102_085648_discussion_original_slide'
SAVED_VERSION_CHANGES_MIGRATION='20261226_163702_saved_version_changes'
DECK_HANDOUT_DRAWINGS_MIGRATION='20261226_053025_deck_handout_drawings'
DECK_SLIDE_FIELDS_MIGRATION='20261225_224829_deck_slide_fields'
FORUM_POST_USAGE_KEYS_MIGRATION='20261225_120000_forum_post_usage_keys'
DISCUSSION_AUTHOR_MIGRATION='20261225_063503_discussion_author_actions'
SUPPORTING_DOCUMENT_IDS_MIGRATION='20261224_155734_supporting_document_ids'
DECK_DOCUMENT_IDS_MIGRATION='20261224_025155_deck_document_ids'
FEEDBACK_NOTES_MIGRATION='20261224_022058_feedback_notes'
TOPIC_HANDLED_MIGRATION='20261224_010134_topic_handled'
FORUM_POST_DETAILS_MIGRATION='20261223_230448_forum_post_details'
DOCUMENT_ID_FINGERPRINTS_MIGRATION='20261223_181000_document_id_fingerprints'
ARES_DOCUMENT_IDS_MIGRATION='20261223_110625_ares_document_ids'
RECENTLY_DELETED_DETAILS_MIGRATION='20261223_015041_recently_deleted_details'
CLASSROOM_KEYS_MIGRATION='20261222_024427_classroom_keys'
DELETED_STAFF_MIGRATION='20261221_150000_deleted_staff'
CLASSROOM_MANAGER_MIGRATION='20261221_100000_classroom_manager'
PRESENTATION_FAVORITES_MIGRATION='20261220_145837_presentation_favorites'
INITIAL_TEACHER_PASSWORD_MIGRATION='20261219_063000_initial_teacher_password'
SCHOOL_ADDRESS_MIGRATION='20261218_210000_school_address'
RECENTLY_DELETED_REPLACED_MIGRATION='20261217_223300_recently_deleted_replaced'
TEACHING_SUBJECTS_MIGRATION='20261216_030553_teaching_subjects'
ONLINE_SCHOOL_MIGRATION='20261215_120000_online_school'
TERM_DATES_MIGRATION='20261215_014527_term_dates'
USAGE_COUNTS_MIGRATION='20261214_234709_usage_counts'
DECK_SUMMARY_MIGRATION='20261214_200207_deck_summary_teacher_only'
OFFICIAL_CHANGE_SOURCE_MIGRATION='20261214_012146_official_change_source'
BACKUP_SETUP_MIGRATION='20261213_140000_backup_setup_jobs'
BACKUP_JOBS_MIGRATION='20261213_130000_backup_browser_jobs'
ARES_UPLOAD_MIGRATION='20261213_120000_ares_upload_task'
SCHOOL_SETUP_STEPS_MIGRATION='20261213_004735_school_setup_steps'
VERSION_ROUNDS_MIGRATION='20261212_170000_version_rounds'
SCHOOL_HARDWARE_MIGRATION='20261212_153959_school_hardware'
SCHOOL_SETUP_MIGRATION='20261212_153958_school_setup'
DECK_GOALS_CAPTION_MIGRATION='20261212_055423_deck_goals_caption'
WARM_LESSON_PLANS_MIGRATION='20261211_220000_warm_lesson_plans_task'
EMAIL_OUTCOME_MIGRATION='20261211_210000_email_outcome'
TOUR_SEEN_MIGRATION='20261211_200951_tour_seen'
DECK_PILOT_CFU_MIGRATION='20261211_063653_deck_pilot_cfu'
EDITING_ACCESS_MIGRATION='20261210_193711_editing_access_requests'
DECK_IDS_MIGRATION='20261210_040112_deck_ares_ids'
RECENTLY_DELETED_MIGRATION='20261210_031500_recently_deleted'
FIRST_SIGN_IN_MIGRATION='20261210_002049_teacher_first_sign_in'
ACCOUNT_CONFIRMATION_MIGRATION='20261210_002048_account_confirmation'
RETIREMENT_MIGRATION='20261209_031239_ares_lesson_retirement'
ATTACHMENTS_MIGRATION='20261208_160324_lesson_document_attachments'
ARES_ID_MIGRATION='20261205_040000_ares_r2_identity'
PREWARM_MIGRATION='20261207_050000_prewarm_deck_artifacts_task'
REFERENCES_MIGRATION='20261207_120000_presentation_references'
PENDING_MIGRATIONS=(
  "$ARES_ID_MIGRATION" "$PREWARM_MIGRATION" "$REFERENCES_MIGRATION" "$ATTACHMENTS_MIGRATION"
  "$RETIREMENT_MIGRATION" "$ACCOUNT_CONFIRMATION_MIGRATION" "$FIRST_SIGN_IN_MIGRATION"
  "$RECENTLY_DELETED_MIGRATION" "$DECK_IDS_MIGRATION" "$EDITING_ACCESS_MIGRATION"
  "$DECK_PILOT_CFU_MIGRATION" "$TOUR_SEEN_MIGRATION" "$EMAIL_OUTCOME_MIGRATION"
  "$WARM_LESSON_PLANS_MIGRATION" "$DECK_GOALS_CAPTION_MIGRATION" "$SCHOOL_SETUP_MIGRATION"
  "$SCHOOL_HARDWARE_MIGRATION" "$VERSION_ROUNDS_MIGRATION" "$SCHOOL_SETUP_STEPS_MIGRATION"
  "$ARES_UPLOAD_MIGRATION" "$BACKUP_JOBS_MIGRATION" "$BACKUP_SETUP_MIGRATION"
  "$OFFICIAL_CHANGE_SOURCE_MIGRATION" "$DECK_SUMMARY_MIGRATION" "$USAGE_COUNTS_MIGRATION"
  "$TERM_DATES_MIGRATION" "$ONLINE_SCHOOL_MIGRATION" "$TEACHING_SUBJECTS_MIGRATION"
  "$RECENTLY_DELETED_REPLACED_MIGRATION" "$SCHOOL_ADDRESS_MIGRATION"
  "$INITIAL_TEACHER_PASSWORD_MIGRATION" "$PRESENTATION_FAVORITES_MIGRATION"
  "$CLASSROOM_MANAGER_MIGRATION" "$DELETED_STAFF_MIGRATION" "$CLASSROOM_KEYS_MIGRATION"
  "$RECENTLY_DELETED_DETAILS_MIGRATION" "$ARES_DOCUMENT_IDS_MIGRATION"
  "$DOCUMENT_ID_FINGERPRINTS_MIGRATION" "$FORUM_POST_DETAILS_MIGRATION" "$TOPIC_HANDLED_MIGRATION"
  "$FEEDBACK_NOTES_MIGRATION" "$DECK_DOCUMENT_IDS_MIGRATION"
  "$SUPPORTING_DOCUMENT_IDS_MIGRATION" "$DISCUSSION_AUTHOR_MIGRATION"
  "$FORUM_POST_USAGE_KEYS_MIGRATION" "$DECK_SLIDE_FIELDS_MIGRATION"
  "$DECK_HANDOUT_DRAWINGS_MIGRATION" "$SAVED_VERSION_CHANGES_MIGRATION" "$PLAN_SAVED_CHANGES_MIGRATION"
  "$CURATION_APPROVAL_MIGRATION" "$BACKUP_SETUP_RECOVERY_CHOICES_MIGRATION" "$LATEST_MIGRATION"
)
# Check that the manually reversed schema still describes the registered migration tail.
REGISTERED_PENDING="$(sed -n "s/^    name: '\([0-9][a-z0-9_]*\)',\$/\1/p" "$ROOT/app/src/migrations/index.ts" |
  awk -v first="$ARES_ID_MIGRATION" 'found || $0 == first { found = 1; print }')"
[[ "$REGISTERED_PENDING" == "$(printf '%s\n' "${PENDING_MIGRATIONS[@]}")" ]] \
  || die "update the older-schema fixture to match the migration registry"
PENDING_COUNT="$(printf '%s\n' "$REGISTERED_PENDING" | wc -l | tr -d ' ')"
PENDING_NAMES="$(printf "'%s'," "${PENDING_MIGRATIONS[@]}")"
JOB_TASKS="'inline', 'generateVersionArtifact', 'emailVersionArtifact', 'expireEditRecovery', 'messagePing', 'passwordResetEmail'"
# document_id_fingerprints only recomputes data, so it has no schema to reverse.
ONE_MIGRATION_BEHIND="ALTER TABLE discussion_topics DROP COLUMN original_version_label,
  DROP COLUMN original_slide;
ALTER TABLE backup_jobs ALTER COLUMN result TYPE text;
    UPDATE backup_jobs SET result = 'setup-failed' WHERE result IN (
      'usb-earlier-key', 'usb-key-missing', 'usb-no-recovery-key', 'usb-keys-unverified', 'usb-ares-key-changed',
      'usb-keys-conflict', 'disk-keys-conflict', 'remote-keys-conflict', 'earlier-key-mismatch',
      'usb-move-failed', 'setup-installation-changed'
    );
    DROP TYPE enum_backup_jobs_result;
    CREATE TYPE enum_backup_jobs_result AS ENUM (
      'incomplete', 'disk', 'usb', 'listed', 'list-partial', 'checked',
      'refused', 'busy', 'backup-failed', 'list-failed', 'check-failed', 'key-missing',
      'unavailable', 'setup-ready', 'recipient-missing', 'usb-listed', 'usb-list-failed', 'set-up',
      'mismatch', 'wrong-password', 'drive-missing', 'drive-read-only', 'root-needed', 'setup-failed',
      'time-set', 'time-failed', 'drive-in-use', 'drive-full'
    );
    ALTER TABLE backup_jobs ALTER COLUMN result TYPE enum_backup_jobs_result
      USING result::enum_backup_jobs_result;
ALTER TABLE lesson_bundle_versions DROP COLUMN curation_approved_at,
  DROP COLUMN curation_approved_by_id, DROP COLUMN curation_decision;
ALTER TABLE deck_versions DROP COLUMN curation_approved_at,
  DROP COLUMN curation_approved_by_id, DROP COLUMN curation_decision;
DROP TABLE lesson_bundle_versions_change_tags, lesson_bundle_versions_changed_parts;
DROP TYPE enum_lesson_bundle_versions_change_tags;
ALTER TABLE lesson_bundle_versions DROP COLUMN change_note, DROP COLUMN release_base;
DROP TABLE deck_versions_change_tags, deck_versions_numbers;
DROP TYPE enum_deck_versions_change_tags;
ALTER TABLE deck_versions DROP COLUMN change_note, DROP COLUMN change_count_unknown,
  DROP COLUMN release_base;
ALTER TABLE deck_versions_aids_sections_table_cells DROP COLUMN figure;
ALTER TABLE deck_versions_aids_sections_cards DROP COLUMN figure;
ALTER TABLE deck_versions_aids_sections DROP COLUMN figure, DROP COLUMN after_figure;
ALTER TABLE deck_versions DROP COLUMN aids_layout;
DROP TABLE deck_versions_spec_slides_blocks_vectors_rows,
  deck_versions_spec_slides_blocks_vectors;
ALTER TABLE deck_versions_spec_slides DROP COLUMN materials_cue;
ALTER TABLE deck_versions_spec_slides_blocks DROP COLUMN vectors_listed;
ALTER TABLE deck_versions DROP COLUMN spec_hero_omit_art;
ALTER TABLE discussion_topics DROP COLUMN edited_at, DROP COLUMN withdrawn_at,
  DROP COLUMN usage_key;
ALTER TABLE discussion_replies DROP COLUMN edited_at, DROP COLUMN withdrawn_at,
  DROP COLUMN usage_key;
ALTER TABLE supporting_files DROP COLUMN document_id;
ALTER TABLE decks DROP COLUMN documents_presentation, DROP COLUMN documents_teacher_notes,
  DROP COLUMN documents_reference_figures;
ALTER TABLE deck_versions DROP COLUMN spec_documents_presentation,
  DROP COLUMN spec_documents_teacher_notes, DROP COLUMN spec_documents_reference_figures;
ALTER TABLE deck_versions_aids DROP COLUMN document_id;
DROP TABLE feedback_notes_tags, feedback_notes;
DROP TYPE enum_feedback_notes_tags, enum_feedback_notes_source;
ALTER TABLE discussion_topics DROP COLUMN handled_at, DROP COLUMN handled_by_id;
DROP TABLE discussion_topics_tags, discussion_replies_tags;
DROP TYPE enum_discussion_topics_tags, enum_discussion_replies_tags;
ALTER TABLE discussion_topics DROP COLUMN ref_deck_id, DROP COLUMN ref_lesson, DROP COLUMN ref_slide,
  DROP COLUMN ref_lesson_key;
ALTER TABLE discussion_replies DROP COLUMN ref_deck_id, DROP COLUMN ref_lesson, DROP COLUMN ref_slide,
  DROP COLUMN ref_lesson_key;
ALTER TABLE lesson_bundle_versions
  DROP COLUMN meta_documents_lesson_sequence, DROP COLUMN meta_documents_final_explanation,
  DROP COLUMN meta_documents_final_explanation_teacher_key, DROP COLUMN meta_documents_summary_table,
  DROP COLUMN meta_documents_student_summary_table, DROP COLUMN meta_documents_compact_teacher_guide;
DROP TABLE official_history;
ALTER TABLE recently_deleted DROP COLUMN versions, DROP COLUMN was_official,
  DROP COLUMN document_kind, DROP COLUMN ares_unit_id;
ALTER TABLE payload_locked_documents_rels DROP COLUMN classroom_keys_id;
ALTER TABLE payload_preferences_rels DROP COLUMN classroom_keys_id;
DROP TABLE classroom_keys;
DROP TABLE deleted_staff;
ALTER TABLE system_settings DROP COLUMN features_classroom_manager;
DELETE FROM favorites WHERE deck_version_id IS NOT NULL;
ALTER TABLE favorites DROP CONSTRAINT favorites_one_target, DROP COLUMN deck_version_id,
  DROP COLUMN deck_id, ALTER COLUMN version_id SET NOT NULL;
ALTER TABLE users DROP COLUMN must_change_password;
ALTER TABLE system_settings DROP COLUMN school_address;
ALTER TABLE recently_deleted DROP COLUMN replaced;
DROP TABLE users_rels;
ALTER TABLE system_settings DROP COLUMN features_online_school;
DROP TABLE system_settings_term_corrections;
DROP TABLE usage_counts, usage_seen;
DROP TYPE enum_usage_counts_action, enum_usage_counts_period_kind, enum_usage_seen_period_kind;
DELETE FROM payload_jobs_log WHERE task_slug = 'usageCounts';
DELETE FROM payload_jobs WHERE task_slug = 'usageCounts';
ALTER TABLE deck_versions DROP COLUMN spec_summary_teacher_only;
ALTER TABLE lesson_plans DROP COLUMN official_change_source;
DROP TYPE enum_lesson_plans_official_change_source;
DROP TABLE backup_jobs;
DROP TYPE enum_backup_jobs_job, enum_backup_jobs_result;
DELETE FROM payload_jobs_log WHERE task_slug = 'aresUpload';
DELETE FROM payload_jobs WHERE task_slug = 'aresUpload';
DELETE FROM payload_jobs_log WHERE task_slug = 'setupTeachingMaterials';
DELETE FROM payload_jobs WHERE task_slug = 'setupTeachingMaterials';
ALTER TABLE lesson_bundle_versions DROP COLUMN setup_file_date;
ALTER TABLE deck_versions DROP COLUMN ares_release_date, DROP COLUMN setup_file_date;
ALTER TABLE supporting_files DROP COLUMN ares_release_date, DROP COLUMN setup_file_date;
ALTER TABLE system_settings DROP COLUMN setup_finished_at, DROP COLUMN setup_materials_job_id,
  DROP COLUMN setup_materials_skipped, DROP COLUMN setup_preparation, DROP COLUMN setup_teachers_added;
DROP INDEX \"lesson_bundle_versions_replaced_at_idx\", \"lessonPlan_round_semver_idx\",
  \"deck_versions_replaced_at_idx\", \"deck_round_semver_idx\";
CREATE UNIQUE INDEX \"lessonPlan_semver_idx\" ON lesson_bundle_versions (lesson_plan_id, semver);
CREATE UNIQUE INDEX \"deck_semver_idx\" ON deck_versions (deck_id, semver);
ALTER TABLE lesson_plans DROP COLUMN round;
ALTER TABLE lesson_bundle_versions DROP COLUMN round, DROP COLUMN replaced_at;
ALTER TABLE decks DROP COLUMN round;
ALTER TABLE deck_versions DROP COLUMN round, DROP COLUMN replaced_at;
ALTER TABLE system_settings DROP COLUMN hardware_id, DROP COLUMN copied_hardware_id,
  DROP COLUMN ares_school_code,
  DROP COLUMN setup_by, DROP COLUMN setup_at;
ALTER TABLE deck_versions DROP COLUMN spec_goals_caption;
DELETE FROM payload_jobs_log WHERE task_slug = 'warmLessonPlans';
DELETE FROM payload_jobs WHERE task_slug = 'warmLessonPlans';
DROP TABLE email_outcome;
DROP TABLE users_editing_tours_seen;
ALTER TABLE users DROP COLUMN tour_seen_at;
DROP TABLE deck_versions_spec_slides_notes_ordered_items,
  deck_versions_spec_slides_notes_ordered, deck_versions_spec_slides_cfu_options,
  deck_versions_spec_cfu_expected, deck_versions_spec_cfu_held;
ALTER TABLE deck_versions_spec_slides DROP COLUMN cfu_id, DROP COLUMN cfu_figure_id,
  DROP COLUMN cfu_question, DROP COLUMN cfu_answer, DROP COLUMN cfu_module, DROP COLUMN cfu_lesson_id,
  DROP COLUMN cfu_part, DROP COLUMN cfu_returned_side, DROP COLUMN cfu_returned_title;
ALTER TABLE deck_versions DROP COLUMN spec_exit_ticket, DROP COLUMN spec_cfu_expected_listed,
  DROP COLUMN aids_no_aid_reason;
DROP TABLE editing_access_requests;
DROP TYPE enum_editing_access_requests_status;
ALTER TABLE users DROP COLUMN teaching_grid_completed;
ALTER TABLE deck_versions DROP COLUMN spec_unit_id, DROP COLUMN spec_lesson_id,
  DROP COLUMN aids_unit_id, DROP COLUMN aids_lesson_id;
DROP TABLE recently_deleted_files, recently_deleted, recently_deleted_file_cleanup;
ALTER TABLE users DROP COLUMN first_sign_in_pending, DROP COLUMN first_sign_in_hash,
  DROP COLUMN first_sign_in_nonce, DROP COLUMN first_sign_in_expires_at, DROP COLUMN first_sign_in_attempts;
DELETE FROM payload_jobs WHERE task_slug = 'purgeDeletedItems';
DELETE FROM payload_jobs_log WHERE task_slug = 'purgeDeletedItems';
DELETE FROM payload_jobs WHERE task_slug = 'accountConfirmationEmail';
DELETE FROM payload_jobs_log WHERE task_slug = 'accountConfirmationEmail';
ALTER TABLE lesson_plans_ares_lessons DROP COLUMN retired;
ALTER TABLE decks ALTER COLUMN lesson_number SET NOT NULL, DROP COLUMN lesson_key;
ALTER TABLE system_settings DROP COLUMN features_email_confirmation;
ALTER TABLE supporting_files DROP COLUMN lesson_key;
ALTER TABLE messages DROP COLUMN deck_version_id;
ALTER TABLE discussion_topics DROP COLUMN ref_deck_version_id;
ALTER TABLE discussion_replies DROP COLUMN ref_deck_version_id;
DELETE FROM payload_jobs_log WHERE task_slug = 'prewarmDeckArtifacts';
DELETE FROM payload_jobs WHERE task_slug = 'prewarmDeckArtifacts';
DROP INDEX payload_jobs_generate_version_artifact_pending_unique;
ALTER TABLE payload_jobs_log ALTER COLUMN task_slug SET DATA TYPE text;
DROP TYPE enum_payload_jobs_log_task_slug;
CREATE TYPE enum_payload_jobs_log_task_slug AS ENUM($JOB_TASKS);
ALTER TABLE payload_jobs_log ALTER COLUMN task_slug SET DATA TYPE enum_payload_jobs_log_task_slug USING task_slug::enum_payload_jobs_log_task_slug;
ALTER TABLE payload_jobs ALTER COLUMN task_slug SET DATA TYPE text;
DROP TYPE enum_payload_jobs_task_slug;
CREATE TYPE enum_payload_jobs_task_slug AS ENUM($JOB_TASKS);
ALTER TABLE payload_jobs ALTER COLUMN task_slug SET DATA TYPE enum_payload_jobs_task_slug USING task_slug::enum_payload_jobs_task_slug;
CREATE UNIQUE INDEX payload_jobs_generate_version_artifact_pending_unique
  ON payload_jobs ((input ->> 'versionId'), (input ->> 'kind'))
  WHERE task_slug = 'generateVersionArtifact' AND completed_at IS NULL AND has_error IS NOT TRUE
    AND input ->> 'versionId' IS NOT NULL AND input ->> 'kind' IS NOT NULL;
DROP TABLE lesson_plans_ares_lessons;
ALTER TABLE lesson_plans DROP COLUMN ares_unit_id;
ALTER TABLE lesson_bundle_versions DROP COLUMN meta_unit_id,
  DROP COLUMN ares_identity_release_id, DROP COLUMN ares_identity_release_date;
ALTER TABLE lesson_bundle_versions_lessons DROP COLUMN lesson_id;
DELETE FROM payload_migrations WHERE name IN (${PENDING_NAMES%,});"
SCHOOL_SETTINGS_PROBE="SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
  AND table_name = 'system_settings'
  AND column_name IN ('ares_school_code', 'setup_by', 'setup_at', 'hardware_id', 'copied_hardware_id');"
DECK_PILOT_CFU_PROBE="SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
  AND (table_name, column_name) IN (('deck_versions', 'spec_exit_ticket'),
    ('deck_versions', 'aids_no_aid_reason'), ('deck_versions_spec_slides', 'cfu_question'),
    ('deck_versions_spec_slides_cfu_options', 'value'));"
VERSION_ROUNDS_PROBE="SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
  AND (table_name, column_name) IN (('lesson_plans', 'round'), ('lesson_bundle_versions', 'round'),
    ('lesson_bundle_versions', 'replaced_at'), ('decks', 'round'), ('deck_versions', 'round'),
    ('deck_versions', 'replaced_at'));"
TOUR_SEEN_PROBE="SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
  AND (table_name, column_name) IN (('users', 'tour_seen_at'),
    ('users_editing_tours_seen', 'subject_grade_id'));"
EDITING_ACCESS_PROBE="SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
  AND (table_name, column_name) IN (('editing_access_requests', 'status'),
    ('users', 'teaching_grid_completed'));"
SCHEMA_PROBE="SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
  AND (table_name, column_name) IN (('lesson_plans', 'ares_unit_id'),
    ('lesson_bundle_versions', 'meta_unit_id'), ('lesson_bundle_versions_lessons', 'lesson_id'));"
REFERENCES_PROBE="SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
  AND (table_name, column_name) IN (('messages', 'deck_version_id'),
    ('discussion_topics', 'ref_deck_version_id'), ('discussion_replies', 'ref_deck_version_id'));"
JOB_TASK_PROBE="SELECT count(*) FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
  WHERE t.typname IN ('enum_payload_jobs_task_slug', 'enum_payload_jobs_log_task_slug')
    AND e.enumlabel = 'prewarmDeckArtifacts';"
ACCOUNT_CONFIRMATION_PROBE="SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
  AND table_name = 'system_settings' AND column_name = 'features_email_confirmation';"
ACCOUNT_CONFIRMATION_TASK_PROBE="SELECT count(*) FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
  WHERE t.typname IN ('enum_payload_jobs_task_slug', 'enum_payload_jobs_log_task_slug')
    AND e.enumlabel = 'accountConfirmationEmail';"
ATTACHMENTS_PROBE="SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
  AND (table_name, column_name) IN (('decks', 'lesson_key'), ('supporting_files', 'lesson_key'));"
FIRST_SIGN_IN_PROBE="SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
  AND table_name = 'users' AND column_name IN ('first_sign_in_pending', 'first_sign_in_hash',
    'first_sign_in_nonce', 'first_sign_in_expires_at', 'first_sign_in_attempts');"
DECK_IDS_PROBE="SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
  AND table_name = 'deck_versions' AND column_name IN ('spec_unit_id', 'spec_lesson_id',
    'aids_unit_id', 'aids_lesson_id');"
RETIREMENT_PROBE="SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
  AND table_name = 'lesson_plans_ares_lessons' AND column_name = 'retired';"
RECENTLY_DELETED_PROBE="SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'
  AND table_name IN ('recently_deleted', 'recently_deleted_files', 'recently_deleted_file_cleanup');"
NEW="lesson3-20261002T000000Z-newer-schema.dump.age"
# Pre-existing deck identity and ancestry must also survive the additive migration.
# Seed a completed cache job and its log so the enum rollback is tested regardless of boot timing.
variant "$OLD" "WITH prewarm AS (
    INSERT INTO payload_jobs (task_slug, completed_at) VALUES ('prewarmDeckArtifacts', now())
    RETURNING id
  )
  INSERT INTO payload_jobs_log (_order, _parent_id, id, executed_at, completed_at, task_slug, task_i_d, state)
    SELECT 1, id, gen_random_uuid()::text, now(), now(), 'prewarmDeckArtifacts', 'probe-prewarm', 'succeeded'
    FROM prewarm;
  $ONE_MIGRATION_BEHIND
  INSERT INTO decks (title, lesson_plan_id, subject_grade_id, substrand_id, lesson_number, import_fingerprint, uid)
    SELECT 'Probe deck', id, subject_grade_id, '1.1.1', 1, 'probe-import', gen_random_uuid()::text
    FROM lesson_plans WHERE title = 'Probe plan A';
  INSERT INTO deck_versions (deck_id, subject_grade_id, semver, uid, origin_installation)
    SELECT id, subject_grade_id, '1.0.0', gen_random_uuid()::text,
      (SELECT installation_id FROM system_settings ORDER BY id LIMIT 1)
    FROM decks WHERE title = 'Probe deck';
  WITH child AS (
    INSERT INTO deck_versions (deck_id, subject_grade_id, semver, source_version_id, uid, origin_installation, source_version_key)
      SELECT v.deck_id, v.subject_grade_id, '1.0.1', v.id, gen_random_uuid()::text, v.origin_installation, v.uid
      FROM deck_versions v JOIN decks d ON d.id = v.deck_id WHERE d.title = 'Probe deck' AND v.semver = '1.0.0'
      RETURNING id, source_version_key
  )
  INSERT INTO deck_versions_texts (\"order\", parent_id, path, text)
    SELECT 1, id, 'lineageKeys', source_version_key FROM child;"
variant "$NEW" "INSERT INTO payload_migrations (name, batch) VALUES ('29991231_000000_from_the_future', 99);"
# Issue 770: plan A after an upload replaced it. A copy of its Official stands in for the old imported
# 1.0.0, replaced and still in round 1, beside the Official, now 1.0.0 in round 2: the same number twice,
# which only the (plan, round, semver) index allows. The Official keeps its content, so the drill's
# in-server render is unchanged.
REPLACED="lesson3-20261003T000000Z-replaced-plan.dump.age"
variant "$REPLACED" "
  CREATE TEMP TABLE old_official AS SELECT v.* FROM lesson_bundle_versions v
    JOIN lesson_plans p ON p.official_version_id = v.id WHERE p.title = 'Probe plan A';
  UPDATE old_official SET id = nextval(pg_get_serial_sequence('lesson_bundle_versions', 'id')),
    uid = gen_random_uuid()::text, title = 'Probe plan A (replaced)',
    replaced_at = now() - interval '10 days';
  UPDATE lesson_bundle_versions SET round = 2 WHERE id = (SELECT official_version_id FROM lesson_plans
    WHERE title = 'Probe plan A');
  INSERT INTO lesson_bundle_versions SELECT * FROM old_official;
  UPDATE lesson_plans SET round = 2 WHERE title = 'Probe plan A';"

# ─── The property the swap rests on, re-verified on this Postgres ────────────────────────────────────
say "transactional rename on $(sql postgres "SHOW server_version;")"
sql postgres "CREATE DATABASE probe_rename_a;" >/dev/null
OUTPUT="$(dc exec -T postgres psql -U lesson3 -d postgres -v ON_ERROR_STOP=1 2>&1 <<'SQL'
BEGIN;
ALTER DATABASE probe_rename_a RENAME TO probe_rename_b;
ALTER DATABASE probe_rename_missing RENAME TO probe_rename_a;
COMMIT;
SQL
)"
check "a failed second rename rolls back the first" eq "$(sql postgres "SELECT string_agg(datname, ' ') FROM pg_database WHERE datname LIKE 'probe_rename%';")" probe_rename_a
sql postgres "DROP DATABASE probe_rename_a;" >/dev/null

# The live state every scenario from here on starts from: a changed file record, and different bytes so
# swap and undo can tell the two files apart. Part 2 starts here directly (see RESTORE_PROBE_PART).
prepare_swap_state() {
  sql lesson3 "UPDATE supporting_files SET filesize = 15 WHERE filename = 'probe.pdf';" >/dev/null \
    || die "supporting file metadata update failed"
  in_files 'mkdir -p "$1"; printf "%s" "new support PDF" >"$1/probe.pdf"' "$(supporting_key lesson3)" >/dev/null \
    || die "supporting file replacement failed"
}

if in_part 1; then
# ─── Refusals: nothing live changes ──────────────────────────────────────────────────────────────────
say "refusals"
BEFORE_DBS="$(dbs)"
T_ENV="-e AGE_IDENTITY=$SANDBOX/keys/wrong" restore "" --local-file "$B1_PATH" --into lesson3 --force-prod
check "wrong key is refused" bad_exit
check "wrong key says the key did not decrypt" has "did not decrypt"
check "wrong key leaves no journal" no_journal
check "wrong key leaves the databases as they were" eq "$(dbs)" "$BEFORE_DBS"

# A copied backup with a missing or damaged pool entry must stop before even staging the database.
OBJECT="$SANDBOX/local-copy/files/$HASH.age"
mv "$OBJECT" "$OBJECT.good"
for fault in missing unauthentic wrong-content; do
  case "$fault" in
    unauthentic) printf 'damaged age bytes' >"$OBJECT" ;;
    wrong-content) printf 'different PDF!' | T age -r "$RECIPIENT" -o "$OBJECT" ;;
  esac
  restore "" --local-file "$B1_PATH" --into lesson3 --force-prod
  check "$fault pool entry refuses the restore" bad_exit
  check "$fault pool entry appears in the file count" has "1 supporting file(s) missing or wrong"
  check "$fault pool entry leaves no journal" no_journal
  check "$fault pool entry leaves the databases as they were" eq "$(dbs)" "$BEFORE_DBS"
  check "$fault pool entry leaves the live data as it was" eq "$(plans)" 2
  rm -f "$OBJECT"
done
mv "$OBJECT.good" "$OBJECT"

T_ENV="--tmpfs /small:size=64k -e TMPDIR=/small" restore "" --local-file "$B1_PATH" --into lesson3 --force-prod
check "no space for the decrypted dump is refused" has "not enough space for the decrypted backup"
check "no tmp space leaves no journal" no_journal

T_ENV="-e RESTORE_DUMP_EXPANSION=100000000" restore "" --local-file "$B1_PATH" --into lesson3 --force-prod
check "no space on the database volume is refused" has "not enough space on the database volume"
check "no volume space leaves the databases as they were" eq "$(dbs)" "$BEFORE_DBS"

restore "" --local-file "$NEW" --into lesson3 --force-prod
check "a backup from newer software is refused" has "NEWER software"
check "the newer backup names the unknown migration" has "29991231_000000_from_the_future"
check "the refused copy is dropped" eq "$(dbs)" "$BEFORE_DBS"
check "the refused restore closes its journal" no_journal
check "live still has both plans after the refusals" eq "$(plans)" 2

restore "" --discard-previous
check "--discard-previous with nothing to discard is refused" bad_exit

# ─── Pre-confirmation interruptions are reversed ─────────────────────────────────────────────────────
for step in staging migrating checking; do
  say "interrupt after '$step', then --resume"
  T_ENV="-e RESTORE_TEST_INTERRUPT_AFTER=$step" restore "" --local-file "$B1_PATH" --into lesson3 --force-prod
  check "[$step] the run was interrupted" eq "$(state)" "$step"
  restore "" --resume
  check "[$step] resume reverses it" has "reversing the unconfirmed restore"
  check "[$step] the staged copy is gone" eq "$(dbs)" "$BEFORE_DBS"
  check "[$step] the journal is closed" no_journal
  check "[$step] live is untouched" eq "$(plans)" 2
done

say "older-schema backup: migrate the INCOMING database only; interrupt after 'checked'"
# Give live the same older schema so a migration that touched it would be visible.
rollback_output="$(sql lesson3 "$ONE_MIGRATION_BEHIND" -q)" || die "preparing live older schema failed: $rollback_output"
T_ENV="-e RESTORE_TEST_INTERRUPT_AFTER=checked" restore "" --local-file "$OLD" --into lesson3 --force-prod
INCOMING="$(jkey incoming)"
check "[checked] the run reached the confirmation" eq "$(state)" checked
check "[checked] the schema check counted the pending migrations" has "; $PENDING_COUNT to apply"
check "[checked] the in-server check rendered DOCX and PDF" has "rendered PDF through Gotenberg"
check "[checked] incoming got the migration" eq "$(sql "$INCOMING" "SELECT count(*) FROM payload_migrations WHERE name = '$LATEST_MIGRATION';")" 1
check "[checked] older plans keep an unknown Official change source" eq "$(sql "$INCOMING" "SELECT count(*) FROM lesson_plans WHERE official_change_source IS NOT NULL;")" 0
check "[checked] incoming got the version round columns" eq "$(sql "$INCOMING" "$VERSION_ROUNDS_PROBE")" 6
check "[checked] incoming plans, presentations and versions are all round 1, none replaced" eq "$(sql "$INCOMING" "
  SELECT (SELECT count(*) FROM lesson_plans WHERE round <> 1)
       + (SELECT count(*) FROM lesson_bundle_versions WHERE round <> 1 OR replaced_at IS NOT NULL)
       + (SELECT count(*) FROM decks WHERE round <> 1)
       + (SELECT count(*) FROM deck_versions WHERE round <> 1 OR replaced_at IS NOT NULL);")" 0
check "[checked] incoming version numbers are unique per round" eq "$(sql "$INCOMING" "
  SELECT count(*) FROM pg_indexes WHERE indexname IN ('lessonPlan_round_semver_idx', 'deck_round_semver_idx')
    AND indexdef LIKE 'CREATE UNIQUE INDEX%';")" 2
check "[checked] incoming got the school setup and hardware columns" eq "$(sql "$INCOMING" "$SCHOOL_SETTINGS_PROBE")" 5
check "[checked] incoming got the welcome tour schema" eq "$(sql "$INCOMING" "$TOUR_SEEN_PROBE")" 2
check "[checked] incoming got the presentation CFU schema" eq "$(sql "$INCOMING" "$DECK_PILOT_CFU_PROBE")" 4
check "[checked] incoming got the editing access schema" eq "$(sql "$INCOMING" "$EDITING_ACCESS_PROBE")" 2
check "[checked] incoming got the presentation ID columns" eq "$(sql "$INCOMING" "$DECK_IDS_PROBE")" 4
check "[checked] incoming got the Recently deleted tables" eq "$(sql "$INCOMING" "$RECENTLY_DELETED_PROBE")" 3
check "[checked] incoming got the first sign-in columns" eq "$(sql "$INCOMING" "$FIRST_SIGN_IN_PROBE")" 5
check "[checked] incoming got the account confirmation setting" eq "$(sql "$INCOMING" "$ACCOUNT_CONFIRMATION_PROBE")" 1
check "[checked] incoming got the account confirmation job task" eq "$(sql "$INCOMING" "$ACCOUNT_CONFIRMATION_TASK_PROBE")" 2
check "[checked] incoming got the lesson retirement column" eq "$(sql "$INCOMING" "$RETIREMENT_PROBE")" 1
check "[checked] incoming got the lesson attachment columns" eq "$(sql "$INCOMING" "$ATTACHMENTS_PROBE")" 2
check "[checked] incoming got the ARES identity migration" eq "$(sql "$INCOMING" "SELECT count(*) FROM payload_migrations WHERE name = '$ARES_ID_MIGRATION';")" 1
check "[checked] incoming got its schema change" eq "$(sql "$INCOMING" "$SCHEMA_PROBE")" 3
check "[checked] incoming got the prewarm migration" eq "$(sql "$INCOMING" "SELECT count(*) FROM payload_migrations WHERE name = '$PREWARM_MIGRATION';")" 1
check "[checked] incoming got the prewarm job task" eq "$(sql "$INCOMING" "$JOB_TASK_PROBE")" 2
check "[checked] incoming got the presentation reference columns" eq "$(sql "$INCOMING" "$REFERENCES_PROBE")" 3
check "[checked] saved lesson content and Official survive without guessed IDs" eq "$(sql "$INCOMING" "
  SELECT count(*) FROM lesson_plans p JOIN lesson_bundle_versions v ON v.id = p.official_version_id
  JOIN lesson_bundle_versions_lessons l ON l._parent_id = v.id
  WHERE p.title = 'Probe plan A' AND v.semver = '1.0.0' AND l.slo_purpose = 'Understand the fixture.'
    AND p.ares_unit_id IS NULL AND v.meta_unit_id IS NULL AND l.lesson_id IS NULL
    AND NOT EXISTS (SELECT FROM lesson_plans_ares_lessons);")" 1
check "[checked] incoming deck and versions keep worldwide IDs and their school" eq "$(sql "$INCOMING" "
  SELECT count(*) FROM deck_versions v JOIN decks d ON d.id = v.deck_id
  WHERE d.title = 'Probe deck' AND d.uid::uuid IS NOT NULL AND v.uid::uuid IS NOT NULL
    AND v.origin_installation = (SELECT installation_id FROM system_settings ORDER BY id LIMIT 1);")" 2
check "[checked] incoming version records its surviving parent's key" eq "$(sql "$INCOMING" "
  SELECT count(*) FROM deck_versions v JOIN deck_versions p ON p.id = v.source_version_id
  JOIN decks d ON d.id = v.deck_id
  WHERE d.title = 'Probe deck' AND v.semver = '1.0.1' AND v.source_version_key = p.uid
    AND ARRAY(SELECT text FROM deck_versions_texts WHERE parent_id = v.id AND path = 'lineageKeys'
              ORDER BY \"order\") = ARRAY[p.uid];")" 1
check "[checked] live did NOT get the migration" eq "$(sql lesson3 "SELECT count(*) FROM payload_migrations WHERE name = '$LATEST_MIGRATION';")" 0
check "[checked] live did NOT get the version round columns" eq "$(sql lesson3 "$VERSION_ROUNDS_PROBE")" 0
check "[checked] live did NOT get the school setup and hardware columns" eq "$(sql lesson3 "$SCHOOL_SETTINGS_PROBE")" 0
check "[checked] live did NOT get the welcome tour schema" eq "$(sql lesson3 "$TOUR_SEEN_PROBE")" 0
check "[checked] live did NOT get the presentation CFU schema" eq "$(sql lesson3 "$DECK_PILOT_CFU_PROBE")" 0
check "[checked] live did NOT get the editing access schema" eq "$(sql lesson3 "$EDITING_ACCESS_PROBE")" 0
check "[checked] live did NOT get the presentation ID columns" eq "$(sql lesson3 "$DECK_IDS_PROBE")" 0
check "[checked] live did NOT get the Recently deleted tables" eq "$(sql lesson3 "$RECENTLY_DELETED_PROBE")" 0
check "[checked] live did NOT get the first sign-in columns" eq "$(sql lesson3 "$FIRST_SIGN_IN_PROBE")" 0
check "[checked] live did NOT get the account confirmation setting" eq "$(sql lesson3 "$ACCOUNT_CONFIRMATION_PROBE")" 0
check "[checked] live did NOT get the account confirmation job task" eq "$(sql lesson3 "$ACCOUNT_CONFIRMATION_TASK_PROBE")" 0
check "[checked] live did NOT get the lesson retirement column" eq "$(sql lesson3 "$RETIREMENT_PROBE")" 0
check "[checked] live did NOT get the attachment columns" eq "$(sql lesson3 "$ATTACHMENTS_PROBE")" 0
check "[checked] live did NOT get the schema change" eq "$(sql lesson3 "$SCHEMA_PROBE")" 0
check "[checked] live did NOT get the prewarm job task" eq "$(sql lesson3 "$JOB_TASK_PROBE")" 0
check "[checked] live did NOT get the presentation reference columns" eq "$(sql lesson3 "$REFERENCES_PROBE")" 0
check "[checked] the lock file survives the kill" test -f "$SANDBOX/out/ops/.restore.lock"
restore "" --resume
check "[checked] the kill left no lock to clear" bad_lock_message
check "[checked] resume reverses it" eq "$(dbs)" "$BEFORE_DBS"
dc run --rm --no-deps -T migrate >/dev/null 2>&1 || die "re-migrating live failed"
check "re-migrating live kept the supporting file's worldwide ID and origin" eq "$(sql lesson3 "
  SELECT count(*) FROM supporting_files WHERE filename = 'probe.pdf' AND uid::uuid IS NOT NULL
    AND origin_installation = (SELECT installation_id FROM system_settings ORDER BY id LIMIT 1)
    AND content_hash IS NULL;")" 1
prepare_swap_state

say "declining the typed confirmation"
restore "not-the-date" --local-file "$B1_PATH" --into lesson3 --force-prod
check "a wrong date is not a confirmation" has "not confirmed"
check "declining reverses the staged copy" eq "$(dbs)" "$BEFORE_DBS"
check "declining leaves live untouched" eq "$(plans)" 2

# ─── Writers blocked, atomic swap, then undo with post-swap work ─────────────────────────────────────
say "held connection; interrupt after 'writers-stopped'"
dc exec -d -T postgres psql -U lesson3 -d lesson3 -c "SELECT pg_sleep(600);" >/dev/null
sleep 2
check "a connection is being held" eq "$(sql postgres "SELECT count(*) FROM pg_stat_activity WHERE datname = 'lesson3' AND query LIKE '%pg_sleep%' AND pid <> pg_backend_pid();")" 1
T_ENV="-e RESTORE_TEST_INTERRUPT_AFTER=writers-stopped" restore "$B1_DATE" --local-file "$B1_PATH" --into lesson3 --force-prod
PREVIOUS="$(jkey previous)"; INCOMING="$(jkey incoming)"
check "[writers-stopped] the run stopped there" eq "$(state)" writers-stopped
check "[writers-stopped] the held connection was terminated" eq "$(sql postgres "SELECT count(*) FROM pg_stat_activity WHERE datname = 'lesson3';")" 0
OUTPUT="$(sql lesson3 "SELECT 1;")"
check "[writers-stopped] a new connection is refused" has "not currently accepting connections"
check "[writers-stopped] the app is stopped" eq "$(dc ps --services --status running | grep -c '^app$')" 0
restore "" --resume
check "[writers-stopped] resume completes to provisional" eq "$(state)" provisional
check "[writers-stopped] the live check rendered again" has "rendered PDF through Gotenberg"
check "swap: live can read the supporting PDF" eq "$(supporting_bytes lesson3)" "supporting PDF"
check "swap: live is now the backup (one plan)" eq "$(plans)" 1
check "swap: the previous database refuses connections" eq "$(sql postgres "SELECT datallowconn FROM pg_database WHERE datname = '$PREVIOUS';")" f
check "swap: the previous database keeps its own PDF" eq "$(supporting_bytes "$PREVIOUS")" "new support PDF"
check "swap: the previous database is kept with both plans" eq "$(count_blocked "$PREVIOUS" "SELECT count(*) FROM lesson_plans;")" 2
check "swap: exactly lesson3 and the previous database exist" eq "$(dbs)" "lesson3 $PREVIOUS"
check "swap: the app is running again" eq "$(dc ps --services --status running | grep -c '^app$')" 1
# A repeated drill checks every database for a shared folder, the fenced previous one included. It must
# use the folder the journal recorded and never reopen it: a run killed mid-check would leave it open.
restore "" --local-file "$B1_PATH" --into probe_fenced_check
restore "" --local-file "$B1_PATH" --into probe_fenced_check
check "fenced: a repeated drill beside the previous database passes" has "RESTORE DRILL PASSED"
check "fenced: the previous database still refuses connections" \
  eq "$(sql postgres "SELECT datallowconn FROM pg_database WHERE datname = '$PREVIOUS';")" f
check "fenced: the previous database keeps its own PDF" eq "$(supporting_bytes "$PREVIOUS")" "new support PDF"
sql postgres 'DROP DATABASE probe_fenced_check;' >/dev/null

restore "" --discard-previous
check "--discard-previous before --confirm is refused" has "run --confirm first"

say "post-swap work, then --undo interrupted after 'undo-backed-up'"
sql lesson3 "UPDATE lesson_plans SET title = 'Work saved after the restore went live';" >/dev/null
T_ENV="-e RESTORE_TEST_INTERRUPT_AFTER=undo-backed-up" restore "undo" --undo
check "[undo] the warning says post-restore work will be lost" has "WORK SAVED AFTER THE RESTORED DATABASE WENT LIVE WILL BE LOST BY UNDOING"
check "[undo-backed-up] the undo stopped there" eq "$(state)" undo-backed-up
T chown -R "$(id -u):$(id -g)" "$SANDBOX/backups"
UNDO_BACKUP="$(ls "$SANDBOX/backups/premigrate/" 2>/dev/null | grep -E 'prerestore-undo.*\.dump\.age$' | head -n1)"
check "[undo-backed-up] a prerestore-undo backup was taken" test -n "$UNDO_BACKUP"
restore "" --resume
check "[undo-backed-up] resume completes the undo" eq "$(state)" undone
check "undo: the previous PDF is live again" eq "$(supporting_bytes lesson3)" "new support PDF"
check "undo: the previous database is live again (two plans)" eq "$(plans)" 2
UNDONE="$(jkey undone)"
check "undo: the restored database is kept aside" eq "$(dbs)" "lesson3 $UNDONE"
restore "" --local-file "$SANDBOX/backups/premigrate/$UNDO_BACKUP" --into probe_undo_check
check "undo backup: it restores (drill path)" has "RESTORE DRILL PASSED"
check "undo backup: it holds the post-swap work" eq "$(sql probe_undo_check "SELECT count(*) FROM lesson_plans WHERE title = 'Work saved after the restore went live';")" 1
sql postgres "DROP DATABASE probe_undo_check;" >/dev/null
restore "$UNDONE" --discard-previous
check "--discard-previous after undo drops the undone database" eq "$(dbs)" "lesson3"
check "--discard-previous closes the journal" no_journal
check "the closed journal is kept in history" test -n "$(ls "$SANDBOX/out/ops/restore-history/")"

fi
in_part 1 || prepare_swap_state

# ─── The remaining interruption points, each completed by --resume, each followed by an undo ─────────
for pair in "1 approved undo-approved" "2 swapped undo-services-stopped" "2 starting undo-swapped"; do
  in_part "${pair%% *}" || continue
  pair="${pair#* }"
  fwd="${pair% *}"; back="${pair#* }"
  say "interrupt after '$fwd', resume; then undo interrupted after '$back', resume"
  T_ENV="-e RESTORE_TEST_INTERRUPT_AFTER=$fwd" restore "$B1_DATE" --local-file "$B1_PATH" --into lesson3 --force-prod
  check "[$fwd] the run stopped there" eq "$(state)" "$fwd"
  restore "" --resume
  check "[$fwd] resume completes to provisional" eq "$(state)" provisional
  check "[$fwd] live is the backup" eq "$(plans)" 1
  T_ENV="-e RESTORE_TEST_INTERRUPT_AFTER=$back" restore "undo" --undo
  check "[$back] the undo stopped there" eq "$(state)" "$back"
  restore "" --resume
  check "[$back] resume completes the undo" eq "$(state)" undone
  check "[$back] the previous database is live" eq "$(plans)" 2
  restore "$(jkey undone)" --discard-previous
  check "[$back] discarded and closed" no_journal
done

if in_part 2; then
# ─── Classroom Navigator's school key (issue 1090) ───────────────────────────────────────────────────
# One call on the port only the server can reach, from inside the app's container.
classroom_key() { # make — prints the key; revoke; or status KEY — prints what the staff list answers it
  dc exec -T app node -e '
const [operation, key] = process.argv.slice(1)
const base = "http://127.0.0.1:13001/api"
async function run() {
  if (operation === "status") {
    const headers = { Authorization: "classroom-keys API-Key " + key }
    return process.stdout.write(String((await fetch(base + "/v1/classroom/staff", { headers })).status))
  }
  const json = { "Content-Type": "application/json" }
  const password = "probe-only-1234"
  const login = await fetch(base + "/users/login", {
    method: "POST", headers: json, body: JSON.stringify({ email: "probe-admin@restore.test", password }),
  })
  if (!login.ok) throw new Error("login " + login.status)
  const headers = { ...json, Authorization: "JWT " + (await login.json()).token }
  const path = operation === "make" ? "/v1/classroom/key" : "/manage/classroom-key/revoke"
  const done = await fetch(base + path, { method: "POST", headers, body: JSON.stringify({ password }) })
  if (!done.ok) throw new Error(operation + " " + done.status + " " + await done.text())
  if (operation === "make") process.stdout.write((await done.json()).key)
}
run().catch(error => { console.error(error.message); process.exit(1) })' -- "$@" 2>&1
}
say "a restore, and undoing it, never bring back a revoked or replaced school key"
KEY_A="$(classroom_key make)" || die "could not make a school key: $KEY_A"
check "[key] a new key reads the staff list" eq "$(classroom_key status "$KEY_A")" 200
OUTPUT="$(T bash scripts/backup-db.sh --label weekly 2>&1)" || die "the backup with a school key failed: $OUTPUT"
KEY_BACKUP="$(T sh -c 'ls "$1"/weekly/*.dump.age | tail -n1' sh "$SANDBOX/backups")"
KEY_BACKUP_DATE="$(basename "$KEY_BACKUP" | sed -E 's/.*-([0-9]{4})([0-9]{2})([0-9]{2})T.*/\1-\2-\3/')"
OUTPUT="$(classroom_key revoke)"; EXIT=$?
check "[key] revoking works" ok_exit
check "[key] the revoked key is refused" eq "$(classroom_key status "$KEY_A")" 401
KEY_B="$(classroom_key make)" || die "could not make a second school key: $KEY_B"
restore "$KEY_BACKUP_DATE" --local-file "$KEY_BACKUP" --into lesson3 --force-prod
check "[key] the backup is restored" eq "$(state)" provisional
check "[key] its database holds the revoked key" eq "$(sql lesson3 'SELECT count(*) FROM classroom_keys;')" 1
check "[key] the revoked key is still refused, before anyone connects again" \
  eq "$(classroom_key status "$KEY_A")" 401
KEY_C="$(classroom_key make)" || die "could not make a school key after the restore: $KEY_C"
check "[key] connecting again works" eq "$(classroom_key status "$KEY_C")" 200
restore undo --undo
check "[key] the restore is undone" eq "$(state)" undone
check "[key] the database from before holds the key it had" \
  eq "$(sql lesson3 'SELECT count(*) FROM classroom_keys;')" 1
check "[key] that key was replaced since, so it is refused" eq "$(classroom_key status "$KEY_B")" 401
restore "$(jkey undone)" --discard-previous
check "[key] discarded and closed" no_journal
check "[key] both plans are live" eq "$(plans)" 2

# ⚑ THE REAL NETWORK PATH. The template's two port lines with free host ports, asked from the host's own
# network. A device on the school network reaches the main port only, and through Docker's proxy (always
# so over IPv6) it looks like the server's own gateway, so nothing it sends may open the staff list.
say "the school key works through the port on the server's loopback address, and through no other"
grep -qx '      - "3001:3000"' "$ROOT/deploy/online/compose.template.yaml" &&
  grep -qx '      - "127.0.0.1:13001:13001"' "$ROOT/deploy/online/compose.template.yaml" ||
  die "the template's published ports changed; update this check"
# Docker picks a free port from each range. ⚑ The ranges must not overlap: one port is on every address and
# the other on loopback, so the same number for both stops the app with "address already in use".
printf 'services:\n  app:\n    ports:\n      - "20000-20999:3000"\n      - "127.0.0.1:21000-21999:13001"\n' \
  >"$SANDBOX/compose.ports.yaml"
up_or_die "app did not start with published ports" \
  dc -f compose.yaml -f compose.ports.yaml up -d --no-deps app
check "[ports] the app boots" app_booted
KEY_D="$(classroom_key make)" || die "could not make a school key for the port check: $KEY_D"
APP_ID="$(dc ps -q app)"
MAIN_PORTS="$(docker port "$APP_ID" 3000)"
MAIN_PORT="$(sed -n 's/^0\.0\.0\.0://p' <<<"$MAIN_PORTS" | head -n1)"
MAIN_PORT_6="$(sed -n 's/^\[::\]://p' <<<"$MAIN_PORTS" | head -n1)"
OWN_PORTS="$(docker port "$APP_ID" 13001)"
check "[ports] the key's port is on the loopback address alone" eq "${OWN_PORTS%:*}" 127.0.0.1
OUTPUT="$(docker run --rm --network host "$TOOLS_IMAGE" node -e '
const { request } = require("node:http")
const { networkInterfaces } = require("node:os")
const [key, main, main6, own] = process.argv.slice(1)
const ask = (host, port) => new Promise((resolve) => {
  const headers = { Host: "127.0.0.1:13001", Authorization: "classroom-keys API-Key " + key }
  const req = request({ host, port, path: "/api/v1/classroom/staff", headers, timeout: 10000 }, (res) => {
    res.resume()
    resolve(res.statusCode)
  })
  req.on("timeout", () => req.destroy(Object.assign(new Error(), { code: "TIMEOUT" })))
  req.on("error", (error) => resolve(error.code))
  req.end()
})
const network = Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal)
async function run() {
  if (!network) throw new Error("this machine has no network address to ask from")
  console.log("own-loopback:" + await ask("127.0.0.1", own))
  console.log("own-network:" + await ask(network.address, own))
  console.log("main-loopback:" + await ask("127.0.0.1", main))
  console.log("main-network:" + await ask(network.address, main))
  if (main6) console.log("main-ipv6:" + await ask("::1", main6))
}
run().catch((error) => { console.error(error.message); process.exit(1) })' \
  -- "$KEY_D" "$MAIN_PORT" "$MAIN_PORT_6" "${OWN_PORTS##*:}" 2>&1)"
check "[ports] from the server itself the key works" has "own-loopback:200"
check "[ports] nothing answers on the network address" has "own-network:ECONNREFUSED"
check "[ports] the main port refuses it from the server" has "main-loopback:403"
check "[ports] the main port refuses it on the network address" has "main-network:403"
if [[ -n "$MAIN_PORT_6" ]]; then
  check "[ports] the main port refuses it over IPv6, which Docker passes on as the gateway" has "main-ipv6:403"
else
  say "[ports] Docker publishes no IPv6 port on this machine; that path was not checked"
fi
OUTPUT="$(classroom_key revoke)"; EXIT=$?
check "[ports] the key is revoked again" ok_exit
up_or_die "app did not start without its ports" dc up -d --no-deps app
check "[ports] the app boots without them" app_booted

# ─── Cache deletion faults: no startup until repair, in both directions ─────────────────────────────
say "restore cache deletion fault, repair and resume"
CACHE_MODE="$(dc exec -T app sh -c 'stat -c %a "$ARTIFACT_CACHE_DIR"')"
dc exec -T app sh -c 'echo retained > "$ARTIFACT_CACHE_DIR/probe-stale.bin"'
dc run --rm --no-deps -T --user 0 --entrypoint sh app -c 'chmod 0555 "$ARTIFACT_CACHE_DIR"' >/dev/null
restore "$B1_DATE" --local-file "$B1_PATH" --into lesson3 --force-prod
PREVIOUS="$(jkey previous)"
check "cache fault: restore fails" bad_exit
check "cache fault: restore explains repair and resume" has 'could not empty the export cache'
check "cache fault: restore keeps its swapped state" eq "$(state)" swapped
check "cache fault: app stays stopped after restore" eq "$(dc ps --services --status running | grep -cx app)" 0
check "cache fault: old database is retained" eq "$(dbs)" "lesson3 $PREVIOUS"
check "cache fault: artifact stays readable" dc run --rm --no-deps -T --entrypoint sh app -c 'test -r "$ARTIFACT_CACHE_DIR/probe-stale.bin"'
dc run --rm --no-deps -T --user 0 --entrypoint sh app -c "chmod $CACHE_MODE \"\$ARTIFACT_CACHE_DIR\"" >/dev/null
restore "" --resume
check "cache repair: restore resume succeeds" ok_exit
check "cache repair: restore reaches provisional" eq "$(state)" provisional
check "cache repair: restored content is live" eq "$(plans)" 1
check "cache repair: retained artifact was deleted" dc exec -T app sh -c 'test ! -e "$ARTIFACT_CACHE_DIR/probe-stale.bin"'

say "undo cache deletion fault, repair and resume"
dc exec -T app sh -c 'echo retained > "$ARTIFACT_CACHE_DIR/probe-stale.bin"'
dc run --rm --no-deps -T --user 0 --entrypoint sh app -c 'chmod 0555 "$ARTIFACT_CACHE_DIR"' >/dev/null
restore undo --undo
UNDONE="$(jkey undone)"
check "cache fault: undo fails" bad_exit
check "cache fault: undo explains repair and resume" has 'could not empty the export cache'
check "cache fault: undo keeps its swapped state" eq "$(state)" undo-swapped
check "cache fault: app stays stopped after undo" eq "$(dc ps --services --status running | grep -cx app)" 0
check "cache fault: undone database is retained" eq "$(dbs)" "lesson3 $UNDONE"
check "cache fault: undo artifact stays readable" dc run --rm --no-deps -T --entrypoint sh app -c 'test -r "$ARTIFACT_CACHE_DIR/probe-stale.bin"'
dc run --rm --no-deps -T --user 0 --entrypoint sh app -c "chmod $CACHE_MODE \"\$ARTIFACT_CACHE_DIR\"" >/dev/null
restore "" --resume
check "cache repair: undo resume succeeds" ok_exit
check "cache repair: undo completes" eq "$(state)" undone
check "cache repair: previous content is live" eq "$(plans)" 2
check "cache repair: undo artifact was deleted" dc exec -T app sh -c 'test ! -e "$ARTIFACT_CACHE_DIR/probe-stale.bin"'
restore "$UNDONE" --discard-previous
check "cache repair: undo journal can be closed" no_journal

# ─── Startup failure: offer --undo, never act alone ──────────────────────────────────────────────────
say "startup failure after the swap"
T_ENV="-e RESTORE_TEST_INTERRUPT_AFTER=swapped" restore "$B1_DATE" --local-file "$B1_PATH" --into lesson3 --force-prod
PREVIOUS="$(jkey previous)"
sql lesson3 "DROP TABLE lesson_bundle_versions CASCADE;" >/dev/null   # break the swapped-in database
restore "" --resume
check "startup failure exits non-zero" bad_exit
check "startup failure is reported" has "STARTUP CHECK FAILED"
check "startup failure offers --undo" has "scripts/restore-db.sh --undo"
check "startup failure records its state" eq "$(state)" live-check-failed
check "startup failure undoes nothing on its own" eq "$(dbs)" "lesson3 $PREVIOUS"
restore "undo" --undo
check "after a startup failure, --undo puts the previous database back" eq "$(plans)" 2
restore "$(jkey undone)" --discard-previous

# ─── The plain path: no interruption, --confirm, --discard-previous ──────────────────────────────────
say "uninterrupted restore, --confirm, --discard-previous"
dc exec -T app sh -c 'echo stale > "$ARTIFACT_CACHE_DIR/probe-stale.bin"'
restore "$B1_DATE" --local-file "$B1_PATH" --into lesson3 --force-prod --check-plan 1
PREVIOUS="$(jkey previous)"
check "restore completes" ok_exit
check "it ends provisional and says what to do" has "restore-db.sh --confirm"
check "the export cache was emptied" eq "$(dc exec -T app sh -c 'ls "$ARTIFACT_CACHE_DIR" | grep -c probe-stale.bin')" 0
check "the timeline was logged" test -s "$SANDBOX/out/ops/restore.log"
restore "" --confirm
check "--confirm accepts it" eq "$(state)" accepted
restore "wrong" --discard-previous
check "--discard-previous needs the database name typed" eq "$(dbs)" "lesson3 $PREVIOUS"
restore "$PREVIOUS" --discard-previous
check "--discard-previous drops the previous database" eq "$(dbs)" "lesson3"
check "live is the backup" eq "$(plans)" 1
OUTPUT="$(held_file dc restore)"; EXIT=$?
check "pooled restore: Recently deleted lists and restores the original held item" eq "$OUTPUT" "$HELD_ITEM_ID"
check "pooled restore: the restored file retains its original ID" eq "$(sql lesson3 "SELECT id FROM supporting_files WHERE filename = 'held.pdf';")" "$HELD_FILE_ID"
check "pooled restore: a signed-in download serves the held bytes" eq "$(download dc held.pdf)" "held worksheet"

# ─── The drill path is unchanged ─────────────────────────────────────────────────────────────────────
restore "" --local-file "$B1_PATH" --into lesson3_restore_check
check "the drill still passes" has "RESTORE DRILL PASSED"
check "the backup restores handout drawings, caption and key order" eq \
  "$(sql lesson3_restore_check "$HANDOUT_PROBE")" "$HANDOUT_BEFORE"
check "the drill leaves no journal" no_journal

# ─── Replaced versions come back replaced (issue 770) ───────────────────────────────────────────────
say "a backup with a replaced plan restores with the old version still hidden and listed"
restore "" --local-file "$SANDBOX/$REPLACED" --into probe_replaced_check
check "[replaced] the drill passes" has "RESTORE DRILL PASSED"
check "[replaced] plan A holds 1.0.0 in two rounds, the older one replaced" eq "$(sql probe_replaced_check "
  SELECT string_agg(v.round || ':' || v.semver || ':' || (v.replaced_at IS NOT NULL), ' ' ORDER BY v.round)
  FROM lesson_bundle_versions v JOIN lesson_plans p ON p.id = v.lesson_plan_id
  WHERE p.title = 'Probe plan A' AND p.round = 2;")" "1:1.0.0:true 2:1.0.0:false"
# Who sees it, through the app's own access rules on the restored database: role:listed:read-by-id for
# each role, then how many times the Manage list shows it.
OUTPUT="$(dc run --rm --no-deps -T -v "$SANDBOX/probe-replaced.ts:/app/scripts/probe-replaced.ts:ro" \
  -e DATABASE_URI=postgres://lesson3:probe_password@postgres:5432/probe_replaced_check \
  -e NODE_ENV=production migrate npx payload run scripts/probe-replaced.ts 2>/dev/null |
  sed -n 's/^PROBE_RESULT //p')"
check "[replaced] hidden from a Teacher and a Teacher with editing access; a Site administrator sees and lists it" \
  eq "$OUTPUT" "teacher:1:404 editor:1:404 siteAdmin:2:read listed:1"
check "[replaced] the drill leaves no journal" no_journal
sql postgres 'DROP DATABASE probe_replaced_check;' >/dev/null
fi

fi

if in_part 1; then
say "browser restore, undo, resume and scheduled discard through the real app"
mkdir -p "$SANDBOX/scripts/school"
cp "$ROOT/scripts/school/backup-job.sh" "$SANDBOX/scripts/school/"
cp "$ROOT/app/tests/fixtures/restore-browser-stack.mjs" "$SANDBOX/"
T_ENV="--network ${PROJECT}_default" T node restore-browser-stack.mjs "$B1" || die "browser restore probe failed"
T rm -f "$SANDBOX/disk-backups/school-recovery-key.age"
check "the browser undo put both plans back" eq "$(plans)" 2

say "backup setup on a restored server: real age and both ways to keep the earlier backups"
cp "$ROOT/scripts/test-backup-jobs.sh" "$SANDBOX/scripts/"
mkdir -p "$SANDBOX/deploy/school"
cp "$ROOT/deploy/school/lesson3-backup-jobs@.service" "$SANDBOX/deploy/school/"
T bash scripts/test-backup-jobs.sh --real-age || die "restored-server backup setup checks failed"

say "school setup: real USB mount, age password prompts, power cuts and independent recovery"
mv "$SANDBOX/disk-backups" "$SANDBOX/disk-before-school-key"
mkdir -p "$SANDBOX/usb" "$SANDBOX/cron"
docker run -d --init --name "$PROJECT-setup-tools" \
  -v /var/run/docker.sock:/var/run/docker.sock -v "$SANDBOX:$SANDBOX" -w "$SANDBOX" \
  --tmpfs "$SANDBOX/usb:rw,size=128m" \
  -e COMPOSE_PROJECT_NAME="$PROJECT" -e RCLONE_CONFIG_PROBE_TYPE=local \
  -e BACKUP_CRON_DIR="$SANDBOX/cron" -e BACKUP_USB_MIN_FREE_BYTES=1048576 \
  -e PROBE_ROOT="$SANDBOX" "$TOOLS_IMAGE" sleep infinity >/dev/null || die "setup tools did not start"
OUTPUT="$(docker exec -i "$PROJECT-setup-tools" node "$SANDBOX/scripts/lib/setup-school-backups-probe.mjs" 2>&1)"; EXIT=$?
printf '%s\n' "$OUTPUT"
check "school setup and password recovery checks" ok_exit
fi

echo "restore-db live replacement (stack, part $PART): $pass passed, $fail failed"
[[ "$fail" -eq 0 ]]
