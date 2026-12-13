#!/usr/bin/env bash
# Run the workflow's release helper against a stateful gh stub, never GitHub.
set -euo pipefail

if [[ "$(basename "$0")" == gh ]]; then
  stub_fail() { echo "STUB FAILURE: $*" >&2; exit 90; }
  [[ "${1:-}" == release && "${3:-}" == v1.1 ]] || stub_fail "unexpected gh command: $*"
  operation="$2"; shift 3
  echo "$operation" >>"$STUB_ROOT/calls"
  state="$(cat "$STUB_ROOT/state")"
  case "$operation" in
    view)
      [[ "$*" == '--json isDraft,isPrerelease --jq [.isDraft, .isPrerelease] | @tsv' ]] \
        || stub_fail "release state was not queried: $*"
      [[ "$state" != absent ]] || exit 1
      if [[ "$state" == draft ]]; then printf 'true\t'; else printf 'false\t'; fi
      cat "$STUB_ROOT/prerelease"
      ;;
    upload|create)
      [[ "${1:-}" == "$TEST_BUNDLE" && "${2:-}" == "$TEST_BUNDLE.sha256" ]] \
        || stub_fail 'the deployment bundle and its checksum must be attached'
      [[ "${3:-}" == "$TEST_BUNDLE.sig" ]] || stub_fail 'the deployment bundle signature must be attached'
      signed=("$TEST_BUNDLE")
      shift 3
      for arch in amd64 arm64; do
        offline="$STUB_ROOT/lesson3-offline-update-v1.1-$arch.tar"
        [[ "${1:-}" == "$offline" && "${2:-}" == "$offline.sha256" && "${3:-}" == "$offline.sig" ]] \
          || stub_fail "the $arch file, its checksum and its signature must be attached"
        signed+=("$offline")
        shift 3
      done
      for file in "${signed[@]}"; do
        ssh-keygen -Y verify -f "$STUB_ROOT/keys/trusted.signers" -I ares-lesson3 -n lesson3-update \
          -s "$file.sig" <"$file" >/dev/null 2>&1 || stub_fail "attached an invalid signature for $file"
      done
      if [[ "$operation" == upload ]]; then
        [[ "$state" != absent && "$*" == --clobber ]] || stub_fail 'invalid upload'
      else
        [[ "$state" == absent && "$*" == '--draft --verify-tag --generate-notes --title Lesson3 v1.1' ]] \
          || stub_fail 'new release must be assembled as a draft'
        echo draft >"$STUB_ROOT/state"
        echo false >"$STUB_ROOT/prerelease"
      fi
      [[ "$FAIL_STAGE" != "$operation" ]] || exit 1
      echo attached >"$STUB_ROOT/assets"
      ;;
    edit)
      [[ "$state" == draft && -f "$STUB_ROOT/assets" ]] || stub_fail 'published before assets or edited published release'
      [[ "${1:-}" == --draft=false ]] || stub_fail 'draft was not published'
      shift
      if [[ "$#" != 0 ]]; then
        [[ "$#" == 1 && "$1" == "--prerelease=$(cat "$STUB_ROOT/prerelease")" ]] \
          || stub_fail 'prerelease state was not preserved'
      fi
      [[ "$FAIL_STAGE" != edit ]] || exit 1
      echo published >"$STUB_ROOT/state"
      ;;
    *) stub_fail "unexpected operation: $operation" ;;
  esac
  exit 0
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "test-publish-release-bundle: FAIL: $*" >&2; cat "$TMP/output" >&2; exit 1; }
mkdir "$TMP/bin"
ln -s "$ROOT/scripts/test-publish-release-bundle.sh" "$TMP/bin/gh"
# Throwaway signing keys. The bundle ships the public line servers will trust after this release.
mkdir "$TMP/keys" "$TMP/lesson3-deploy"
for key in trusted other; do
  ssh-keygen -q -t ed25519 -N '' -C "test $key" -f "$TMP/keys/$key"
  printf 'ares-lesson3 namespaces="lesson3-update" %s\n' "$(cut -d' ' -f1,2 "$TMP/keys/$key.pub")" \
    >"$TMP/keys/$key.signers"
done
cp "$TMP/keys/trusted.signers" "$TMP/lesson3-deploy/update-signers"
bundle="$TMP/bundle with spaces.tar.gz"
tar -C "$TMP" -czf "$bundle" lesson3-deploy
printf 'fixture\n' >"$bundle.sha256"
assets=("$bundle" "$bundle.sha256")
signed=("$bundle")
for arch in amd64 arm64; do
  offline="$TMP/lesson3-offline-update-v1.1-$arch.tar"
  assets+=("$offline" "$offline.sha256")
  signed+=("$offline")
  printf 'fixture\n' >"$offline"
  printf 'fixture\n' >"$offline.sha256"
done
SIGNING_KEY="$(cat "$TMP/keys/trusted")"

