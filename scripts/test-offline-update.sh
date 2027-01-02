#!/usr/bin/env bash
# Build and apply real tar files with Docker, health probes, disk space and backups stubbed.
set -euo pipefail

stub_fail() { echo "STUB FAILURE: $*" >&2; exit 90; }
observe() {
  "$TEST_JQ" -er 'select(.result == "running" and .source == "file" and .finished == null) | .phase' \
    "$TARGET/out/ops/update/status.json" >>"$STATE/phases" || stub_fail 'missing running status'
}

case "$(basename "$0")" in
  jq)
    stub_fail 'jq is unavailable on the school server'
    ;;
  mktemp)
    if [[ "${2:-}" == "${TARGET:-}/.update-stage.XXXXXX" ]]; then observe; fi
    if [[ "${1:-}" == "${TARGET:-}/out/ops/update/.status.XXXXXX" ]]; then
      if [[ "$FAIL_STAGE" == health-status ]] && grep -qx up "$STATE/calls"; then exit 1; fi
    fi
    exec /usr/bin/mktemp "$@"
    ;;
  mv)
    if [[ "${3:-}" == "${TARGET:-}/out/ops/update/status.json" && "$FAIL_STAGE" == final-status ]] &&
      grep -qx health "$STATE/calls"; then
      exit 1
    fi
    exec /usr/bin/mv "$@"
    ;;
  id)
    # The updater as root, the way a school server runs it.
    if [[ "$*" == -u ]]; then echo 0; exit 0; fi
    exec /usr/bin/id "$@"
    ;;
  stat)
    # As root, the go-back folder is root's.
    if [[ "$*" == "-c %u %a -- $STATE/go-back" ]]; then printf '0 %s\n' "$(/usr/bin/stat -c %a -- "$STATE/go-back")"; exit 0; fi
    exec /usr/bin/stat "$@"
    ;;
  df)
    space=9999999
    [[ "${FAIL_STAGE:-}" != space ]] || space=100
    if [[ "${FAIL_STAGE:-}" == docker-space || "${FAIL_STAGE:-}" == containerd-split ]]; then
      [[ "$2" != "$STATE/docker" ]] || space=100
    fi
    [[ "${FAIL_STAGE:-}" != expanded-space || "$2" != "$STATE/docker" ]] || space=1958000
    [[ "${FAIL_STAGE:-}" != containerd-space || "$2" != "$STATE/containerd" ]] || space=100
    [[ "${FAIL_STAGE:-}" != managed-space || "$2" != "$STATE/docker/containerd/daemon" ]] || space=100
    printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nfoo 99999999 0 %s 0%% /\n' "$space"
    exit 0
    ;;
  containerd)
    [[ "$*" == 'config dump' && "$FAIL_STAGE" == containerd-* ]] || stub_fail "unexpected containerd command: $*"
    printf "root = '%s'\n" "$STATE/containerd"
    exit 0
    ;;
  docker)
    case "$1 ${2:-}" in
      'pull --platform')
        [[ "${BUILDING:-}" == 1 && "$3" == "linux/${BUILD_ARCH:-}" && "$4" == *@sha256:* ]] || stub_fail "unexpected pull: $*"
        # Like classic Docker: a digest name holds one platform until it is removed.
        touch "$STATE/store"
        if grep -Fq -- "$4 " "$STATE/store" && ! grep -Fxq -- "$4 $3" "$STATE/store"; then
          echo "cannot overwrite digest ${4##*@}" >&2
          exit 1
        fi
        printf '%s %s\n' "$4" "$3" >>"$STATE/store"
        printf '%s\n' "$4" >>"$STATE/pulled"
        ;;
      'image rm')
        [[ "${BUILDING:-}" == 1 && "$3" == *@sha256:* ]] || stub_fail "unexpected image rm: $*"
        touch "$STATE/store"
        grep -Fq -- "$3 " "$STATE/store" || exit 1
        awk -v pin="$3" '$1 != pin' "$STATE/store" >"$STATE/store.new"
        mv "$STATE/store.new" "$STATE/store"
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
        layer="blobs/sha256/$(printf '%064d' 100)"
        mkdir -p "$scratch/blobs/sha256"
        # Keep the outer asset tiny while making the layer costly to unpack.
        dd if=/dev/zero bs=1M count=8 status=none | gzip >"$scratch/$layer"
        id=0
        [[ "$1" != *v1.2-* ]] || id=20
        for tag in "$@"; do
          id=$((id + 1))
          config="$(printf '%064d' "$id")"
          descriptor="$(printf '%064d' "$((id + 10))")"
          jq -nc --arg tag "$tag" --arg config "blobs/sha256/$config" --arg layer "$layer" \
            '{Config:$config,RepoTags:[$tag],Layers:[$layer]}'
          jq -nc --arg tag "$tag" --arg digest "sha256:$descriptor" \
            '{digest:$digest,annotations:{"io.containerd.image.name":$tag,"org.opencontainers.image.ref.name":$tag}}' >>"$scratch/oci"
        done | jq -s --arg extra "${BUILD_EXTRA_IMAGE:-}" '
          if $extra == "1" then .[0].RepoTags += ["localhost/unexpected:latest"] else . end
        ' >"$scratch/manifest.json"
        jq -s '{manifests:.}' "$scratch/oci" >"$scratch/index.json"
        tar -C "$scratch" -cf - manifest.json index.json "$layer"
        ;;
      # docker-starting: Docker still starts, as just after a power cut. It answers at the next try.
      'info ')
        if [[ -e "$STATE/docker-starting" ]]; then rm "$STATE/docker-starting"; exit 1; fi
        ;;
      'info --format')
        if ! grep -Fq '"result":"success"' "$TARGET/out/ops/update/status.json"; then observe; fi
        printf '%s\n' "$STATE/docker"
        if [[ ( "$FAIL_STAGE" == containerd-* || "$FAIL_STAGE" == managed-space ) && "$3" == *DriverStatus* ]]; then
          printf '%s\n' '[[driver-type io.containerd.snapshotter.v1]]'
        fi
        ;;
      'load --input')
        observe
        printf 'load\n' >>"$STATE/calls"
        if [[ "$FAIL_STAGE" == load ]]; then exit 1; fi
        tar -xOzf "$3" manifest.json | "$TEST_JQ" -r '.[] | .RepoTags[0] + " sha256:" + (.Config | split("/") | last)' >"$STATE/incoming"
        if [[ "$FAIL_STAGE" == id ]]; then sed -i '1s/.$/x/' "$STATE/incoming"; fi
        if [[ "$FAIL_STAGE" == descriptor ]]; then
          tar -xOzf "$3" index.json | "$TEST_JQ" -r '.manifests[] | .annotations["io.containerd.image.name"] + " " + .digest' >"$STATE/incoming"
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
            if [[ "$manifest" == "${TARGET:-}/.update-private-compose.yaml" ]]; then
              # What Compose makes of the private file (update.sh checks it publishes nothing).
              [[ "$*" == 'config --format json' ]] || stub_fail "unexpected private config: $*"
              printf '{"services":{"app":{%s}}}\n' "$(grep -Eq '^[[:space:]]*ports[[:space:]]*:' "$manifest" && echo '"ports":[]')"
              exit 0
            fi
            [[ "$*" == 'config --no-env-resolution --images' ]] || stub_fail "unexpected config: $*"
            awk '$1 == "image:" {print $2}' "$manifest"
            ;;
          # The disk of the attached files and its free space, for the room to go back (review 2026-12-17).
          run)
            [[ "$manifest" == "$TARGET/compose.yaml" && "$*" == 'run --rm --no-deps -T --entrypoint sh app -ec '*ARTIFACT_CACHE_DIR*'stat -c %d'* ]] \
              || stub_fail "unexpected run: $*"
            printf '902\n9999999\n'
            ;;
          # Going back (#848): the go-back copy with the app stopped, and starting the previous version.
          stop|start)
            [[ "$manifest" == "$TARGET/compose.yaml" ]] || stub_fail "unexpected $1: $*"
            if [[ "$*" == stop ]]; then
              # Going back stops every service first, also a migration still running.
              printf 'stop-all\n' >>"$STATE/go-back-calls"
              exit 0
            fi
            [[ "$2" == app ]] || stub_fail "unexpected $1: $*"
            printf '%s\n' "$1" >>"$STATE/go-back-calls"
            ;;
          exec)
            if [[ "$manifest" == "$TARGET/.update-private-compose.yaml" ]]; then
              # The new version, asked from inside its container while it has no port (R2).
              [[ "$2 $3 $4 $5" == '-T app node -e' && "$6" == *'127.0.0.1:3000/login'* ]] || stub_fail "unexpected private probe: $*"
              [[ "$(cat "$TARGET/.update-pending/phase")" == activating ]] || stub_fail 'private probe outside activation'
              if [[ "$FAIL_STAGE" != health-status ]]; then observe; fi
              printf 'health\n' >>"$STATE/calls"
              exit 0
            fi
            [[ "$2 $3" == '-T postgres' ]] || stub_fail "unexpected exec: $*"
            case "$4" in
              pg_dump) printf 'dump of original\n' ;;
              pg_restore) [[ "$*" == 'exec -T postgres pg_restore -f /dev/null' && "$(cat)" == 'dump of original' ]] || stub_fail "unexpected dump check: $*" ;;
              # Room on the database volume to go back, once the copy is made.
              df) printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nfoo 99999999 0 9999999 0%% /\n' ;;
              # And which disk it is (review 2026-12-17: places on one disk are added up).
              stat) [[ "$*" == 'exec -T postgres stat -c %d /var/lib/postgresql/data' ]] || stub_fail "unexpected stat: $*"; echo 901 ;;
              psql)
                case "${*: -1}" in
                  *pg_database_size*) echo 1000 ;;
                  *to_regclass*) echo 'false false' ;;
                  *) stub_fail "unexpected query: $*" ;;
                esac ;;
              *) stub_fail "unexpected exec: $*" ;;
            esac
            ;;
          up)
            # Going back brings up the previous version's database service first, the app still stopped.
            if [[ "$(cat "$TARGET/.update-pending/phase")" == restoring ]]; then
              if [[ "$*" != 'up -d --no-build --pull never --wait --wait-timeout 300 postgres' ]] \
                || ! cmp -s "$manifest" "$STATE/original/compose.yaml"; then
                stub_fail 'brought up the wrong database service'
              fi
              printf 'postgres\n' >>"$STATE/go-back-calls"
              exit 0
            fi
            if [[ "$(cat "$TARGET/.update-pending/phase")" == restored ]]; then
              if [[ "$*" != 'up -d --no-build --pull never' || "$manifest" != "$TARGET/compose.yaml" ]] \
                || ! cmp -s "$manifest" "$STATE/original/compose.yaml"; then
                stub_fail 'went back to the wrong images'
              fi
              printf 'up\n' >>"$STATE/go-back-calls"
              exit 0
            fi
            observe
            if [[ "$(cat "$TARGET/.update-pending/phase")" =~ ^(publishing|opening)$ ]]; then
              # Opened to people only after the private check (R2), from "publishing" (review 2026-12-18).
              [[ "$*" == 'up -d --no-build --pull never' && "$manifest" == "$TARGET/compose.yaml" ]] \
                || stub_fail "unexpected opening: $*"
              grep -qx health "$STATE/calls" || stub_fail 'opened before the private check'
              printf 'up\n' >>"$STATE/open-calls"
              exit 0
            fi
            [[ "$*" == 'up -d --no-build --pull never' && "$manifest" == "$TARGET/.update-private-compose.yaml" ]] \
              || stub_fail "unexpected startup: $*"
            ! grep -q ':3000' "$manifest" || stub_fail 'the first start publishes the port'
            diff -q <(grep -vE '^    ports:$|^      - "(3001:3000|127\.0\.0\.1:13001:13001)"$' "$TARGET/compose.yaml") "$manifest" >/dev/null \
              || stub_fail 'the private Compose file is not the installed one without its port'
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
  runuser)
    # The pre-update backup as the login that owns out/ops (review 2026-12-16). The real one sets HOME too.
    [[ "$#" -ge 4 && "$1" == -u && "$3" == -- ]] || stub_fail "unexpected runuser: $*"
    login="$2"
    shift 3
    TEST_RAN_AS="$login" exec "$@"
    ;;
  backup-db.sh)
    observe
    [[ "$PWD" == "$TARGET" && -z "${BACKUP_RCLONE_REMOTE-unset}" ]] || stub_fail 'offline backup tried an online destination'
    printf 'backup\n' >>"$STATE/calls"
    printf '%s\n' "${TEST_RAN_AS:-same}" >>"$STATE/backup-as"
    [[ "$FAIL_STAGE" != backup ]] || exit 1
    exit 0
    ;;
  tar)
    # Proves a refused update never reached unpacking.
    printf 'tar\n' >>"$STATE/tar-calls"
    exec "$TEST_TAR" "$@"
    ;;
  restore-db.sh)
    case "${1:-}" in
      --can-go-back) [[ "${TEST_NO_GO_BACK:-}" != 1 ]] || exit 1 ;;
      --go-back)
        # ⚑ §10a: the previous release's files, and so its restore, are installed before it runs.
        cmp -s "$TARGET/compose.yaml" "$STATE/original/compose.yaml" || stub_fail 'restored before the previous files were put back'
        [[ "$("$TEST_TAR" -xOf "$2" database.dump)" == 'dump of original' ]] || stub_fail 'wrong go-back copy'
        printf 'restore\n' >>"$STATE/go-back-calls"
        printf '{\n  "state": "accepted",\n  "backup": "%s"\n}\n' "$2" >"$TARGET/out/ops/restore-journal.json"
        ;;
      *) stub_fail "unexpected restore-db.sh call: $*" ;;
    esac
    exit 0
    ;;
  curl)
    if [[ -f "$TARGET/.update-pending/phase" && "$(cat "$TARGET/.update-pending/phase")" == restored ]]; then
      [[ "$*" == *'--noproxy *'* ]] || stub_fail 'the offline health probe may use a proxy'
      printf 'health\n' >>"$STATE/go-back-calls"
      exit 0
    fi
    [[ "$(cat "$TARGET/.update-pending/phase")" == opening ]] || stub_fail 'asked on the port before opening'
    [[ "$*" == *'--noproxy *'* ]] || stub_fail 'the offline health probe may use a proxy'
    printf 'health\n' >>"$STATE/open-calls"
    exit 0
    ;;
