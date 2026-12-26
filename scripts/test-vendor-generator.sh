#!/usr/bin/env bash
# Exercise real Git revisions without changing this checkout or contacting upstream.
set -euo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
upstream="$work_dir/upstream with spaces"
target="$work_dir/lesson3 with spaces"
mkdir -p "$upstream/generators/lib" "$upstream/config" "$target/scripts"
library_files=(build_docs.js sections.js docx_kit.js attribution.js lesson_contract.js lesson_ids.js normalise.js
  document_ids.js ares_links.js notation.js typed_drawing.js)
config_files=(tight_pages.json typed_drawings.json related_topic_links.json attribution.yaml)
cp "$repo_dir/scripts/vendor-generator.sh" "$target/scripts/"
git -C "$upstream" init -q
# commit <word> <year>: write every upstream file with that word in it, and commit.
commit() {
  local file
  for file in "${library_files[@]}"; do
    printf '%s library: %s\n' "$1" "$file" > "$upstream/generators/lib/$file"
  done
  for file in "${config_files[@]}"; do
    printf '{"%s": "%s"}\n' "$1" "$file" > "$upstream/config/$file"
  done
  printf 'year: %s   # comment\nlesson_footer: %s\n' "$2" "$1" > "$upstream/config/attribution.yaml"
  git -C "$upstream" add .
  git -C "$upstream" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm "$1"
}
commit original 2026
library_sha="$(git -C "$upstream" rev-parse HEAD)"
commit updated 2026
config_sha="$(git -C "$upstream" rev-parse HEAD)"
commit dynamic auto
auto_sha="$(git -C "$upstream" rev-parse HEAD)"

fail() { echo "test-vendor-generator: $*" >&2; cat "$work_dir/output" >&2; exit 1; }
check_copy() {
  local lib_revision="$1" config_revision="$2" file
  for file in "${library_files[@]}"; do
    git -C "$upstream" show "$lib_revision:generators/lib/$file" > "$work_dir/expected"
    cmp "$work_dir/expected" "$target/app/src/generator/vendor/lib/$file" || fail "wrong library: $file"
  done
  for file in "${config_files[@]}"; do
    git -C "$upstream" show "$config_revision:config/$file" > "$work_dir/expected"
    cmp "$work_dir/expected" "$target/app/src/generator/config/$file" || fail "wrong config: $file"
  done
  # The last file in the list is the credits text, which is also kept as a pristine copy.
  cmp "$work_dir/expected" "$target/app/src/generator/vendor/config/attribution.upstream.yaml" \
    || fail 'pristine config does not match requested revision'
}

bash "$target/scripts/vendor-generator.sh" "$upstream" "$library_sha" > "$work_dir/output" 2>&1
check_copy "$library_sha" "$library_sha"
echo 'ok: original two-argument invocation takes libraries and config from the same revision'

bash "$target/scripts/vendor-generator.sh" "$upstream" "$library_sha" "$config_sha" > "$work_dir/output" 2>&1
check_copy "$library_sha" "$config_sha"
echo 'ok: split revisions retain old libraries and new config'

if bash "$target/scripts/vendor-generator.sh" "$upstream" "$config_sha" missing-config-revision \
  > "$work_dir/output" 2>&1; then
  fail 'missing config revision succeeded'
fi
check_copy "$library_sha" "$config_sha"
echo 'ok: invalid config revision fails before any vendored file changes'

if bash "$target/scripts/vendor-generator.sh" "$upstream" missing-library-revision "$config_sha" \
  > "$work_dir/output" 2>&1; then
  fail 'missing library revision succeeded'
fi
check_copy "$library_sha" "$config_sha"
echo 'ok: invalid library revision fails before any vendored file changes'

if bash "$target/scripts/vendor-generator.sh" "$upstream" "$auto_sha" > "$work_dir/output" 2>&1; then
  fail 'a credits file with year: auto succeeded'
fi
grep -q 'needs a fixed year' "$work_dir/output" || fail 'year: auto stopped for another reason'
check_copy "$library_sha" "$config_sha"
echo 'ok: year: auto is refused before any vendored file changes'
echo 'test-vendor-generator: PASS'
