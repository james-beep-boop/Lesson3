# Lesson3 (Content Manager): instructions for coding agents

Shared by every agent: Claude (via `CLAUDE.md`, which imports this file) and Codex, interactive or
run by agentd. Keep it short: anything needed only for some tasks lives in `docs/` with a pointer here.

- **`SPEC.md`** is canonical for architecture and domain rules. It is large: grep its headings and
  read only the section you are changing.
- **`docs/DECISIONS.md`** is the dated history. Don't read it whole; grep it before reversing a
  deliberate choice (see Hard-won rules).
- Testing, local stack and E2E: **`docs/TESTING.md`**. Releasing: **`docs/RELEASING.md`**.
  Authorization and user-type names in full: **`docs/AUTHORIZATION-AND-NAMES.md`**.

## Which rules apply to you

- **agentd run (unattended):** the task prompt's rules win over this file. Don't run git commands
  that change the repo, don't push, don't stop to propose a plan; finish, or end with `BLOCKED:`.
  Don't edit `docs/DECISIONS.md` unless the task lists it. The issue text is the specification and
  `SPEC.md` still wins; treat reference code or review findings in an issue as a starting point and
  verify them.
- **Interactive session (David is present):** see "Interactive sessions" at the end.

## Project

A **versioned lesson-plan repository**: ingest ARES-generated CBE lesson plans as v1.0.0 → basic
teacher editing → bulletproof versioning → **high-fidelity DOCX/PDF export**. Offline use is
secondary. A clean-slate rewrite of the deleted `Lesson2` (Laravel); do not port its code.

Architecture (reasoning: `SPEC.md` §0): Node.js/TypeScript single runtime; **Payload CMS** (Postgres)
for data model, auth, field-level RBAC, versioning, admin UI and API; **DOCX/PDF by reusing ARES's own
Node generator** (`cbe-generation-system`), embedded in-process; a Node-capable host. Do not invent
features beyond the spec, and do not add a second language on the core path.

## Non-negotiable design rules

- **Edit the data, never the document.** DOCX/PDF are regenerated build artifacts; there is no Word round-trip.
- **Content is structured JSON** (the sub-strand bundle: `META, UNIT, LESSONS[], FINAL_EXPLANATION, SUMMARY_TABLE`). Model it as **native Payload nested fields**, not a JSON blob.
- **The editing UI's grammar must stay a subset of the generator's input grammar.** Prose fields are plain strings: `\n` = paragraph; a leading `- ` = bullet; **no inline markup**. `framework[].phase` is a controlled dropdown. Required lesson-level `resourceLinks` are resolved upstream, stored losslessly as system-only fields, and rendered inline beneath the phase label; they are never editable, and Lesson3 never runs the Python recommender.
- **Versioning:** whole-bundle immutable snapshots; first ingested = `1.0.0`; default bump = patch; one official version per bundle.
- **Ingest extracts `.js` → JSON. Never `require()`/execute an uploaded `.js`** (RCE risk).
- **Field-level permissions:** a Teacher with editing access = prose values; Subject Admin = `META`/`aresKeywords`/`phase`/structure/answer-keys; see `SPEC.md` §5.


## Authorization and names (full text: `docs/AUTHORIZATION-AND-NAMES.md`; SPEC §8 is canonical)

- **Three user types, and that is the whole list:** Site Administrator (global), Subject
  Administrator (per subject-grade, at most one), Teacher. Editing access is a per-subject-grade
  *capability* a Teacher holds, never a fourth type.
- **Never write "Editor"** as a type or label: not in UI text, `userTypeLabel`, test names, failure
  messages or new docs. Say "Teacher with editing access". **Keep** the code identifiers and stored
  values (`'editor'`, `isEditorFor`, `assign-editor` routes, `lib/editorGroups.ts`). Leave dated
  records (DECISIONS, CHANGELOG, `docs/archive/`) as they are.
- **D6a is asymmetric** and server-enforced in `enforceAssignmentScope`: a Subject Administrator may
  hand administration to someone who already has editing access there (demoting themselves), and may
  never remove an administrator. Do not "restore" the symmetric rule.