esac

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "test-offline-update: FAIL: $*" >&2; cat "$TMP/output" >&2; exit 1; }
SELF="$ROOT/scripts/test-offline-update.sh"
mkdir -p "$TMP/build-bin" "$TMP/school/bin" "$TMP/build"
for stub in docker df curl mktemp containerd; do
  ln -s "$SELF" "$TMP/build-bin/$stub"
  ln -s "$SELF" "$TMP/school/bin/$stub"
done
ln -s "$SELF" "$TMP/school/bin/mv"
ln -s "$SELF" "$TMP/school/bin/id"
ln -s "$SELF" "$TMP/school/bin/stat"
ln -s "$SELF" "$TMP/school/bin/tar"
ln -s "$SELF" "$TMP/school/bin/runuser"
TEST_TAR="$(command -v tar)"
# Throwaway signing keys: "trusted" is the one every test release ships; "other" and "evil" are not.
mkdir "$TMP/keys"
for key in trusted other evil; do
  ssh-keygen -q -t ed25519 -N '' -C "test $key" -f "$TMP/keys/$key"
  printf 'ares-lesson3 namespaces="lesson3-update" %s\n' "$(cut -d' ' -f1,2 "$TMP/keys/$key.pub")" \
    >"$TMP/keys/$key.signers"
