#!/usr/bin/env bash
# Sign the update files, assemble every asset on a draft, then publish; also finish interrupted
# draft publication. Needs the private signing key in LESSON3_UPDATE_SIGNING_KEY.
set -euo pipefail

die() { echo "::error::$*" >&2; exit 1; }
tag="${1:?usage: publish-release-bundle.sh TAG BUNDLE}"
bundle="${2:?usage: publish-release-bundle.sh TAG BUNDLE [VERSION_FILE]}"
version_file="${3:-}"
signed=("$bundle")
for arch in amd64 arm64; do
  signed+=("$(dirname "$bundle")/lesson3-offline-update-$tag-$arch.tar")
done
assets=()
for file in "${signed[@]}"; do
  assets+=("$file" "$file.sha256" "$file.sig")
  for asset in "$file" "$file.sha256"; do
    [[ -s "$asset" ]] || die "release asset is missing or empty: $asset"
  done
done

if [[ -n "$version_file" ]]; then
  [[ -s "$version_file" && "${version_file##*/}" == lesson3-update-version.txt ]] ||
    die "the browser version file is missing"
  assets+=("$version_file")
fi

# ⚑ Never publish an unsigned update (#847): installed servers refuse it.
[[ -n "${LESSON3_UPDATE_SIGNING_KEY:-}" ]] \
  || die "the LESSON3_UPDATE_SIGNING_KEY secret is missing; refusing to publish unsigned update files"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
(umask 077; printf '%s\n' "$LESSON3_UPDATE_SIGNING_KEY" >"$work/signing-key")

# Servers check this release against the update-signers they already run, which is the previous
# release's copy, never this release's (a key handoff ships a new key signed by the current one). The
# first release with update-signers has no earlier copy: servers take it on checksums, and its own
# copy must then trust the key that signs the next release. The post-publish check reads this file.
# This release's copy is what servers trust after it. Refuse one that would leave them trusting no key.
tar -xOzf "$bundle" lesson3-deploy/update-signers >"$work/next-signers" \
  || die "the deployment bundle has no update-signers file"
keys=0
while IFS= read -r line || [[ -n "$line" ]]; do
  [[ -z "$line" || "$line" == '#'* ]] && continue
  if [[ ! "$line" =~ ^ares-lesson3\ namespaces=\"lesson3-update\"\ (ssh-ed25519\ [A-Za-z0-9+/]+=*)(\ .*)?$ ]] ||
    ! printf '%s\n' "${BASH_REMATCH[1]}" >"$work/key.pub" || ! ssh-keygen -l -f "$work/key.pub" >/dev/null 2>&1; then
    die "deploy/online/update-signers has a line that is not an ares-lesson3 ssh-ed25519 key: $line"
  fi
  keys=$((keys + 1))
done <"$work/next-signers"
((keys > 0)) || die "deploy/online/update-signers trusts no key"

trusted="$(dirname "$bundle")/trusted-update-signers"
git rev-parse --verify --quiet "$tag^{commit}" >/dev/null || die "the release tag $tag is not in this checkout"
[[ "$(git rev-parse --is-shallow-repository)" == false ]] \
  || die "the release checkout needs full history and tags (fetch-depth: 0) to find the key servers trust"
if previous="$(git describe --tags --abbrev=0 --match 'v[0-9]*' "$tag^" 2>/dev/null)" &&
  git cat-file -e "$previous:deploy/online/update-signers" 2>/dev/null; then
  git show "$previous:deploy/online/update-signers" >"$trusted"
  trusted_from="deploy/online/update-signers in $previous"
else
  cp "$work/next-signers" "$trusted"
  trusted_from="deploy/online/update-signers in $tag (no earlier release trusts a key)"
fi
for file in "${signed[@]}"; do
  # ssh-keygen asks before replacing a signature, so remove one left by an earlier attempt.
  rm -f "$file.sig"
  ssh-keygen -Y sign -q -f "$work/signing-key" -n lesson3-update "$file" </dev/null \
    || die "could not sign ${file##*/} with LESSON3_UPDATE_SIGNING_KEY"
  # Prove a server running the current release would accept this one.
  ssh-keygen -Y verify -f "$trusted" -I ares-lesson3 -n lesson3-update \
    -s "$file.sig" <"$file" >/dev/null \
    || die "LESSON3_UPDATE_SIGNING_KEY does not match $trusted_from (see OPS.md, Signed updates)"
done
rm -f "$work/signing-key"

if state="$(gh release view "$tag" --json isDraft,isPrerelease --jq '[.isDraft, .isPrerelease] | @tsv')"; then
  IFS=$'\t' read -r draft prerelease <<<"$state"
  case "$draft:$prerelease" in
    true:true|true:false|false:true|false:false) ;;
    *) echo "unexpected release state: $state" >&2; exit 1 ;;
  esac
  if [[ "$draft" == false ]]; then
    echo "::warning::release $tag is already published; replacing its bundle assets"
  fi
  gh release upload "$tag" "${assets[@]}" --clobber
  if [[ "$draft" == true ]]; then
    gh release edit "$tag" --draft=false --prerelease="$prerelease"
  fi
else
  gh release create "$tag" "${assets[@]}" \
    --draft --verify-tag --generate-notes --title "Lesson3 $tag"
  gh release edit "$tag" --draft=false
fi
