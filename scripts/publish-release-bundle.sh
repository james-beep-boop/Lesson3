#!/usr/bin/env bash
# Assemble assets on a draft before publishing; also finish interrupted draft publication.
set -euo pipefail

tag="${1:?usage: publish-release-bundle.sh TAG BUNDLE}"
bundle="${2:?usage: publish-release-bundle.sh TAG BUNDLE}"
assets=("$bundle" "$bundle.sha256")
for arch in amd64 arm64; do
  offline="$(dirname "$bundle")/lesson3-offline-update-$tag-$arch.tar"
  assets+=("$offline" "$offline.sha256")
done
for asset in "${assets[@]}"; do
  [[ -s "$asset" ]] || { echo "release asset is missing or empty: $asset" >&2; exit 1; }
done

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