done
sign() {
  rm -f "$1.sig"
  ssh-keygen -Y sign -q -f "$TMP/keys/${2:-trusted}" -n "${3:-lesson3-update}" "$1" </dev/null
}
# Host tools come from the school's PATH. Docker and the observation stubs have their own jq.
ln -s "$SELF" "$TMP/school/bin/jq"
TEST_JQ="$(command -v jq)"
export PATH="$TMP/build-bin:$PATH"
export STATE="$TMP/build"
app_digest="sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
migrate_digest="sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
case "$(uname -m)" in x86_64) native=amd64; other=arm64 ;; aarch64) native=arm64; other=amd64 ;; *) fail 'unsupported test host' ;; esac

make_release() {
  local version="$1" arch="$2"
  : >"$STATE/pulled"; : >"$STATE/tags"
  BUILDING=1 BUILD_ARCH="$arch" "$ROOT/scripts/build-offline-update.sh" "$version" "$arch" \
    "$TMP/$version/lesson3-online-deploy.tar.gz" >"$TMP/output" 2>&1 || fail "building $version-$arch"
  sign "$TMP/$version/lesson3-offline-update-$version-$arch.tar"
}
for version in v1.0 v1.1 v1.2; do
  "$ROOT/scripts/build-local-deploy-bundle.sh" "$version" "$TMP/$version" "$app_digest" "$migrate_digest" >/dev/null
  tar -C "$TMP/$version" -xzf "$TMP/$version/lesson3-online-deploy.tar.gz"
  cp "$SELF" "$TMP/$version/lesson3-deploy/scripts/backup-db.sh"
  cp "$SELF" "$TMP/$version/lesson3-deploy/scripts/restore-db.sh"
  cp "$TMP/keys/trusted.signers" "$TMP/$version/lesson3-deploy/update-signers"
  tar -C "$TMP/$version" -czf "$TMP/$version/lesson3-online-deploy.tar.gz" lesson3-deploy
  if [[ "$version" != v1.0 ]]; then make_release "$version" "$native"; fi
