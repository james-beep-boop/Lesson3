#!/usr/bin/env bash
# Sign the update files, assemble every asset on a draft, then publish; also finish interrupted
# draft publication. Needs the private signing key in LESSON3_UPDATE_SIGNING_KEY.
set -euo pipefail

die() { echo "::error::$*" >&2; exit 1; }
tag="${1:?usage: publish-release-bundle.sh TAG BUNDLE}"
bundle="${2:?usage: publish-release-bundle.sh TAG BUNDLE}"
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

# ⚑ Never publish an unsigned update (#847): installed servers refuse it.
[[ -n "${LESSON3_UPDATE_SIGNING_KEY:-}" ]] \
  || die "the LESSON3_UPDATE_SIGNING_KEY secret is missing; refusing to publish unsigned update files"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
(umask 077; printf '%s\n' "$LESSON3_UPDATE_SIGNING_KEY" >"$work/signing-key")
tar -xOzf "$bundle" lesson3-deploy/update-signers >"$work/update-signers" \
  || die "the deployment bundle has no update-signers file"
for file in "${signed[@]}"; do
  # ssh-keygen asks before replacing a signature, so remove one left by an earlier attempt.
  rm -f "$file.sig"
  ssh-keygen -Y sign -q -f "$work/signing-key" -n lesson3-update "$file" </dev/null \
    || die "could not sign ${file##*/} with LESSON3_UPDATE_SIGNING_KEY"
  # Prove a server running this release would accept the next one signed the same way.
  ssh-keygen -Y verify -f "$work/update-signers" -I ares-lesson3 -n lesson3-update \
    -s "$file.sig" <"$file" >/dev/null \
    || die "LESSON3_UPDATE_SIGNING_KEY does not match deploy/online/update-signers (see OPS.md, Signed updates)"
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
