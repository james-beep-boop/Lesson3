#!/usr/bin/env bash
# Exercise the real uploader and rclone chunker on a disposable local destination.
set -euo pipefail
umask 077

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
upload=${BACKUP_STORE_UPLOAD_SH:-$here/upload.sh}
fail() { echo "backup store upload test failed: $*" >&2; exit 1; }
[[ -x $upload ]] || fail "uploader missing or not executable at $upload"

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export RCLONE_CONFIG=/dev/null
export RCLONE_CONFIG_TEST_STORE_TYPE=alias
export RCLONE_CONFIG_TEST_STORE_REMOTE="$scratch/store"
export RCLONE_CONFIG_TEST_CHUNKER_TYPE=chunker
export RCLONE_CONFIG_TEST_CHUNKER_REMOTE=test_store:
export RCLONE_CONFIG_TEST_CHUNKER_CHUNK_SIZE=90000000B
mkdir "$scratch/store"

source_file="$scratch/sample.age"
truncate -s 90000001 "$source_file"
hash=$(sha256sum < "$source_file")

stage_for() {
  local transfer
  transfer=$(printf '%s\n' "$1" sample.age "${hash%% *}" | sha256sum)
  printf '%s/.resume-%s\n' "$scratch/store" "${transfer%% *}"
}

for target in damaged-piece extra-piece; do
  stage=$(stage_for "$target")
  mkdir "$stage"
  truncate -s 90000000 "$stage/sample.age.rclone_chunk.001"
  if [[ $target == damaged-piece ]]; then
    printf 'X' | dd of="$stage/sample.age.rclone_chunk.001" conv=notrunc status=none
  else
    printf 'X' > "$stage/sample.age.rclone_chunk.003"
  fi
  if bash "$upload" "$source_file" "test_store:$target" > "$scratch/result" 2>&1; then
    fail "$target was published"
  fi
  grep -Fq 'Staged backup failed verification' "$scratch/result" || {
    cat "$scratch/result" >&2
    fail "$target did not reach staging verification"
  }
  [[ ! -e $scratch/store/$target && -d $stage ]] || fail "$target changed the published path"
done

# Make a second writer claim the target after the uploader checks it and before MOVE.
# Its same-size files have matching timestamps, plus a piece from a different transfer.
rclone() {
  if [[ $1 == moveto ]]; then
    cp -a -- "$race_stage" "$race_target"
    printf 'X' > "$race_target/sample.age.rclone_chunk.003"
  fi
  command rclone "$@"
}

stage=$(stage_for resumed)
mkdir "$stage"
truncate -s 90000000 "$stage/sample.age.rclone_chunk.001"
bash "$upload" "$source_file" test_store:resumed
command rclone cat test_chunker:resumed/sample.age | cmp "$source_file" -
[[ ! -e $stage ]] || fail 'the verified staging directory was left behind'
bash "$upload" "$source_file" test_store:resumed

export -f rclone
race_stage=$(stage_for concurrent)
race_target="$scratch/store/concurrent"
export race_stage race_target
if bash "$upload" "$source_file" test_store:concurrent > "$scratch/result" 2>&1; then
  fail 'the uploader reported success after another writer claimed its destination'
fi
grep -Fq 'immutable' "$scratch/result" || {
  cat "$scratch/result" >&2
  fail 'the concurrent destination did not reach the move check'
}
[[ -f $race_stage/sample.age.rclone_chunk.001 && -f $race_target/sample.age.rclone_chunk.003 ]] ||
  fail 'the conflicting move changed the staged or published pieces'
echo 'Backup store upload verification test passed.'