done
make_release v1.1 "$other"
: >"$STATE/pulled"; : >"$STATE/tags"
if BUILDING=1 BUILD_ARCH="$native" BUILD_EXTRA_IMAGE=1 "$ROOT/scripts/build-offline-update.sh" v1.0 "$native" \
  "$TMP/v1.0/lesson3-online-deploy.tar.gz" >"$TMP/output" 2>&1; then
  fail 'the builder accepted a save archive with an unexpected image'
fi
grep -Fq 'saved archive does not match' "$TMP/output" || fail 'the builder failed for the wrong reason'
[[ ! -e "$TMP/v1.0/lesson3-offline-update-v1.0-$native.tar" ]] || fail 'the builder left an invalid release file'

OLD="$TMP/v1.0/lesson3-deploy"
BUNDLE="$TMP/v1.1/lesson3-offline-update-v1.1-$native.tar"
NEXT="$TMP/v1.2/lesson3-offline-update-v1.2-$native.tar"
cmp <(tar -xOf "$BUNDLE" lesson3-online-deploy.tar.gz) "$TMP/v1.1/lesson3-online-deploy.tar.gz" \
  || fail 'offline release changed the online deployment bundle'
mkdir "$TMP/malformed"
pack_fixture() {
  local name="$1"
  tar -C "$TMP/malformed" -cf "$TMP/$name.tar" MANIFEST lesson3-online-deploy.tar.gz images.tar.gz
  (cd "$TMP" && sha256sum "$name.tar" >"$name.tar.sha256")
  sign "$TMP/$name.tar" "${@:2}"
}
for index in manifest.json index.json; do
  tar -C "$TMP/malformed" -xf "$BUNDLE"
  tar -C "$TMP/malformed" -xzf "$TMP/malformed/images.tar.gz"
  if [[ "$index" == manifest.json ]]; then
    jq '.[1:]' "$TMP/malformed/$index" >"$TMP/malformed/short.json"
  else
    jq '.manifests |= .[1:]' "$TMP/malformed/$index" >"$TMP/malformed/short.json"
  fi
  mv "$TMP/malformed/short.json" "$TMP/malformed/$index"
  tar -C "$TMP/malformed" -czf "$TMP/malformed/images.tar.gz" manifest.json index.json
  if [[ "$index" == manifest.json ]]; then pack_fixture 'bad member'; fi
  # Recompute the archive checksum so the test reaches the index check.
  hash="$(sha256sum <"$TMP/malformed/images.tar.gz" | cut -d' ' -f1)"
  sed -i "s/^[0-9a-f]*  images[.]tar[.]gz$/$hash  images.tar.gz/" "$TMP/malformed/MANIFEST"
  pack_fixture "missing image in $index"
done
tar -C "$TMP/malformed" -xf "$BUNDLE"
sed -i '$d' "$TMP/malformed/MANIFEST"
pack_fixture 'missing manifest pin'
printf '%s\n' 'invalid image row' >>"$TMP/malformed/MANIFEST"
pack_fixture 'bad manifest row'
cp "$BUNDLE" "$TMP/bad.tar"
printf '%064d  bad.tar\n' 0 >"$TMP/bad.tar.sha256"
sign "$TMP/bad.tar"

