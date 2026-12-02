# Start here — current state and the next phase

You are picking up **ARES Lesson Plans** (repository `Lesson3`): a versioned lesson-plan repository that
uploads ARES CBE lesson plans as structured data, lets teachers view them and — with **editing
access** — edit them under field-level permissions, keeps immutable versions with one **Official**
version per plan, and exports high-fidelity DOCX/PDF through ARES's own generator. Node/TypeScript +
Payload CMS (Postgres) end to end.

**Read first, in order:** `AGENTS.md` (stack, commands, the isolated local test stack) → `CLAUDE.md`
(operating rules and design law) → `SPEC.md` (canonical; for current work, §5 "Drafts" and §6
"Combine versions") → this file → the newest entries of `docs/DECISIONS.md`. **DECISIONS is long:
read the newest five or six entries and search it for the area you touch; never end to end.**

⚑ **Vocabulary.** Three user types — Teacher, Subject-grade administrator, Site administrator; a
Teacher *with editing access* is not a fourth type (SPEC §8). A **draft** is private, unnumbered work
(edit recovery); a **version** is a numbered save, never called a draft (SPEC §5, §13).

History before 2026-10-18 lives in `docs/archive/NEXT-SESSION-HISTORY-2026-06-TO-10.md` — a record,
not instructions. Older references to "see NEXT-SESSION" for a dated item mean that file.

**Future reviews:** [Two reusable audit workflows](AUDIT-WORKFLOWS.md) preserves the correctness
and testing method and the whole-codebase simplification method, including altitude. Use it to
start a fresh run; previous approvals and completion counts do not carry over.

---

# Presentations, supporting files and two new documents (2026-11-27/28)

