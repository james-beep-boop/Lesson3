#!/usr/bin/env bash
# Sourced by update.sh. Verify an update file and stage its files before touching Docker.
# shellcheck disable=SC2154

check_update_space() {
  local available required_bytes="$2"
  if ! available="$(free_kb "$1")" || [[ ! "$available" =~ ^[0-9]+$ ]]; then
    die "Cannot check free space for $1."
  fi
  (( available >= (required_bytes + 1023) / 1024 )) ||
    die "There is not enough free disk space for this update at $1. Free up space and try again."
}

check_docker_space() {
  local required_bytes="$1" info docker_root containerd_root
  info="$(docker info --format '{{println .DockerRootDir}}{{.DriverStatus}}')" || die "Cannot find Docker's storage folder."
  docker_root="${info%%$'\n'*}"
  [[ "$docker_root" == /* ]] || die "Cannot find Docker's storage folder."
  local image_root="$docker_root"
  if [[ "$info" == *'driver-type io.containerd.snapshotter.v1'* ]]; then
    containerd_root="${LESSON3_CONTAINERD_ROOT:-}"
    if [[ -z "$containerd_root" ]]; then
      if [[ -d "$docker_root/containerd/daemon" ]]; then
        containerd_root="$docker_root/containerd/daemon"
      else
        containerd_root="$(containerd config dump | sed -nE "s/^root = ['\"](.+)['\"]$/\1/p")" ||
          die "Cannot find containerd's storage folder. Set LESSON3_CONTAINERD_ROOT to its full path."
      fi
    fi
    [[ "$containerd_root" == /* ]] || die "Cannot find containerd's storage folder. Set LESSON3_CONTAINERD_ROOT to its full path."
    image_root="$containerd_root"
  fi
  check_update_space "$image_root" "$required_bytes"
}

read_update_checksum() {
  [[ -f "$update_file" && -r "$update_file" ]] || die "Cannot read the update file."
  [[ -f "$update_file.sha256" ]] || die "The update checksum file is missing. Put it next to the update file."
  read -r update_checksum _ <"$update_file.sha256" || die "Cannot read the update checksum."
  [[ "$update_checksum" =~ ^[0-9a-f]{64}$ ]] || die "The update checksum is invalid."
}

# Check the signature first, then the checksum. Both read a private copy, so an upload or USB file
# cannot change after it is checked.
copy_update_file() {
  local size="$1" copy="$2"
  head -c "$((size + 1))" -- "$update_file" >"$copy"
  verify_update_signature "$copy"
  [[ "$(sha256_file "$copy")" == "$update_checksum" ]] \
    || die "The update file checksum did not match. Get a fresh copy of both files."
}

# The release bundle contains only plain files and directories under lesson3-deploy.
# The patterns are strings, not /…/ literals: BusyBox awk ends a literal at a "/" inside [...] and
# then refuses every bundle. Strings read the same in gawk, mawk and BusyBox.
extract_deploy_bundle() {
  local bundle="$1"
  if ! LC_ALL=C tar -tzf "$bundle" | awk '
    $0 !~ "^lesson3-deploy/[a-zA-Z0-9_.@/-]*$" || $0 ~ "(^|/)\\.\\.(/|$)" {bad=1}
    END {exit bad}
  ' || ! LC_ALL=C tar -tvzf "$bundle" | awk '
    !/^[-d]/ {bad=1} END {exit bad}
  '; then
    die "The update contains an invalid deployment bundle."
  fi
  (umask 022; tar -C "$OFFLINE_STAGE" --no-same-owner --no-same-permissions -xzf "$bundle")
  SOURCE="$OFFLINE_STAGE/lesson3-deploy"
}

# update.sh --bundle: a downloaded lesson3-online-deploy.tar.gz. Its images are pulled later.
unpack_release_bundle() {
  local size reserve=2000000000
  read_update_checksum
  size="$(stat -Lc %s -- "$update_file")"
  # The private copy and its unpacked files land on the installation disk before any check, and the
  # images pulled later need room too. Use the same rule as an offline update file.
  check_update_space "$TARGET" "$((2 * size + reserve))"
  OFFLINE_STAGE="$(mktemp -d "$TARGET/.update-file.XXXXXX")"
  copy_update_file "$size" "$OFFLINE_STAGE/lesson3-online-deploy.tar.gz"
  extract_deploy_bundle "$OFFLINE_STAGE/lesson3-online-deploy.tar.gz"
}

unpack_offline_update() {
  local actual size reserve=2000000000 platform member hash docker_bytes key value extra name
  local pin tag config_id descriptor_id
  local -A checksums=()
  read_update_checksum
  size="$(stat -Lc %s -- "$offline_file")"
  check_update_space "$TARGET" "$((2 * size + reserve))"
  OFFLINE_STAGE="$(mktemp -d "$TARGET/.update-file.XXXXXX")"
  copy_update_file "$size" "$OFFLINE_STAGE/update.tar"

  tar -xOf "$OFFLINE_STAGE/update.tar" MANIFEST >"$OFFLINE_STAGE/MANIFEST" \
    || die "The update file is missing its MANIFEST."
  case "$(uname -m)" in
    x86_64) platform=linux/amd64 ;;
    aarch64) platform=linux/arm64 ;;
    *) die "This server has an unsupported processor type." ;;
  esac

  # The manifest has three header lines, four checksums in release order and one row per image.
  # Parse it as data using tools already on the school server.
  {
    if ! read -r key value extra || [[ "$key" != version || -n "$extra" || ! "$value" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ ]]; then
      die "The update MANIFEST has an invalid version."
    fi
    new_version="$value"
    if ! read -r key value extra || [[ "$key" != platform || -n "$extra" || "$value" != "$platform" ]]; then
      die "This update file is for a different processor type. Use the ${platform#linux/} file."
    fi
    if ! read -r key value extra || [[ "$key" != docker-bytes || -n "$extra" || ! "$value" =~ ^[1-9][0-9]{0,14}$ ]]; then
      die "The update MANIFEST has an invalid storage estimate."
    fi
    docker_bytes="$value"
    for member in lesson3-online-deploy.tar.gz images.tar.gz manifest.json index.json; do
      if ! read -r hash name extra || [[ "$name" != "$member" || ! "$hash" =~ ^[0-9a-f]{64}$ || -n "$extra" ]]; then
        die "The update MANIFEST is missing a valid checksum for $member."
      fi
      checksums[$member]="$hash"
    done
    while read -r pin tag config_id descriptor_id extra || [[ -n "$pin" ]]; do
      [[ "$pin" =~ ^[a-zA-Z0-9./_:-]+@sha256:[0-9a-f]{64}$ &&
        "$tag" == "localhost/lesson3-offline:$new_version-${pin##*:}" &&
        "$config_id" =~ ^sha256:[0-9a-f]{64}$ && "$descriptor_id" =~ ^sha256:[0-9a-f]{64}$ && -z "$extra" ]] \
        || die "The update MANIFEST has an invalid image list."
      printf '%s\t%s\t%s\t%s\n' "$pin" "$tag" "$config_id" "$descriptor_id"
    done >"$OFFLINE_STAGE/images.tsv"
  } <"$OFFLINE_STAGE/MANIFEST"

  for member in lesson3-online-deploy.tar.gz images.tar.gz; do
    tar -xOf "$OFFLINE_STAGE/update.tar" "$member" >"$OFFLINE_STAGE/$member" \
      || die "The update file is missing $member."
    [[ "$(sha256_file "$OFFLINE_STAGE/$member")" == "${checksums[$member]}" ]] || die "The checksum for $member did not match."
  done
  rm "$OFFLINE_STAGE/update.tar"
  # Measure free space after staging, so a shared disk already accounts for the saved archive.
  check_docker_space "$((docker_bytes + reserve))"

  # CI checks that both Docker indexes list the exact release images. Require those same indexes
  # before docker load, including when a missing image could already be cached locally.
  for member in manifest.json index.json; do
    actual="$(tar -xOzf "$OFFLINE_STAGE/images.tar.gz" "$member" | sha256sum)" \
      || die "The update has an incomplete Docker image archive."
    [[ "${actual%% *}" == "${checksums[$member]}" ]] \
      || die "The Docker image index $member did not match. An image may be missing or unexpected."
  done

  extract_deploy_bundle "$OFFLINE_STAGE/lesson3-online-deploy.tar.gz"
  [[ -f "$SOURCE/VERSION" && "$(<"$SOURCE/VERSION")" == "$new_version" ]] \
    || die "The deployment bundle version does not match the MANIFEST."
}

verify_offline_archive_images() {
  local pins listed
  pins="$("${compose[@]}" -f "$SOURCE/compose.yaml" config --no-env-resolution --images | sort -u)" \
    || die "Cannot read the pinned release images."
  listed="$(cut -f1 "$OFFLINE_STAGE/images.tsv" | sort)"
  [[ -n "$pins" && "$pins" == "$listed" ]] || die "The update MANIFEST does not list every pinned image."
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