# Signed updates (#847): files that must be refused before anything is unpacked.
# Change one byte of FILE at OFFSET to a different value (a fixed value could already be there).
change_byte() {
  local old
  old="$(od -An -tu1 -j "$2" -N1 "$1" | tr -d ' ')"
  # shellcheck disable=SC2059
  printf "\\$(printf '%03o' $(((old + 1) % 256)))" | dd of="$1" bs=1 seek="$2" conv=notrunc status=none
}
mkdir "$TMP/unsigned"
for scenario in sig-changed-byte sig-missing sig-other-key sig-namespace; do
  file="$TMP/unsigned/$scenario.tar"
  cp "$BUNDLE" "$file"
  case "$scenario" in
    sig-changed-byte)
      cp "$BUNDLE.sig" "$file.sig"
      # Whoever changes the file can also write a matching checksum; only the signature catches it.
      change_byte "$file" 600
      ;;
    sig-missing) ;;
    sig-other-key) sign "$file" other ;;
    sig-namespace) sign "$file" trusted lesson3-other ;;
  esac
  (cd "$TMP/unsigned" && sha256sum "$scenario.tar" >"$scenario.tar.sha256")
done
# The update trusts the key that signed it. Only the installed key may count.
tar -C "$TMP/malformed" -xf "$BUNDLE"
rm -rf "$TMP/evil" && mkdir "$TMP/evil"
tar -C "$TMP/evil" -xzf "$TMP/malformed/lesson3-online-deploy.tar.gz"
cp "$TMP/keys/evil.signers" "$TMP/evil/lesson3-deploy/update-signers"
tar -C "$TMP/evil" -czf "$TMP/malformed/lesson3-online-deploy.tar.gz" lesson3-deploy
hash="$(sha256sum <"$TMP/malformed/lesson3-online-deploy.tar.gz" | cut -d' ' -f1)"
sed -i "s/^[0-9a-f]*  lesson3-online-deploy[.]tar[.]gz$/$hash  lesson3-online-deploy.tar.gz/" "$TMP/malformed/MANIFEST"
pack_fixture 'sig-incoming-key' evil

# Recompute both checksums so each test reaches the deployment archive guards.
mkdir "$TMP/untrusted"
tar -C "$TMP/untrusted" -xzf "$TMP/v1.1/lesson3-online-deploy.tar.gz"
untrusted="$TMP/untrusted/lesson3-deploy"
for scenario in symlink hardlink traversal outside absolute version; do
  tar -C "$TMP/malformed" -xf "$BUNDLE"
  bundle="$TMP/malformed/lesson3-online-deploy.tar.gz"
  transform=()
  case "$scenario" in
    symlink) ln -s VERSION "$untrusted/extra" ;;
    hardlink) ln "$untrusted/VERSION" "$untrusted/extra" ;;
    traversal|outside|absolute)
      touch "$untrusted/extra"
      case "$scenario" in
        traversal) path='lesson3-deploy/scripts/../extra' ;;
        outside) path='unrelated/extra' ;;
        absolute) path='/unrelated/extra' ;;
      esac
      transform=(--transform="s|^lesson3-deploy/extra$|$path|")
      ;;
    version) printf '%s\n' v1.2 >"$untrusted/VERSION" ;;
  esac
  tar -C "$TMP/untrusted" -czf "$bundle" "${transform[@]}" lesson3-deploy
  rm -f "$untrusted/extra"
  hash="$(sha256sum <"$bundle" | cut -d' ' -f1)"
  sed -i "s/^[0-9a-f]*  lesson3-online-deploy[.]tar[.]gz$/$hash  lesson3-online-deploy.tar.gz/" "$TMP/malformed/MANIFEST"
  pack_fixture "$scenario"
done

prepare() {
  export STATE="$TMP/$1"
  export TARGET="$STATE/installed lesson3"
  mkdir -p "$STATE/docker" "$STATE/containerd"
  cp -R "$OLD" "$TARGET"
  cp "$TARGET/.env.example" "$TARGET/.env"
  printf '\nBACKUP_AGE_RECIPIENT=age1test\nBACKUP_RCLONE_REMOTE=remote:backups\n' >>"$TARGET/.env"
  cp "$SELF" "$TARGET/scripts/backup-db.sh"
  cp -R "$TARGET" "$STATE/original"
  : >"$STATE/calls"; : >"$STATE/phases"; : >"$STATE/tar-calls"; : >"$STATE/go-back-calls"; : >"$STATE/open-calls"
  awk '$1 == "image:" {print $2, "original"}' "$OLD/compose.yaml" >"$STATE/loaded"
  cp "$STATE/loaded" "$STATE/original-images"
}
# Runs the INSTALLED updater, as the manual does, so only the installed key decides.
run_update() {
  local file="$1" stage="$2"
  RESULT=0
  # The group's stderr also hides bash's "Killed" notice for the interruption tests.
  { env -i HOME="$TMP/school" PATH=/usr/bin:/bin TEST_JQ="$TEST_JQ" TEST_TAR="$TEST_TAR" TARGET="$TARGET" STATE="$STATE" FAIL_STAGE="$stage" \
    LESSON3_GO_BACK_DIR="$STATE/go-back" TEST_NO_GO_BACK="${TEST_NO_GO_BACK:-}" UPDATE_TEST_INTERRUPT_AFTER="${INTERRUPT:-}" \
    bash "$TARGET/update.sh" --from "$file" "$TARGET" >"$TMP/output" 2>&1; } 2>/dev/null || RESULT=$?
  ! grep -q 'STUB FAILURE' "$TMP/output" || fail 'stub contract violated'
  [[ ! -e "$TARGET/.update-lock" ]] || fail 'lock was left behind'
  # A run killed outright (INTERRUPT) leaves its unpacked file; the next run removes it.
  [[ -n "${INTERRUPT:-}" ]] || ! compgen -G "$TARGET/.update-file.*" >/dev/null || fail 'temporary archive was left behind'
  ! compgen -G "$TARGET/out/ops/update/.status.*" >/dev/null || fail 'temporary status file was left behind'
  cmp "$TARGET/.env" "$STATE/original/.env" || fail '.env changed'
}
status_is() {
  jq -e --arg phase "$1" --arg result "$2" --arg from "${3:-v1.0}" '
    .phase == $phase and .result == $result and .fromVersion == $from and .source == "file" and
    (.started | endswith("Z")) and (.finished | endswith("Z")) and (.message | length > 0)
  ' "$TARGET/out/ops/update/status.json" >/dev/null || fail 'incorrect final status'
}