Built by agentd from `docs/PLAN-presentations-and-quizzes-2026-11-27.md`, steps 1 to 7, and merged into
`main` (#512, #520 to #528, #531, #532). **Not tagged and not deployed.** Operator rule (2026-11-27): no
deploys to `test.kenyalessons.org` for now. This work goes to a **second subdomain on the Rock** first
(plan step 8, the operator's step: DNS, tunnel, `sudo`).

- **Supporting files** (`supporting-files` collection): read-only files attached to a sub-strand or one
  lesson, with a kind. Any signed-in user downloads; subject-grade and site administrators upload and remove.
  The files are stored under `ARTIFACT_CACHE_DIR/supporting-files/<storage key>` (issue 537) and included in
  `scripts/backup-db.sh`. Mark's extra files can be bulk-imported by file name (Manage, or
  `importSupportingFilesCli.ts`), with a report of unmatched files.
- **Compact Teacher Guide and Student Summary Table**: generated from stored plan data
  (`app/src/generator/companionDocuments.ts`).
- **Decks** (`decks`, `deck-versions`): one deck per lesson, keyed by subject-grade, sub-strand id and
  lesson number, with its own versions. Mark's builder is vendored in `app/src/decks/vendor` from
  `markknit/cbe-generation-system` branch `presentations` at `cd13c577`, **provisional** because it
  was not pushed yet (see its `PROVENANCE.md`). The matching deck schema, including big ideas and
  check-for-understanding topics, drives the native spec fields. Teacher aids also use native fields.
  - Import at `POST /api/decks/upload` accepts a spec with an optional `L<n>.aids.json` in repeated
    multipart `file` fields, or a ZIP with each aids file beside its spec. An aids file that names
    an unknown slide title produces a warning. **Beta rule** requires confirmation to replace a deck
    when its spec or aids change. The replacement starts at 1.0.0.
  - Download at `GET /api/decks/:id/download?as=pptx|pdf|aids`. The `aids` option gives signed-in
    users a ZIP of Word files with teacher notes and handouts for the selected deck version.
    If the deck has figure, diagram or table slides, the ZIP also contains `ReferenceFigures.pdf`
    with those slides for printing. The ZIP uses the selected lesson plan version and the same
    version parameters as slides.
  - Editing reuses the plan editing screen, drafts and version saving.
- **Every new migration** must update `scripts/test-restore-db-stack.sh`; see `AGENTS.md` ("Writing agentd issues").

**Follow-ups since then, all merged:** #533 (unencrypted dump kept off disk during backups), #534 (deck
pictures replaced by a newer upload are removed), #535 (warning when a plan release changes the lesson a deck
was made for), and the teacher aids ZIP, button and fallback (#555, #556, #542, #561, #543, #566). No open
issues or pull requests as of 2026-12-02. Deck work is paused until Mark pushes his final deck spec.

**The R1 steps below** (deploy, delete superseded plans, upload the current files) now wait for the second
subdomain, or for the operator to lift the no-deploy rule.

---

# After v1.16 — ARES contract R1 accepted (2026-11-26)

Lesson plans in upstream's new format (`schemaVersion` 1.1.0: a fourth rubric level, `belowExpectations`) now
upload beside 1.0.0; the generator is re-pinned to upstream `129ffc5`. One migration, render version 11. Not
tagged or deployed. Reasoning and verification: DECISIONS 2026-11-26; SPEC §3 "Contract revisions".

**On the next deploy, in this order (operator decision 2026-11-26):**
1. Deploy; the migration runs; sign in and download one Final Explanation (four rubric columns).
2. List, then delete on the Rock, the plans upstream superseded: Mathematics Grade 10 (renumbered), Core
   Mathematics Grade 10 (retired: it was the main Mathematics mislabelled) and Biology Grade 10 sub-strand 1.1
   (merged into the new 1.3). Deleting is irreversible: show David the exact list first.
3. Upload upstream's current `data/outputs/v2` exports: 94 files at upstream `main` `ab056000` (2026-11-29),
   up from 80 at `d201e611`, because the 43 Codex expansion units (General Science 16, Essential Mathematics 13,
   Core Mathematics 14) were promoted. Re-check upstream `main` before uploading. Unchanged plans report
   "already here"; revised ones arrive as new major releases.

**Open with Mark:** the 43 Codex-authored General Science / Essential / Core Mathematics units were promoted
upstream on 2026-11-29 (teacher review still pending there); the extra Word documents and quiz files are outside the contract (file-storage
phase of the Presentations plan).

---

# Release v1.16 — 2026-11-25

Everything merged since v1.15 (main `4ed8a56`). Tagged at `e5f02e4` (the merge of #508) by David on
2026-11-25, just before this release note merged, so the tagged tree's CHANGELOG still says
"Unreleased" (as with v1.12 and v1.14). A security and maintenance release; no feature, endpoint,
migration or export-format change.

- **Node 24.22.3 and Postgres 16.16** (#505), both security releases, plus small bumps. Postgres 16.16
  needs no reindex here (DECISIONS 2026-11-20).
- **Payload 3.94.0** (#506) and **3.94.2** (#507, security: access checks on nested relationship and
  draft queries, update operators stripped, server-function dispatch restricted), with DOMPurify 3.5.0
  and nodemailer 10.6.1. The typing-speed patch was re-derived for 3.94.0 and applies unchanged to
  3.94.2; Rock benchmark 40 ms/key (main before it: 48).
- **Gotenberg 9.9.3** (#508, security: a conversion that overruns its timeout can no longer answer
  another request). Rock PDF comparison: 3 of 3 documents and 44 of 44 page images identical to 9.4.0.
- New Rock tools, run from a separate clone and never against the live stack:
  `scripts/bench-rock.sh` (typing benchmark, main vs HEAD) and `scripts/compare-gotenberg-rock.sh`
  (PDF comparison, main's sidecar vs HEAD's).

On the next deploy: Postgres restarts on the new image (brief), the Gotenberg sidecar rebuilds;
sign in once and download one PDF to check. The sign-in page should read "Version 1.16".
Not taken: Gotenberg 9.10.x (features, no advisory) and Payload 4 (still beta; its guide is
`docs/migration-guide/v4.mdx` in the payloadcms/payload repository).

---

# Release v1.15 — 2026-11-11

Everything merged since v1.14 (main `d5217a4`) plus this release note:

- **Guide roles chart** (#494) in Role notes and `USER_GUIDE.md`.
- **Interface refinement** (#496–#501, plan `docs/PLAN-interface-refinement-2026-11-10-revised.md`):
  brand mark and version in the header, the two-column sign-in page, the catalogue switch and open
  strand groups, the lesson page matching the agreed preview with one collapsed section per lesson,
  phone-portrait toolbar, and wording fixes. No migration, endpoint or export change.
- **Phone fixes** (#502), found on a real phone before tagging: Share menu stays on screen,
  catalogue rows with a versions chip wrap in order, Role notes chart draws groups as siblings.
- **Gotenberg 9.4.0 and nodemailer 10.5.0** (#503): LibreOffice restarts at once after a timeout
  kill; nodemailer includes two moderate security fixes from 10.4.1 (GHSA-3q53-mvfw-q9v8,
  GHSA-2g53-87p2-4qq8). PDFs pixel-identical to 9.3.0 on the Rock and a Mac.

v1.14 (2026-11-10) was tagged at `d5217a4` with Gotenberg 9.3.0 and small bumps (#493); its CHANGELOG
heading was added with this release. Tagged after #503 merged (David, 2026-11-11). **Not deployed.** On the next deploy: the Gotenberg sidecar
rebuilds (download one PDF to check), v1.13's two migrations run if not yet deployed, sign in once,
and check the lesson page on a real phone in portrait and landscape.
Deferred from the v1.15 simplify pass: a shared helper for the editor-link logic.

---

# Release v1.13 — 2026-11-06

Everything merged since v1.12 (main `53528bd`) plus this release note:

- **Offline password reset** (#490): QR code beside the reset link, links built from the
  administrator's browser address, the short reset code (`POST /api/users/redeem-reset-code`), and
  the *Address in emailed links* status row. Migration `20261101_002353_reset_code`.
- **Docs follow-up to worldwide ids** (#489).
- **Maintenance** (#491): Next.js 16.4.5 security release, Gotenberg 8.40.0, Node 24.22.2 and small
  bumps.
- **Payload 3.93.0** (#492), with the typing-speed patch re-derived and confirmed on the Rock.

v1.12 (2026-10-29) was tagged at `f2420d8` with only worldwide identity part 2 (#488, below); its
CHANGELOG heading was added with this release. The annotated `v1.13` tag triggers
[the publication workflow](https://github.com/james-beep-boop/Lesson3/actions/workflows/publish-containers.yml).
**Not deployed** (operator asked for a tag only). On the next deploy: two migrations run (#488's
backfill and the reset code), sign in once, and try a real phone scan of a reset QR code.

---

# After v1.11 — worldwide identity, part 2 (PR #488, 2026-10-29)

Merged into `main` 2026-10-29; not tagged or deployed. One migration (`20261029_102600_worldwide_ids_part2`), no new setting, nothing visible.
Messages, discussion topics and replies get worldwide ids; every new record carries its installation;
versions record their ancestry by worldwide key; the copy reset (`scripts/reset-installation-id.ts`)
now replaces every identity and refuses while the app is running (OPS "Prepare a machine for another
school"). Plan and review: `docs/PLAN-worldwide-ids-part2-2026-10-29.md`; decision: DECISIONS
2026-10-29. Operator: this must ship before wide deployment.

---

# Release v1.11 — 2026-10-29

Everything merged since v1.10, including the correctness fixes (#487), maintenance updates (#486),
and this release note. Product changes were reviewed together at main `bdc313cd`.
No migration and no new setting.

- **Sign-in line** (#471): "Find, edit and print lesson plans."
- **Guide and manual corrections** (#475): message emails are described as they actually work (only
  when the message is the recipient's only unread one, within a daily limit); ARES keywords are no
  longer listed as something administrators can change; the Rock setup, local-server and go-live
  rehearsal steps match the current scripts.
- **Installer readiness bound** (#481): `deploy/online/install.sh` and the CI health wait stop after
  five minutes, and each check times out after five seconds, the same as `scripts/deploy.sh`.
  `scripts/test-readiness.sh` covers both in CI.
- **Whole-codebase simplification of v1.10** (#474, #476, #478–#480, record in #477): batched
  ancestry reads for multi-plan imports, shared prose field names moved out of the enforcement hook
  so browser code no longer imports it, a configured dead-code scan (`app/knip.json`) and three
  unused declarations removed. No behaviour change. The
  [execution record](simplification/2026-10-28-c8d8f3d2/README.md) lists coverage, findings and the
  optional backlog; detailed evidence stays on its linked branch. Planning PRs #472 and #473 were
  closed without merging.
- **NOTICE** (#482) lists all four vendored generator files and defers pins to `PROVENANCE.md`.

- **Correctness fixes** (#487): teacher saves keep administrator-owned content; padded sub-strand
  IDs match their existing plans; blank passwords and malformed saves are refused; concurrent
  exports coalesce; converter timeouts, link insertion, reset-link copying and recovery diffs are
  corrected. Hidden ARES fields remain unchanged for all roles.
- **Maintenance updates** (#486): Payload 3.92.1, Sentry 10.78.0, nodemailer 10.2.1, PostCSS 8.5.32
  and Gotenberg 8.39.0. Both PR heads passed CI. The combined tree passed 2,004 unit tests,
  typecheck, lint, formatting and the dependency gate locally. The actual updated Arial converter
  produced identical page images for all 220 pages of the 12-document comparison.

**Accepted limits:** text can still be lost if both capture and sign-in renewal fail at native
session expiry (SPEC §5); deleting the human who promoted an Official can leave a notice saying
“system update”. These cases were left unchanged by operator decision. The partial audit remains
reference-only in draft [PR #485](https://github.com/james-beep-boop/Lesson3/pull/485); its
reproductions include deliberately failing tests, and it is not part of this release.

[CHANGELOG.md](CHANGELOG.md) records the changes. The annotated `v1.11` tag triggers the release
publisher; check
[the publication workflow](https://github.com/james-beep-boop/Lesson3/actions/workflows/publish-containers.yml)
before installing. **Not deployed by this session.** Use v1.11 for new school installations once publication succeeds.

---

# Release v1.10 — 2026-10-27

[PR #469](https://github.com/james-beep-boop/Lesson3/pull/469) and
[PR #470](https://github.com/james-beep-boop/Lesson3/pull/470) merged after CI passed (main at
`b8d49cb`). #469 stops a server set up before disk backups from failing every backup after an update:
while the standard disk folder does not exist and has never held a backup, the disk copy is skipped
with a note and Manage → System → Backups shows **Disk backup: None set up**. #470 renames the public
name to **ARES Lesson Plans**, with "Find, download and print lesson plans." on the sign-in page. No
migration. [CHANGELOG.md](CHANGELOG.md) records the changes.

**Upgrading an existing server:** the updater keeps existing `.env` values, so set
`EMAIL_FROM_NAME=ARES Lesson Plans` by hand; and create `/var/lib/lesson3-backups` (owned by the
deploy user, mode 0700) to turn the disk copy on.

The annotated `v1.10` tag triggers the release publisher; check
[the publication workflow](https://github.com/james-beep-boop/Lesson3/actions/workflows/publish-containers.yml)
before installing. **Not deployed by this session.** Use v1.10 for new school installations.

---

# Release v1.09 — 2026-10-27

[PR #468](https://github.com/james-beep-boop/Lesson3/pull/468) merged as `981c2b6` after all four CI
checks passed. It fixes the installer's closing message, which in v1.08 still described the old manual
backup key method (make a key on a laptop); it now points to ARES's public key and
`scripts/setup-school-backups.sh`. It also rewrites `DEPLOYMENT.md` and `OPS.md` in plain steps for
school technicians, with the operator's reference kept as Part 2 of `OPS.md`. No migration and no app
behaviour change beyond the installer message. [CHANGELOG.md](CHANGELOG.md) records the changes.

The annotated `v1.09` tag triggers the release publisher; check
[the publication workflow](https://github.com/james-beep-boop/Lesson3/actions/workflows/publish-containers.yml)
before installing. **Not deployed by this session.** Use v1.09 rather than v1.08 for new school
installations.

---

# Release v1.08 — 2026-10-27

[PR #467](https://github.com/james-beep-boop/Lesson3/pull/467) merged as `34d09b07` after all four CI
checks passed. It makes the Guide plainer for Kenyan high school teachers and corrects the backup,
recovery-time and upload wording on both Guide surfaces. All 1,974 unit tests and local desktop/phone
checks passed too. [CHANGELOG.md](CHANGELOG.md) records the changes since v1.07.

The annotated `v1.08` tag triggers the release publisher. Check
[the publication workflow](https://github.com/james-beep-boop/Lesson3/actions/workflows/publish-containers.yml)
for the completed images and checksummed deployment bundle before installing; the tag alone does
not mean publication has finished. **Not deployed by this session.** The release contains the lesson
release and school-name migrations. Before deploying to the public Rock, configure
`AUTH_TRUSTED_PROXY_CIDRS` using [SIGN-IN-PROTECTION.md](SIGN-IN-PROTECTION.md).

Parts 4–7 still need the amd64 test machine and their own approved plans.

---

# Approved 2026-10-26 — school commissioning, reinstall and updates (parts 1–3 merged)

[`DESIGN-school-commissioning-and-updates-2026-10-26.md`](DESIGN-school-commissioning-and-updates-2026-10-26.md)
plans how Mark's cloned school images become unique machines (seal → commission), how a wiped and
reinstalled school keeps its work (prepare-reinstall → restore), and how program and lesson updates
arrive by USB or kenyalessons.org. **Direction approved; each part is approved separately.** No open
questions remain in it: Mark confirmed `ares.local` is announced by the server (Avahi/mDNS), so
Lesson3's address is `http://ares.local:3001`. It shares its stick, restore command and test machine
with the paused Phase B plan.

- **Part 1a merged** ([PR #459](https://github.com/james-beep-boop/Lesson3/pull/459), `879cba0`):
  release identity and dates, automatic Official with token-bound confirmation, the Official change
  record, administrator messages, `import-lessons.ts`. Included in v1.08; not deployed by this session. Upload summaries keep the
  ordinary 5,000-character message limit and end "…and N more" (operator decision 2026-10-27).
- **Part 1b merged** ([PR #460](https://github.com/james-beep-boop/Lesson3/pull/460)): release labels,
  the recorded Official-update notice (shown in the reader's own day), the "Combine them?" suggestion
  (both Standard and Advanced, operator decision 2026-10-26), the final upload confirmation and both
  Guides, from [`PLAN-lesson-releases-part1-2026-10-26.md`](PLAN-lesson-releases-part1-2026-10-26.md).
- **Part 2 merged** ([PR #461](https://github.com/james-beep-boop/Lesson3/pull/461)), from
  [`PLAN-school-name-part2-2026-10-26.md`](PLAN-school-name-part2-2026-10-26.md): the school name,
  password-confirmed settings Save, operator command, display places and one nullable column.
- **Part 3a merged** ([PR #462](https://github.com/james-beep-boop/Lesson3/pull/462), `4115864`), from
  [`PLAN-school-backups-part3-2026-10-26.md`](PLAN-school-backups-part3-2026-10-26.md): one encrypted
  dump to independent disk and USB/cloud destinations, installation markers, space/retention guards,
  per-destination records and freshness. Real destination errors return nonzero after both attempts;
  absent USB is neutral. No new migration.
- **Part 3b merged** ([PR #463](https://github.com/james-beep-boop/Lesson3/pull/463), `f236fd9`): resumable setup,
  password-locked school key, schedule, first-backup restore drill, terminal-only recovery sheet and
  separate destination statements in Manage. Includes USB space checks, one-time record relocation
  and the canonical `lastAttempt` record (plan item 5). No migration. James permits a new school key
  when an older public recipient is configured; older backups still need their earlier key or ARES.
  Setup resumes with its saved locked key and never replaces it. Not deployed.
- **Parts 1–3 of the school design are done.** Part 4 (the ARES stick builder) is Phase B's B1, which
  `PLAN-phase-b-recovery` pauses until test machines exist, and parts 4–7 need one amd64 test machine
  (design §14). Each needs its own approved plan first.
- **Small follow-ups from the 3b review merged** ([PR #464](https://github.com/james-beep-boop/Lesson3/pull/464),
  `0bf489c2`): helper packaging and required-file validation use patterns;
  the setup probe kills the process externally at completion lines; old attempt fields are converted
  once by the backup writer, including records already in destination folders; completed key copies
  and cron installation are skipped on resume. All four CI checks passed. No migration or deployment.
- **Teacher guidance and public name merged** ([PR #466](https://github.com/james-beep-boop/Lesson3/pull/466),
  `028d222d`): Lesson Plan Editor was made the public name (renamed to ARES Lesson Plans the same day); the Guide and manuals use clearer teacher and
  technician steps. Backups run automatically; USB normally stays plugged in and is taken away when
  someone can. The updater accepts disk-only backups and keeps current per-destination recovery
  records. All four CI checks passed. No migration, release or deployment.
- ⚑ **A new migration must also update `scripts/test-restore-db-stack.sh`**: see `AGENTS.md` ("Writing agentd issues").
---

# Sign-in and restore fixes merged 2026-10-25

[PR #458](https://github.com/james-beep-boop/Lesson3/pull/458) is merged into `main`, addressing the
login portions of F-C23-001/002/003. [PR #457](https://github.com/james-beep-boop/Lesson3/pull/457) is
also merged, fixing restore/undo export-cache invalidation (F-C70-001). Both PRs passed all CI gates.
The merged fix branches and temporary local worktrees have been removed; the working checkout is
back on `main`.

These fixes are included in v1.08 and have not been deployed by this session. The operator confirmed the Cloudflare WAF
rule was never added, and Cloudflare is unchanged. See
[SIGN-IN-PROTECTION.md](SIGN-IN-PROTECTION.md) for required trusted-proxy configuration before
deployment, defaults, tests and residual limits. Existing signup/forgot-password mail ceilings are
unchanged. Historical deferred-finding text below describes the previous release.

The v1.07 audit evidence is kept, unmerged by design, in tag `archive/audit-2026-10-25-v107` (the
former branch `audit/2026-10-25-v107`; PR #456 closed 2026-11-12). The fix merges do not merge the
audit findings into `main`.

---

# SHELVED 2026-10-25 — read this block first

The operator put the project away after one last wrap-up: one PR of quick fixes, then **v1.05**
tagged and deployed to the Rock (done, below). Work resumed the same day with v1.06 and a CSS cleanup.

**In the wrap-up PR:** audit F-C40-001 (built-in key names passed the ingest contract gate) and
F-C24-001 (favorite on a missing version answered 500) fixed with tests; `dev-seed.sh` re-runnable;
`dev-server.sh` passes `RENDER_TIMINGS`. No migration. Details: DECISIONS 2026-10-25.

**Done 2026-10-25:** #447 merged (`a68fb74`); **v1.05 tagged** on it from the operator's Mac;
**deployed to the Rock** (`d49b44b` → `a68fb74`, `deploy: OK`). The one migration,
`20261024_094011_native_lock_scope`, ran cleanly; no job-queue or other errors in the app log for
10 minutes after; `/login` 200. **Still open:** the manual checks of the lock warning and Take over
from two accounts, and one change in Manage → Users.

**v1.06 is tagged and deployed to the Rock** (2026-10-25, `a68fb74` → `5cb64b4`, `deploy: OK`; premigrate snapshot taken, no migration ran, no app-log errors for 5 minutes, `/login` 200 showing 1.06). It carries Payload
3.92.0 (#448) and #449: minification back on, React 19.3.1, Next.js 16.4.3, `zod` 4.6.7. Client JS
drops 1.61 → 0.87 MB gzipped; the error-message wire test passes against the minified build; Rock
typing is unchanged from v1.05 (40–48 ms per key). No migration. Results: DECISIONS 2026-10-25
"Payload 3.92.0 tested" and "Minification back on". **v1.07 is tagged on `main`** (2026-10-25, after #454): #451 (every page pinned light), #452 (shared
colour roles), #453 (nav, avatar menu and badges in `app/src/app/app-chrome.scss`), #454 (the dialog in
`app/src/app/app-dialog.scss`, plus the Codex review fixes: favorites refuse an invalid version id with
400, a stronger ingest-contract test, and the style comparison kit in `app/tests/style-snapshot/`). No
migration. **Deployed to the Rock** (2026-10-25, `5cb64b4` → `69dd7d2`, run by the operator; `/login` 200 showing 1.07; a lesson page and Manage checked signed in). **Unreleased on
`main`:** the five temporary admin colour-role overrides are gone, so Manage and the editor use the App's
text, border and grey shades (DECISIONS 2026-10-25, "Admin colour overrides retired"). **Deferred by the operator
(2026-10-25), from the #454 /simplify pass:** (1) a shared "present but not an id → 400" helper in
`src/lib/relId.ts` — discussion links and message replies already refuse a bad id, and the only hook
that skips one (`stampVersionLineage`) reads system-only fields, so nothing user-reachable is open;
(2) moving the danger button's `margin-left: 0.5rem` (`.lp-modal .btn.btn--style-error`) into each
button row, which would retire the `.modal__actions--pair` reset but touches about eight Manage rows.
**Next:** the majors (Sentry 11,
jsdom 30, …), each as its own change.

**Audit state** (archived 2026-11-12: the branch is now tag `archive/audit-2026-10-24-review`, PR #437
closed, and the unfinished catalogue and D01–D03 checks were dropped). Branch `audit/2026-10-24-review` stays unmerged by design. #445 (cross-origin cookie
evidence, L-C23-01) merged into it 2026-10-25, so no audit *finding* PR is open; the audit branch's
own PR, #437, stays open on purpose (it never merges). Not started: the rest of the
catalogue (`docs/audit/catalog.md`) and the deferred hardware checks D01–D03.

**Showstoppers: none known.** No open finding loses or corrupts data, breaks versioning or export, or
lets a user read or change what they should not. Everything confirmed as an authorization bug
(F-C22-001, F-C22-002) is fixed.

**Biggest remaining issue: F-C23-001, sign-in can be denied to everyone.** One anonymous client
sending about 1,000 failed logins with made-up addresses in an hour spends the site-wide login
budget, and every account, Site Administrators included, then gets 429 until the hour ends. Existing
sessions keep working; no data is exposed. The cheap mitigation is operational: confirm the Rock's
reverse proxy has a per-IP limit on `/api/users/login` (OPS "Going public" item 2). Whether it does
was never checked. The real fix is a redesign of the shared buckets (the report's reviewed fix).
The Rock is public through a Cloudflare Tunnel, so that limit is a Cloudflare WAF rate-limiting
rule, not repo config. Suggested rule (given to the operator 2026-10-25): match `POST` to
`/api/users/login`, `/api/users/forgot-password` or paths starting `/api/users/verify/`; count per
IP; 2 requests per 10 s; block for 10 s. One IP then tops out at 720 login attempts an hour, under
the 1,000 site-wide budget. It does not stop several IPs together, and it does not cover the
100-a-day forgot-password budget.

**Deferred, with reports on the audit branch (`docs/audit/findings/`):**
- **F-C23-001** (Medium), above.
- **F-C23-002** (Low): 20 wrong logins naming one address block its owner for the hour, 5
  forgot-password requests block its reset for the day. Fix together with F-C23-001.
- **F-C23-003** (Low): login timing and the "locked" message reveal whether an address has an
  account. Needs normalised failures plus equal hash work; signup's own disclosure is a policy call.
- **L-CL-002**: the `form-state` server function may create a lock on a document the caller cannot
  edit. Untraced; its own change.
- **L-C23-01** (Info): the app accepts a cookie-authenticated cross-origin POST when `SERVER_URL` is
  empty; `SameSite=Lax` is the only barrier, and it does not stop a same-site sibling origin. Becomes
  Medium only if an untrusted origin shares the Rock's site. Check the Rock sets `SERVER_URL`.
- Not taken: the Manage "versions" query speedup (write-up:
  https://claude.ai/artifact/SMP3rtRK7kQRgbSSRnnMox), the Guide first-visit cost (operator: leave it),
  the insert-link button (tabled).

---

# CURRENT STATE — 2026-10-24

**v1.04 tagged (2026-10-24)** at the operator's go-ahead, after #439 (`fe93187`) and the
changelog PR #440 passed CI. It carries #433–#436, #438 and #439 (job-statistics global closed to
API writes, audit F-C22-001). No migration; Payload stays on 3.91.0. Check `publish-containers.yml`
for publication before installing.

**Deployed to the Rock 2026-10-24** (`cab5f2a` → `d49b44b`, `deploy: OK`). `.env` now sets
`BACKUP_RECOVERY_CONTACT` and `BACKUP_KEY_HELD_BY`. No `Error in job queue cron job handler` lines
in the 10 minutes after the deploy. ⚑ **Backup keys replaced:** neither private key for the old
recipients could be found, so new main and school keypairs were generated on the operator's Mac and
the old recipients are commented out in `.env`. Every backup before 2026-10-24 10:38 UTC (the
pre-deploy snapshot included) is unreadable; the operator accepted that. **Restore drill PASSED** on
`daily/lesson3-20261024T103812Z.dump.age`: 33 tables, 30 non-empty (95 lesson plans, 102 versions,
8 users); the school key decrypts it independently. The operator is storing both identities in his
password manager.

**#438 merged (2026-10-24, `7f5573b`): `undici` 7.30.1 and `happy-dom` 21.0.4 pinned by override**,
because new high advisories had turned `audit:prod` red. Why each was accepted, and when each
override comes out, is in DECISIONS 2026-10-24.

**Done: Payload 3.92.0** (#448, released in v1.06). On the next Payload upgrade, follow the same checklist:
move `payload` and all five `@payloadcms/*` packages together; confirm or re-derive the #436 patch
strings (the install fails loudly if they no longer match) and re-run the Rock typing benchmark; review
each override; full gate plus the browser tests on the version edit page. ⚑ Turbopack strips the patch
marker comments and renames `Ge`, so the served chunk cannot confirm the patches by name: grep a
name-independent fragment such as `"v"in u&&!("p"in u)`, and rely on the benchmark (DECISIONS
2026-11-06, Payload 3.93.0).

**Application audit in progress** on branch `audit/2026-10-24-review` (PR #437, never meant to
merge). Two authorization candidates are confirmed at runtime and await Codex's author response:
F-C22-001, the job-statistics global (High), and F-C22-002, native locks (Medium). **F-C22-001 is fixed**
(#439): the job-statistics global refuses all API writes, and reads are Site-Admin-only. Plan:
`docs/PLAN-job-stats-global-access-2026-10-24.md`; results: DECISIONS 2026-10-24. After deploy, check
the Rock's log has no "Error in job queue cron job handler" lines and that an export still completes.
**F-C22-002 is fixed** on branch `claude/project-thread-xxw3c4`: no API lock creation, Take over only
to yourself where you may edit, locking only on versions, plans, subjects and subject grades (one
migration), and a plain "someone is editing" message on the three App deletes. Plan:
`docs/PLAN-native-locks-2026-10-24.md`; results: DECISIONS 2026-10-24 "Native document locks
enforced". **Open:** lead L-CL-002 (the `form-state` server function can lock a document the caller
cannot edit) is recorded there and needs its own change.

**#436 merged (2026-10-24, `be573e9`): faster typing in the lesson editor.** A guarded `postinstall`
patch to Payload's admin bundle (`app/scripts/patch-payload-ui.mjs`), plus live row labels. On the Mac,
the 12-lesson plan went from ~64 ms to 16–24 ms per key (200 ms → 32 ms with the CPU 4× slower). Plan:
`docs/PLAN-editing-typing-speed-2026-10-23.md`; results and lessons: DECISIONS 2026-10-23. Codex
reviewed the plan and GPT the PR. **Deployed to the Rock 2026-10-24** at `cab5f2a`.

- ⚑ **On each Payload upgrade:** the install fails loudly until the patch strings are re-derived
  from the new bundle (plan §4.4). If Payload fixes either problem upstream, delete the patch then.
- **Rock comparison done (2026-10-24, after the deploy):** 176–184 ms → 40 ms per key at the Rock's
  own CPU speed; the unpatched editor could not keep up with typing. Details are in DECISIONS
  2026-10-24, and the Rock is cleaned up. Re-run it the same way after a Payload upgrade.
- **Upstream issues** (plan §4.6) are the operator's to file.

**#435 (2026-10-23):** personal Manage headings now say "Your saved versions" and
"Your drafts". The lesson reading page also has a closed **Show details / Hide details** disclosure
for every signed-in reader in Standard mode. The operator asked to keep these changes together.
Validation: 123 focused unit tests, two browser tests (teachers with and without editing access,
keyboard toggling, 1280px/390px layouts and selected-version provenance), lint, types and formatting.
Also included: explicit phase selection and pre-save validation, following the operator's unnamed
sixth-phase error. Save identifies the incomplete field, reveals it and preserves the unsaved work;
the server reports actual field paths and the client retains nested validation explanations.
Validated by a real browser/wire test: empty sixth phase returns its actual path, local validation
sends no save request and focuses the field, and selecting a valid name saves six phases while the
source retains five. All 1,803 unit tests passed with one worker, as did lint, types and formatting.
The first CI run exposed production formatting dropping nested validation data; the save endpoint
now owns the validation response. A production-build HTTP regression proves it includes the field
path and explanation and creates no version on refusal. The full CI gate must pass before merge.

**Newest (2026-10-23): #433 and #434 merged** (`fbedfea`, `ceade3d`), each only after green CI, at the
operator's "merge when green". Plan, review log and Q1–Q7 decisions:
`docs/PLAN-forum-dialogs-and-manage-personal-work-2026-10-22.md`; DECISIONS 2026-10-22 (two entries).
- **#433 forum and dialogs.**
  - Lesson references (forum and Messages) open in a new tab (`NewTabLink`).
  - Pin dialog "Pin this discussion"; Delete dialog "Delete entire thread and all replies" with
    "This cannot be undone.".
  - Order Pin · Delete thread · Redact.
  - `.modal__actions--pair` (two equal buttons, Cancel first) on the five in-app yes/no dialogs.
  - The 16 native `window.confirm()` prompts are deliberately unchanged.
- **#434 Proposal B.**
  - `plans.mine` "Your saved versions" (own authored versions, own Officials included) and `plans.drafts`
    "Your drafts" sit first in Manage → Lesson plans for every role.
  - `plans.versions` is administrators' cleanup queue only; a teacher's old bookmark is carried to
    `plans.mine`.
  - Teachers land on Your saved versions; drafts never auto-open and show a count; Subject
    administrators land all-closed.
  - Row actions come from `versionActions` (`lib/personalVersions.ts`) for both lists.
- **Release and deployment:** both shipped in v1.04 (2026-10-24).
- **Codex review:** reviewed the plan and both PRs; all findings fixed.

**v1.03 tagged (2026-10-22):** #432 merged as `625a9d8` after the revised head
`843ffa8` passed the full CI gate. The annotated tag triggers `publish-containers.yml`, which builds
AMD64/ARM64 images and publishes the release only with its checksummed deployment bundle attached.
Check that workflow for publication status before installing; creating the tag is not evidence that
the bundle has finished building. No deployment was performed in this release session.

v1.03 includes Node 24.22.1, the ARES Education copyright correction (renderer revision 10), lesson
filters, upload-time missing subject/grade creation (#431), and the Apple Silicon trial guide.
Renderer libraries stay at `f83db61`; attribution config is `d3d2b87`, reproducible through the
vendoring script's separate config argument. No dependency-package upgrade, schema change or cache
purge. The seven review fixes and validation are recorded in DECISIONS. Phase B remains paused.

The merged maintenance branch is removed locally and on GitHub. The checkout is on main. The Rock's
last operator-reported version is v1.02; deployment, backup-contact settings and the workstation
restore drill are separate operational work.

**Newest (2026-10-22): #431 merged (`ff3bdc2`): an upload offers to create missing subjects and
grades** (SPEC §7, amended 2026-10-21). A web upload naming a subject or grade that does not exist
writes nothing and answers 409 with every missing item. The Site administrator ticks what to create,
and the resubmission creates it in the plans' transaction under the `taxonomyCreate` advisory lock.
- Names differing from an existing subject only in capitals or spaces are never created.
- Similar names (`Maths`/`Mathematics`) must be answered "new subject or misspelling?".
- The dev CLI is unchanged. No migration.

Codex reviewed it, and both P2s were fixed before the merge: space-only variants, and a subject
created by a concurrent upload. CI was green. Included in v1.03; not deployed in this release session. See DECISIONS 2026-10-21
(the feature, and the `test:http` `NODE_ENV` lesson).

**Earlier (2026-10-22): v1.02, and Phase A of backup and recovery is complete.** Tagged from the tip of
`main`. It carries A2–A6 (#430): per-stream backup records in `out/ops/backup/<stream>.json` (last
success with `coversUntil`, last failure with its stage, a 31-entry history, an attempt number), one
backup at a time under an `flock`, and **Manage → System → Backups**. That box is a set of factual
statements with no overall "Protected": freshness against the school's agreed limit, routine backups
over 7 days, the last attempt, the agreed recovery time, "Full recovery: Not yet tested", who
recovers, where the key is kept, and an open restore. It adds four optional server settings
(`BACKUP_MAX_DATA_LOSS`, `RECOVERY_TARGET_TIME`, `BACKUP_RECOVERY_CONTACT`, `BACKUP_KEY_HELD_BY`), each
"Not agreed" until set, per the operator's decision. Two review rounds fixed three things:
- the restore lock is now a kernel `flock` (the PID-directory lock it replaces could admit two
  restores);
- records are written only by the run that holds the backup lock;
- "history incomplete" now expires.

Also in v1.02: Playwright 1.64.1 (#429, test-only). **Deployed:** the operator reports v1.02 is now
on the Rock (2026-10-22); this supersedes the earlier v1.00-only handoff. The deployed build hash has
not been independently re-measured in this maintenance session. Still confirm whether
`BACKUP_RECOVERY_CONTACT` (the operator and how to reach him) and `BACKUP_KEY_HELD_BY` (the operator's
password manager) are set in its `.env`; the contact line has not been recorded here.

**Earlier (2026-10-21): v1.01** is tagged from the tip of `main`, so a deploy shows "Version 1.01".
It carries A1, the staged, reversible restore (#426; operators now finish a live restore with
`--confirm` or `--undo`), the drafts autosave re-arm fix from Codex's v1.00 review (#427), and the
dependency patches (#428).

**Earlier (2026-10-21): v1.00 is released**: tag `v1.00` on `e179411`, published 05:23 UTC by
`publish-containers.yml` run 39548789541. Every job passed and the bundle and checksum are attached.
It carries #418–#425: Standard/Advanced tools (#419, **migration**; every installation switches to
Standard on update, as the tag message and CHANGELOG say), the Insert link fixes (#418, #424), Welcome
once per account (#420), Grades 1–12 (#421), dependency maintenance and Node 24.22 (#422, #425), and
`proxy.ts` (#423). CHANGELOG is now cut into v0.96–v1.00 sections; it had not been cut since v0.95.
**Not yet deployed** to the Rock or any school.

**In progress:**
- Backup and recovery, `docs/DESIGN-backup-recovery-2026-10-21.md`: **Phase A is complete** (A1 #426 in
  v1.01, A2–A6 #430 in v1.02). **Phase B is next and not started**: the recovery kit (one per release and
  architecture), `recover.sh` (install from the kit, fresh secrets, restore through A1's staged path,
  write a recovery receipt the page reads), and the clean-machine acceptance test on amd64 and arm64.
  It is owned by the operator. **The plan is `docs/PLAN-phase-b-recovery-2026-10-22.md`.** ⚑ It is
  **paused** (operator, 2026-10-22): no test machines for weeks, so the 2026-11-30 target is off and
  nothing in B1–B5 is built until the machines are in hand. Until then, only no-code steps:
  - deploy v1.02 to the Rock when it is back online (it was offline on 2026-10-22);
  - set its two contact settings;
  - run a workstation restore drill of the newest Drive backup (the last was 2026-08-22).

  Open before it starts:
  - the interim stopgap (proposed: none for now; do it per school at install);
  - teacher laptops as stopgap hosts (proposed: no for now);
  - checking that nothing stored depends on the old `PAYLOAD_SECRET`.

  From v1.01's notes: have the updater print the release's ⚑ operator notes.
- Open from the dependency review: the majors (Sentry 11, jsdom 30, …) each as their own change.
  Playwright 1.64 is done (#429), Payload 3.92.0 is done (#448), and minification plus React 19.3.1
  are in v1.06 (#449).

**Earlier (2026-10-21):** Mark (ARES) answered the open Insert link questions; the fix merged as #424
(`8ed85a2`). Tracker addresses are kept as copied (unwrapping
removed; otherwise not tracked), `?prev…` is dropped from every ARES address, and `localhost` and
`127.0.0.1` are stored as `ares.local`. It also fixes a shipped bug: Kolibri at `ares.local/kolibri/…`
was never shortened. See DECISIONS 2026-10-21 (Mark's answers).

**Latest (2026-10-21, later):** two maintenance PRs from the 2026-10-20 dependency review are merged
(`main` at `a9c1ec4`). #422 (`6bfd033`, green CI): React 19.2.9, `@sentry/node` 10.76.2, jsdom 28.1.0,
`nodemailer` override 10.1.7, `brace-expansion` overrides, `undici` override dropped (Payload 3.91.0
now pins 7.29.1). #423 (`a9c1ec4`): `src/middleware.ts` → `src/proxy.ts` (Next 16 convention; proxy
is Node-only) with a stricter every-script-nonce CSP wire test. ⚑ #423 merged while its CI run
(39503879660, head `fb58c11`) was still in progress — `gh pr merge --auto` merges at once because
`main` has no required checks; its local gates passed on top of `6bfd033`. Both turned out green: the
PR run passed, and the `main` run for `b196d39` (which includes both merges) passed; the `6bfd033`
and `a9c1ec4` `main` runs were cancelled by the next push, as usual. The stale branches
`docs/defer-direct-draft-update`, `docs/phase4-scope-proposal` and `codex/backup-recovery-guidance`
were deleted after checking their content had landed (#405/#406, the DECISIONS phase 4 record, #396).
Still open from the review: remove
`turbopackMinify: false` once Payload's 3.x backport (payloadcms/payload#18775) ships; Node 24.22.0;
React 19.3, Playwright 1.64 and the majors each as their own change; Payload 4 is beta only.
Neither PR is released or deployed.

**Earlier (2026-10-21):** #421 merged as `0c3309c` after green CI (`main` is there). It carries the
uncommitted 2026-10-14 work onto the Subjects and grades matrix: grades are **1–12**, enforced by the
`SubjectGrade` validator; "+ Grade" is a dropdown of the missing 1–12 columns; and Accounts rows show
name and email on one line (`PersonIdentity`, shared with Roles & Access). **No migration.** Grades
outside 1–12 are now refused on create and edit; the 2026-10-14 check found only Grades 10 and 11
deployed. Not yet released or deployed. See DECISIONS 2026-10-20 (grade range and compact accounts).

**Planning update (2026-10-20):** #418 (Kolibri/localhost rules) and #419 (site-wide
Standard/Advanced tools, including the More-item focus fix) are merged, and so is #420 (Welcome
dialog once per account; `main` at `cc1807f`). #419 **includes a migration**
(`20261020_092934_advanced_tools`) and puts every installation in Standard: the next release notes
must say so (CHANGELOG has the line). Not yet released or deployed. The operator asked to retain the two UI proposals below;
recording them does not authorize implementation, further merges or deployment. Claude implements;
Codex reviews. B/C leave Insert link unchanged; a separate phase-specific link proposal is recorded below.

**Latest (2026-10-19, later):** `main` at `2c9bfa6` adds, since v0.98, offline sign-up approval
(#415), worldwide identity foundations (#416 — **includes a migration**, `20261019_211325_worldwide_ids`)
and the wrong-clock warning (#417), each green in CI and reviewed by Codex. **Released as
[v0.99](https://github.com/james-beep-boop/Lesson3/releases/tag/v0.99)** (tag on `4f29b78`, published
2026-10-20 by the workflow): `releases/latest` resolves to it, the bundle checksum verifies, it pins the
v0.99 app/migrate images by digest, and both images pull anonymously for linux/amd64 and linux/arm64.
**Not yet deployed to the Rock**, and the procedure's clean-server install is still to do (step 1 of
the rehearsal). A go-live rehearsal checklist for an offline school server is `docs/GO-LIVE-REHEARSAL.md`.
Working arrangement from here: Claude implements; Codex reviews (findings only, compact briefs).

**Earlier operator update:** #414 merged as `ca16830` after green CI. Annotated release
[v0.98](https://github.com/james-beep-boop/Lesson3/releases/tag/v0.98) is published at that commit.
The publisher passed; the documented latest bundle download, checksum and app/migrate image pins
for AMD64 and ARM64 were verified. The bundle pins Gotenberg 8.38.0 LibreOffice-only; the source
Dockerfile pins full Gotenberg 8.38.0 and preserves the Arial installer. LibreOffice is 26.8.1.1.
The local checkout is on main; eight merged local branches were deleted, with unmerged work retained.
Publication is complete; Codex has not installed or confirmed this release on the Rock.

Maintenance proof: 24 old/new PDF pairs, 440 page pairs with identical pixels at 96 DPI, geometry,
text and hyperlink destinations; all three pinned ARES fixture gates pass. Types/lint/format/build,
1,638 unit, 316 integration, 402 wire (+4 existing SMTP skips), deployment packaging checks and
127 full browser tests without retries passed. See DEPENDENCY-REVIEW-2026-10-19.md.
Full phase 4 and network feature implementation stay deferred. Earlier state/proof below describes
the preceding Combine work.

**Preceding Combine update (record):** #410 approved and merged as `e8f56db` after all CI passed. #413 is
retargeted to main and refreshed with that merge. Its fallback is narrowed: shared readable common
history is allowed for newer ingested ARES releases only; other suggestions must descend from the
draft's version. Never suggest sibling teacher versions. Selection changes are complete; refreshed proof below.
Both distinct messages (release and descendant) are approved and implemented. The server-provided
kind selects the message; refreshed proof passes.
Refreshed local proof on lesson3-codex-probe:3103: types/lint/format/build, **1,638 unit,
316 integration, 402 wire** (+4 existing SMTP skips), **127 full browser tests without retries**.
Release → descendant → no suggestion is proved in integration; sibling-only browser restoration
saves ordinary text without a hint or shortcut. Tracked test environment restored.
Do not merge/deploy #413. Earlier state/proof below describes its preceding revision.

**Base:** merged fetched `origin/main` at `e8f56db` (merged #408/#406 plus the modes/connectivity/network
note). #409 was merged after operator approval and green CI as `7169f84`; it includes both
documentation histories and the ordinary-save copy-text client fix at `a0ff598`. Its local proof passes: types/lint/format,
build, 1,607 unit, 314 integration, 400 wire (+4 existing SMTP skips), 123 full browser cases without
retries; all six focused save-browser cases also pass. #409 CI is green and the merge is complete.

**Release work:** `feat/ares-release-combine` (#410), merged after operator approval and green CI. The operator approved existing `sourceVersion` plus audited unambiguous backfill.
Re-ingest selects the previous release under the plan lock; the metadata-only migration repairs
consecutive unlinked majors and descendant lineage, reporting gaps/ambiguity and preserving
snapshots, timestamps, Official and deleted ids. The engine selects the sole changed resource side
with a usable ancestor while protecting row correspondence and administrator/system ownership.
The no-op down fix is implemented and preserves repaired rows/Official in integration. Refreshed
proof after merged #409: types/lint/format/build, 1,620 unit, 316 integration, 401 wire (+4 existing
SMTP skips), 123 full browser cases without retries. Tracked test environment is restored.
Both review fixes are complete, including the distinct approved `admin-resource` refusal.
Latest proof after merging #411: types/lint/format/build, **1,626 unit, 316 integration, 402 wire**
(+4 existing SMTP skips; initial new-fixture title mismatch corrected and all 18 preview wire
cases rerun) and **126 full browser tests without retries** pass. Tracked test environment is
restored. The wider hint wording is approved and follows separately.
Proof passes: types/lint/format/build, **1,616 unit, 316 integration, 398 wire (+4 existing SMTP
skips), 122 browser tests without retries**. The real migration and three-way re-ingest path pass;
tracked test configuration is restored. See
[`DESIGN-ares-release-combine-2026-10-19.md`](DESIGN-ares-release-combine-2026-10-19.md).
Operator review approves the core but requires a documented no-op migration down and a distinct
opposite-side administrator/resource refusal; both fixes shipped before the approved #410 merge.
#411 merged as `815d35e` after all refreshed CI jobs passed on head `51ce703`. Its original
isolated proof includes 1,609 unit, 314 integration, 397 wire (+4 SMTP skips), 124 full browser
cases and 14 focused Insert link cases. The main refresh passes 1,613 combined units and full CI.
It skips unconfigured PDF requests, cancels stale requests, shares labels and parses addresses once. **Full phase 4 is not approved. #412 is closed without merging. Keep Save → Combine.**
Preserve both designs as deferred until teacher use justifies them. After #410 fixes, widen the
small advice-only hint to common-ancestor versions, preferring a newer ingested release; approve
wording is approved. No frozen-input migration, transfer endpoints or reducer rewrite.
The operator reports prior merges are being deployed; completion has not been confirmed.

**Merged Combine branch:** `feat/draft-common-history-hint` (#413), merged as ff1fe9d after green CI.
The narrowed hint accepts a newer readable ingested release with a readable common ancestor;
otherwise it suggests only a newer descendant of the draft's version, never a sibling teacher version; teacher 1.0.1 versus release 2.0.0 sharing 1.0.0 is
covered. Owner/ordinary/restorable/editing-access guards remain, unfinished Combine excluded.
No new storage, migration, endpoint or state-machine rewrite.
Validation on lesson3-codex-probe:3103: types/lint/format/build, **1,634 unit, 316 integration,
402 wire** (+4 existing SMTP skips), and all **126 browser cases** covered. The full browser run
passed 125 cases; the new test missed the existing second review after a starting-version switch.
After correcting that assertion, all four hint browser cases passed without retries. The test also
waits for the final save response/URL and proves retained teacher prose/new resource links, parent
ids, the intermediate Not Official version and unchanged Official. No app fix was needed for this
test correction. Tracked test environment restored.
Ready for review; do not merge/deploy.

**Deployed state (operator-confirmed in main's `23a997c` handoff):** Combine phases 1–3b,
review corrections (#401), simplification/restore retry (#403), the dark-mode Back fix (#402), and
the Next.js 16.4.2 / Payload 3.91.0 security upgrade (#399) were deployed to the Rock on 2026-10-18.
The `combine_lineage` and `combine_draft_context` migrations ran in that deployment window.
Insert link Plan A is merged; its deployment has not been confirmed.

**Insert link Plan A:** approved wording, HTTP/HTTPS, four framework columns, optional label,
ARES/tracker normalization, Combine hiding, opt-in Rock PDF picker. Only explicit
`PDF_LIBRARY_PUBLIC=1` makes configured files public, independently of Explore; listing remains
authenticated. An absent publication flag keeps file opening authenticated. No new migration,
dependency or generator change. Plan A+ document-time rewriting is deferred. `ares.edu` is not a default alias pending an
answer from the ARES team.

The screen picks two versions, reviews automatic changes and conflicts, and opens the engine's
starting version (URL included). Conflict choices name version numbers and can change until Save;
Write my own starts from the editing version. Save stays blocked until choices are complete, never
offers parent deletion, creates Not Official, and leaves Official unchanged. Already-included
messages require equality with the descendant after applying the engine's overlay.

Unfinished combinations capture only the second-parent id and resolved field keys (64 KiB cap),
atomically with draft prose. Restore returns bounded, untrusted metadata; the screen's preview
reauthorizes it and computes conflicts once. Temporary failures retain the second parent and offer
Retry combination; confirmed unavailable second parents yield ordinary drafts with an explanation.
**Operator decision: do not retain drafts after the editing source is deleted.** Keep the existing
cascade; an editor still open explains a failed save and leaves text available for copying.

**Review fixes in #404:** resolved-origin checks for tracker targets, exact ARES origins/ports/path
prefixes, shared normalized URL parsing, signature-first PDF streaming and oversized-file 404.
`docker-compose.test.yml` now mounts a committed valid PDF; the wire happy path is mandatory.
The operator applied the one-line workflow change in
[`CI-PDF-FIXTURE-WORKFLOW-EDIT.md`](CI-PDF-FIXTURE-WORKFLOW-EDIT.md). CI passed with the fixture configured.

**Unavailable-parent follow-up:** save-as-new returns its own JSON 404 with
`unavailable: 'source' | 'secondParent'`, retaining the existing error message. Both parents are
rechecked under the plan lock, source first; deleted/unreadable versions are indistinguishable.
Editing access is checked immediately after refreshing the caller, before those reads; revoked
access plus a deleted source returns 403 without unavailable metadata. Rollback stays in the catch.
The client consumes that response with no parent probes. Unknown 404s retain provenance for retry;
only `secondParent` makes the live combination ordinary. Source deletion still removes its draft.
Validation after review corrections: types, lint, format, production build, **1,575 unit tests**,
**313 integration tests**, **396 wire tests + 4 existing SMTP skips**, and **113 browser tests
without retries** all passed. The wire tests assert the exact built-app JSON and source precedence
when both parents disappear during a plan-lock wait. Revoked access plus a deleted source returns
403 without unavailable metadata; cross-plan, stale and no-op errors also carry no marker. Endpoint
unit tests cover unreadable parents and ensure revoked access prevents parent re-reads.
Tracked test configuration was restored. No dependency or schema change.

Use an isolated stack with both a distinct project name and port: Codex uses `lesson3-codex-probe`,
`127.0.0.1:3103`. Claude uses a separate clone and stack. Never tear down another agent's stack.
Always fetch before comparing branches or commits.

**Small draft-to-Combine hint:** an ordinary restorable draft can name the highest numeric readable
newer readable same-plan version sharing a surviving readable ancestor, preferring a newer ingested
release and otherwise the highest numeric newer descendant of the draft's version (never a sibling teacher
version). After restoring and saving as a
numbered version, **Combine with {newer}** opens the existing review through `?combineWith=`. It
never starts Combine automatically. No migration, endpoint, frozen input or state-machine rewrite.
The full design was [dropped on 2026-10-25](archive/DESIGN-update-draft-2026-10-19.md); this hint is the
whole feature.

## Remaining work — latest operator order

1. #409/#411/#410/#413/#414 are merged. Release v0.98 at ca16830 is published and its bundle verified.
   The handoff update after the tag is documentation only; do not move the release tag.
2. Installing the release is a separate operational step. Codex has not deployed it on the Rock.
   Use the installation's documented deployment/update procedure so its Gotenberg sidecar updates too.
3. Next operational priority: validate installation, links, exports, permissions and backup/restore
   on an actual ARES machine, with the operator coordinating access and deployment.
4. **Phase 4 is dropped** (operator decision 2026-10-25): not planned, do not build. Both designs are
   in `docs/archive/` as records. The approved Save → Combine flow and its draft hint are the whole
   feature. Stable row identity is a separate deferred proposal with no assigned phase number.
5. Site-wide Standard/Advanced tools shipped in #419; subject-grade/personal overrides,
   connectivity and school networking still need separate proposals and approval (identity foundations
   shipped in #416). Ask ARES about ares.edu; Plan A+ and structural drafts remain deferred.

### Proposed UI follow-ups — B, then C (recorded 2026-10-20)

These are proposals and Codex recommendations retained at the operator's request, not implementation
approval. See [the dated decision record](DECISIONS.md#2026-10-20--proposed-manage-drafts-and-library-dropdowns)
for rationale and the choices to confirm before coding. B can now start from merged #419 once approved;
C follows in its own PR. #420 is separate. No new endpoints are planned.

- **B — personal work inside Manage → Lesson plans.** Move today's private draft rows/actions into
  `plans.drafts`, titled "My saved drafts"; show personal saved versions then drafts, even when empty,
  for people who can edit. Add personal versions for administrators before their management tools.
  Recommended: Subject Administrators get the same personal sections as Site Administrators, with
  only their existing administrative permissions. Personal panels remain everyday in Standard mode.
- With drafts present, default-open both `plans` and `plans.drafts` only when no explicit URL open
  state exists; respect deep links and deliberate closing. Show the draft count on the collapsed
  heading. Preserve expiry dates and all existing restore/action checks.
- Keep existing panel URLs: `plans.versions` remains the role-dependent versions/cleanup panel.
  Administrators' new personal-version panel needs its own id. Do not derive personal versions from
  deletable cleanup candidates; those exclude Official versions. Recommended, pending confirmation:
  include accessible authored Official versions and check actions separately. Personal work spans
  all subject-grades where it remains accessible; it never includes another user's drafts.
- **C — two labelled library dropdowns**, All subjects / All grades, from configured Subjects and
  SubjectGrades for signed-in users, including empty configured pairs. Recommended: narrow grades
  to the selected subject's configured pairs; on a user-initiated subject change reset an incompatible
  grade to All grades. Preserve explicit bookmarked filters, even when they yield no lessons.
- Recommended public behaviour: anonymous options come only from publicly visible Official lessons;
  do not expose the private configured taxonomy or widen its authenticated APIs. Grade order is numeric.
- Keep client-side filtering, search and `?subject=&grade=` URLs, including Back/Forward. Distinguish
  an empty curriculum selection (e.g. "No Biology lesson plans for Grade 8 yet.") from a search with
  no matches ("No lesson plans match your search."). These are suggested strings to approve.
- Each change needs unit/browser coverage of its new behaviour and existing role/privacy boundaries;
  update the Guide and USER_GUIDE. Add wire authorization coverage if implementation changes an
  endpoint or access rule. Keep each as a separate ready PR; no merge or deployment without approval.


### Separate proposal — Insert link beside each framework phase (2026-10-20)

The operator proposed an **Insert link** button beside Predict Phase, Observe Phase, Explain Phase,
Driving Question Board (DQB) Creation and Model Building Phase in the editor. Teacher-chosen links
would appear beneath the existing ARES resources in the corresponding Phase cell in Word/PDF,
as illustrated by the operator's screenshot. Recording requested; design and implementation approval
are still pending. This is separate from B/C; its place in the work order is not decided.

The button would know its target phase directly, removing the need to focus a prose field first.
Placement is straightforward; the full feature is a moderate data/export change because the existing
ARES resource recommendations are system-only. Proposed approach: keep them protected and store
teacher-added links separately. Define native storage, field-level permissions and the supported
ARES generator integration before coding; no schema or rendering mechanism has been selected.

The plan must cover versions, ordinary and Combine draft capture/restore, Combine conflict handling,
and correct phase placement in DOCX/PDF. Reuse the approved address/label validation and ARES/Kolibri
normalization. Agree the layout, link add/edit/remove behaviour and wording first; define migration
needs and prove export fidelity and authorization, including wire tests for any changed endpoint or
access rule. Do not change the current Insert link implementation as part of merely recording this idea.

Nonblocking #410 follow-ups: filter plans with an unlinked whole major > 1; recompute only affected
release descendants in id order and remove linear row lookups; consolidate re-ingest's history
reads; scope the migration integration test to its own plan and clean its user in finally; remove
impossible duplicate-major handling and duplicate release regexes. Add a system-written release
marker before any manual version-bump control ships. No extra cleanup is required for these two fixes.

### Wording approved by the operator

- #410 refusal: “One version changes content only an administrator can edit, and the other changes
  the resource links. These changes cannot be combined automatically. Open one version and copy
  across the text you need from the other.”
- Release hint: “There's a newer ARES release, version {newer}. To bring your changes onto it,
  save your draft as a version, then combine it with {newer}.”
- Descendant hint: “Version {newer} builds on version {source}. To bring your changes together,
  save your draft as a version, then combine it with {newer}.”
- Existing “Combine with {newer}” action stays unchanged. Implement these exact approved messages.

**Other deferred work from /simplify (2026-10-18), each its own change:** a `ConflictSides`
component for duplicated version-side markup; one module-level scope/whitelist table for
`captureFieldPath` and `applyCapture` in `lib/editRecovery/projection.ts`. The unavailable-parent
response is implemented in #405; the Combine state machine stays deferred with full direct draft
updates.

**Separate follow-ups:** #409 addresses the previously deferred ordinary-save deletion race.
Routine reads also load lineage; consider narrower projections
if plans reach hundreds of versions. Backfill batching is optional at much larger histories.
Lineage keeps the newest 2,000 ids and full windows conservatively use two-way comparison.

The strict row matching rule accepts all 95 current ARES plans (806 lessons). Refusals follow
administrator structural edits such as duplicated lessons or repeated/renamed phases. Recheck
future exports with the operator's `/tmp/ares-scan-tools/scan.py <folder of ARES JSON>`.

## Standing constraints

- Feature branch; no merge or deployment unless asked. Push and ready PR are authorized.
- Plan first for non-trivial work. All new screen wording was approved for phase 3b.
- Prove changes with types, lint, format, unit, integration, wire and browser checks on an isolated
  stack. Changed endpoints need wire-level authorization tests in the same PR.
- Credentials cannot push `.github/workflows/` changes; hand those to the operator.
- Next.js is 16.4.2 and Payload 3.91.0. Eight moderate dependency advisories remain; no high/critical.
- Read SPEC §5 and §6 for the canonical draft and Combine contracts. Search DECISIONS for the area
  touched; do not read it end to end.

## Handoff prompt

> Pick up Lesson3. Fetch; read AGENTS → CLAUDE → SPEC → this file and recent relevant DECISIONS.
> PR #432 is merged after green CI; v1.03 is tagged. Verify the release publisher's result and
> checksummed bundle before installation. It includes the Node 24.22.1 security patch, corrected
> ARES Education attribution, lesson filters, #431 taxonomy confirmation and the Mac trial guide.
> No deployment was performed in this release session; the Rock is operator-reported at v1.02.
> Next operational work: confirm backup-contact settings and run the workstation restore drill.
> Phase B is paused until test machines exist. Other deferred features remain unapproved.
> Use only an isolated lesson3-codex-probe stack for fixture-writing tests.
