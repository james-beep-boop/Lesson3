# Maandalio

A **versioned lesson-plan repository** for ARES Kenya. ARES-generated CBE lesson plans are ingested as version 1.0.0; teachers make basic edits; every edit creates a new immutable version; any version exports as **high-fidelity DOCX and PDF**.

> **Clean-slate rewrite.** This repository supersedes the **Lesson2** project (Laravel 13 / Filament 5 on DreamHost), whose repository was deleted on 2026-11-26 as fully superseded. See **`SPEC.md`** for the architecture and **`CLAUDE.md`** for AI-assistant guidance.

## Architecture

- **Node.js / TypeScript**, single runtime.
- **Payload CMS** (Postgres) — data model, auth, field-level RBAC, versioning, admin UI, API.
- **DOCX/PDF by reusing ARES's own generator** (`cbe-generation-system`, the `docx` npm package), embedded in-process.
- **Containerized deployment** on a 64-bit Linux Docker host (x86-64 or ARM64); the host does not
  need Node.js or npm.

### Why

ARES lesson plans are **structured data** (a nested sub-strand bundle), and the approved Word formatting is produced by ARES's Node generator. The only way to get high-fidelity DOCX is to keep the structured data and reuse that generator — so the app is built in the generator's runtime. Markdown/HTML storage (the Lesson2 approach) is lossy and was disqualifying. Full reasoning: `SPEC.md` §0.

## Deploy on a local server

Versioned releases provide prebuilt x86-64 and ARM64 containers through GitHub Container Registry.
The server needs Docker Compose, `curl`, `openssl`, `tar`, and `sha256sum`; it does not need Git,
Node.js, npm, or a local image build. The installing account must be able to run `docker` without
prefixing each command with `sudo`.

This is a containerized service, not a static website, so it does not belong under `/var/www`.
The example below keeps the deployment control files in `/srv/maandalio`, the suggested folder; Postgres
data and the generated artifact cache live in Docker named volumes. Any safe, durable folder works.
Creating `/srv/maandalio` requires `sudo`. The installer refuses a web server's folder (anything in
`/var/www` or with a `www`, `html`, `htdocs` or `public_html` folder in its real path), temporary and
system folders such as `/tmp`, and the top of the disk or of a home folder, so `.env` can never be
downloaded. Download the checksummed deployment bundle from the latest GitHub
release — GitHub resolves the `releases/latest/` URLs to the newest published, non-prerelease release:

```bash
workdir="$(mktemp -d)" && cd "$workdir"
curl -fLO https://github.com/james-beep-boop/Lesson3/releases/latest/download/lesson3-online-deploy.tar.gz \
  -fLO https://github.com/james-beep-boop/Lesson3/releases/latest/download/lesson3-online-deploy.tar.gz.sha256
sha256sum -c lesson3-online-deploy.tar.gz.sha256
tar -xzf lesson3-online-deploy.tar.gz
sudo mkdir /srv/maandalio
sudo chown "$USER":"$(id -gn)" /srv/maandalio
cp -a lesson3-deploy/. /srv/maandalio/
cd /srv/maandalio

# Replace SERVER_LAN_IP with this server's LAN IP address, e.g. http://192.168.1.50:3001
LESSON3_URL=http://SERVER_LAN_IP:3001 ./install.sh
```

`LESSON3_URL` is the address teachers will use, and it becomes the base for password-reset links. The
installer **rejects the unsubstituted `SERVER_LAN_IP` placeholder**, so forgetting to replace it fails
immediately instead of installing cleanly and mailing links that go nowhere.

### First login: create the administrator credentials

**There is no default Maandalio username or password, and no human login belongs in `.env`.** When the
installer reports that Maandalio is ready, it prints a URL ending in `/login`. Open that exact URL and:

1. Confirm the heading says **Create the first Site administrator**. If it says **Sign in**, stop: this
   database already contains an account.
2. Enter the administrator's display name.
3. Enter an email-format address to use as the sign-in name. It does not need to be a working inbox on
   a no-mail installation; no setup message is sent.
4. Choose a unique password of at least eight characters, enter it twice, and store the sign-in name
   and password in the site's approved password manager. The application cannot display the password
   later.
5. Select **Create Site administrator**. The account is verified, assigned the Site Administrator
   role, signed in immediately, and taken to the admin panel.
6. Open `/login` in a private browser window and sign in with the credentials just recorded. The page
   must now show the ordinary sign-in form, not the one-time setup form.

Create and test a second Site Administrator before commissioning the site. This provides recovery if
one administrator forgets a password. A local installation needs no SMTP server or reachable inbox to
become usable. It **does** currently need outbound internet during installation and update so it can
download the release bundle and container images; the USB/fully offline distribution path is not yet
implemented.

New sites must use this release-bundle path. The repository's `scripts/deploy.sh` and
`docs/ROCK5B-SETUP.md` maintain the existing developer-managed Rock source checkout; they are not the
installation procedure for a school server.

Read [`docs/LOCAL-SERVER-DEPLOYMENT.md`](docs/LOCAL-SERVER-DEPLOYMENT.md) before installing. It covers
requirements, firewall posture, first-user setup, verification, encrypted backups, updates, recovery,
and the deliberate PDF-font tradeoff. Do not pipe a remote install script directly into a shell.

Before handing a school server over, follow that manual's checklist: test two administrators, set the
school name, set up and prove backups, then upload the ARES lesson ZIP and check Word/PDF downloads.
For later changes, a **lesson ZIP** is uploaded in Manage; a **program release bundle** is applied by
the technician using its `update.sh`. Updating the program does not import lesson plans.

## Docs

- `SPEC.md` — canonical specification (architecture + domain rules)
- `CLAUDE.md` — AI assistant operating rules
- `AGENTS.md` — engineering conventions (stack, layout, commands)
- `USER_GUIDE.md` — roles and user workflow
- `docs/NEXT-SESSION.md` — current state + what to work on next (the launch prompt)
- `docs/DECISIONS.md` — build-time decisions + reasoning (canonical)
- `docs/CHANGELOG.md` — session-by-session build history
- `docs/EXTERNAL-DEPENDENCIES.md` — the ARES generator + schema this app depends on
- `docs/DEPENDENCY-REVIEW-2026-09-19.md` — current component updates, deferrals, and evidence
- `docs/LOCAL-SERVER-DEPLOYMENT.md` — checksummed GitHub/container deployment for a local server
- `docs/ROCK5B-SETUP.md` — legacy source-checkout notes for the existing Rock test host

## Status

The app is built and validated end to end. Ingest, versioning, field-level RBAC, the role-aware
frontend, editing/recovery/preview, and high-fidelity DOCX/PDF export are live. The canonical GitHub
gate builds the real Compose stack, applies migrations to disposable Postgres, and runs unit,
integration, HTTP, browser, lint, format, contract, and production-audit checks. The Rock 5B remains
the deployment verification environment. See `docs/NEXT-SESSION.md` for the current next steps and
`docs/archive/NEXT-SESSION-HISTORY-2026-06-TO-10.md` for dated deployment evidence; re-measure those claims rather than treating the handoff as live telemetry.

## Licence

**MIT** — see [`LICENSE`](LICENSE). Chosen to match Payload CMS, which this project is built on. The
vendored ARES CBE generator is also MIT under its upstream copyright; its license is preserved at
[`app/src/generator/vendor/LICENSE`](app/src/generator/vendor/LICENSE), with source and pin details in
[`NOTICE`](NOTICE) and the vendor provenance record.

Lesson-plan content is separate from application and generator code. Its publication rights and any
content-license attribution requirements remain a distinct question.