for scenario in sig-changed-byte sig-missing sig-other-key sig-namespace sig-incoming-key \
  checksum member-hash missing-classic missing-oci missing-pin bad-row wrong-platform space docker-space \
  expanded-space containerd-space managed-space \
  symlink hardlink traversal outside absolute version; do
  prepare "$scenario"
  case "$scenario" in
    sig-missing) file="$TMP/unsigned/$scenario.tar"; message='signature file sig-missing.tar.sig is missing' ;;
    sig-incoming-key) file="$TMP/$scenario.tar"; message='damaged or not from ARES. Nothing was changed.' ;;
    sig-*) file="$TMP/unsigned/$scenario.tar"; message='damaged or not from ARES. Nothing was changed.' ;;
    checksum) file="$TMP/bad.tar"; message='checksum did not match' ;;
    member-hash) file="$TMP/bad member.tar"; message='checksum for images.tar.gz did not match' ;;
    missing-classic) file="$TMP/missing image in manifest.json.tar"; message='manifest.json did not match' ;;
    missing-oci) file="$TMP/missing image in index.json.tar"; message='index.json did not match' ;;
    missing-pin) file="$TMP/missing manifest pin.tar"; message='does not list every pinned image' ;;
    bad-row) file="$TMP/bad manifest row.tar"; message='invalid image list' ;;
    wrong-platform) file="$TMP/v1.1/lesson3-offline-update-v1.1-$other.tar"; message='different processor type' ;;
    symlink|hardlink|traversal|outside|absolute) file="$TMP/$scenario.tar"; message='invalid deployment bundle' ;;
    version) file="$TMP/$scenario.tar"; message='bundle version does not match' ;;
    *) file="$BUNDLE"; message='not enough free disk space' ;;
  esac
  if [[ "$scenario" == managed-space ]]; then mkdir -p "$STATE/docker/containerd/daemon"; fi
  run_update "$file" "$scenario"
  [[ "$RESULT" != 0 && ! -s "$STATE/calls" && ! -e "$TARGET/.update-pending" ]] || fail "$scenario reached load or backup"
  grep -Fq "$message" "$TMP/output" || fail "missing diagnostic for $scenario"
  diff -qr --exclude=out --exclude=.update.lock "$STATE/original" "$TARGET" >/dev/null || fail "$scenario changed the installation"
  cmp "$STATE/original-images" "$STATE/loaded" || fail "$scenario changed Docker images"
  status_is checking failed
  if [[ "$scenario" == sig-* ]]; then
    [[ ! -s "$STATE/tar-calls" ]] || fail "$scenario unpacked the update file"
    jq -e '.signature == "refused"' "$TARGET/out/ops/update/status.json" >/dev/null || fail "$scenario did not record the refusal"
  else
    # The first free-space check reads only the file size, so it runs before the signature check.
    expected=verified
    [[ "$scenario" != space ]] || expected=pending
    jq -e --arg expected "$expected" '.signature == $expected' "$TARGET/out/ops/update/status.json" >/dev/null \
      || fail "$scenario skipped the signature"
  fi
done
echo '  ok: a changed byte, a missing signature, another key, another namespace and a key trusted only by the update are refused before unpacking'
echo '  ok: invalid archives, mismatched versions, wrong processors and low space stop before load or backup'

# Startup here is an installed release that cannot go back (before #848); going back is below.
for scenario in load id backup startup; do
  prepare "fail-$scenario"
  [[ "$scenario" != startup ]] || export TEST_NO_GO_BACK=1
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
      unset TEST_NO_GO_BACK
      ;;
  esac
done
echo '  ok: load, image-ID, backup and startup failures retain the right phase and resume safely'

