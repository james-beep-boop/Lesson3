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
  # The release job builds amd64 and then arm64 from the same pins on one runner. Classic Docker
  # keeps one image per digest name, so pulling the second platform fails with "cannot overwrite
  # digest" (v1.19). Drop the name first; a missing name is fine, and the pull still fails loudly.
  docker image rm "$pin" >/dev/null 2>&1 || true
  docker pull --platform "linux/$arch" "$pin"
  docker image tag "$pin" "$tag"
  tags+=("$tag")
  printf '%s\t%s\n' "$pin" "$tag" >>"$stage/pins"
done <<<"$pins"

# Save only the selected platform, including on a containerd runner.
docker save --platform "linux/$arch" "${tags[@]}" >"$stage/images.tar"
# Classic Docker uses the config digest as .Id. The containerd store uses the saved OCI
# descriptor. Get both from the export because the descriptor can change during docker save.
tar -xOf "$stage/images.tar" manifest.json >"$stage/manifest.json"
tar -xOf "$stage/images.tar" index.json >"$stage/index.json"
while IFS=$'\t' read -r pin tag; do
  config="$(jq -er --arg tag "$tag" '.[] | select(.RepoTags | index($tag)) | .Config' "$stage/manifest.json")"
  descriptor="$(jq -er --arg tag "$tag" '.manifests[] | select(.annotations["io.containerd.image.name"] == $tag) | .digest' "$stage/index.json")"
  [[ "$config" =~ ^blobs/sha256/[0-9a-f]{64}$ && "$descriptor" =~ ^sha256:[0-9a-f]{64}$ ]] \
    || die "invalid saved image identity for $pin"
  printf '%s\t%s\tsha256:%s\t%s\n' "$pin" "$tag" "${config##*/}" "$descriptor" >>"$stage/images.tsv"
done <"$stage/pins"

# Check the complete indexes before recording their hashes. School servers verify those hashes
# and the pin list with their existing shell tools, so only the release builder needs jq.
jq -e -s --rawfile rows "$stage/images.tsv" '
  ($rows | rtrimstr("\n") | split("\n") | map(split("\t"))) as $images |
  ([.[0][] | .Config as $config | .RepoTags[] | [., $config]] | sort) ==
  ([$images[] | [.[1], ("blobs/sha256/" + (.[2] | split(":")[1]))]] | sort)
  and ([.[1].manifests[] | [.annotations["io.containerd.image.name"], .digest]] | sort) ==
  ([$images[] | [.[1], .[3]]] | sort)
' "$stage/manifest.json" "$stage/index.json" >/dev/null || die "saved archive does not match the release images"

# Budget for the expanded save plus the unpacked layers. A layer shared by several images
# can be unpacked in several parent chains, so count each use in the saved index.
jq -er '
  [.[].Layers[]] |
  if length > 0 and all(test("^blobs/sha256/[0-9a-f]{64}$"))
  then group_by(.)[] | [.[0], length] | @tsv
  else error("invalid saved image layer list")
  end
' "$stage/manifest.json" >"$stage/layers.tsv"
cut -f1 "$stage/layers.tsv" >"$stage/layer-paths"
mkdir "$stage/layers"
tar -C "$stage/layers" -xf "$stage/images.tar" -T "$stage/layer-paths"
docker_bytes="$(stat -c %s "$stage/images.tar")"
while IFS=$'\t' read -r layer uses; do
  # With -f, zstd decodes compressed layers and passes plain tar layers through.
  layer_bytes="$(zstd -qdcf -- "$stage/layers/$layer" | wc -c)"
  docker_bytes=$((docker_bytes + layer_bytes * uses))
done <"$stage/layers.tsv"
# Compress the save so the outer tar fits GitHub's per-asset limit.
gzip "$stage/images.tar"

cp "$bundle" "$stage/lesson3-online-deploy.tar.gz"
(
  cd "$stage"
  printf 'version %s\nplatform linux/%s\ndocker-bytes %s\n' "$version" "$arch" "$docker_bytes"
  sha256sum lesson3-online-deploy.tar.gz images.tar.gz manifest.json index.json
  cat images.tsv
) >"$stage/MANIFEST"
output="$(dirname "$bundle")"
asset="lesson3-offline-update-$version-$arch.tar"
tar -C "$stage" -cf "$output/$asset" MANIFEST lesson3-online-deploy.tar.gz images.tar.gz
(( $(stat -c %s "$output/$asset") < 2147483648 )) || die "$asset is too big for a GitHub release"
(cd "$output" && sha256sum "$asset" >"$asset.sha256")
