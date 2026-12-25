# Computing Environment

Canonical shared notes about the machines that David's agents (agentd on the Spark, Claude Code
and Codex sessions) and people use. This is the machine map for the whole workspace, so every
machine can read the same source of truth. `AGENTS.md` points here.

## Usage

- Read this when deciding which machine to use for a task.
- Keep it public, markdown-only, and free of secrets (no tokens, passwords, push URLs or keys).
- Update it when a machine's hostname, OS, role, services or availability changes.
- Hardware specs inform local model and workload decisions.
- Two machines use port `3001` for different things: Lesson3 on the Rock 5B, Uptime Kuma on the
  Spark (localhost only). Say which machine you mean.

## Machines

### Rock 5B

- **Device:** Radxa Rock 5B (ARM SBC)
- **OS:** Ubuntu Desktop 24.04
- **Hostname:** `Rock5b`
- **Tailscale:** `rock5b.tail49b05.ts.net`
- **Tailscale IP:** `100.88.123.29`
- **Local IP:** `192.168.4.100` (DHCP — check `tailscale status` if connection fails)
- **Role:** ARM-based always-on service host, public through a Cloudflare Tunnel
- **Best use:** Lesson3 test and release hosting, the Ghost blogs, and other light always-on services
- **User:** `david`
- **Also:** its desktop browser is the treadmill screen (claude.ai and Claude Code on the web work there)

**Hardware:**
- **CPU:** ARM processor (aarch64, not x86_64) — kernel 6.1 Rockchip
- **Memory:** 16GB RAM
- **Storage:** 512GB NVMe
- **WiFi:** Intel AX210NGW adapter (power management disabled for stability)

**Services:**
- **Lesson3 (Content Manager)** test site: Next.js + Payload CMS + Postgres + Gotenberg in Docker,
  app on port `3001`, public at `test.kenyalessons.org` through the Cloudflare Tunnel. Deploy
  control files live in `/srv/lesson3`; data is in Docker named volumes. A second subdomain for
  presentations work is planned (see `docs/NEXT-SESSION.md`).
- **kenyalessons.org downloads:** teaching-materials releases and `versions.json`, served by nginx on
  `127.0.0.1:3080` behind the tunnel (see `docs/OPS.md`).
- **Off-site backup store** for Online schools at `backups.kenyalessons.org`, on `127.0.0.1:3081`
  behind the tunnel (see `docs/OPS.md`).
- **Ghost blogs:** `ghost-blog`, `ghost-ares`, `ghost-boat` (repo `GhostBlogs`). The Spark pulls
  their backups every night at 05:00.
- **Spark watchdog:** a systemd user timer (`spark-watchdog`, every 5 minutes, from `spark-agents/rock/`)
  that alerts on Telegram when the Spark is unreachable or agentd is unhealthy.

**SSH access from Spark:**
```
ssh rock5b   # configured in ~/.ssh/config on jhm-spark
```
- Key: `~/.ssh/id_ed25519_spark` on the Spark (comment: `jhm-spark`)
- UFW rule on Rock 5B allows Spark's Tailscale IP (`100.65.206.95`) on port 22
- **Note:** SSH works via local network path only. `tailscale set --ssh` is enabled on the Rock 5B but Tailscale SSH ACL `dst` does not accept IPs or `autogroup:member` — only tags or `autogroup:self`. Since the Spark is tagged it is outside `autogroup:self`. Tagging the Rock 5B would fix this but changes its Tailscale ownership. Deferred; not urgent since Spark and Rock 5B are always on the same LAN.

### Nvidia DGX Spark

- **Device:** Nvidia DGX Spark
- **OS:** DGX OS based on Ubuntu 24.04 LTS
- **Hostname:** `jhm-spark`
- **Tailscale:** `jhm-spark.tail49b05.ts.net`
- **Tailscale IP:** `100.65.206.95`
- **Local IPs:** `192.168.0.103` (ethernet), `192.168.5.241/22` (WiFi — same /22 subnet as Rock 5B)
- **Role:** Agent runner and local-model / GPU machine
- **Best use:** Unattended coding agents (agentd today, Rosie later), real repo checks in Docker,
  local LLMs and heavy inference
