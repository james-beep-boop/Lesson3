#!/usr/bin/env bash
#
# vendor-generator.sh — re-sync the vendored ARES generator into Lesson3.
#
# Copies the eleven Node lib files byte-verbatim from a local clone of cbe-generation-system at a given
# commit into app/src/generator/vendor/lib/, and the config files they read into
# app/src/generator/config/. An optional config revision keeps a configuration-only update
# reproducible without changing renderer libraries.
# aresResources.js is intentionally NOT vendored (single-runtime; see
# app/src/generator/vendor/PROVENANCE.md).
#
# Usage:
#   scripts/vendor-generator.sh <path-to-cbe-generation-system-clone> <library-commit-sha> [config-commit-sha]
#
# After running, re-run both fidelity regressions BEFORE trusting the new version, then update
# PROVENANCE.md. Create a mirror tag only as a separately approved upstream-repository operation.
set -euo pipefail

GEN_CLONE="${1:?usage: vendor-generator.sh <clone-path> <library-commit-sha> [config-commit-sha]}"
SHA="${2:?usage: vendor-generator.sh <clone-path> <library-commit-sha> [config-commit-sha]}"
CONFIG_SHA="${3:-$SHA}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VEND="$REPO_ROOT/app/src/generator/vendor/lib"
PRISTINE_DIR="$REPO_ROOT/app/src/generator/vendor/config"   # provenance copy of attribution.yaml
# The lib files read their config from <their dir>/../../config, which from vendor/lib is
# app/src/generator/config/.
CONFIG_DIR="$REPO_ROOT/app/src/generator/config"

# lesson_contract.js since upstream 129ffc5f: build_docs.js requires it (its run() refuses a module that
# breaks the contract). Lesson3 never calls run(), but the require must resolve.
# lesson_ids.js and normalise.js since upstream 5a59f41 (coordination #30): lesson_contract.js requires
# lesson_ids.js (never called here), and Lesson3 packs every lesson-plan DOCX through normalise.js.
# document_ids.js since upstream 269c2444 (coordination #356): build_docs.js stamps META.documents with it.
# ares_links.js, notation.js and typed_drawing.js since upstream 59481c4a (issue 1284): the printed form of
# ARES links, raised and lowered characters, and a check that only upstream's checkModule() runs.
FILES=(build_docs.js sections.js docx_kit.js attribution.js lesson_contract.js lesson_ids.js normalise.js
  document_ids.js ares_links.js notation.js typed_drawing.js)
JSON_FILES=(tight_pages.json typed_drawings.json related_topic_links.json)

# Validate both revisions before replacing any vendored file.
for f in "${FILES[@]}"; do
  git -C "$GEN_CLONE" cat-file -e "${SHA}:generators/lib/$f"
done
for f in attribution.yaml "${JSON_FILES[@]}"; do
  git -C "$GEN_CLONE" cat-file -e "${CONFIG_SHA}:config/$f"
done
# `year: auto` stamps the RENDER-TIME year: the same immutable snapshot re-rendered in January would then
# produce different bytes, contradicting the byte-stability contract (renderVersion.ts).
if ! git -C "$GEN_CLONE" show "${CONFIG_SHA}:config/attribution.yaml" | grep -E '^year: [0-9]{4}([[:space:]]|$)' > /dev/null; then
  echo "attribution.yaml: Lesson3 needs a fixed year (year: 2026), not 'auto'; nothing was changed" >&2
  exit 1
fi
echo "library revision: $SHA"
echo "configuration revision: $CONFIG_SHA"

copy() {
  local source="$1" target="$2" a b
  mkdir -p "$(dirname "$target")"
  git -C "$GEN_CLONE" show "$source" > "$target"
  a="$(git -C "$GEN_CLONE" show "$source" | shasum -a 256 | cut -d' ' -f1)"
  b="$(shasum -a 256 "$target" | cut -d' ' -f1)"
  if [ "$a" != "$b" ]; then
    echo "MISMATCH copying ${source#*:} — aborting" >&2
    exit 1
  fi
  echo "vendored ${target#"$REPO_ROOT/app/src/generator/"}  ($a)"
}
for f in "${FILES[@]}"; do
  copy "${SHA}:generators/lib/$f" "$VEND/$f"
done
for f in "${JSON_FILES[@]}"; do
  copy "${CONFIG_SHA}:config/$f" "$CONFIG_DIR/$f"
done
# The credits text is copied twice: the one the generator reads, and the pristine copy that shows any later
# local change. The PRODUCTION bundle does NOT resolve the first path (Turbopack bakes a build-time
# `/ROOT/...` placeholder into `__dirname`), so generator/attributionEnvironment.ts also sets
# ATTRIBUTION_YAML from process.cwd(), and next.config.ts lists the file in outputFileTracingIncludes so
# it ships.
copy "${CONFIG_SHA}:config/attribution.yaml" "$PRISTINE_DIR/attribution.upstream.yaml"
copy "${CONFIG_SHA}:config/attribution.yaml" "$CONFIG_DIR/attribution.yaml"

echo
echo "Done. Next steps:"
echo "  1. Re-run the fidelity regression: (cd app && npx tsx scripts/fidelity-spike.ts)"
echo "  2. Re-run the adapter regression: (cd app && npx tsx scripts/adapter-fidelity.ts)"
echo "     Pick sub-strands that exercise what changed (Physics 4.1 has no framework table): set"
echo "     ARES_FIDELITY_SUBSTRAND_DIR=<clone-at-the-pin>/data/outputs/v2/<Subject>/<SSx.y_Name> (see scripts/lib/fidelityFixture.ts)"
echo "  2b. Render the WHOLE corpus: (cd app && ARES_CORPUS_DIR=<folder of bundle JSON> npx tsx scripts/corpus-check.ts)"
echo "  3. Investigate every mismatch, then update PROVENANCE.md (SHA/date/checksums)."
echo "     Create a mirror tag only when that separate upstream operation is approved."
