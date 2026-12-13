#!/usr/bin/env bash
# Build and apply real tar files with Docker, health probes, disk space and backups stubbed.
set -euo pipefail

stub_fail() { echo "STUB FAILURE: $*" >&2; exit 90; }
observe() {
  jq -er 'select(.result == "running" and .source == "file" and .finished == null) | .phase' \
    "$TARGET/out/ops/update/status.json" >>"$STATE/phases" || stub_fail 'missing running status'
}

case "$(basename "$0")" in
  mktemp)
    if [[ "${2:-}" == "${TARGET:-}/.update-stage.XXXXXX" ]]; then observe; fi
    exec /usr/bin/mktemp "$@"
    ;;
  df)
    space=9999999
    [[ "${FAIL_STAGE:-}" != space ]] || space=100
    [[ "${FAIL_STAGE:-}" != docker-space || "$2" != "$STATE/docker" ]] || space=100
    printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nfoo 99999999 0 %s 0%% /\n' "$space"
    exit 0
    ;;
  docker)
    case "$1 $2" in
      'pull --platform')
        [[ "${BUILDING:-}" == 1 && "$3" == "linux/${BUILD_ARCH:-}" && "$4" == *@sha256:* ]] || stub_fail "unexpected pull: $*"
        printf '%s\n' "$4" >>"$STATE/pulled"
        ;;
      'image tag')
        if [[ "${BUILDING:-}" == 1 ]]; then
          grep -Fxq -- "$3" "$STATE/pulled" || stub_fail 'tag did not come from a release pin'
          printf '%s\n' "$4" >>"$STATE/tags"
        else
          grep -Fq -- " $3" "$STATE/loaded" || stub_fail 'local name was not applied to a checked image ID'
          awk -v tag="$4" '$1 != tag' "$STATE/loaded" >"$STATE/retag"
          mv "$STATE/retag" "$STATE/loaded"
          printf '%s %s\n' "$4" "$3" >>"$STATE/loaded"
        fi
        ;;
      'save --platform')
        [[ "${BUILDING:-}" == 1 && "$3" == "linux/${BUILD_ARCH:-}" ]] || stub_fail "wrong save platform: $*"
        shift 3
        [[ "$*" == "$(paste -sd' ' "$STATE/tags")" ]] || stub_fail 'did not save all the pinned images'
        scratch="$(mktemp -d "$STATE/save.XXXXXX")"
        id=0
        [[ "$1" != *v1.2-* ]] || id=20
        for tag in "$@"; do
          id=$((id + 1))
          config="$(printf '%064d' "$id")"
          descriptor="$(printf '%064d' "$((id + 10))")"
          jq -nc --arg tag "$tag" --arg config "blobs/sha256/$config" '{Config:$config,RepoTags:[$tag]}'
          jq -nc --arg tag "$tag" --arg digest "sha256:$descriptor" \
            '{digest:$digest,annotations:{"io.containerd.image.name":$tag,"org.opencontainers.image.ref.name":$tag}}' >>"$scratch/oci"
        done | jq -s . >"$scratch/manifest.json"
        jq -s '{manifests:.}' "$scratch/oci" >"$scratch/index.json"
        tar -C "$scratch" -cf - manifest.json index.json
        ;;
      'info --format')
        observe
        printf '%s\n' "$STATE/docker"
        ;;
      'load --input')
        observe
        printf 'load\n' >>"$STATE/calls"
        if [[ "$FAIL_STAGE" == load ]]; then exit 1; fi
        tar -xOzf "$3" manifest.json | jq -r '.[] | .RepoTags[0] + " sha256:" + (.Config | split("/") | last)' >"$STATE/incoming"
        if [[ "$FAIL_STAGE" == id ]]; then sed -i '1s/.$/x/' "$STATE/incoming"; fi
        if [[ "$FAIL_STAGE" == descriptor ]]; then
          tar -xOzf "$3" index.json | jq -r '.manifests[] | .annotations["io.containerd.image.name"] + " " + .digest' >"$STATE/incoming"
        fi
        awk '{ids[$1]=$2} END {for (tag in ids) print tag, ids[tag]}' "$STATE/loaded" "$STATE/incoming" >"$STATE/combined"
        mv "$STATE/combined" "$STATE/loaded"
        ;;
      'image inspect')
        [[ "$3" == --format ]] || stub_fail "unexpected inspect: $*"
        if [[ "$4" == '{{.Id}}' ]]; then
          awk -v tag="$5" '$1 == tag {print $2; found=1} END {exit !found}' "$STATE/loaded"
        elif [[ "$5" == *@sha256:* && "${FAIL_STAGE:-}" == digest ]]; then
          printf '%s\n' "$5"
        else
          exit 1
        fi
        ;;
      'compose version') ;;
      compose\ *)
        shift
        if [[ "$1" == --project-directory ]]; then
          [[ "$2" == "$TARGET" && "$3" == --env-file && "$4" == "$TARGET/.env" ]] || stub_fail 'wrong project or environment'
          shift 4
        fi
        [[ "$1" == -f ]] || stub_fail "missing Compose file: $*"
        manifest="$2"; shift 2
        case "$1" in
          config)
            [[ "$*" == 'config --no-env-resolution --images' ]] || stub_fail "unexpected config: $*"
            awk '$1 == "image:" {print $2}' "$manifest"
            ;;
          up)
            observe
            [[ "$*" == 'up -d --no-build --pull never' && "$manifest" == "$TARGET/compose.yaml" ]] \
              || stub_fail "unexpected startup: $*"
            [[ "$(cat "$TARGET/.update-pending/phase")" == activating ]] || stub_fail 'missing migration boundary'
            [[ -f "$TARGET/.update-pending/backup.log" ]] || stub_fail 'started before the backup'
            if [[ "$FAIL_STAGE" == digest ]]; then
              grep -q '@sha256:' "$manifest" || stub_fail 'discarded a valid digest pin'
            else
              ! grep -q '@sha256:' "$manifest" || stub_fail 'activation still uses an unavailable registry digest'
              "$TARGET/install.sh" --check-images || stub_fail 'boot cannot use installed offline images'
            fi
            printf 'up\n' >>"$STATE/calls"
            [[ "$FAIL_STAGE" != startup ]] || exit 1
            ;;
          *) stub_fail "unexpected Compose operation: $*" ;;
        esac
        ;;
      *) stub_fail "unexpected docker command: $*" ;;
    esac
    exit 0
    ;;
  backup-db.sh)
    observe
    [[ "$PWD" == "$TARGET" && -z "${BACKUP_RCLONE_REMOTE-unset}" ]] || stub_fail 'offline backup tried an online destination'
    printf 'backup\n' >>"$STATE/calls"
    [[ "$FAIL_STAGE" != backup ]] || exit 1
    exit 0
    ;;
  curl)
    observe
    printf 'health\n' >>"$STATE/calls"
    exit 0
    ;;
