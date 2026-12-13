#!/usr/bin/env bash
# Package the exact release pins for one platform after their registry manifests are published.
set -euo pipefail

die() { echo "build-offline-update: $*" >&2; exit 1; }
version=${1:?usage: build-offline-update.sh VERSION amd64|arm64 BUNDLE}
arch=${2:?missing architecture}
bundle=${3:?missing deployment bundle}
[[ "$version" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] || die "invalid release version"
[[ "$arch" == amd64 || "$arch" == arm64 ]] || die "unsupported platform: $arch"
[[ "$(tar -xOf "$bundle" lesson3-deploy/VERSION)" == "$version" ]] || die "bundle version differs"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
tar -xOf "$bundle" lesson3-deploy/compose.yaml >"$stage/compose.yaml"
pins="$(docker compose -f "$stage/compose.yaml" config --no-env-resolution --images | sort -u)"
[[ -n "$pins" ]] || die 'no images in the release bundle'

tags=()
while IFS= read -r pin; do
  [[ "$pin" =~ ^[a-zA-Z0-9./_:-]+@sha256:[0-9a-f]{64}$ ]] || die "invalid image pin: $pin"
  tag="localhost/lesson3-offline:$version-${pin##*:}"
  docker pull --platform "linux/$arch" "$pin"
  docker image tag "$pin" "$tag"
  tags+=("$tag")
  printf '%s\t%s\n' "$pin" "$tag" >>"$stage/pins"
done <<<"$pins"

# Compress the docker-save stream so the outer tar fits GitHub's per-asset limit. Docker load
# reads this file directly. Save only the selected platform, including on a containerd runner.
docker save --platform "linux/$arch" "${tags[@]}" | gzip >"$stage/images.tar.gz"
# Classic Docker uses the config digest as .Id. The containerd store uses the saved OCI
# descriptor. Get both from the export because the descriptor can change during docker save.
tar -xOz -f "$stage/images.tar.gz" manifest.json >"$stage/docker.json"
tar -xOz -f "$stage/images.tar.gz" index.json >"$stage/oci.json"
while IFS=$'\t' read -r pin tag; do
  config="$(jq -er --arg tag "$tag" '.[] | select(.RepoTags | index($tag)) | .Config' "$stage/docker.json")"
  descriptor="$(jq -er --arg tag "$tag" '.manifests[] | select(.annotations["io.containerd.image.name"] == $tag) | .digest' "$stage/oci.json")"
  [[ "$config" =~ ^blobs/sha256/[0-9a-f]{64}$ && "$descriptor" =~ ^sha256:[0-9a-f]{64}$ ]] \
    || die "invalid saved image identity for $pin"
  printf '%s\t%s\tsha256:%s\t%s\n' "$pin" "$tag" "${config##*/}" "$descriptor" >>"$stage/images.tsv"
done <"$stage/pins"

cp "$bundle" "$stage/lesson3-online-deploy.tar.gz"
(
  cd "$stage"
  jq -Rn --arg version "$version" --arg platform "linux/$arch" \
    --arg bundle "$(sha256sum <lesson3-online-deploy.tar.gz | cut -d' ' -f1)" \
    --arg tar "$(sha256sum <images.tar.gz | cut -d' ' -f1)" '
    {version: $version, platform: $platform,
     files: {"lesson3-online-deploy.tar.gz": $bundle, "images.tar.gz": $tar},
     images: [inputs | split("\t") | {pin: .[0], tag: .[1], configId: .[2], descriptorId: .[3]}]}
  ' <images.tsv >MANIFEST
)
output="$(dirname "$bundle")"
asset="lesson3-offline-update-$version-$arch.tar"
tar -C "$stage" -cf "$output/$asset" MANIFEST lesson3-online-deploy.tar.gz images.tar.gz
(( $(stat -c %s "$output/$asset") < 2147483648 )) || die "$asset is too big for a GitHub release"
(cd "$output" && sha256sum "$asset" >"$asset.sha256")
