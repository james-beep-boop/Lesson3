#!/usr/bin/env bash
# The host worker uses real signatures and files, with Docker, network and USB tools stubbed.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export BACKUP_REPO_DIR="$tmp/install" LESSON3_UPDATE_STATE_DIR="$tmp/state" LESSON3_UPDATE_USB_DIR="$tmp/mounts/usb"
export TEST_ROOT="$tmp"
export PATH="$tmp/bin:$PATH"
state="$LESSON3_UPDATE_STATE_DIR"
incoming="$state/incoming/phone"
mkdir -p "$tmp/bin" "$tmp/install/out/ops/update" "$tmp/usb/ARES/lesson3-updates" "$incoming" "$state/image"
printf 'v1.2\n' >"$tmp/install/VERSION"
printf 'UPDATE_BROWSER_CONTROL=1\n' >"$tmp/install/.env"
touch "$tmp/install/compose.yaml" "$tmp/calls"

case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  aarch64) arch=arm64 ;;
  *) exit 1 ;;
esac
name="lesson3-offline-update-v1.3-$arch.tar"
export ONLINE_SIZE
ssh-keygen -q -t ed25519 -N '' -f "$tmp/key"
printf 'ares-lesson3 namespaces="lesson3-update" %s\n' "$(<"$tmp/key.pub")" >"$tmp/install/update-signers"
make_sidecars() {
  sha256sum <"$1" >"$1.sha256"
  ssh-keygen -Y sign -q -f "$tmp/key" -n lesson3-update "$1"
}
printf 'version v1.3\n' >"$tmp/MANIFEST"
tar -C "$tmp" -cf "$tmp/usb/ARES/lesson3-updates/$name" MANIFEST
make_sidecars "$tmp/usb/ARES/lesson3-updates/$name"
cp "$tmp/usb/ARES/lesson3-updates/$name"* "$state/image/"
cp "$tmp/usb/ARES/lesson3-updates/$name"* "$incoming/"
mkdir "$tmp/lesson3-deploy"
printf 'v1.3\n' >"$tmp/lesson3-deploy/VERSION"
touch "$tmp/lesson3-deploy/compose.yaml"
tar -C "$tmp" -czf "$tmp/lesson3-online-deploy.tar.gz" lesson3-deploy
make_sidecars "$tmp/lesson3-online-deploy.tar.gz"
ONLINE_SIZE="$(stat -c %s "$tmp/lesson3-online-deploy.tar.gz")"

cat >"$tmp/bin/lsblk" <<'STUB'
#!/usr/bin/env bash
case "$1" in
  -pnro) printf '/dev/sda disk\n/dev/sda1 part\n/dev/sdb disk\n/dev/sdb2 part\n' ;;
  -snro)
    if [[ "${@: -1}" == /dev/sdb2 ]]; then printf 'part \ndisk usb\n'
    else printf 'part \ndisk sata\n'; fi ;;
  -dnro) printf 'ext4\n' ;;
  *) exit 1 ;;
esac
STUB
cat >"$tmp/bin/findmnt" <<'STUB'
#!/usr/bin/env bash
[[ -n "${TEST_USB_DESKTOP:-}" ]] || exit 1
printf '/media/school/ARES key\n'
STUB
cat >"$tmp/bin/mount" <<'STUB'
#!/usr/bin/env bash
set -eu
if [[ -n "${TEST_USB_DESKTOP:-}" ]]; then
  [[ "$*" == "-o bind,ro,nosuid,nodev,noexec -- /media/school/ARES key "* ]]
else
  [[ "$*" == "-t ext4 -o ro,nosuid,nodev,noexec,noload -- /dev/sdb2 "* ]]
fi
printf 'mount\n' >>"$TEST_ROOT/calls"
if [[ -z "${TEST_EMPTY_USB:-}" ]]; then
  cp -pRT -- "$TEST_ROOT/usb" "${@: -1}"
fi
STUB
cat >"$tmp/bin/umount" <<'STUB'
#!/usr/bin/env bash
set -eu
printf 'unmount\n' >>"$TEST_ROOT/calls"
rm -rf -- "${@: -1}/ARES"
STUB
cat >"$tmp/bin/curl" <<'STUB'
#!/usr/bin/env bash
set -eu
printf 'curl %s\n' "${@: -1}" >>"$TEST_ROOT/calls"
out="${@: -2:1}"
case "${@: -1}" in
  https://github.com/james-beep-boop/Lesson3/releases/latest/download/lesson3-update-version.txt)
    printf 'v1.3 2026-12-14T12:00:00Z %s 800000000 600000000\n' "$ONLINE_SIZE" >"$out" ;;
  https://github.com/james-beep-boop/Lesson3/releases/download/v1.3/lesson3-online-deploy.tar.gz*)
    url="${@: -1}"; cp "$TEST_ROOT/${url##*/}" "$out" ;;
  *) exit 1 ;;
