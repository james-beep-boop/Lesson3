#!/usr/bin/env bash
# Publish Mark's ZIP without changing the original. Run on the Rock as the release operator.
set -euo pipefail
export LC_ALL=C.UTF-8

die() { printf '%s\n' "$*" >&2; exit 1; }
valid_date() { [[ $(date -u -d "$1" +%F 2>/dev/null) == "$1" && $1 =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; }

# Declare the existing ARES kinds so earlier apps can read mixed releases. The
# uploader still validates each file's contents before it offers to import it.
file_kind() {
  local name=${1##*/} bytes=$2 size header kind
  name=${name,,}
  if [[ $name =~ ^l[0-9]+\.ids\.json$ ]]; then printf '%s' presentation-ids; return; fi
  if [[ $name =~ ^l[0-9]+\.layout\.json$ ]]; then printf '%s' presentation-layout; return; fi
  case $name in
    *.png|*.jpg|*.jpeg|*.webp) printf '%s' deck-art; return ;;
    *.pdf|*.docx|*.pptx|*.html) printf '%s' supporting-file; return ;;
  esac
  size=$(stat -c %s "$bytes")
  if (( size <= 5 * 1024 * 1024 )); then
    kind=$(jq -Rrs '
      ltrimstr("\uFEFF") | fromjson? | objects |
      if (.LESSONS | type) == "array" then "lesson-plan"
      elif (.slides | type) == "array" and has("lesson_title_short") then "lesson-deck"
      elif (.aids | type) == "array" then "teacher-aids"
      elif has("quizSchemaVersion") then "quick-check-list"
      else empty end
    ' "$bytes")
    if [[ -n $kind ]]; then printf '%s' "$kind"; return; fi
  fi
  # The upload check also recognises pictures whose names have no usual extension.
  header=$(od -An -tx1 -N12 "$bytes" | tr -d ' \n')
  case $header in
    89504e470d0a1a0a*|ffd8ff*|52494646????????57454250) printf '%s' deck-art ;;
    *) printf '%s' unrecognised ;;
  esac
}

[[ $# == 1 || $# == 3 ]] || die "Usage: $0 FILE.zip [RELEASE_ID YYYY-MM-DD]"
archive=$(realpath -e -- "$1")
[[ -f $archive ]] || die 'Choose a ZIP file.'
root=${TEACHING_MATERIALS_PUBLISH_DIR:-/srv/lesson3/published/teaching-materials}
base=https://kenyalessons.org/teaching-materials/
mkdir -p -- "$root"
exec 9>"$root/.publish.lock"
flock 9
work=$(mktemp -d "$root/.publish.XXXXXX")
trap 'rm -rf -- "$work"' EXIT

staged="$work/release.zip"
cp -- "$archive" "$staged"
unzip -tqq "$staged"
unzip -Z -1 "$staged" > "$work/entries"
sort "$work/entries" | uniq -d > "$work/duplicates"
[[ ! -s $work/duplicates ]] || die 'The ZIP has repeated file names.'
if grep -Fxq LESSONS.json "$work/entries"; then
  unzip -p "$staged" LESSONS.json > "$work/LESSONS.json"
  id=$(jq -er '.release.id | strings' "$work/LESSONS.json")
  released=$(jq -er '.release.date | strings' "$work/LESSONS.json")
  [[ $# == 1 || ( $id == "$2" && $released == "$3" ) ]] ||
    die 'The release ID and date differ from LESSONS.json.'
else
  [[ $# == 3 ]] || die 'Give the release ID and date for this unlabelled ZIP.'
  id=$2
  released=$3
fi
[[ $id =~ [^[:space:]] && ! $id =~ [[:cntrl:]] && ${#id} -le 100 ]] ||
  die 'Give a release ID of 1 to 100 characters.'
valid_date "$released" || die 'Give the release date as YYYY-MM-DD.'
if [[ -f $root/latest.json ]]; then
  previous=$(jq -er '.date | strings' "$root/latest.json")
  [[ $released < $previous ]] && die 'The published release has a newer date.'
fi

if [[ ! -f $work/LESSONS.json ]]; then
  while IFS= read -r name; do
    [[ $name == */ ]] && continue
    if [[ -z $name || $name == /* || $name == *//* || /$name/ == */../* ||
      /$name/ == */./* || $name == *\\* || $name =~ [[:cntrl:]] ]]; then
      die "Invalid ZIP path: $name"
    fi
    # unzip treats each selector as a wildcard, so escape metacharacters.
    selector=${name//\[/\\[}
    selector=${selector//\*/\\*}
    selector=${selector//\?/\\?}
    [[ $selector != -* ]] || selector="\\$selector"
    unzip -p "$staged" "$selector" > "$work/entry"
    hash=$(sha256sum "$work/entry")
    kind=$(file_kind "$name" "$work/entry")
    printf '%s\t%s\t%s\n' "$name" "${hash%% *}" "$kind"
  done < "$work/entries" > "$work/checksums"
  [[ -s $work/checksums ]] || die 'The ZIP contains no files.'
  jq -Rn --arg id "$id" --arg date "$released" '
    {format: 1, release: {id: $id, date: $date}, schemaVersion: "1.2.0",
     minProgram: "1.0",
     files: (reduce inputs as $line ({}; ($line | split("\t")) as [$path, $sha, $kind]
       | .[$path] = {sha256: $sha, kind: $kind}))}
  ' < "$work/checksums" > "$work/LESSONS.json"
  TZ=UTC touch -d "$released" "$work/LESSONS.json"
  (cd "$work" && TZ=UTC zip -q release.zip LESSONS.json)
fi

sha=$(sha256sum "$staged")
sha=${sha%% *}
size=$(stat -c %s "$staged")
name="ares-$released-$sha.zip"
jq -n --arg id "$id" --arg date "$released" --argjson size "$size" --arg sha "$sha" \
  --arg url "$base$name" '{id: $id, date: $date, size: $size, sha256: $sha, url: $url}' \
  > "$work/latest.json"
cat > "$work/index.html" <<EOF
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Teaching materials | Kenya Lessons</title>
</head>
<body>
<main>
<h1>Teaching materials</h1>
<p>Release $released</p>
<p><a href="$name" download>Download the ZIP</a> ($(( (size + 999999) / 1000000 )) MB or less, uses your data)</p>
</main>
</body>
</html>
EOF
# versions.json beside the teaching-materials folder, served as https://kenyalessons.org/versions.json.
# Offline schools' "Check for newer versions from this phone or computer" reads it. This script owns its
# materials part; the release step in docs/RELEASING.md owns the app part, kept here as it is.
# Both read and replace the file while holding .publish.lock (taken above), so neither undoes the other.
versions="$(dirname -- "$root")/versions.json"
if [[ -f $versions ]]; then cp -- "$versions" "$work/versions.in"; else printf '{}\n' > "$work/versions.in"; fi
jq --arg id "$id" --arg date "$released" --argjson size "$size" \
  '.materials = {id: $id, date: $date, size: $size}' "$work/versions.in" > "$work/versions.json"
chmod 644 "$staged" "$work/index.html" "$work/latest.json" "$work/versions.json"
# Each file becomes visible in one rename. The pointers appear only after the ZIP is in place.
mv -fT -- "$staged" "$root/$name"
mv -fT -- "$work/index.html" "$root/index.html"
mv -fT -- "$work/latest.json" "$root/latest.json"
mv -fT -- "$work/versions.json" "$versions"
printf '%s\n' "$base$name"