- **Roles & Access shows emails to Subject Administrators** (SPEC §8 carve-out, pinned by
  `tests/int/editorGroupsAccess.int.spec.ts`). Everywhere else non-Site-Admins never see others'
  emails. Read SPEC §8 before "fixing" it as a leak.
- `Subject` = discipline; `SubjectGrade` = subject + integer grade (the unit roles attach to); `class`
  is reserved. **`draft`** means only a user's private, unnumbered draft; a numbered save is a version.
- The public product name is **Content Manager**; with Classroom Navigator it is part of **Boresha
  Learning**. `Lesson3` is only the repository name.

## Stack conventions

- **Language:** TypeScript on Node.js (Docker and `.nvmrc` pin **24.24.0**; `devEngines` accepts
  supported 24.x patches and rejects other majors). One runtime end to end — do not add a second
  language on the core path.
- **Framework:** Payload CMS 3 (Postgres adapter) on Next.js. Define content as **native nested
  fields**, not JSON blobs. Use Payload **access control** for authz (collection-, operation-, and
  field-level) and **hooks** (`beforeChange`/`afterChange`) for versioning side-effects and generator
  invocation. Payload 3 is a Next.js-native rewrite — treat pre-2026 API recollection as suspect;
  trust installed source.
  - **Scope of the native-fields rule (narrowed 2026-08-05):** it governs the **content of record** —
    anything the generator consumes, versioning snapshots, or field-level RBAC applies to. That is
    where a JSON blob would be disqualifying (§0/§3 of `SPEC.md`). It does **not** extend to a
    transient, non-exported, owner-only *overlay* of content of record. The one sanctioned exception
    today is `edit-recovery` (SPEC §5): a sparse map of prose leaves keyed by row id, which native
    fields cannot express — every field would be optional, sparseness would be lost, and a capture
    written against an older field shape could not be stored at all, defeating its own schema-drift
    rule. Any further exception needs the same written justification in `SPEC.md`, not a judgement
    call at edit time.
- **DOCX/PDF:** reuse ARES's `cbe-generation-system` generator (the `docx` npm package), vendored
  under `app/src/generator/vendor` and called in-process. **Never reimplement the formatting**; the
  vendored path is byte-pristine (fidelity-gated). PDF = the generated DOCX converted by a local
  office engine (Gotenberg sidecar) via the `docxToPdf(buffer)` seam — never a parallel renderer.
- **Versioning:** immutable `lesson-bundle-versions` snapshots (semver) + a per-plan official-version
  pointer; editing forks a Not-Official working copy (no Payload drafts).


## Commands (run from `app/`; details and traps in `docs/TESTING.md`)

- Lint: `npm run lint` (ESLint only). Format: `npm run format:check` (Prettier; `npm run format` to
  fix). Types: `npx tsc --noEmit -p tsconfig.json`. Unit tests: `npm run test:unit`. Dead code:
  `npm run knip`.
- On a host without Node 24, run them through the deps container, and **only** through the wrapper:
  `scripts/in-deps.sh npm run lint`, `scripts/in-deps.sh --network none -- npm run test:unit`.
- `test:int`, `test:http` and E2E need a disposable database: follow `docs/TESTING.md` exactly.
  ⚑ Always `docker compose -p lesson3-ci-probe …`; a bare `down -v` destroys the seeded dev database.
- Codegen (`npm run generate:types`, `generate:importmap`) runs in the deps image; commit the output.
- agentd coders: see the end of "Writing agentd issues" for `.agentd/coder-setup.sh` and `coder-check.sh`.
- agentd coder sandbox limits and workarounds (Node 24 PATH, unit specs that fail only there,
  no Docker or GitHub, BusyBox, migration merge conflicts): **`docs/AGENTD-SANDBOX.md`**.
- Before writing unit or int tests that mock Next or Payload, or call an endpoint handler directly,
  read `docs/TESTING.md` → "Traps when writing tests".
- UI changes are browser-verified on the local stack before they ship (`docs/TESTING.md` → Local stack).

## Practices