for scenario in health-status final-status; do
  prepare "$scenario"
  run_update "$BUNDLE" "$scenario"
  [[ "$RESULT" == 0 && "$(cat "$TARGET/VERSION")" == v1.1 && ! -e "$TARGET/.update-pending" ]] \
    || fail "$scenario interrupted a healthy update"
  [[ "$(cat "$STATE/calls")" == $'load\nbackup\nup\nhealth' ]] || fail "$scenario interrupted the update sequence"
  grep -Fxq completed "$TARGET/releases/v1.0-to-v1.1/phase" || fail "$scenario prevented finalization"
  grep -Fq 'could not save update status' "$TMP/output" || fail "$scenario was not reported"
done

for scenario in digest descriptor containerd-split success; do
  prepare "pass-$scenario"
  run_update "$BUNDLE" "$scenario"
  [[ "$RESULT" == 0 && "$(cat "$TARGET/VERSION")" == v1.1 && ! -e "$TARGET/.update-pending" ]] || fail 'update did not finish'
  [[ "$(cat "$STATE/phases")" == $'checking\nloading\nstaging\nbackup\nactivating\nchecking-health\nopening' ]] || fail 'wrong progress sequence'
  [[ "$(cat "$STATE/calls")" == $'load\nbackup\nup\nhealth' ]] || fail 'wrong update order'
  [[ "$(cat "$STATE/open-calls")" == $'up\nhealth' ]] || fail 'not opened to people after the private check'
  # Run as root, the backup runs as the login that owns out/ops (here the test's own login).
  if [[ "$(id -u)" != 0 && "$(cat "$STATE/backup-as")" != "$(id -un)" ]]; then fail 'the backup did not run as the owner of out/ops'; fi
  status_is completed success
  jq -e '.toVersion == "v1.1" and .signature == "verified"' "$TARGET/out/ops/update/status.json" >/dev/null \
    || fail 'missing target version or signature check'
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

cp "$TARGET/out/ops/update/status.json" "$STATE/completed-status.json"
for scenario in already-installed rejected-file; do
  file="$BUNDLE"
  if [[ "$scenario" == rejected-file ]]; then file="$TMP/bad.tar"; fi
  run_update "$file" success
  [[ "$RESULT" != 0 && "$(cat "$STATE/calls")" == $'load\nbackup\nup\nhealth' ]] || fail "$scenario ran the update"
  cmp "$STATE/completed-status.json" "$TARGET/out/ops/update/status.json" || fail "$scenario replaced the completed status"
done

# A failed second update must leave the previous deployment available. Its files can be
# retired after the second update succeeds. The Docker stub rejects any image removal command.
cp "$receipt" "$STATE/previous.json"
awk '$1 == "image:" {print $2}' "$TARGET/compose.yaml" >"$STATE/previous-image-names"
TEST_NO_GO_BACK=1 run_update "$NEXT" startup
[[ "$RESULT" != 0 && -d "$previous" ]] || fail 'failed update removed the previous deployment'
cmp "$STATE/previous.json" "$receipt" || fail 'failed update changed the previous receipt'
run_update "$NEXT" success
[[ "$RESULT" == 0 && ! -e "$previous" ]] || fail 'next success did not retire the older deployment'
jq -e '.version == "v1.1" and .path == "releases/v1.1-to-v1.2/previous"' "$receipt" >/dev/null || fail 'previous receipt was not advanced'
while IFS= read -r image; do
  awk -v image="$image" '$1 == image {found=1} END {exit !found}' "$STATE/loaded" || fail "previous image was removed: $image"
done <"$STATE/previous-image-names"
status_is completed success v1.1

# A new version from a file that does not start: back to the previous offline images, with no internet.
prepare went-back
run_update "$BUNDLE" startup
[[ "$RESULT" == 3 && "$(cat "$TARGET/VERSION")" == v1.0 && ! -e "$TARGET/.update-pending" ]] || fail 'offline update did not go back'
cmp "$TARGET/compose.yaml" "$STATE/original/compose.yaml" || fail 'the previous Compose was not put back'
[[ "$(cat "$STATE/go-back-calls")" == $'stop\nstop-all\npostgres\nrestore\nup\nhealth' ]] || fail 'wrong offline go-back order'
status_is went-back went-back
jq -e '.message == "Version v1.1 did not start, so Content Manager went back to version v1.0. Nothing was lost."' \
  "$TARGET/out/ops/update/status.json" >/dev/null || fail 'status does not say it went back'
diff -u <(sort "$STATE/original-images") <(grep -Fxf "$STATE/original-images" "$STATE/loaded" | sort) \
  || fail 'previous images were removed'
run_update "$BUNDLE" success
[[ "$RESULT" == 0 && "$(cat "$TARGET/VERSION")" == v1.1 ]] || fail 'the update could not be tried again after going back'
echo '  ok: an offline update that does not start goes back to the previous offline images'

# A power cut while going back, the same USB file still attached, but no longer the space to unpack it
# again: going back uses only what is on the disk, so the same command carries on (review R6).
for phase in going-back restoring; do
  prepare "went-back-resume-$phase"
  INTERRUPT="$phase" run_update "$BUNDLE" startup
  [[ "$RESULT" == 137 && "$(cat "$TARGET/.update-pending/phase")" == "$phase" ]] || fail "the test did not interrupt after $phase"
  : >"$STATE/tar-calls"
  if [[ "$phase" == restoring ]]; then touch "$STATE/docker-starting"; fi
  run_update "$BUNDLE" space
  [[ ! -e "$STATE/docker-starting" ]] || fail "carrying on going back ($phase) did not wait for Docker"
  [[ "$RESULT" == 3 && "$(cat "$TARGET/VERSION")" == v1.0 && ! -e "$TARGET/.update-pending" ]] \
    || fail "an interrupted offline go-back ($phase) did not carry on with too little space to unpack"
  [[ ! -s "$STATE/tar-calls" ]] || fail "carrying on going back ($phase) unpacked the update file again"
  status_is went-back went-back
