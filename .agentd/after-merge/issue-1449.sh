#!/usr/bin/env bash
# Issue 1449: put the Guide pictures that CI's browser tests made into app/public/guide/steps/.
# The coder's sandbox has no database, so it could not make them. This only downloads and copies.
# It does not commit. It can run before the merge, and has to: stepGuides.e2e fails without the pictures.
#   .agentd/after-merge/issue-1449.sh [CI run id]    (without an id: this branch's newest CI run)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

branch=agent/20261230-220240-issue1449-step-by-step-guide-pages-pictu
run=${1:-$(gh run list --workflow ci.yml --branch "$branch" --limit 1 --json databaseId --jq '.[0].databaseId')}
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
gh run download "$run" --pattern 'test-results-e2e-*' --dir "$work"

pictures="$(find "$work" -type d -path '*/guide-pictures/guide/steps/edit-lesson-plan')"
count="$(find "$pictures" -name '*.png' | wc -l)"
if [ "$count" -ne 9 ]; then
  echo "CI run $run made $count of the 9 pictures. See its guidePictures.e2e failures." >&2
  exit 1
fi
mkdir -p app/public/guide/steps/edit-lesson-plan
install -m 644 "$pictures"/*.png app/public/guide/steps/edit-lesson-plan/
ls -l app/public/guide/steps/edit-lesson-plan
echo "Look at each picture, then commit app/public/guide/steps/edit-lesson-plan."