esac

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "test-offline-update: FAIL: $*" >&2; cat "$TMP/output" >&2; exit 1; }
SELF="$ROOT/scripts/test-offline-update.sh"
mkdir -p "$TMP/home/bin" "$TMP/build"
for stub in docker df curl mktemp; do ln -s "$SELF" "$TMP/home/bin/$stub"; done
export PATH="$TMP/home/bin:$PATH"
export STATE="$TMP/build"
app_digest="sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
migrate_digest="sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
case "$(uname -m)" in x86_64) native=amd64; other=arm64 ;; aarch64) native=arm64; other=amd64 ;; *) fail 'unsupported test host' ;; esac

make_release() {
  local version="$1" arch="$2"
  : >"$STATE/pulled"; : >"$STATE/tags"
  BUILDING=1 BUILD_ARCH="$arch" "$ROOT/scripts/build-offline-update.sh" "$version" "$arch" \
    "$TMP/$version/lesson3-online-deploy.tar.gz" >"$TMP/output" 2>&1 || fail "building $version-$arch"
}
for version in v1.0 v1.1 v1.2; do
  "$ROOT/scripts/build-local-deploy-bundle.sh" "$version" "$TMP/$version" "$app_digest" "$migrate_digest" >/dev/null
  tar -C "$TMP/$version" -xzf "$TMP/$version/lesson3-online-deploy.tar.gz"
  cp "$SELF" "$TMP/$version/lesson3-deploy/scripts/backup-db.sh"
  tar -C "$TMP/$version" -czf "$TMP/$version/lesson3-online-deploy.tar.gz" lesson3-deploy
  if [[ "$version" != v1.0 ]]; then make_release "$version" "$native"; fi
done
make_release v1.1 "$other"

OLD="$TMP/v1.0/lesson3-deploy"
SOURCE="$TMP/v1.1/lesson3-deploy"
BUNDLE="$TMP/v1.1/lesson3-offline-update-v1.1-$native.tar"
NEXT="$TMP/v1.2/lesson3-offline-update-v1.2-$native.tar"
cmp <(tar -xOf "$BUNDLE" lesson3-online-deploy.tar.gz) "$TMP/v1.1/lesson3-online-deploy.tar.gz" \
  || fail 'offline release changed the online deployment bundle'