esac
STUB
cat >"$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$*" in
  *' config --no-env-resolution --images')
    case "${TEST_IMAGES:-pinned}" in
      empty) ;;
      mixed) printf 'registry/app@sha256:%064d\nregistry/migrate:latest\n' 1 ;;
      pinned) printf 'registry/app@sha256:%064d\nregistry/migrate@sha256:%064d\n' 1 2 ;;
    esac ;;
  *' pull') printf 'pull\n' >>"$TEST_ROOT/calls" ;;
  'image inspect '*) printf 'inspect\n' >>"$TEST_ROOT/calls" ;;
  *) exit 1 ;;
esac
STUB
cat >"$tmp/install/update.sh" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$#" == 3 && "$1" == --from && -f "$2" && -f "$2.sig" && "$3" == "$BACKUP_REPO_DIR" ]]
[[ -z "${ALLOW_UNSIGNED_UPDATE:-}" && "$LESSON3_BROWSER_UPDATE_FROM" == v1.2 ]]
printf 'update %s\n' "${2##*/}" >>"$TEST_ROOT/calls"
if [[ -n "${TEST_HOLD:-}" ]]; then
  printf '{"phase":"copying","browserRunId":"%s"}\n' "$LESSON3_BROWSER_UPDATE_RUN_ID" \
    >"$BACKUP_REPO_DIR/out/ops/update/status.json"
  touch "$TEST_ROOT/running"
  while [[ ! -f "$TEST_ROOT/release" ]]; do sleep .05; done