prepare() {
  echo "$1" >"$TMP/state"
  echo "$2" >"$TMP/prerelease"
  rm -f "$TMP/assets"
  : >"$TMP/calls"
  : >"$TMP/output"
}
run_publish() {
  if env -i PATH="$TMP/bin:/usr/bin:/bin" TMPDIR="${TMPDIR:-/tmp}" STUB_ROOT="$TMP" TEST_BUNDLE="$bundle" FAIL_STAGE="$1" \
    LESSON3_UPDATE_SIGNING_KEY="${2-$SIGNING_KEY}" \
    bash "$ROOT/scripts/publish-release-bundle.sh" v1.1 "$bundle" >"$TMP/output" 2>&1; then
    RESULT=0
  else
    RESULT=$?
  fi
  ! grep -q 'STUB FAILURE' "$TMP/output" || fail 'stub contract violated'
}
check_published() {
  [[ "$RESULT" == 0 && "$(cat "$TMP/state")" == published && -f "$TMP/assets" ]] \
    || fail 'release not published with its assets'
  [[ "$(cat "$TMP/prerelease")" == "$1" ]] || fail 'prerelease changed'
  [[ "$(cat "$TMP/calls")" == "$2" ]] || fail 'wrong release operation order'
}

for prerelease in false true; do
  prepare draft "$prerelease"
  run_publish success
  check_published "$prerelease" $'view\nupload\nedit'
  echo "  ok: existing draft publishes after upload, prerelease=$prerelease preserved"

  prepare published "$prerelease"
  run_publish success
  check_published "$prerelease" $'view\nupload'
  echo "  ok: published release only replaces assets, prerelease=$prerelease preserved"
done

prepare absent false
run_publish success
check_published false $'view\ncreate\nedit'
echo '  ok: absent release is created with draft assets before publication'

for asset in "${assets[@]}"; do
  prepare draft false
  mv "$asset" "$TMP/missing"
  run_publish success
  [[ "$RESULT" != 0 && ! -s "$TMP/calls" && "$(cat "$TMP/state")" == draft ]] \
    || fail "missing $(basename "$asset") reached GitHub"
  mv "$TMP/missing" "$asset"
done
echo '  ok: a missing file or checksum blocks publication before any GitHub operation'

for secret in missing other-key not-a-key; do
  prepare absent false
  rm -f "$bundle.sig" "$TMP/"*.tar.sig
  case "$secret" in
    missing) run_publish success '' ;;
    other-key) run_publish success "$(cat "$TMP/keys/other")" ;;
    not-a-key) run_publish success 'not a private key' ;;
  esac
  [[ "$RESULT" != 0 && ! -s "$TMP/calls" && "$(cat "$TMP/state")" == absent ]] \
    || fail "a $secret signing key reached GitHub"
  [[ "$secret" != missing ]] || grep -Fq 'LESSON3_UPDATE_SIGNING_KEY secret is missing' "$TMP/output" \
    || fail 'missing secret was not explained'
  [[ "$secret" != other-key ]] || grep -Fq 'does not match deploy/online/update-signers' "$TMP/output" \
    || fail 'mismatched key was not explained'
done
echo '  ok: a missing, mismatched or invalid signing key fails before any GitHub operation'

# A rerun must replace signatures left by an earlier attempt, not keep a stale one.
for file in "${signed[@]}"; do
  rm -f "$file.sig"
  ssh-keygen -Y sign -q -f "$TMP/keys/other" -n lesson3-update "$file" </dev/null
done
prepare draft false
run_publish success
check_published false $'view\nupload\nedit'
echo '  ok: stale signatures from another key are replaced before upload'

for operation in upload create edit; do
  if [[ "$operation" == upload ]]; then prepare draft true; else prepare absent false; fi
  prerelease="$(cat "$TMP/prerelease")"
  run_publish "$operation"
  [[ "$RESULT" != 0 && "$(cat "$TMP/state")" == draft ]] || fail "$operation failure published a release"
  if [[ "$operation" != edit ]]; then
    ! grep -q '^edit$' "$TMP/calls" || fail 'published after failed asset upload'
  fi
  : >"$TMP/calls"
  run_publish success
  check_published "$prerelease" $'view\nupload\nedit'
  echo "  ok: $operation failure leaves a draft that a rerun finishes"
done

workflow="$ROOT/.github/workflows/publish-containers.yml"
grep -Fq 'LESSON3_UPDATE_SIGNING_KEY: ${{ secrets.LESSON3_UPDATE_SIGNING_KEY }}' "$workflow" \
  || fail 'workflow does not pass the signing secret to the publish step'
grep -Fq "run: bash scripts/publish-release-bundle.sh \"\$GITHUB_REF_NAME\" dist/lesson3-online-deploy.tar.gz" \
  "$workflow" || fail 'workflow no longer invokes tested helper'
if ! grep -Fq 'for arch in amd64 arm64; do' "$workflow" ||
  ! grep -Fq "scripts/build-offline-update.sh \"\$GITHUB_REF_NAME\" \"\$arch\" dist/lesson3-online-deploy.tar.gz" "$workflow"; then
  fail 'workflow no longer builds both offline files'
fi
! grep -Eq 'lesson3-(app|migrate).*:latest|matrix\.package.*:latest' \
  "$workflow" \
  || fail 'independent image jobs must not publish a non-atomic latest alias'
echo 'test-publish-release-bundle: PASS'