mkdir "$TMP/malformed"
tar -C "$TMP/malformed" -xf "$BUNDLE"
tar -C "$TMP/malformed" -xzf "$TMP/malformed/images.tar.gz"
jq '.[1:]' "$TMP/malformed/manifest.json" >"$TMP/malformed/short.json"
mv "$TMP/malformed/short.json" "$TMP/malformed/manifest.json"
tar -C "$TMP/malformed" -czf "$TMP/malformed/images.tar.gz" manifest.json index.json
tar -C "$TMP/malformed" -cf "$TMP/bad member.tar" MANIFEST lesson3-online-deploy.tar.gz images.tar.gz
hash="$(sha256sum <"$TMP/malformed/images.tar.gz" | cut -d' ' -f1)"
jq --arg hash "$hash" '.files["images.tar.gz"]=$hash' "$TMP/malformed/MANIFEST" >"$TMP/malformed/short.json"
mv "$TMP/malformed/short.json" "$TMP/malformed/MANIFEST"
tar -C "$TMP/malformed" -cf "$TMP/missing image.tar" MANIFEST lesson3-online-deploy.tar.gz images.tar.gz
(cd "$TMP" && sha256sum 'missing image.tar' >'missing image.tar.sha256' &&
  sha256sum 'bad member.tar' >'bad member.tar.sha256')
cp "$BUNDLE" "$TMP/bad.tar"
printf '%064d  bad.tar\n' 0 >"$TMP/bad.tar.sha256"

prepare() {
  export STATE="$TMP/$1"
  export TARGET="$STATE/installed lesson3"
  mkdir -p "$STATE/docker"
  cp -R "$OLD" "$TARGET"
  cp "$TARGET/.env.example" "$TARGET/.env"
  printf '\nBACKUP_AGE_RECIPIENT=age1test\nBACKUP_RCLONE_REMOTE=remote:backups\n' >>"$TARGET/.env"
  cp "$SELF" "$TARGET/scripts/backup-db.sh"
  cp -R "$TARGET" "$STATE/original"
  : >"$STATE/calls"; : >"$STATE/phases"
  awk '$1 == "image:" {print $2, "original"}' "$OLD/compose.yaml" >"$STATE/loaded"
  cp "$STATE/loaded" "$STATE/original-images"
}
run_update() {
  local file="$1" stage="$2"
  RESULT=0
  env -i HOME="$TMP/home" PATH=/usr/bin:/bin TARGET="$TARGET" STATE="$STATE" FAIL_STAGE="$stage" \
    bash "$SOURCE/update.sh" --from "$file" "$TARGET" >"$TMP/output" 2>&1 || RESULT=$?
  ! grep -q 'STUB FAILURE' "$TMP/output" || fail 'stub contract violated'
  [[ ! -e "$TARGET/.update-lock" ]] || fail 'lock was left behind'
  ! compgen -G "$TARGET/.update-file.*" >/dev/null || fail 'temporary archive was left behind'
  cmp "$TARGET/.env" "$STATE/original/.env" || fail '.env changed'
}
status_is() {
  jq -e --arg phase "$1" --arg result "$2" --arg from "${3:-v1.0}" '
    .phase == $phase and .result == $result and .fromVersion == $from and .source == "file" and
    (.started | endswith("Z")) and (.finished | endswith("Z")) and (.message | length > 0)
  ' "$TARGET/out/ops/update/status.json" >/dev/null || fail 'incorrect final status'
}

for scenario in checksum member-hash missing wrong-platform space docker-space; do
  prepare "$scenario"
  case "$scenario" in
    checksum) file="$TMP/bad.tar"; message='checksum did not match' ;;
    member-hash) file="$TMP/bad member.tar"; message='checksum for images.tar.gz did not match' ;;
    missing) file="$TMP/missing image.tar"; message='missing a pinned image' ;;
    wrong-platform) file="$TMP/v1.1/lesson3-offline-update-v1.1-$other.tar"; message='different processor type' ;;
    *) file="$BUNDLE"; message='not enough free disk space' ;;
  esac
  run_update "$file" "$scenario"
  [[ "$RESULT" != 0 && ! -s "$STATE/calls" && ! -e "$TARGET/.update-pending" ]] || fail "$scenario reached load or backup"
  grep -Fq "$message" "$TMP/output" || fail "missing diagnostic for $scenario"
  diff -qr --exclude=out "$STATE/original" "$TARGET" >/dev/null || fail "$scenario changed the installation"
  status_is checking failed
done
echo '  ok: checksum, missing image, wrong processor and both disk checks stop before load or backup'

for scenario in load id backup startup; do
  prepare "fail-$scenario"
  run_update "$BUNDLE" "$scenario"
  [[ "$RESULT" != 0 && "$(cat "$TARGET/VERSION")" == v1.0 && ! -e "$TARGET/out/ops/update/previous.json" ]] \
    || fail "$scenario committed a failed update"
  case "$scenario" in
    load|id)
      [[ "$(cat "$STATE/calls")" == load && ! -e "$TARGET/.update-pending" ]] || fail "$scenario reached backup"
      status_is loading failed
      ;;
    backup) status_is backup failed ;;
    startup)
      status_is activating failed
      run_update "$BUNDLE" success
      [[ "$RESULT" == 0 && "$(grep -c '^backup$' "$STATE/calls")" == 1 ]] || fail 'offline retry repeated the backup'
      status_is completed success
      ;;
  esac