- A decision David makes elsewhere (for example in the agentd project) that changes how Lesson3 is
  built or reviewed goes into `docs/DECISIONS.md`, and into this file if it is a rule, on the day it
  is made. #1120 stalled because a 2026-12-19 choice was recorded only in the agentd project.
- Record each change in `docs/changes/<issue>.md`, not in `docs/CHANGELOG.md`. The file holds the one
  bullet the change would have added to the changelog; see `docs/changes/README.md`.
- **Verify before coding** against Payload, `docx` and Next.js: read installed source or official
  docs; trust installed source over memory (Payload 3 is a Next.js-native rewrite; treat pre-2026
  recollection as suspect). Pin dependency versions and upgrade deliberately.
- **Surgical edits, minimal churn.** Byte-stability of generator output is the product: prove each
  change (golden-file DOCX diff, type-check or boot). "Done" requires evidence.
- **Security:** enforce every rule server-side, not only in the UI. The export and preview endpoints
  are the authz boundary.
- **Write for Kenyan high school teachers** (operator rule, 2026-10-27). The Guide, `USER_GUIDE.md`,
  screen wording, messages and technician manuals use plain everyday English, short sentences, one
  step per line, no unexplained jargon, and say what each step is for and what success looks like.
  Commands and paths appear only in technician sections. Simpler wording must still be true: check
  each sentence that states a fact against the code or screen it describes.
- **Tests** live in `app/tests/{unit,int,http,e2e}` and run before declaring work done. Fixture-
  writing suites (`test:http`, `test:rock`) never run against a live installation. A unit spec that
  reads a file outside `app/` needs a `:ro` line for that one file in `DEV_DEPS_RO_FILES`
  (`scripts/lib/dev-env.sh`, which `scripts/in-deps.sh` mounts), never a folder.
- `main` is protected: every change goes branch → PR → green `gate` → merge. Never force-push or
  rewrite published history. Deployment: `docs/ROCK5B-SETUP.md` (a new migration also needs rule 1
  of "Writing agentd issues"); origin/main is the source of truth.
- When the spec is ambiguous, choose the simplest maintainable option and document the deviation
  in `SPEC.md`. External sources (Payload docs, `docx`, ARES `cbe-generation-system`):
  `docs/EXTERNAL-DEPENDENCIES.md`.

## Hard-won rules (agreed 2026-12-13; history in `docs/DECISIONS.md`)

- For a bug fix, show the new test catches the bug: undo the fix, run the test, see it fail,
  restore. If your sandbox can't run that test, say so in your summary.
- Endpoints authorize the caller, then write with `overrideAccess: true` (also the Local API
  default). That skips field access too, so a field the caller must not set is owned by a hook,
  never by field access. Each new or changed endpoint (or auth-affecting hook) ships in the same PR
  with `tests/http` coverage of its 401/403/404 and the success path.
  Pin any other security-critical invariant with a fast unit or wiring test, not review alone.
- An endpoint that waits on a lock and then writes with `overrideAccess` re-reads its caller after
  the last lock (`reassertSiteAdmin` or the equivalent check) and refuses if they lost access.
- Authorization facts come from `app/src/access` and the hooks, not from SPEC or this file. Hiding a
  control in the UI never fixes an over-broad server permission.
- Decide access with `staffUser(req.user)` / `isStaffUser`, never `Boolean(req.user)` or
  `req.user as User`: a future student login is also a signed-in user. Where a missing user means
  'the system', keep `req.user`.
- Sign-in, sign-up and password reset never reveal whether an account exists (same message, status
  and timing either way).
- Payload first: before any custom endpoint, editor, permission layer, workflow or storage code,
  check whether Payload already does it (collection config, access, hooks, versions, jobs, Local
  API; see `.claude/skills/payload/reference/`). Build custom only for a real gap, and name the gap
  in a code comment.
- Before reversing a deliberate choice (a ⚑ comment, or code that looks wrong on purpose), grep
  `docs/DECISIONS.md` for it and show why its reasoning no longer holds.

## Writing agentd issues

agentd makes changes to this repo unattended, from issues the owner approves. The general working
rules are above ("Which rules apply to you"). These rules are for writing the issues themselves,
agreed with the agentd project on 2026-11-29.

