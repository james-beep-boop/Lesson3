# ARES Lesson Plans (Lesson3) — AI Assistant Instructions

Loaded automatically by Claude Code at the start of every session.
The canonical specification is **`SPEC.md`** in this directory. **Read it before any architectural decision.**
**At the start of each session, also read `docs/DECISIONS.md`** — the committed record of build-time decisions and prior corrections (it's large; skim the newest entries and grep for the area you're touching).
Engineering conventions (stack, project layout, commands) live in **`AGENTS.md`** — this file holds AI operating rules and project-specific design law, not generic conventions.
For current state + what to work on next, start from **`docs/NEXT-SESSION.md`**.

---

## Project in one line

A **versioned lesson-plan repository**: ingest ARES-generated CBE lesson plans as v1.0.0 → basic teacher editing → bulletproof versioning → **high-fidelity DOCX/PDF export**. Offline use is secondary.

---

## Lineage

This is **Lesson3**, a clean-slate rewrite. The prior implementation (a Laravel 13 / Filament 5 app on DreamHost) lived in the **`Lesson2` repository**, which was deleted on 2026-11-26 as fully superseded. Do not port its code. Only the domain rules captured in `SPEC.md` carry over.

## Decided architecture

- **Node.js / TypeScript**, single runtime end to end.
- **Payload CMS** (MIT, Postgres) for data model, auth, **field-level RBAC**, **versioning**, admin UI, and API.
- **DOCX/PDF by reusing ARES's own Node generator** (`cbe-generation-system`: the `docx` npm package, `docx_kit.js`, `sections.js`), embedded in-process and called as `generateOne(dataObject)`.
- A **Node-capable host**, not DreamHost.

**Why:** ARES lesson plans are structured data, and high-fidelity DOCX is only achievable by reusing ARES's generator. Storing Markdown/HTML is lossy and disqualifying. Full reasoning: `SPEC.md` §0.

---

## Non-negotiable design rules

- **Edit the data, never the document.** DOCX/PDF are regenerated build artifacts; there is no Word round-trip.
- **Content is structured JSON** (the sub-strand bundle: `META, UNIT, LESSONS[], FINAL_EXPLANATION, SUMMARY_TABLE`). Model it as **native Payload nested fields**, not a JSON blob.
- **The editing UI's grammar must stay a subset of the generator's input grammar.** Prose fields are plain strings: `\n` = paragraph; a leading `- ` = bullet; **no inline markup**. `framework[].phase` is a controlled dropdown. Required lesson-level `resourceLinks` are resolved upstream, stored losslessly as system-only fields, and rendered inline beneath the phase label; they are never editable, and Lesson3 never runs the Python recommender.
- **Versioning:** whole-bundle immutable snapshots; first ingested = `1.0.0`; default bump = patch; one official version per bundle.
- **Ingest extracts `.js` → JSON. Never `require()`/execute an uploaded `.js`** (RCE risk).
- **Field-level permissions:** a Teacher with editing access = prose values; Subject Admin = `META`/`aresKeywords`/`phase`/structure/answer-keys; see `SPEC.md` §5.

---

## Authorization model

**Three user types**, and editing access is a *capability* a Teacher holds — never a fourth type:

- **Site Administrator** (global) — everything.
- **Subject Administrator** (per subject-grade, ≤1) — structural edits, admin-only fields, mark
  official, and grant/revoke **editing access** within that subject-grade. ⚑ **D6a IS ASYMMETRIC**
  (operator decisions 2026-08-16 and **amended 2026-08-19**; SPEC §8 is canonical): they **may hand
  administration over** to somebody who *already* holds editing access in that subject-grade — which,
  given ≤1 and the auto-demote cascade, demotes the actor in the same transaction — and they **may not
  remove** an administrator, their own row included. Vacating is Site-Admin-only, and a Site
  Administrator is the only route back. Enforced server-side in `enforceAssignmentScope`, covering the
  generic `PATCH /api/users/:id` and not only the dedicated routes; forward-only, so grants written
  under either previous behaviour stay valid. ⚑ **Do not "restore" the symmetric rule** on the strength
  of an older comment — the reasoning for the split is in SPEC §8 and DECISIONS 2026-08-20.
  Assignment rows carry system-written `grantedBy`/`grantedAt` so an irreversible handover has an
  answer in the data; a null means *unknown*, never *nobody*.