done
echo '  ok: load, image-ID, backup and startup failures retain the right phase and resume safely'

for scenario in digest descriptor success; do
  prepare "pass-$scenario"
  run_update "$BUNDLE" "$scenario"
  [[ "$RESULT" == 0 && "$(cat "$TARGET/VERSION")" == v1.1 && ! -e "$TARGET/.update-pending" ]] || fail 'update did not finish'
  [[ "$(cat "$STATE/phases")" == $'checking\nloading\nstaging\nbackup\nactivating\nchecking-health' ]] || fail 'wrong progress sequence'
  [[ "$(cat "$STATE/calls")" == $'load\nbackup\nup\nhealth' ]] || fail 'wrong update order'
  status_is completed success
  jq -e '.toVersion == "v1.1"' "$TARGET/out/ops/update/status.json" >/dev/null || fail 'missing target version'
  receipt="$TARGET/out/ops/update/previous.json"
  jq -e '.version == "v1.0" and .path == "releases/v1.0-to-v1.1/previous" and (.images | length == 4)' "$receipt" >/dev/null \
    || fail 'previous release is missing from the receipt'
  previous="$TARGET/$(jq -r .path "$receipt")"
  cmp "$previous/compose.yaml" "$OLD/compose.yaml" || fail 'previous Compose is missing'
  diff -u <(awk '$1 == "image:" {print $2}' "$previous/compose.yaml" | sort) <(jq -r '.images[]' "$receipt") \
    || fail 'previous image list changed'
  diff -u <(sort "$STATE/original-images") <(grep -Fxf "$STATE/original-images" "$STATE/loaded" | sort) \
    || fail 'previous images were removed'
done

# Model a shutdown after the transaction directory was archived, before publishing the receipt.
mv "$receipt" "$STATE/previous.json"
run_update "$BUNDLE" success
[[ "$RESULT" == 0 && "$(cat "$STATE/calls")" == $'load\nbackup\nup\nhealth' ]] \
  || fail 'finalization retry reran the update'
cmp "$STATE/previous.json" "$receipt" || fail 'finalization retry did not publish the previous receipt'

# A shutdown can also happen after publishing the receipt but before finalization completes.
printf '%s\n' activating >"${previous%/*}/phase"
rm "$TARGET/out/ops/update/status.json"
run_update "$BUNDLE" success
[[ "$RESULT" == 0 && "$(cat "$STATE/calls")" == $'load\nbackup\nup\nhealth' ]] \
  || fail 'could not finish an archived update with a published previous receipt'
cmp "$STATE/previous.json" "$receipt" || fail 'finalization retry changed the previous receipt'
status_is completed success
grep -Fxq completed "${previous%/*}/phase" || fail 'completion was not recorded in the recovery directory'

# A failed second update must leave the previous deployment available. Its files can be
# retired after the second update succeeds. The Docker stub rejects any image removal command.
cp "$receipt" "$STATE/previous.json"
awk '$1 == "image:" {print $2}' "$TARGET/compose.yaml" >"$STATE/previous-image-names"
run_update "$NEXT" startup
[[ "$RESULT" != 0 && -d "$previous" ]] || fail 'failed update removed the previous deployment'
cmp "$STATE/previous.json" "$receipt" || fail 'failed update changed the previous receipt'
run_update "$NEXT" success
[[ "$RESULT" == 0 && ! -e "$previous" ]] || fail 'next success did not retire the older deployment'
jq -e '.version == "v1.1" and .path == "releases/v1.1-to-v1.2/previous"' "$receipt" >/dev/null || fail 'previous receipt was not advanced'
while IFS= read -r image; do
  awk -v image="$image" '$1 == image {found=1} END {exit !found}' "$STATE/loaded" || fail "previous image was removed: $image"
done <"$STATE/previous-image-names"
status_is completed success v1.1

# Older installations may lack the status mount folders. The app runs as a different user.
prepare restricted-umask
rm -rf "$TARGET/out"
(
  umask 077
  run_update "$BUNDLE" success
  [[ "$RESULT" == 0 ]] || fail 'update with a restrictive umask did not finish'
  for dir in out out/ops out/ops/update; do
    [[ "$(stat -c %a "$TARGET/$dir")" == 755 ]] || fail "the app cannot traverse $dir"
  done
  [[ "$(stat -c %a "$TARGET/out/ops/update/status.json")" == 644 ]] || fail 'the app cannot read status'
)
echo 'test-offline-update: PASS'
