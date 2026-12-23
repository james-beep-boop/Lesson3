# Rock 5B setup — the developers' test site

How the developers' own test site runs on the Rock 5B: the app, Postgres and Gotenberg in Docker,
built from a source checkout in `/srv/lesson3`, published at <https://test.kenyalessons.org> through
the Rock's Cloudflare Tunnel. Machine details: `COMPUTING-ENVIRONMENT.md`.

This is **not** how a school server is installed. Schools install a release bundle with
`docs/LOCAL-SERVER-DEPLOYMENT.md`.

> **The app is already scaffolded and committed** (in `./app`). On the Rock you **clone and run**.
> You don't need Node/npm on the Rock; the Docker build installs dependencies inside the image.

## Sharing the Rock with other services

The Rock also runs other services (see `COMPUTING-ENVIRONMENT.md`). The compose file keeps Lesson3
apart from them:
- its own project and container names (`lesson3-*`), its own Postgres and named volumes
- Postgres and Gotenberg have **no published host port** (reachable only inside the compose network)
- the app on host port **3001**, plus `127.0.0.1:13001` for ARES Classroom Manager (loopback only;
  never point a proxy at it)
- memory and CPU caps on every service, so a build or a big PDF run can't starve the rest

## Prerequisites (on the Rock 5B)

```bash
docker --version && docker compose version   # Docker + Compose v2+ present
git --version                                # if missing: sudo apt install -y git
```

## Step 1 — Clone into the service directory (one-time)

Lives in `/srv/lesson3`, owned by your user, not root. Data lives in Docker **named volumes**
(`lesson3_pgdata`, `lesson3_artifact_cache`), separate from the checkout, so you can re-clone the code
without risking the database.

```bash
sudo mkdir -p /srv/lesson3
sudo chown "$USER":"$USER" /srv/lesson3
git clone https://github.com/james-beep-boop/Lesson3.git /srv/lesson3
cd /srv/lesson3
```

## Step 2 — Configure env (`.env` is gitignored — create it fresh on each host)

Create the configuration from the current template. The script makes matching random secrets and
refuses to overwrite an existing `.env`:

```bash
cd /srv/lesson3
scripts/create-env.sh
```

`DATABASE_URI` uses `postgres` (the compose service name), not `localhost`. Then set what the public
test site needs. Each setting is explained in `.env.example`:

- `SERVER_URL=https://test.kenyalessons.org` and `ADMIN_URL` to the same address.
- `AUTH_TRUSTED_PROXY_CIDRS` to the compose network's gateway, which is where the tunnel's requests
  come from (on this Rock `172.19.0.1/32`; check with
  `docker network inspect lesson3_default --format '{{(index .IPAM.Config 0).Gateway}}'` after the
  first start). See `docs/SIGN-IN-PROTECTION.md`.
- Backups: configure them as described in `docs/OPS.md` before deploying changes to a populated
  database. `scripts/deploy.sh` refuses to update without them.

## Step 3 — Bring it up

```bash
docker compose up -d --build
docker compose logs -f app          # watch first boot (Ctrl-C to stop tailing)
docker compose ps                   # app, postgres and gotenberg up; migrate exited 0
```

**ARM64 note:** Node, Postgres, and the `docx` generator run natively. `sharp` ships
prebuilt musl/arm64 binaries. The production build explicitly traces sharp's separate libvips
library and renders a one-pixel image in the final stage; a missing native runtime therefore fails
the build instead of the deployed app. If another native module still fails, switch the Dockerfile's
base image from `node:24-alpine` to a Debian-based `node:24-slim` and rebuild.

## Step 4 — First Site administrator

With `SERVER_URL` set, the app **refuses to start on an empty database**, so the first visitor can't
make themselves Site administrator. Either restore a backup (`docs/OPS.md` → "Recover lost data"), or
do one deliberate setup start while the site is not yet reachable from the internet:

1. Add `ALLOW_FIRST_USER_BOOTSTRAP=1` to `.env` and run
   `docker compose up -d --no-deps --force-recreate app`.
2. Open `http://rock5b.tail49b05.ts.net:3001/login` over Tailscale and use **Create the first Site
   administrator**.
3. Remove the line from `.env` and run `docker compose up -d --no-deps --force-recreate app` again.

## Step 5 — Publish through the tunnel

Add a rule for `test.kenyalessons.org` to the Rock's Cloudflare Tunnel, pointing to
`http://127.0.0.1:3001`, then run `cloudflared tunnel ingress validate` and
`sudo systemctl restart cloudflared`. Work through `docs/OPS.md` → "Going public" for what a public
site needs (request size limit, rate limits, trusted proxy) and → "Search engines" to keep it out of
search results.

## Day-to-day

Use `scripts/deploy.sh` to pull and deploy. It takes an encrypted backup before applying migrations.
Follow the **Deploy** section of `docs/OPS.md` for the full procedure and recovery steps. After
changing `.env`, recreate the app container so it reads the new settings; a restart alone does not
update its environment.

```bash
cd /srv/lesson3
scripts/deploy.sh              # pull, back up, build, migrate and check readiness
docker compose logs -f app     # logs (Ctrl-C stops watching)
docker compose down            # stop; Postgres data stays in its named volume
docker stats --no-stream       # memory and CPU use
```

## Backups (per SPEC §11)

Follow **Backups** in `docs/OPS.md` to configure encrypted backups, the schedule and a restore drill.
Run `scripts/backup-db.sh` from `/srv/lesson3` to make a backup now. A successful copy does not prove
it can be restored; use the restore drill in that manual to check it.

## Notes

- The whole stack starts again after a reboot (`restart: unless-stopped`).
- The Rock also serves the Kenya Lessons downloads and the off-site backup store; their setup is in
  `docs/OPS.md` ("Publish teaching materials on Kenya Lessons", "Off-site backup store for Online
  schools").
