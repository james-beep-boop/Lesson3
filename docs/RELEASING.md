# Releasing

Moved from `AGENTS.md` on 2026-12-13. Content unchanged.


**Push an annotated tag. That is the whole process — do not create the release by hand.**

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