done
echo '  ok: an interrupted offline go-back carries on without the space to unpack the update file again'

# ⚑ R1 (review 2026-12-17): a power cut from the go-back copy on (the app is stopped, the images are
# loaded), then the same USB file with no longer the room to unpack it or to load its images: the same
# command carries on from the files the first attempt verified and kept, and loads nothing again.
for phase in copied activating publishing opening; do
  prepare "resume-low-space-$phase"
  INTERRUPT="$phase" run_update "$BUNDLE" success
  [[ "$RESULT" == 137 && "$(cat "$TARGET/.update-pending/phase")" == "$phase" ]] || fail "the test did not interrupt after $phase"
  : >"$STATE/tar-calls"
  if [[ "$phase" == activating ]]; then touch "$STATE/docker-starting"; fi
  INTERRUPT='' run_update "$BUNDLE" space
  [[ "$RESULT" == 0 && "$(cat "$TARGET/VERSION")" == v1.1 && ! -e "$TARGET/.update-pending" ]] \
    || fail "an offline update killed after '$phase' did not finish with too little room to unpack"
  [[ ! -e "$STATE/docker-starting" ]] || fail "resuming at '$phase' did not wait for Docker"
  [[ ! -s "$STATE/tar-calls" ]] || fail "resuming at '$phase' unpacked the update file again"
  [[ "$(grep -c '^load$' "$STATE/calls")" == 1 && "$(grep -c '^backup$' "$STATE/calls")" == 1 ]] \
    || fail "resuming at '$phase' loaded the images or made the backup again"
  status_is completed success
done
echo '  ok: an offline update killed after the go-back copy finishes from the kept files without the room to unpack again'

# BusyBox awk (an Alpine shell, like the stack tests' tools image) ends a /…/ literal at a "/" inside
# [...], which once made every bundle look invalid. The same update must pass, and a bad one still fail.
if BUSYBOX="$(command -v busybox)" && "$BUSYBOX" awk 'BEGIN {exit 0}' 2>/dev/null; then
  # The school's ~/bin comes first on the updater's PATH (scripts/lib.sh), as on a server.
  # $STATE and $@ belong to the wrapper and expand when it runs, so they stay in single quotes.
  # shellcheck disable=SC2016
  printf '#!/bin/sh\nprintf "%%s\\n" awk >>"$STATE/busybox-calls"\nexec %q awk "$@"\n' "$BUSYBOX" >"$TMP/school/bin/awk"
  chmod +x "$TMP/school/bin/awk"
  prepare busybox-awk
  run_update "$BUNDLE" success
  [[ "$RESULT" == 0 && "$(cat "$TARGET/VERSION")" == v1.1 ]] || fail 'BusyBox awk refused a good update'
  [[ -s "$STATE/busybox-calls" ]] || fail 'the updater did not use BusyBox awk'
  for scenario in traversal outside absolute; do
    prepare "busybox-$scenario"
    run_update "$TMP/$scenario.tar" "$scenario"
    if [[ "$RESULT" == 0 || -s "$STATE/calls" ]] || ! grep -Fq 'invalid deployment bundle' "$TMP/output"; then
      fail "BusyBox awk let $scenario through"
    fi
  done
  rm "$TMP/school/bin/awk"
  echo '  ok: with BusyBox awk a good update passes and an invalid bundle is still refused'
else
  echo '  skipped: no BusyBox here for the BusyBox awk check (the go-back stack test runs on Alpine)'
fi

# Older installations may lack the status mount folders. The app runs as a different user.
prepare restricted-umask
rm -rf "$TARGET/out"
chmod -R u=rwX,go=rX "$TARGET"
chmod 0600 "$TARGET/.env"
# The installed files, with their permissions. The backup login must still be able to read them.
installed_modes() { (cd "$TARGET" && find . \( -path ./out -o -path ./releases \) -prune -o -printf '%m %p\n' | sort -k2); }
installed_modes >"$STATE/modes-before"
(
  umask 077
  run_update "$BUNDLE" success
  [[ "$RESULT" == 0 ]] || fail 'update with a restrictive umask did not finish'
  for dir in out out/ops out/ops/update; do
    [[ "$(stat -c %a "$TARGET/$dir")" == 755 ]] || fail "the app cannot traverse $dir"
  done
  [[ "$(stat -c %a "$TARGET/out/ops/update/status.json")" == 644 ]] || fail 'the app cannot read status'
  installed_modes >"$STATE/modes-after"
  if grep -vE '^(644|755) |^600 \./\.env$' "$STATE/modes-after"; then fail 'an update made installed files unreadable for the backup login'; fi
  while read -r mode file; do
    grep -Fxq "$mode $file" "$STATE/modes-after" || fail "an update changed the permissions of $file (they were $mode)"
  done <"$STATE/modes-before"
)
echo 'test-offline-update: PASS'
