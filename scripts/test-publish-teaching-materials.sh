#!/usr/bin/env bash
# Local acceptance check for the publisher. Uses only temporary files.
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export TEACHING_MATERIALS_PUBLISH_DIR="$work/published"

mkdir -p -- "$work/contents/Grade 10"
printf '{"LESSONS":[]}\n' > "$work/contents/Grade 10/plan.json"
printf '{"lesson_title_short":"Cells","slides":[]}\n' > "$work/contents/Grade 10/teacher’s slides [draft]?.json"
printf '{"aids":[]}\n' > "$work/contents/Grade 10/aids.json"
printf '{"quizSchemaVersion":1}\n' > "$work/contents/Grade 10/quick-check.json"
printf '{"lessonId":"a"}\n' > "$work/contents/Grade 10/L1.ids.json"
printf '\211PNG\r\n\032\n' > "$work/contents/Grade 10/cell.png"
printf '%%PDF-1.5\n' > "$work/contents/Grade 10/QuickCheck.pdf"
printf 'Read me\n' > "$work/contents/Grade 10/readme.txt"
(
  cd "$work/contents"
  zip -qr "$work/unlabelled.zip" 'Grade 10'
)
bash "$here/publish-teaching-materials.sh" "$work/unlabelled.zip" 'December release' 2026-12-12
latest="$TEACHING_MATERIALS_PUBLISH_DIR/latest.json"
zip="$TEACHING_MATERIALS_PUBLISH_DIR/$(jq -er '.url | split("/")[-1]' "$latest")"
sha=$(sha256sum "$zip")
sha=${sha%% *}
jq -e --arg sha "$sha" --argjson size "$(stat -c %s "$zip")" '
  .id == "December release" and .date == "2026-12-12" and .sha256 == $sha and
  .size == $size and .url == ("https://kenyalessons.org/teaching-materials/ares-2026-12-12-" + $sha + ".zip")
' "$latest" >/dev/null
unzip -p "$zip" LESSONS.json > "$work/label.json"
plan_hash=$(sha256sum "$work/contents/Grade 10/plan.json")
slides_hash=$(sha256sum "$work/contents/Grade 10/teacher’s slides [draft]?.json")
jq -e --arg plan "${plan_hash%% *}" --arg slides "${slides_hash%% *}" '
  .release == {id:"December release", date:"2026-12-12"} and (has("detectKinds") | not) and
  .files["Grade 10/plan.json"] == {sha256:$plan, kind:"lesson-plan"} and
  .files["Grade 10/teacher’s slides [draft]?.json"] == {sha256:$slides, kind:"lesson-deck"} and
  (.files | map_values(.kind)) == {
    "Grade 10/plan.json":"lesson-plan",
    "Grade 10/teacher’s slides [draft]?.json":"lesson-deck",
    "Grade 10/aids.json":"teacher-aids",
    "Grade 10/quick-check.json":"quick-check-list",
    "Grade 10/L1.ids.json":"presentation-ids",
    "Grade 10/cell.png":"deck-art",
    "Grade 10/QuickCheck.pdf":"supporting-file",
    "Grade 10/readme.txt":"unrecognised"
  }
' "$work/label.json" >/dev/null
if unzip -Z -1 "$work/unlabelled.zip" | grep -Fx LESSONS.json; then
  echo 'The original ZIP was changed.' >&2
  exit 1
fi
grep -Fq "$(basename "$zip")" "$TEACHING_MATERIALS_PUBLISH_DIR/index.html"
cp "$latest" "$work/first-publish.json"
bash "$here/publish-teaching-materials.sh" "$work/unlabelled.zip" 'December release' 2026-12-12
cmp "$work/first-publish.json" "$latest"

jq '.release = {id:"Labelled release", date:"2026-12-13"}' \
  "$work/label.json" > "$work/contents/LESSONS.json"
(
  cd "$work/contents"
  zip -qr "$work/labelled.zip" 'Grade 10' LESSONS.json
)
bash "$here/publish-teaching-materials.sh" "$work/labelled.zip"
labelled="$TEACHING_MATERIALS_PUBLISH_DIR/$(jq -er '.url | split("/")[-1]' "$latest")"
cmp "$work/labelled.zip" "$labelled"
jq -e '.id == "Labelled release" and .date == "2026-12-13"' "$latest" >/dev/null
if bash "$here/publish-teaching-materials.sh" "$work/unlabelled.zip" older 2026-12-01; then
  echo 'An older ZIP replaced latest.json.' >&2
  exit 1
fi
jq -e '.id == "Labelled release"' "$latest" >/dev/null
echo 'Teaching materials publisher passed.'