fi
exit "${TEST_OUTCOME:-0}"
STUB
cat >"$tmp/install/go-back.sh" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$*" == "--confirm GO-BACK $BACKUP_REPO_DIR" && "${#LESSON3_BROWSER_GO_BACK_RECEIPT}" == 64 ]]
printf 'go-back\n' >>"$TEST_ROOT/calls"
STUB
chmod +x "$tmp/bin/"*
mkdir -p "$tmp/install/scripts/school"
cp "$here/school/update-job.sh" "$tmp/install/scripts/school/"
{
  cat <<'STUB'
test_path="$PATH"
STUB
  cat "$here/lib.sh"
  cat <<'STUB'
export PATH="$test_path"
STUB
} >"$tmp/install/scripts/lib.sh"
job="$tmp/install/scripts/school/update-job.sh"
call() {
  local expected="$1" frame="$2" code=0
  printf '%s\n' "$frame" | "$BASH" "$job" >"$tmp/out" || code=$?
  if [[ "$(tail -n 1 "$tmp/out")" != $'result\t'"$expected" ]]; then
    cat "$tmp/out"
    printf 'Expected %s from %q (exit %s)\n' "$expected" "$frame" "$code" >&2
    exit 1
  fi
}
candidate() { awk -F '\t' -v src="$1" '$1 == "candidate" && $3 == src {print $2}' "$tmp/out"; }
ticket() {
  printf '12345678-1234-1234-1234-123456789abc 42 416461 v1.2 %s\n' "$3" >"$incoming/.intent-$1-$2"
}

call ok status
grep -Fxq $'installed\tv1.2' "$tmp/out"
for invalid in 'restore' 'find anything' 'status ' 'go-back GO BACK' 'download ../v1.3' \
    'download v1.3 extra' 'update /tmp/file' 'verify ..' "verify $(printf '%064d' 0)" $'find\nstatus'; do
  call refused "$invalid"
done
UPDATE_BROWSER_CONTROL=0 call refused find
[[ ! -s "$tmp/calls" ]]

call ok find
usb_id="$(candidate usb)"
image_id="$(candidate image)"
phone_id="$(candidate phone)"
[[ "${#usb_id}" == 64 && "${#image_id}" == 64 && "${#phone_id}" == 64 ]]
[[ "$(cat "$tmp/calls")" == $'mount\nunmount' ]]
[[ "$(stat -c %a "$tmp/mounts")" == 700 && "$(stat -c %a "$LESSON3_UPDATE_USB_DIR")" == 700 ]]
[[ -z "$(find "$LESSON3_UPDATE_USB_DIR" -mindepth 1 -print)" ]]
ticket update "$usb_id" v1.3
call refused "update $usb_id"
if grep -q '^update' "$tmp/calls"; then
  echo 'An update ran before the file was verified.' >&2
  exit 1
fi

# Leaving early while the USB is mounted still unmounts it and removes the mount directory.
TEST_EMPTY_USB=1 call missing "verify $usb_id"
[[ "$(tail -n 2 "$tmp/calls")" == $'mount\nunmount' ]]
[[ -z "$(find "$LESSON3_UPDATE_USB_DIR" -mindepth 1 -print)" ]]

# Corrupt a signed file without altering discovery metadata: verify must fail and unmount.
touch -r "$tmp/usb/ARES/lesson3-updates/$name" "$tmp/mtime"
printf 'broken' | dd of="$tmp/usb/ARES/lesson3-updates/$name" conv=notrunc status=none
touch -r "$tmp/mtime" "$tmp/usb/ARES/lesson3-updates/$name"
call unsigned "verify $usb_id"
[[ "$(tail -n 2 "$tmp/calls")" == $'mount\nunmount' ]]
ticket update "$usb_id" v1.3
call refused "update $usb_id"
if grep -q '^update' "$tmp/calls"; then
  echo 'An update ran after signature verification failed.' >&2
  exit 1
fi

cp -p "$state/image/$name" "$tmp/usb/ARES/lesson3-updates/$name"
call ok find
usb_id="$(candidate usb)"
TEST_USB_DESKTOP=1 call verified "verify $usb_id"
[[ "$(tail -n 2 "$tmp/calls")" == $'mount\nunmount' ]]
[[ -f "$state/incoming/verified/$name" ]]
call verified "verify $phone_id"
call verified "verify $image_id"
ticket update "$image_id" v1.3
ALLOW_UNSIGNED_UPDATE=1 TEST_OUTCOME=3 call went-back "update $image_id"
grep -Fxq "update $name" "$tmp/calls"
call ok status
grep -q $'^past\t.*\t42\t416461\tchecking\twent-back$' "$tmp/out"

mkdir -p "$tmp/install/releases/v1.1-to-v1.2/previous/scripts" "$state/go-back"
touch "$tmp/install/releases/v1.1-to-v1.2/previous/scripts/restore-db.sh"
copy="$state/go-back/lesson3-go-back-aaaaaaaaaaaaaaaa-20261214T120000Z.tar"
printf 'copy\n' >"$copy"
printf '{"version":"v1.1","path":"releases/v1.1-to-v1.2/previous","goBack":"%s","goBackAt":"2026-12-14T12:00:00Z"}\n' \
  "$copy" >"$tmp/install/out/ops/update/previous.json"
call ok status
confirm="$(awk -F '\t' '$1 == "previous" {print $4}' "$tmp/out")"
[[ "${#confirm}" == 64 ]]
ticket go-back - "$(printf '%064d' 0)"
call refused go-back
ticket go-back - "$confirm"
call reverted go-back
grep -Fxq 'go-back' "$tmp/calls"

call refused 'download v1.3'
call ok check-online
grep -q $'^online\tv1.3\t' "$tmp/out"
[[ "$(grep -c '^curl' "$tmp/calls")" == 1 ]]
call refused 'download v1.4'
TEST_IMAGES=empty call unavailable 'download v1.3'
[[ -z "$(find "$state/browser" -name '.download.*' -print)" ]]
TEST_IMAGES=mixed call unsigned 'download v1.3'
[[ -z "$(find "$state/browser" -name '.download.*' -print)" ]]
if grep -Fxq pull "$tmp/calls"; then
  echo 'The download pulled images without a complete list of pinned images.' >&2
  exit 1
fi
call downloaded 'download v1.3'
grep -Fxq pull "$tmp/calls"
call ok find
online_id="$(candidate internet)"
call verified "verify $online_id"
ticket update "$online_id" v1.3
printf 'update %s\n' "$online_id" | TEST_HOLD=1 "$BASH" "$job" >"$tmp/running-output" &
worker=$!
for _ in {1..100}; do
  [[ ! -e "$tmp/running" ]] || break
  sleep .05
done
[[ -e "$tmp/running" ]]
call ok status
grep -Fxq $'idle\tno' "$tmp/out"
grep -q $'^activity\t.*\tcopying\trunning$' "$tmp/out"
call busy find
touch "$tmp/release"
wait "$worker"
grep -Fxq $'result\tupdated' "$tmp/running-output"
grep -Fxq 'update lesson3-online-deploy.tar.gz' "$tmp/calls"
printf 'Update job shell tests passed.\n'
