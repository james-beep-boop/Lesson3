#!/usr/bin/env bash
# Isolated Docker test. Uses a fresh bind directory, a random loopback port and synthetic schools.
set -euo pipefail
umask 077

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
scratch=$(mktemp -d)
export BACKUP_STORE_DIR="$scratch/data"
export BACKUP_STORE_PORT=0
export BACKUP_STORE_UID
export BACKUP_STORE_GID
BACKUP_STORE_UID=$(id -u)
BACKUP_STORE_GID=$(id -g)
export BACKUP_STORE_QUOTA_BYTES=350000000
export BACKUP_STORE_MIN_FREE_BYTES=1000000
export COMPOSE_PROJECT_NAME="lesson3-backup-store-test-$$"
mkdir "$BACKUP_STORE_DIR"

compose=(docker compose --env-file /dev/null -f "$root/deploy/backup-store/compose.yaml")
cleanup() {
  status=$?
  if (( status != 0 )); then "${compose[@]}" logs --tail 80 >&2 || true; fi
  "${compose[@]}" down --timeout 5
  rm -rf -- "$scratch"
}
trap cleanup EXIT

fail() { echo "backup store test failed: $*" >&2; exit 1; }
"${compose[@]}" up --build --detach
base="http://$("${compose[@]}" port store 8080)"
for ((attempt=0; attempt<60; attempt++)); do
  if curl -fsS --max-time 2 "$base/health" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS --max-time 2 "$base/health" >/dev/null
"${compose[@]}" cp store:/usr/local/bin/rclone "$scratch/rclone"
export PATH="$scratch:$PATH"
export RCLONE_CONFIG="$scratch/rclone.conf"
bash "$root/deploy/backup-store/upload.test.sh"

id_a=3fa85f64-5717-4562-b3fc-2c963f66afa6
id_b=3fa85f64-5717-4562-b3fc-2c963f66afa7
admin() { "${compose[@]}" exec -T store node admin.mjs "$@"; }
enrol() {
  jq -nc --arg id "$1" --arg name "$2" --arg code "$3" \
    '{installationId:$id,schoolName:$name,schoolCode:$code}' | admin enrol
}
login_a=$(enrol "$id_a" 'Lake School' ARES-S0131)
login_b=$(enrol "$id_b" 'Hill School' ARES-S0132)
if duplicate=$(enrol "${id_a^^}" 'Replacement School' ARES-S0133 2>&1); then
  fail 'duplicate enrolment succeeded'