- **Teacher** (default) — view/export. **May additionally hold editing access** for one or more
  subject-grades, which permits editing prose field values there.

⚑ **THERE IS NO EDITOR USER TYPE. There are three types, and that is the whole list.** A teacher who
can edit is a **Teacher with editing access** — editing access is a per-subject-grade *capability*, not
an account class. `userTypeLabel` returns only `Site administrator`, `Subject-grade administrator`,
`Teacher`; there is no fourth branch to add. SPEC §8 is canonical; the reasoning is
`docs/DESIGN-user-model-language-2026-07-29.md` and DECISIONS 2026-08-17.

⚑ **KEEP THE IMPLEMENTATION IDENTIFIERS.** The stored assignment value `'editor'`, `isEditorFor`,
`assignEditorEndpoint`, `assign-editor`/`unassign-editor`, `lib/editorGroups.ts`, `editorPicks`,
`applyEditorFieldSplit` and similar are internal names for that capability — renaming them buys nothing
and breaks a stored enum, a URL and a migration. What must never appear is an **Editor** *account type*.

⚑ **WHERE THE WORD MAY AND MAY NOT APPEAR.** Get this wrong in either direction and it costs work:

| Context | Rule |
|---|---|
| UI text, a type label, `userTypeLabel` | **Never.** Say "Teacher with editing access". |
| New prose in SPEC, design docs, READMEs, the Guide | **Never**, except to state this prohibition. |
| **Test names and failure messages** | **Never** — these are prose someone reads under pressure. A loop printing a fixture key produced "refuses a editor writing it" (2026-08-21). |
| Code identifiers, stored values, routes | **Keep.** See above. |
| Stating the rule (here, SPEC §8, a design doc's ⚑) | **Allowed** — naming the banned thing is how the ban is legible. |
| **Dated records: `docs/DECISIONS.md`, `docs/CHANGELOG.md`, superseded handoffs, `docs/archive/`, and the pre-rename design docs** | **Leave them.** ⚑ Do NOT "excise" history: those entries describe what the label WAS, and rewriting them makes the 2026-07-29 rename decision incomprehensible and the record false. `docs/archive/NEXT-SESSION-HISTORY-2026-06-TO-10.md` (the old handoff blocks, moved out of `docs/NEXT-SESSION.md` on 2026-10-18) carries the standing caveat that older blocks say "Editor" because that is what it was called at the time. |

⚑ **The public product name is ARES Lesson Plans** (operator decision 2026-10-27: it superseded
"Lesson Plan Editor" because most teachers come to find and print, not to edit). The sign-in page's
wording is the approved 2026-11-10 interface refinement: "Good lessons. Ready to teach." and "Find,
adapt, and download lesson plans for your classroom." It replaced the 2026-10-27 line "Find, edit and
print lesson plans."; "adapt" keeps editing named (see DECISIONS 2026-11-10). `Lesson3` is only the repository
name. With "Editor" gone from the product name, the user-facing surface is clean again and must stay
that way: `USER_GUIDE.md`, `/guide`, `README.md` and `AGENTS.md` do not use the word as a name or a
type, and no `Editor` string literal reaches a screen. Treat a new occurrence as a defect.

`Subject` = academic discipline only. `SubjectGrade` = subject + **integer** grade; the unit roles attach to (display "Grade N"). Per-subject-grade scoping lives in Payload access functions. Promoting a Subject Admin auto-demotes the prior one — to a Teacher with editing access for that subject-grade — in one transaction. `class` is reserved — the entity is always `SubjectGrade`. **`draft` has one meaning** (SPEC §5/§13,
operator decision 2026-10-17, superseding the earlier reservation): a user's private, *unnumbered*
draft — edit recovery's user-facing name ("Save as draft", "Your drafts"). A numbered save is a
*version* and is never called a draft. Internal names (`edit-recovery`, `/recovery`, "capture") stay. Non–Site-Admins never see others' emails —
**with one carve-out (SPEC §8, amended 2026-08-02): Manage → Roles & Access shows addresses to Subject
Administrators too**, so an administrator can tell two identical display names apart before granting or
revoking editing access. `emailReadAccess` is unchanged (Site-Admin-or-self), so every other surface
still withholds them; the carve-out is one trusted projection (`lib/editorGroups.ts`). ⚑ Read SPEC §8
before "fixing" it as a leak — it is a deliberate operator decision with a per-role test
(`tests/int/editorGroupsAccess.int.spec.ts`).

---

## Knowledge currency

Node/Payload move fast. Before implementing against Payload, the `docx` package, or Next.js:

1. Read installed package source / official docs; **trust installed source over memory.**
2. **Pin versions; upgrade deliberately**, not on the weekly release train.
3. Treat any pre-2026 recollection of Payload APIs as suspect — Payload 3 is a Next.js-native rewrite.

References: `payloadcms.com/docs`, the `docx` npm package, and the ARES `cbe-generation-system` repo (`docs/EXTERNAL-DEPENDENCIES.md`).

---

## Working agreements

agentd commits and pushes code changes on the path to `main`, from an owner-approved issue with the
`agentd` label, a goal, acceptance criteria, and an `Allowed paths:` line. Interactive planning
sessions read, review, and draft those issues; they do not commit, push, or run Docker.
- Commit freely on a working branch. Pushing to a feature branch is pre-authorised.
- `main` is a protected branch (operator decision 2026-11-25, keeping protection that was found
  re-enabled): every change, docs-only included, goes branch → PR → green `gate` → merge. A direct
  push to `main` is rejected with GH006. Never force-push. Never rewrite published history.
- Tell the operator what was pushed and where, in one line, after pushing.
- The deployment is a demo server; the 2026-10-14 decision to remove branch protection for speed is
  superseded by the line above.
- When in doubt, check `SPEC.md`; if still ambiguous, choose the simplest maintainable option and document the deviation there.
- Do not invent features beyond the spec.
- Keep the system single-runtime — do not re-introduce a second language on the core path.

---

## Working process

- **Plan first for non-trivial work.** Any task >3 steps or touching architecture: propose a plan before editing. If the plan breaks, stop and re-plan — don't improvise forward.
- **Verify, never assume.** Prove each change: golden-file DOCX diff (regenerate → diff vs approved, everything-except-resources), type-check, or boot. "Done" requires evidence.
- **Surgical edits.** Change only what the task needs. Byte-stability is the product — minimize churn; don't refactor stable code in passing.
- **Elegance at design time, minimal churn at edit time.** Get the approach right in the plan so you don't rip things out later.
- **Inline by default.** Research/analysis happens in this context; spin up a subagent only when explicitly asked or when work is truly parallel.
- **Every custom endpoint ships with wire-level authz tests.** A new/changed endpoint (or auth-affecting hook) lands with `tests/http` coverage of its 401/403/404 (+ the happy path) in the same PR. The endpoints authorize with the caller's access and then write via `overrideAccess: true` — that pattern is only as safe as the test that proves the gate runs first. This is the standing guard the 2026-07-04 audit asked for (it could not be automated structurally). Same rule for a security-critical invariant: pin it with a fast unit/wiring test, not review alone.
- **Record corrections.** When I get something wrong and you correct me, I log the lesson to `docs/DECISIONS.md` and review it at the start of each session.
