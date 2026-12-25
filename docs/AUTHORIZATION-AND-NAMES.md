# Authorization model and user-type names

Moved from `CLAUDE.md` on 2026-12-13 so it is shared by every agent and loaded when needed. Content unchanged. SPEC §8 stays canonical; `AGENTS.md` keeps the short version.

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
`docs/archive/DESIGN-user-model-language-2026-07-29.md` and DECISIONS 2026-08-17.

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
| **Dated records: `docs/DECISIONS.md`, `docs/CHANGELOG.md`, superseded handoffs, `docs/archive/`, and the pre-rename design docs** | **Leave them.** ⚑ Do NOT "excise" history: those entries describe what the label WAS, and rewriting them makes the 2026-07-29 rename decision incomprehensible and the record false. `docs/archive/NEXT-SESSION-HISTORY-2026-06-TO-10.md` (the old handoff blocks, moved out of `docs/archive/NEXT-SESSION.md` on 2026-10-18) carries the standing caveat that older blocks say "Editor" because that is what it was called at the time. |

⚑ The public product name is **Content Manager**; with Classroom Navigator it is part of **Boresha
Learning**. `Lesson3` is only the repository name. (Operator decision 2026-12-24.) The sign-in page
uses the operator's wording: "Great lessons. Ready to teach." (DECISIONS 2026-12-13) and, since
2026-12-15, the lead line "Find, adapt, and download lesson plans and presentations for your
classroom." That lead line replaced the 2026-12-13 line, "Find, adapt, and download lesson plans,
presentations and quizzes for your classroom.", because Content Manager does not offer quizzes yet.
The 2026-12-13 wording had superseded the 2026-11-10 wording, "Good lessons. Ready to teach." and
"Find, adapt, and download lesson plans for your classroom." (DECISIONS 2026-11-10), which had
replaced the 2026-10-27 line "Find, edit and print lesson plans."; "adapt" keeps editing named.
`USER_GUIDE.md`, `/guide`, `README.md` and `AGENTS.md` follow the naming rule above. Treat a new
`Editor` label on a screen as a defect.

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

