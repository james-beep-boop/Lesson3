#!/usr/bin/env bash
# Publish a new folder containing one encrypted backup file, readable through the chunker remote.
set -euo pipefail

if [[ $# != 2 || ! -f $1 || ! $2 =~ ^[a-zA-Z0-9_-]+:[a-zA-Z0-9._/-]+$ || $2 == */ ]]; then
  echo "Usage: $0 ENCRYPTED_FILE WEBDAV_REMOTE:NEW_FOLDER" >&2
  exit 2
fi
source_file=$(realpath -- "$1")
destination=$2
remote=${destination%%:*}
target=${destination#*:}
name=${source_file##*/}
if [[ ! $name =~ ^[a-zA-Z0-9._-]+$ || $target =~ (^|/)(\.|\.\.|)(/|$) || $target == .resume-* ]]; then
  echo 'Use ordinary file and folder names for this upload.' >&2
  exit 2
fi

umask 077
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
hash=$(sha256sum < "$source_file")
hash=${hash%% *}
transfer=$(printf '%s\n' "$target" "$name" "$hash" | sha256sum)
transfer=${transfer%% *}
staging="$remote:.resume-$transfer"

# The local chunker generates deterministic, standard pieces and their index.
# WebDAV receives the individual stable files. Its atomic PUT makes retries safe.
export RCLONE_CONFIG_BACKUP_STORE_PARTS_TYPE=chunker
export RCLONE_CONFIG_BACKUP_STORE_PARTS_REMOTE="$work"
export RCLONE_CONFIG_BACKUP_STORE_PARTS_CHUNK_SIZE=90000000B
rclone copyto "$source_file" "backup_store_parts:$name"
after=$(rclone cat "backup_store_parts:$name" | sha256sum)
if [[ ${after%% *} != "$hash" ]]; then
  echo 'The source file changed during the upload preparation.' >&2
  exit 1
fi

# Depending on the backend, a missing path returns null or exits 3 or 4.
if destination_info=$(rclone lsjson --stat "$destination"); then
  if [[ $destination_info != null ]]; then
    # The MOVE may have completed even if its response was lost. Verify before reporting success.
    rclone check --download "$work" "$destination"
    exit
  fi
else
  status=$?
  if [[ $status != 3 && $status != 4 ]]; then exit "$status"; fi
fi

# Reuse completed pieces. Check the full staging folder before making it visible as a backup.
rclone copy --transfers 1 --size-only --immutable "$work" "$staging"
if ! rclone check --download "$work" "$staging"; then
  echo "Staged backup failed verification at $staging. Check the errors before retrying." >&2
  exit 1
fi
# Same-WebDAV directory move. The store publishes the entire directory in one filesystem rename.
# If another writer claims the destination, fail even for equal-sized, same-time files in rclone's
# file-by-file fallback. A retry checks the existing directory byte for byte.
rclone moveto --transfers 1 --ignore-times --immutable "$staging" "$destination"