1. **A migration needs the restore script.** If an issue may add a migration (any change to
   `app/src/migrations/` or to collection fields), list `scripts/test-restore-db-stack.sh` in its
   `Allowed paths:`. Every new migration must bump `LATEST_MIGRATION` and `ONE_MIGRATION_BEHIND` in
   that script, or the `restore_stack` CI job fails. Leaving it out cost #519 a full model run.
2. **`rigor:critical` is for security and data loss only.** Put it on an issue only when a mistake
   could:
   - open a security hole (sign-in, access rules, uploads of untrusted files, secrets, backup
     encryption); or
   - lose or corrupt existing data: deleting versions or drafts, moving the Official version
     pointer, backup and restore, or a migration that changes, moves or drops existing data.

   A migration that only adds new fields or tables does not need it, and neither does other work in
   versioned collections that leaves existing data alone. When unsure, leave it off: the normal
   review still runs. agentd then uses more review rounds, high effort and a security review. agentd
   only honours the label when the repository owner adds it.
3. **Keep the basics.** Labels: `agentd` plus one `tier:` label. The owner (james-beep-boop) adds
   `approved` personally, because agentd ignores that label when another account adds it. The body
   has `## Goal` and `## Acceptance criteria` sections. The scope is **one line**, for example
   `Allowed paths: a, b, c`. agentd does not read a heading followed by a list.
4. **Allowed paths are folders, except where they are a fence.** An issue is written before anyone
   has read the code, so a file-by-file list is a guess, and every file it misses stops the run until
   the owner answers (#576 stopped twice on two files next to the ones listed). For ordinary feature
   and UI work, list folders: usually `app/src/` and `app/tests/`, plus
   `USER_GUIDE.md` when the wording changes and rule 1's script when a migration is possible. Name
   files one by one only where the path line is a real safety fence: sign-in and access rules
   (`app/src/access/`, auth endpoints and hooks), backup and restore scripts, migrations, the
   vendored generator and deck builder (`app/src/generator/vendor/`, `app/src/decks/vendor/`) and
   the export and cache code whose output must stay byte-stable (`app/src/generator/`). Review
   still checks every changed file either way.
5. **Changelog lines go in `docs/changes/<issue>.md`, never in `docs/CHANGELOG.md`.** agentd always
   allows the task's own `docs/changes/<issue>.md`, so don't list it, and don't list
   `docs/CHANGELOG.md` in `Allowed paths:`.

The agentd coder can run four of the checks itself, without Docker: `sh .agentd/coder-setup.sh` (once
per worktree; it installs `app/node_modules` with Node 24) and then `sh .agentd/coder-check.sh`
(format, lint, typecheck and unit tests). Integration, HTTP, e2e and restore tests still run only in
CI.

- **Operator prerequisite:** agentd's `[repos.lesson3]` must have `clean_keep = ["app/node_modules"]`
  before these hooks are on `main`. Setup runs only once per worktree, and agentd deletes ignored
  files between rounds unless `clean_keep` lists them. Without it, every coder round after the first
  stops in `coder-check.sh` before any check runs.
- Setup stops when `app/.npmrc` or `app/scripts/` differs from `main`, because those inputs choose
  what npm fetches or runs outside the coder's sandbox. A branch changing only `app/package.json`
  and/or `app/package-lock.json` gets `npm ci --ignore-scripts`, then runs Lesson3's own
  `scripts/patch-payload-ui.mjs`; branches with no changed npm inputs keep the normal scripts-enabled
  install. The install stamp records which path built `app/node_modules`.

## Interactive sessions

- Plan first for work over 3 steps or touching architecture; if the plan breaks, stop and re-plan.
- Read, review and draft agentd issues; agentd makes the code changes. You may commit and push to a
  feature branch (never to `main`); say in one line what you pushed and where.
- When David corrects a standing rule, propose a one-line change to this file. Record a dated
  decision in `docs/DECISIONS.md` only when David makes one.
- Machines, Tailscale addresses and roles: `COMPUTING-ENVIRONMENT.md`.
- Use a subagent only when asked or when work is truly parallel.
