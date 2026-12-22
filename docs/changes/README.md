# Unreleased changes, one file per change

Each PR adds one file here, `docs/changes/<issue>.md`, holding the one bullet it would otherwise add
under "## Unreleased" in [`../CHANGELOG.md`](../CHANGELOG.md). Example: `docs/changes/1015.md`.
A change with no issue uses its PR number.

Why: when every PR edited the top of `CHANGELOG.md`, each merge made every other open PR conflict,
so agentd merged `main` again and CI ran again. Separate files never touch the same lines.

Don't edit `docs/CHANGELOG.md` in a feature PR. At release the bullets move into `CHANGELOG.md`
under the version heading and these files are deleted (`docs/RELEASING.md`).