- **Users:** `james` (David's own login), `agent` (runs agentd; no sudo, rootless Docker)
- **Shared with:** Mark (ARES), who also runs work on the Spark; leave memory headroom for it

**Hardware:**
- **Chip:** NVIDIA GB10 Grace Blackwell (Arm CPU, so aarch64 like the Rock)
- **Memory:** 128GB unified memory, shared by CPU and GPU
- **Storage:** TBD

**Services:**
- **agentd** (repo `spark-agents`): systemd user service under `agent`, with linger, plus the `hq`
  tmux session. It files and builds approved GitHub issues across the Claude and Codex accounts,
  sends Telegram alerts with buttons and the morning digest with the quota table. Run `agentctl`
  as `agent` (`sudo -iu agent`). Rosie (repo `rosie`) is the planned replacement.
- **Uptime Kuma:** Docker, `127.0.0.1:3001` only. Watches the sites and devices and alerts on
  Telegram. From the Mac: `ssh -N -L 3001:127.0.0.1:3001 james@jhm-spark`, then http://localhost:3001.
- **Local model:** Qwen4 served by SGLang/vLLM in `agent`'s rootless Docker on `127.0.0.1:8000`,
  started on demand for agentd's local trial (see `spark-agents/ops/local-llm/`).
- **Ghost backups:** pulled from the Rock as `james` at 05:00, checked, and copied encrypted off-site.

**SSH key for outbound connections:** `~/.ssh/id_ed25519_spark` (public key comment: `jhm-spark`). This key is authorized on Rock 5B for user `david`.

### Apple MacBook Air M5

- **Device:** Apple MacBook Air M5
- **OS:** macOS Tahoe 26.5
- **Hostname:** `jamess-m5-macbook-air`
- **Tailscale:** `jamess-m5-macbook-air.tail49b05.ts.net`
- **Role:** One of the primary coding machines (with the Mac mini)
- **Best use:** Interactive coding (Claude Code, Codex)
- **Note:** replaces the older MacBook Air M2, which is being retired; don't plan work on the M2

**Hardware:**
- **Chip:** Apple M5
- **Memory:** TBD
- **Storage:** TBD
- **Services:** Hermes agent, being retired; don't start new work on it

### Apple Mac mini M4

- **Device:** Apple Mac mini
- **OS:** macOS 26.5.1 (25F80)
- **Hostname:** `mac-mini`
- **Tailscale:** `mac-mini.tail49b05.ts.net`
- **Role:** Primary control and development workstation
- **Best use:** Main coding work, and steering the Spark's agents over SSH, Telegram and the Claude app

**Hardware:**
- **Model:** Mac16,10 / MU9E3LL/A
- **Chip:** Apple M4
- **CPU:** 10 cores (4 performance, 6 efficiency)
- **GPU:** Built-in Apple GPU (Metal 4)
- **Memory:** 16GB RAM
- **Display:** DELL U2723QE (5120 × 2880; UI at 2560 × 1440 @ 60 Hz)
- **Control tools:** Codex, Claude Code
- **Dashboards:** NanoClaw

### iPhone

- **Role:** Mobile client: planning, the Claude app, Telegram (agentd alerts and digest)
- **Note:** no code runs here; it reaches the other machines through those apps

## Other devices on the tailnet

- **`node12`** and **`backup-node`:** critical production servers. Not for agent use.
- **Mark's ARES test server:** on the tailnet since December 2026. Not for agent use.

## Shared workspace notes

- **Workspace root (Macs):** `/Users/james/Documents/GitHub`
- **GitHub namespace:** `james-beep-boop`
- **Repo for these notes:** `Lesson3` (this file, in the repo root). The older copy in `workstreams`
  is not kept up to date.
- **Rock, Spark and both Macs:** reachable over Tailscale
- **All IP addresses (100.x.x.x):** Tailscale addresses; use `rock5b.tail49b05.ts.net`, etc. for hostname-based access
- **Preferred control machine:** Mac mini M4
- **Primary coding machines:** Mac mini M4 and MacBook Air M5
- **Unattended agents:** DGX Spark only

## Application hosting note (Lesson3 / Content Manager)

The lesson-plan platform (Lesson3, now named Content Manager) is a **Node.js + PostgreSQL** app that
embeds the CBE DOCX generator in-process and uses Gotenberg for PDFs, all in Docker.

- Releases are images on GHCR pinned by digest, plus a small control bundle; any 64-bit Linux Docker
  host works (x86-64 or ARM64). See `README.md` and `docs/LOCAL-SERVER-DEPLOYMENT.md`.
- The Rock 5B is the test and verification host (`test.kenyalessons.org`).
- **Offline target:** one Docker host at a school, reached on the school network at
  `http://ares.local:3001`.
- The DGX Spark runs the agents that build Lesson3 and its checks; it does not host the app.

## Source of truth

This file is intended to be the shared computing-environment reference for all machines and agents.
If the setup changes, update this file first and then sync the repo.
