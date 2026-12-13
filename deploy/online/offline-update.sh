#!/usr/bin/env bash
# Sourced by update.sh. Verify the release and stage its files before touching Docker.
# shellcheck disable=SC2154

check_update_space() {
  local available
  if ! available="$(free_kb "$1")" || [[ ! "$available" =~ ^[0-9]+$ ]]; then
    die "Cannot check free space for $1."
  fi
  (( available >= required_kb )) || die "There is not enough free disk space for this update. Free up space and try again."
}

unpack_offline_update() {
  local expected actual size required_kb platform member hash docker_root
  need jq
  [[ -f "$offline_file" && -r "$offline_file" ]] || die "Cannot read the offline update file."
  [[ -f "$offline_file.sha256" ]] || die "The update checksum file is missing. Put it next to the update file."
  read -r expected _ <"$offline_file.sha256" || die "Cannot read the update checksum."
  [[ "$expected" =~ ^[0-9a-f]{64}$ ]] || die "The update checksum is invalid."

  size="$(stat -Lc %s -- "$offline_file")"
  required_kb=$(( (2 * size + 2000000000 + 1023) / 1024 ))
  check_update_space "$TARGET"
  OFFLINE_STAGE="$(mktemp -d "$TARGET/.update-file.XXXXXX")"
  # Read from a private copy so an upload or USB file cannot change after the checksum is checked.
  head -c "$((size + 1))" -- "$offline_file" >"$OFFLINE_STAGE/update.tar"
  actual="$(sha256_file "$OFFLINE_STAGE/update.tar")"
  [[ "$actual" == "$expected" ]] || die "The update file checksum did not match. Get a fresh copy of both files."

  tar -xOf "$OFFLINE_STAGE/update.tar" MANIFEST >"$OFFLINE_STAGE/MANIFEST" \
    || die "The update file is missing its MANIFEST."
  case "$(uname -m)" in
    x86_64) platform=linux/amd64 ;;
    aarch64) platform=linux/arm64 ;;
    *) die "This server has an unsupported processor type." ;;
  esac
  new_version="$(jq -er '.version | strings | select(test("^v[0-9]+\\.[0-9]+(\\.[0-9]+)?$"))' "$OFFLINE_STAGE/MANIFEST")" \
    || die "The update MANIFEST has an invalid version."
  jq -e --arg platform "$platform" '.platform == $platform' "$OFFLINE_STAGE/MANIFEST" >/dev/null \
    || die "This update file is for a different processor type. Use the ${platform#linux/} file."
  # Docker may keep its images on a different disk. Check both locations before unpacking.
  docker_root="$(docker info --format '{{.DockerRootDir}}')" || die "Cannot find Docker's storage folder."
  [[ "$docker_root" == /* ]] || die "Cannot find Docker's storage folder."
  check_update_space "$docker_root"

  for member in lesson3-online-deploy.tar.gz images.tar.gz; do
    hash="$(jq -er --arg member "$member" '.files[$member] | strings | select(test("^[0-9a-f]{64}$"))' "$OFFLINE_STAGE/MANIFEST")" \
      || die "The update MANIFEST is missing a checksum for $member."
    tar -xOf "$OFFLINE_STAGE/update.tar" "$member" >"$OFFLINE_STAGE/$member" \
      || die "The update file is missing $member."
    [[ "$(sha256_file "$OFFLINE_STAGE/$member")" == "$hash" ]] || die "The checksum for $member did not match."
  done
  rm "$OFFLINE_STAGE/update.tar"

  # The release bundle contains only plain files and directories under lesson3-deploy.
  local bundle="$OFFLINE_STAGE/lesson3-online-deploy.tar.gz"
  if ! LC_ALL=C tar -tzf "$bundle" | awk '
    !/^lesson3-deploy\/[a-zA-Z0-9_.@/-]*$/ || /(^|\/)\.\.(\/|$)/ {bad=1}
    END {exit bad}
  ' || ! LC_ALL=C tar -tvzf "$bundle" | awk '
    !/^[-d]/ {bad=1} END {exit bad}
  '; then
    die "The update contains an invalid deployment bundle."
  fi
  (umask 022; tar -C "$OFFLINE_STAGE" --no-same-owner --no-same-permissions -xzf "$bundle")
  SOURCE="$OFFLINE_STAGE/lesson3-deploy"
  [[ -f "$SOURCE/VERSION" && "$(<"$SOURCE/VERSION")" == "$new_version" ]] \
    || die "The deployment bundle version does not match the MANIFEST."
}

verify_offline_archive_images() {
  local pins listed
  pins="$("${compose[@]}" -f "$SOURCE/compose.yaml" config --no-env-resolution --images | sort -u)" \
    || die "Cannot read the pinned release images."
  jq -er --arg version "$new_version" '
    .images[] | select(
      (.pin | test("^[a-zA-Z0-9./_:-]+@sha256:[0-9a-f]{64}$")) and
      (.tag == ("localhost/lesson3-offline:" + $version + "-" + (.pin | split(":") | last))) and
      (.configId | test("^sha256:[0-9a-f]{64}$")) and
      (.descriptorId | test("^sha256:[0-9a-f]{64}$"))
    ) | [.pin, .tag, .configId, .descriptorId] | @tsv
  ' "$OFFLINE_STAGE/MANIFEST" >"$OFFLINE_STAGE/images.tsv" || die "The update MANIFEST has an invalid image list."
  listed="$(cut -f1 "$OFFLINE_STAGE/images.tsv" | sort)"
  [[ -n "$pins" && "$pins" == "$listed" ]] || die "The update MANIFEST does not list every pinned image."

  # Require the exact images in the archive before docker load, even if Docker already has them.
  # Check both formats because the two Docker image stores read different index files.
  if ! tar -xOzf "$OFFLINE_STAGE/images.tar.gz" manifest.json >"$OFFLINE_STAGE/docker.json" ||
    ! tar -xOzf "$OFFLINE_STAGE/images.tar.gz" index.json >"$OFFLINE_STAGE/oci.json"; then
    die "The update has an incomplete Docker image archive."
  fi
  jq -e -s '
    def name: .annotations["io.containerd.image.name"];
    .[0].images as $images |
    ([.[1][] | .Config as $config | .RepoTags[] | [., $config]] | sort) ==
    ([$images[] | [.tag, ("blobs/sha256/" + (.configId | split(":")[1]))]] | sort)
    and ([.[2].manifests[] | [name, .digest]] | sort) ==
    ([$images[] | [.tag, .descriptorId]] | sort)
  ' "$OFFLINE_STAGE/MANIFEST" "$OFFLINE_STAGE/docker.json" "$OFFLINE_STAGE/oci.json" >/dev/null \
    || die "The update file is missing a pinned image or contains an unexpected image."
}

load_offline_images() {
  docker load --input "$OFFLINE_STAGE/images.tar.gz" || die "Docker could not load the update images."
  bash "$SOURCE/install.sh" --check-images --update-image-map "$OFFLINE_STAGE/images.tsv" >"$OFFLINE_STAGE/local-refs" \
    || die "Docker could not verify every image in the update file."
  awk '
    FILENAME == ARGV[1] {local_ref[$1]=$2; next}
    $1 == "image:" && $2 in local_ref {
      image=$2
      match($0, /^[[:space:]]*image:[[:space:]]+/)
      $0=substr($0, 1, RLENGTH) local_ref[image] substr($0, RLENGTH+length(image)+1)
      used[image]=1
    }
    {print}
    END {for (image in local_ref) if (!(image in used)) exit 1}
  ' "$OFFLINE_STAGE/local-refs" "$SOURCE/compose.yaml" >"$OFFLINE_STAGE/compose.yaml" \
    || die "Cannot apply the verified offline image names to the deployment."
  rm "$OFFLINE_STAGE/images.tar.gz"
}
