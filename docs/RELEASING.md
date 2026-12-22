# Releasing

Moved from `AGENTS.md` on 2026-12-13.


## Before tagging: collect the changelog lines

Each change since the last release left one file in `docs/changes/` (named after its issue, holding
one bullet). In the release PR, move those bullets into `docs/CHANGELOG.md` under a new version
heading, together with any entries still under "## Unreleased", and delete the moved files (keep
`docs/changes/README.md`). Merge that PR, then tag its merge commit.

```bash
cat docs/changes/[0-9]*.md   # the bullets to copy into CHANGELOG
git rm docs/changes/[0-9]*.md
```

## Tagging

**Push an annotated tag. That is the whole publishing process — do not create the release by hand.**
Afterwards, do the one step in "After publishing" below.

```bash
git tag -a v0.81 -m "Lesson3 v0.81" && git push origin v0.81
```

`.github/workflows/publish-containers.yml` then validates the tag shape (`vX.Y[.Z]`) and that the
commit is contained in `origin/main`, builds and pushes the multi-arch images to ghcr.io, builds the
checksummed deployment bundle with those image **digests** baked into `compose.yaml`, and publishes the
release **with the bundle already attached** — assembled as a draft, made visible only once the assets
are on it. A final step then walks the install path from `docs/LOCAL-SERVER-DEPLOYMENT.md` and fails the
run if it does not lead to this version.

⚑ **Creating a published release in the GitHub UI before the workflow runs reopens a real hole.** GitHub serves a
release as "Latest" the moment it exists, so `releases/latest/download/lesson3-online-deploy.tar.gz` —
the exact command deployers are given — returns **404** until the job attaches the bundle. v0.80 sat in
that state for 17 minutes. The window is self-healing only while the job succeeds; if it fails, the
version stays advertised and uninstallable until a human notices. A workflow-created draft is the
expected retry state: a rerun attaches/replaces its assets and publishes it. If a release is already
published, the workflow replaces its assets and emits a `::warning::` because the unsafe window existed.

Publishing takes ~20 minutes (two multi-arch image builds). To confirm afterwards:

```bash
curl -fsSLO https://github.com/james-beep-boop/Lesson3/releases/latest/download/lesson3-online-deploy.tar.gz.sha256
```

## After publishing: tell Offline schools (one step)

Offline schools' **Check for newer versions from this phone** reads
<https://kenyalessons.org/versions.json> (see "Publish teaching materials on Kenya Lessons" in
`docs/OPS.md`). Once the release workflow has finished, update its `app` part. On the Rock 5B as
`david`, set `version` to the tag without its `v`:

```bash
version=0.81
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
