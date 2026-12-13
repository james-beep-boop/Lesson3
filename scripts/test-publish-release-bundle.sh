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
        # The signers file of the servers this release is for (the test's SERVER_SIGNERS).
        ssh-keygen -Y verify -f "$TEST_SERVER_SIGNERS" -I ares-lesson3 -n lesson3-update \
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
# A throwaway repository stands in for the release checkout. v1.1 is the release; PREVIOUS is the
# deploy/online/update-signers servers run now: a signers file, "none" (v1.0 had no such file) or
# "no-tag" (no earlier release).
make_repo() {
  local repo="$TMP/repos/$1" previous="$2" git=(git -c user.name=test -c user.email=test@example.invalid)
  mkdir -p "$repo/deploy/online"
  "${git[@]}" -C "$repo" init -q
  echo first >"$repo/README"
  [[ "$previous" == none || "$previous" == no-tag ]] || cp "$previous" "$repo/deploy/online/update-signers"
  "${git[@]}" -C "$repo" add -A && "${git[@]}" -C "$repo" commit -qm first
  [[ "$previous" == no-tag ]] || "${git[@]}" -C "$repo" tag v1.0
  cp "$TMP/lesson3-deploy/update-signers" "$repo/deploy/online/update-signers"
  "${git[@]}" -C "$repo" add -A && "${git[@]}" -C "$repo" commit -qm release
  "${git[@]}" -C "$repo" tag -a v1.1 -m v1.1
  REPO="$repo"
}
# Rebuild the bundle so it ships SIGNERS as its update-signers.
bundle_trusts() {
  cp "$1" "$TMP/lesson3-deploy/update-signers"
  tar -C "$TMP" -czf "$bundle" lesson3-deploy
}
make_repo first-signed none
SERVER_SIGNERS="$TMP/keys/trusted.signers"

prepare() {
  echo "$1" >"$TMP/state"
  echo "$2" >"$TMP/prerelease"
  rm -f "$TMP/assets"
  : >"$TMP/calls"
  : >"$TMP/output"
}
run_publish() {
  if (cd "$REPO" && env -i HOME="$TMP" PATH="$TMP/bin:/usr/bin:/bin" TMPDIR="${TMPDIR:-/tmp}" STUB_ROOT="$TMP" \
    TEST_BUNDLE="$bundle" TEST_SERVER_SIGNERS="$SERVER_SIGNERS" FAIL_STAGE="$1" LESSON3_UPDATE_SIGNING_KEY="${2-$SIGNING_KEY}" \
    bash "$ROOT/scripts/publish-release-bundle.sh" v1.1 "$bundle") >"$TMP/output" 2>&1; then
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
  [[ "$secret" != other-key ]] || grep -Fq 'does not match deploy/online/update-signers in v1.1' "$TMP/output" \
    || fail 'mismatched key was not explained'
done
echo '  ok: a missing, mismatched or invalid signing key fails before any GitHub operation'

refused_before_github() {
  [[ "$RESULT" != 0 && ! -s "$TMP/calls" && "$(cat "$TMP/state")" == absent ]] || fail "$1 reached GitHub"
  grep -Fq "$2" "$TMP/output" || fail "$1 was not explained"
}
# Key handoff (OPS Part 2): servers on v1.0 trust "trusted"; v1.1 ships only "other" and is signed
# by "trusted". Servers accept it, so CI must too, and the check after publishing uses the same key.
bundle_trusts "$TMP/keys/other.signers"
make_repo handoff "$TMP/keys/trusted.signers"
prepare absent false
run_publish success
check_published false $'view\ncreate\nedit'
cmp -s "$TMP/trusted-update-signers" "$TMP/keys/trusted.signers" || fail 'post-publish check would not use the key servers trust'
echo '  ok: a release signed by the current key can hand over to a new key'
prepare absent false
run_publish success "$(cat "$TMP/keys/other")"
refused_before_github 'a release signed by a key servers do not trust yet' 'does not match deploy/online/update-signers in v1.0'
echo '  ok: a release signed by the new key before the handoff reached servers fails before GitHub'

# The first signed release (v1.0 has no update-signers), and a repository with no earlier release,
# check against the release's own copy. The handoff bundle trusts only "other".
SERVER_SIGNERS="$TMP/keys/other.signers"
for previous in none no-tag; do
  make_repo "first-$previous" "$previous"
  prepare absent false
  run_publish success
  refused_before_github "first release ($previous) signed by a key it does not ship" 'no earlier release trusts a key'
  prepare absent false
  run_publish success "$(cat "$TMP/keys/other")"
  check_published false $'view\ncreate\nedit'
  cmp -s "$TMP/trusted-update-signers" "$TMP/keys/other.signers" || fail 'first release did not check its own key'
done
SERVER_SIGNERS="$TMP/keys/trusted.signers"
echo '  ok: the first signed release must be signed by the key it ships'

# This release's copy is what servers trust next. One that trusts no valid key would strand them.
make_repo bad-signers "$TMP/keys/trusted.signers"
printf '# comments only\n' >"$TMP/bad.signers"
printf 'ares-lesson3 namespaces="lesson3-update" ssh-ed25519 AAAAnotakey ARES\n' >"$TMP/broken.signers"
{ cat "$TMP/keys/trusted.signers"; printf 'ares-lesson3 ssh-ed25519 %s\n' "$(cut -d' ' -f2 "$TMP/keys/other.pub")"; } \
  >"$TMP/no-namespace.signers"
for signers in bad broken no-namespace; do
  bundle_trusts "$TMP/$signers.signers"
  prepare absent false
  run_publish success
  message='is not an ares-lesson3 ssh-ed25519 key'
  [[ "$signers" != bad ]] || message='trusts no key'
  refused_before_github "a bundle whose update-signers is $signers" "$message"
done
echo '  ok: a bundle whose update-signers trusts no valid key fails before GitHub'
# The committed key file passes the same check (here as a handoff from the throwaway key).
bundle_trusts "$ROOT/deploy/online/update-signers"
make_repo committed-key "$TMP/keys/trusted.signers"
prepare absent false
run_publish success
check_published false $'view\ncreate\nedit'
grep -Eq '^ares-lesson3 namespaces="lesson3-update" ssh-ed25519 ' "$ROOT/deploy/online/update-signers" \
  || fail 'deploy/online/update-signers has no ARES key'
echo '  ok: the committed deploy/online/update-signers holds a valid ARES key'

make_repo shallow-source "$TMP/keys/trusted.signers"
git clone -q --depth 1 --branch v1.1 "file://$REPO" "$TMP/repos/shallow" 2>/dev/null
REPO="$TMP/repos/shallow"
bundle_trusts "$TMP/keys/trusted.signers"
prepare absent false
run_publish success
refused_before_github 'a shallow checkout' 'fetch-depth: 0'
echo '  ok: a checkout without history fails instead of guessing the trusted key'
REPO="$TMP/repos/first-signed"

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
awk '/^  release:/ {job=1} job && /fetch-depth: 0/ {found=1} END {exit !found}' "$workflow" \
  || fail 'the release job does not fetch the history it needs to find the trusted key'
grep -Fq "ssh-keygen -Y verify -f \"\$GITHUB_WORKSPACE/dist/trusted-update-signers\"" "$workflow" \
  || fail 'the post-publish check does not use the key servers trust'
! grep -Fq 'deploy/online/update-signers" -I' "$workflow" \
  || fail 'the post-publish check must not trust the release'"'"'s own key'
grep -Fq "LESSON3_UPDATE_SIGNING_KEY: \${{ secrets.LESSON3_UPDATE_SIGNING_KEY }}" "$workflow" \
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