fi
[[ $duplicate == *'HTTP 409'* ]] || fail "expected 409, got $duplicate"
auth_a=$(jq -er '.username + ":" + .password' <<< "$login_a")
auth_b=$(jq -er '.username + ":" + .password' <<< "$login_b")
[[ ${auth_a%%:*} != "${auth_b%%:*}" && ${auth_a#*:} != "${auth_b#*:}" ]] || fail 'credentials were reused'
grep -Eq '^[a-f0-9]{32}:[$]6[$][a-f0-9]{16}[$][A-Za-z0-9./]{86}$' \
  "$BACKUP_STORE_DIR/.state/accounts/$id_a/htpasswd" || fail 'salted htpasswd hash missing'
if grep -rFq -- "${auth_a#*:}" "$BACKUP_STORE_DIR/.state"; then fail 'plaintext credential persisted'; fi
url_a="$base$(jq -er .path <<< "$login_a")"
url_b="$base$(jq -er .path <<< "$login_b")"

expect() {
  local expected=$1 actual
  shift
  actual=$(curl --silent --show-error --path-as-is --max-time 30 \
    -o "$scratch/response" -w '%{http_code}' "$@")
  [[ $actual == "$expected" ]] || fail "expected HTTP $expected, got $actual"
}
expect 403 -X POST "$base/enrol"
expect 401 -u "${auth_a%%:*}:wrong" -X PROPFIND -H 'Depth: 1' "$url_a"
expect 401 -u "$auth_a" -X PROPFIND -H 'Depth: 1' "$url_b"
expect 401 -u "$auth_b" -T /dev/null "${url_a}intruder"
expect 404 -u "$auth_a" "$base/dav/"
expect 400 -u "$auth_a" "${url_a}%2e%2e/$id_b/"
expect 400 -u "$auth_a" "${url_a}x%2F..%2F..%2F$id_b/"
expect 403 -u "$auth_a" -T /dev/null "${url_a}school-recovery-key.age"

printf 'lake' > "$scratch/lake.age"
printf 'hill' > "$scratch/hill.age"
expect 201 -u "$auth_a" -T "$scratch/lake.age" "${url_a}lake.age"
expect 201 -u "$auth_b" -T "$scratch/hill.age" "${url_b}hill.age"
expect 201 -u "$auth_b" -H 'Transfer-Encoding: chunked' -H 'Content-Length:' \
  -T "$scratch/hill.age" "${url_b}chunked.age"
expect 200 -u "$auth_b" "${url_b}chunked.age"
cmp "$scratch/hill.age" "$scratch/response"
expect 204 -u "$auth_b" -X DELETE "${url_b}chunked.age"
expect 207 -u "$auth_a" -X PROPFIND -H 'Depth: 1' "$url_a"
grep -Fq 'lake.age' "$scratch/response" || fail 'school A cannot list its upload'
if grep -Fq 'hill.age' "$scratch/response"; then fail 'school A saw an upload from school B'; fi
expect 207 -u "$auth_b" -X PROPFIND -H 'Depth: 1' "$url_b"
grep -Fq 'hill.age' "$scratch/response" || fail 'school B cannot list its upload'
if grep -Fq 'lake.age' "$scratch/response"; then fail 'school B saw an upload from school A'; fi

node "$root/deploy/backup-store/list.test.mjs" "$url_a" "$auth_a" "$url_b" "$auth_b"

expect 403 -u "$auth_a" -X MOVE -H "Destination: ${url_b}hill.age" "${url_a}lake.age"
expect 400 -u "$auth_a" -X MOVE -H "Destination: ${url_a}%2E%2E/$id_b/hill.age" "${url_a}lake.age"
expect 405 -u "$auth_a" -X COPY -H "Destination: ${url_b}hill.age" "${url_a}lake.age"
expect 403 -u "$auth_a" -X DELETE "$url_a"

# Interrupt a replacement part after its headers and a short body. The old file must survive.
if curl -s --max-time 1 -u "$auth_a" -H 'Content-Length: 100' \
    -T "$scratch/hill.age" "${url_a}lake.age" >/dev/null; then
  fail 'short upload unexpectedly completed'
fi
expect 200 -u "$auth_a" "${url_a}lake.age"
cmp "$scratch/lake.age" "$scratch/response"

configure() {
  local alias=$1 url=$2 auth=$3 obscured
  obscured=$(printf '%s\n' "${auth#*:}" | rclone obscure -)
  [[ $obscured =~ ^[A-Za-z0-9_-]+$ ]] || fail 'rclone obscure did not return an encoded password'
  cat >> "$RCLONE_CONFIG" <<EOF_CONFIG
[$alias]
type = webdav
url = $url
vendor = rclone
user = ${auth%%:*}
pass = $obscured

[${alias}_chunks]
type = chunker
remote = $alias:
chunk_size = 90000000B
fail_hard = true

EOF_CONFIG
}
# Generated passwords can start with a dash. Exercise flag-like values on every run.
for password in -Hfixture --fixture --help; do
  RCLONE_CONFIG=/dev/null configure fixture "$url_a" "fixture:$password"
done
configure lake "$url_a" "$auth_a"
configure hill "$url_b" "$auth_b"

truncate -s 300000000 "$scratch/sample.age"
printf 'tail of the encrypted fixture' | dd of="$scratch/sample.age" bs=1 seek=299999970 conv=notrunc status=none
rclone copyto --transfers 1 "$scratch/sample.age" lake_chunks:daily/sample.age
rclone copyto lake_chunks:daily/sample.age "$scratch/download.age"
cmp "$scratch/sample.age" "$scratch/download.age"

upload_log() {
  "${compose[@]}" logs --no-log-prefix store | sed -n '/^{"event":"upload",/p'
}
upload_log | jq -es --arg id "$id_a" '
  all(.[]; .bytes <= 100000000) and
  ([.[] | select(.installationId == $id and .bytes == 90000000)] | length == 3) and
  ([.[] | select(.installationId == $id and .bytes == 30000000)] | length == 1)
' > /dev/null

# Seed one complete piece as if a previous command was stopped after that PUT.
hash=$(sha256sum < "$scratch/sample.age")
transfer=$(printf '%s\n' resumed sample.age "${hash%% *}" | sha256sum)
stage=".resume-${transfer%% *}"
head -c 90000000 "$scratch/sample.age" > "$scratch/first-part"
expect 201 -u "$auth_b" -X MKCOL "${url_b}$stage"
expect 201 -u "$auth_b" -T "$scratch/first-part" "${url_b}$stage/sample.age.rclone_chunk.001"
expect 403 -u "$auth_b" -X MOVE -H "Destination: ${url_b}partial.age" "${url_b}$stage/sample.age.rclone_chunk.001"
"$root/deploy/backup-store/upload.sh" "$scratch/sample.age" hill:resumed
rclone copyto hill_chunks:resumed/sample.age "$scratch/resumed.age"
cmp "$scratch/sample.age" "$scratch/resumed.age"
"$root/deploy/backup-store/upload.sh" "$scratch/sample.age" hill:resumed
expect 404 -u "$auth_b" "${url_b}$stage/sample.age.rclone_chunk.001"
upload_log | jq -es --arg id "$id_b" '
  all(.[]; .bytes <= 100000000) and
  ([.[] | select(.installationId == $id and .bytes == 90000000)] | length == 3)
' > /dev/null

truncate -s 60000000 "$scratch/over-quota"
expect 507 -u "$auth_a" -T "$scratch/over-quota" "${url_a}lake.age"
grep -Fq 'quota exceeded' "$scratch/response" || fail 'missing quota message'
expect 200 -u "$auth_a" "${url_a}lake.age"
cmp "$scratch/lake.age" "$scratch/response"
truncate -s 100000001 "$scratch/too-large"
expect 413 -u "$auth_a" -T "$scratch/too-large" "${url_a}too-large"
expect 404 -u "$auth_a" "${url_a}too-large"

truncate -s 30000000 "$scratch/concurrent"
put_status() {
  curl -sS --max-time 30 -u "$auth_a" -T "$scratch/concurrent" \
    -o /dev/null -w '%{http_code}\n' "${url_a}$1"
}
put_status concurrent-a > "$scratch/status-a" &
pid_a=$!
put_status concurrent-b > "$scratch/status-b" &
pid_b=$!
wait "$pid_a"
wait "$pid_b"
statuses=$(sort "$scratch/status-a" "$scratch/status-b")
[[ $statuses == $'201\n503' || $statuses == $'201\n507' ]] || fail 'concurrent uploads exceeded the quota'

listing=$("$root/scripts/backup-store-list.sh")
[[ $listing == *$'Lake School\tARES-S0131\t20'* && $listing == *$'Hill School\tARES-S0132\t20'* ]] ||
  fail 'list is missing schools or times'
if rejected=$(printf '%s\n' ARES-S0132 | "$root/scripts/backup-store-list.sh" --remove "$id_a" 2>&1); then
  fail 'removal with the wrong school code succeeded'
fi
[[ $rejected == *'HTTP 403'* ]] || fail 'wrong removal refusal'
printf '%s\n' ARES-S0131 | "$root/scripts/backup-store-list.sh" --remove "$id_a"
expect 401 -u "$auth_a" -X PROPFIND -H 'Depth: 1' "$url_a"
[[ ! -e "$BACKUP_STORE_DIR/$id_a" ]] || fail 'removed school folder still exists'
expect 200 -u "$auth_b" "${url_b}hill.age"
cmp "$scratch/hill.age" "$scratch/response"
enrol "$id_a" 'Lake School' ARES-S0131 >/dev/null
expect 401 -u "$auth_a" -X PROPFIND -H 'Depth: 1' "$url_a"

id_c=3fa85f64-5717-4562-b3fc-2c963f66afa8
old_code=$(admin issue-code "$id_c" | jq -er '.code')
touch -d '25 hours ago' "$BACKUP_STORE_DIR/.state/enrolment-codes/$id_c"
body=$(jq -nc --arg id "$id_c" '{installationId:$id,schoolName:"Test School",schoolCode:"ARES-S0133"}')
expect 403 --config - --header 'Content-Type: application/json' --data "$body" "$base/enrol" \
  <<<"header = \"Authorization: Bearer $old_code\""
code=$(admin issue-code "$id_c" | jq -er '.code')
expect 403 --config - --header 'Content-Type: application/json' --data "$body" "$base/enrol" \
  <<<"header = \"Authorization: Bearer $old_code\""
[[ ! -e "$BACKUP_STORE_DIR/.state/accounts/$id_c" ]] || fail 'an expired code registered the school'
mkdir "$scratch/school"
bash "$root/scripts/test-backup-status.sh" --offsite-store \
  "$scratch/school" "${base##*:}" "$BACKUP_STORE_DIR/$id_c" <<<"$code"
# Its school had a Classroom Navigator backup throughout. No upload to the store may have named it.
if [[ -n "$(find "$BACKUP_STORE_DIR" -iname '*navigator*')" ]]; then fail "Classroom Navigator's backup is in the store"; fi
bash "$root/scripts/test-restore-db.sh" --offsite-store "$scratch/school" "$id_c"
upload_log | jq -es --arg id "$id_c" '
  all(.[]; .bytes <= 100000000) and
  any(.[]; .installationId == $id and .bytes == 90000000)
' >/dev/null
store_log=$("${compose[@]}" logs --no-log-prefix store)
if grep -Fqi navigator <<<"$store_log"; then fail "the store was asked about Classroom Navigator's backup"; fi
if grep -Fq -- "$code" <<<"$store_log"; then fail 'the enrolment code escaped into store logs'; fi

# The same school copy of Classroom Navigator's backup, with the real age and a password-locked school key.
tools=lesson3-restore-probe-tools
docker build --quiet --tag "$tools" --file "$root/scripts/lib/restore-probe-tools.Dockerfile" "$root/scripts/lib" >/dev/null
bash "$root/scripts/test-backup-status.sh" --navigator-round-trip "$tools"
echo 'Backup store integration test passed.'
