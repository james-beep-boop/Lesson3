# Releasing

Moved from `AGENTS.md` on 2026-12-13.


## Before publishing: collect the changelog lines

Each change since the last release left one file in `docs/changes/` (named after its issue, holding
one bullet). In the release PR, move those bullets into `docs/CHANGELOG.md` under a new version
heading, together with any entries still under "## Unreleased", and delete the moved files (keep
`docs/changes/README.md`). Merge that PR, then publish from its merge commit.

```bash
cat docs/changes/[0-9]*.md   # the bullets to copy into CHANGELOG
git rm docs/changes/[0-9]*.md
```

In the same PR, refresh the pictures in the step-by-step Guide pages, look at each changed picture, then
commit it. The script writes sample data, so it runs on its own throwaway stack, from a temporary copy of
the last commit with its own new `.env`. This checkout's `.env` is never read: a public `SERVER_URL` in it
would stop the app on the empty database. ⚑ Keep every `-p lesson3-ci-probe`: without it these commands
reach the preserved `lesson3` database. Run the whole block from the repo root, with the brackets:

```bash
(
  set -e
  root=$PWD copy=$(mktemp -d)
  git archive HEAD | tar -x -C "$copy"
  cd "$copy"
  scripts/create-env.sh
  stack() { docker compose -p lesson3-ci-probe -f docker-compose.yml -f docker-compose.test.yml "$@"; }
  docker build --target e2e -t lesson3-e2e ./app
  stack down -v --remove-orphans # an older probe database has another password
  # Whatever happens next, remove the stack and the copy (Docker's own files in it belong to root).
  trap 'stack down -v --remove-orphans; docker run --rm -v "$copy:/copy" lesson3-e2e find /copy -mindepth 1 -delete; rmdir "$copy"' EXIT
  LESSON3_HTTP_PORT=3101 stack up -d --build app
  # Waits 5 minutes at most.
  curl -sS -o /dev/null --fail --max-time 5 --retry 60 --retry-delay 5 --retry-max-time 300 --retry-all-errors \
    http://localhost:3101/ || { stack logs --tail 80 app migrate; exit 1; }
  docker run --rm --network lesson3-ci-probe_default -v "$copy/app:/app" -v /app/node_modules -w /app --env-file .env \
    -e E2E_BASE_URL=http://lesson3-e2e:3000 -e GUIDE_PICTURES_WRITE=1 lesson3-e2e \
    npm run test:e2e -- --reporter=line guidePictures.e2e
  cp -R app/public/guide/steps/. "$root/app/public/guide/steps/"
)
```

Without Docker, copy them from the release PR's CI run: in its `test-results` files, `guide-pictures/`
has the same folders as `app/public/`.

## Publishing

There are two ways to publish. Both start the same workflow, because both create the tag on `main`.
Afterwards, do the one step in "After publishing" below.

**From GitHub's New release page (the usual way; works from a phone).** Open
<https://github.com/james-beep-boop/Lesson3/releases/new>. In the tag box, type the new tag (for example
`v1.21`), choose the option that creates it on publish, and keep the target `main`. If something merged after the
release PR, choose the release PR's merge commit as the target instead. Give the release
its title, then press **Publish release**. Publishing creates the tag, the tag starts the workflow,
and the workflow attaches the files to this release and keeps your title.

**From a terminal (an annotated tag).** Do not create the release by hand: the workflow creates it,
titled "Lesson3 vX.Y". Rename it on GitHub afterwards if you want another title.

```bash
git tag -a v1.21 -m "Lesson3 v1.21" && git push origin v1.21
```

`.github/workflows/publish-containers.yml` then validates the tag shape (`vX.Y[.Z]`) and that the
commit is contained in `origin/main`, builds and pushes the multi-arch images to ghcr.io, builds the
checksummed deployment bundle with those image **digests** baked into `compose.yaml`, and attaches the
bundle and the offline update files to the release. For a tag pushed from a terminal it assembles the
release as a draft and makes it visible only once the files are on it. A final step then walks the
install path from `docs/LOCAL-SERVER-DEPLOYMENT.md` and fails the run if it does not lead to this
version.

⚑ **The cost of the New release page.** GitHub serves a release as "Latest" the moment it is
published, so `releases/latest/download/lesson3-online-deploy.tar.gz` (the download in the install
instructions) returns **404** until the workflow attaches the bundle, about 20 minutes. The workflow
then replaces the files and prints a `::warning::` about that window. If the workflow fails, the
version stays advertised but cannot be installed until someone notices. While no school installs from
GitHub this does not matter. Once schools do, publish from a terminal instead, or check that the
workflow finished. A workflow-created draft is the expected retry state: a rerun attaches or replaces
its files and publishes it.

Publishing takes ~20 minutes (two multi-arch image builds). To confirm afterwards:

```bash
curl -fsSLO https://github.com/james-beep-boop/Lesson3/releases/latest/download/lesson3-online-deploy.tar.gz.sha256
```

## After publishing: tell Offline schools (one step)

Offline schools' **Check for newer versions from this phone** reads
<https://kenyalessons.org/versions.json> (see "Publish teaching materials on Kenya Lessons" in
`docs/OPS.md`). Once the release workflow has finished, update its `app` part.

This step needs the one-time setup in OPS.md → "Publish teaching materials on Kenya Lessons" (the
`/srv/lesson3/published` folder, nginx on `127.0.0.1:3080` and two tunnel rules). Check first with
`curl -fsS https://kenyalessons.org/versions.json`: a 404 means that setup has not been done yet. Until
it is, skip this step; it only matters once Offline schools exist.

On the Rock 5B as `david`, set `version` to the tag without its `v`:

```bash
version=1.21
size=$(curl -fsS "https://api.github.com/repos/james-beep-boop/Lesson3/releases/tags/v$version" |
  jq -e '[.assets[] | select(.name | startswith("lesson3-offline-update-")) | .size] | max')
file=/srv/lesson3/published/versions.json
# Hold the publisher's lock, so a ZIP being published at the same time can't undo this change.
(
  flock 9
  tmp=$(mktemp /srv/lesson3/published/.versions.XXXXXX)
  { cat "$file" 2>/dev/null || echo '{}'; } |
    jq --arg v "$version" --arg d "$(date -u +%F)" --argjson s "$size" \
      '.app = {version: $v, date: $d, size: $s}' >"$tmp" &&
    chmod 644 "$tmp" && mv -fT "$tmp" "$file"
) 9>/srv/lesson3/published/teaching-materials/.publish.lock
curl -fsS https://kenyalessons.org/versions.json | jq .app
```

The size is the larger of the two offline update files. This step leaves the `materials` part as
`scripts/publish-teaching-materials.sh` wrote it. That script reads and replaces `versions.json`
while it holds the same lock.
