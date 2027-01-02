# Content Manager — Specification

**Public application name:** Content Manager. With Classroom Navigator it is part of Boresha
Learning. `Lesson3` is only the repository name.

> Canonical reference for the build. All architectural decisions and clarifications agreed during design are recorded here. Code must conform to this spec.
>
> **Clean-slate rewrite (Lesson3, June 2026).** This project supersedes the **Lesson2** project (Laravel 13 / Filament 5 on DreamHost), whose repository was deleted on 2026-11-26 as fully superseded. Nothing is carried over from it except the domain rules captured here.

---

## 0. Why this exists (and why it's a rewrite)

The Lesson2 build stored lesson plans as **Markdown** and generated DOCX/PDF with PhpWord/dompdf. Evaluating real ARES content proved that model wrong on its central requirement.

The decisive facts:

1. **ARES lesson plans are structured data, not documents.** Each sub-strand is a rich nested object that the ARES generation system (`cbe-generation-system`) renders into **three** Word files via the Node `docx` library. The data — not the DOCX — is the source of truth.
2. **High-fidelity DOCX is only achievable by reusing ARES's own generator.** A 5,000-word lesson is ~40 tables with merged cells, exemplars, and rubrics. Markdown/HTML→DOCX (Pandoc, PhpWord, BookStack) cannot reproduce it. The fidelity the stakeholder approves lives in ARES's `docx_kit.js` / `sections.js`.
3. **Storing Markdown/HTML is therefore lossy and disqualifying.**

**Conclusion:** keep content as structured JSON, edit the data (not the document), version the data, and regenerate DOCX by calling ARES's generator. Because the generator is Node, the whole app is Node — one runtime, no cross-language seam on the core value path.

---

## 1. Product, in one paragraph

A **versioned lesson-plan repository**. ARES-generated CBE lesson plans are uploaded/imported as version **1.0.0 Official**. Later edits create retained, immutable versions. Exactly one version per lesson plan is **Official** at a time. A signed-in teacher can view and export it as **high-fidelity DOCX and PDF**. Editing access in the subject-grade gives access to other retained versions (§8). An optional public-discovery mode distributes deliberately published Official lesson plans without login; local school installations can disable that entire surface and run the authenticated service with no internet dependency. Running on offline local servers is a **secondary** goal, not a primary constraint.

Non-goals: not an LMS, not an offline content-distribution platform (Kolibri/RACHEL serve that need), not a Word round-trip editor.

---

## 2. Architecture (decided)

| Layer | Choice |
|---|---|
| Runtime | **Node.js / TypeScript** (single runtime, end to end) |
| App framework / backend | **Payload CMS** (MIT) — data model, auth, RBAC, versioning, admin UI, REST/GraphQL API |
| Database | **PostgreSQL** (Payload's recommended production adapter) |
| DOCX/PDF generation | **Reuse ARES's `cbe-generation-system`** (the `docx` npm package; `docx_kit.js`, `sections.js`, `build_docs.js`), embedded in-process |
| Editing UI (phase 1) | **Payload admin edit screen** with field-level access control |
| Editing UI (phase 2, only if needed) | Custom React editor on Payload's API |
| Hosting | A **Node-capable host** (cloud VPS now; a local Node box for offline later) |

**Why Payload + embedded generator:** the generator is the irreducible Node component and the product's whole reason for existing. Wrapping it in a Node app keeps everything in one runtime — `generateOne(dataObject)` is an in-process call, no second service, no PHP↔Node serialization. Payload then supplies, already-built-and-debugged, the parts we would otherwise hand-write: auth, users, **field-level RBAC**, **content versioning**, admin UI, API, media, migrations, and hooks. The custom remainder (editor UX, live preview, generator glue) is the same in any framework — so Payload removes plumbing rather than adding work.

**Maturity caveat (managed):** Payload 3 is young, Next.js-coupled, and ships weekly. We **pin the version and upgrade deliberately** — this is how we reconcile "reuse debugged code" with "stable and trouble-free."

### Two application surfaces (decided 2026-06-14)

The product has **two front-ends over one Payload backend** (one runtime, one auth, one access layer):

1. **The App** — a unified, role-aware front-of-house frontend (`app/src/app/(frontend)`) that **all users log into**, built on Payload's API + auth. It is the home for everything **common to all users**: browse/search lesson plans, view readable versions, export/print, **email a document**, **internal messaging + notifications**, **translation** (e.g. Swahili), and **AI features** (summaries, etc.). Per the §13 minimal-UI principle it shows each user only what they can do. **Teachers without an administrative role or editing access — the majority — live entirely here** (they are intentionally excluded from Manage and from `/admin`). It also holds **Manage** (`/manage`, issue 1116): user, role and taxonomy management, uploads, cleanup and system settings, for the people who can edit or administer.
2. **Payload `/admin`** — the **editors**: the lesson plan editor and the presentation editor (`/admin/collections/lesson-bundle-versions/…`, `/admin/collections/deck-versions/…`), where structured editing and saving new versions happen. Nothing else is drawn there: `/admin` itself redirects to `/manage` with its query kept, and Payload's account page (`/admin/account`) redirects to `/`.

Rationale: the common features above are *product* features every user needs; giving teachers a separate app would force duplicating them (or making teachers with editing access switch apps). One shared App + an admin back-office avoids that. This **resolves the former "editing placement" open decision** (start in `/admin`; a custom editing UI may later move into the App — SPEC §5 Phase 2) and confirms the §10 workflows as in-scope. It is a **Phase-2+ track** that does not block current `/admin` editing/publishing work.

### Deployment modes and public discovery (decided 2026-08-12)

The authenticated App above is present everywhere. A separate public-discovery surface is an
**explicit opt-in deployment feature**, not something inferred from `SERVER_URL` (which remains the
public-security-posture switch in §11/OPS). Its detailed design is
`docs/DESIGN-public-library.md`.

- `/login` remains the normal unauthenticated entry. An enabled internet deployment adds one
  secondary **Explore free lesson plans** action to `/explore`; it does not replace the restrained
  sign-in page. A shared public lesson URL opens that lesson directly.
- A disabled/offline installation renders no Explore action and returns 404 from every public browse,
  lesson, metadata and artifact route. This is enforced server-side; hiding UI is not the boundary.
- The public experience is **mobile-first** (360–390 px phones are the primary constraint) while
  expanding cleanly on laptops. It exposes only deliberately public Lesson Plans through their
  current Official pointer—never arbitrary version ids and never general anonymous collection read.
- Public visibility and Official status are independent. Approval does not silently publish, and
  publication cannot expose a non-Official version.

### Open decisions (not yet made)
- **Exact host** for production and for the offline box.
- **App build sequencing** — recommended first slice is the teacher-critical path (browse → view → export), then messaging → email → AI/translation.

---

## 3. Content model

The unit of content is a **sub-strand bundle** — one structured object that generates the Word documents. This is the natural grain of ARES content (e.g. Biology Grade 10, sub-strand 1.4 "Chemicals of Life").

```
Sub-strand bundle
├── META                 # subject, grade, substrand_id/name, doc titles, file prefix, column labels
├── UNIT                 # sub-strand overview (may be empty for some sub-strands)
├── LESSONS[]            # ordered lessons
│   ├── number, title, duration, substrand, aresKeywords
│   ├── slo { purpose, knowledge, skills, attitudes, keyInquiry, purposeInStoryline, safetyNotes }
│   ├── overview
│   ├── resourceLinks    # required map: predict / observe / explain / dqb / model
│   │   └── each { video, reading, fallback_search_url }
│   ├── framework[]      # ordered instructional phases (Predict / Observe / Explain / DQB / Model Building …)
│   │   └── { phase, learnerExperience, teacherMoves, sensemakingStrategy, formativeAssessment }
│   ├── teacherReflection
│   └── summaryTablePrompt { observed, learned, explained }
├── FINAL_EXPLANATION    # { subjectLabel, instructions, sections[{title, prompt, exemplar}], rubric[{criterion, excellent, proficient, developing, belowExpectations}] }
└── SUMMARY_TABLE        # { subStrand, drivingQuestion, lessons[{number, title, observed, learned, explained}] }
```

Authoritative Lesson3 upload schema: `app/src/ingest/ares-contract.schema.json`, aligned to the
current generated ARES JSON artifacts (see `docs/EXTERNAL-DEPENDENCIES.md`).

**Contract revisions.** Lesson3 accepts ARES revisions R0 (1.0.0), R1 (1.1.0), R2 (1.2.0) and R3 (1.3.0).
Lesson3 keeps **one schema file per accepted revision** and checks each upload against the revision
its own `schemaVersion` names. `ares-contract.schema.json` is R3, copied byte for byte from
`markknit/cbe-generation-system` commit `269c24446`. The frozen schemas are
`ares-contract-1.0.0.schema.json`, `ares-contract-1.1.0.schema.json` and
`ares-contract-1.2.0.schema.json`. **R1** adds one required
rubric-row key, `belowExpectations`
(Kenya's CBE scale has four levels: Exceeds (4) = `excellent`, Meets (3) = `proficient`, Approaches (2) =
`developing`, Below (1) = `belowExpectations`; the old keys keep their names). A plan stored under 1.0.0 is
kept with its original three levels and prints a blank fourth column. A missing fourth level
exports as `""`, which keeps the same release fingerprint.

**R2** adds `META.unitId` for the whole sub-strand and a distinct `LESSONS[].lessonId` for every
lesson. Lesson3 stores the unit ID on the plan and records the verified IDs on each applicable
saved version and lesson row. Saving a version carries forward the IDs of its source rows, including
reordered rows. New rows have no upstream ID.

**R3** adds `META.documents`, a system-only group of permanent ARES document IDs.
`LessonSequence` is required in R3. `FinalExplanation`, `FinalExplanationTeacherKey`,
`SummaryTable`, `StudentSummaryTable` and `CompactTeacherGuide` are optional. Document IDs must be unique within a file: no two documents may share one, and none may equal the unit or a lesson ID. Upload refuses a file that repeats one (issue 1176).
A document ID never moves to another plan or another kind. The same document of the same plan uses
its ID across versions, including after Replace (issue 1479). These IDs are hidden
from the editing form and ordinary reads. A save keeps the IDs from its base version, which also
supplies the IDs when a private draft is resumed. The JSON export writes 1.3.0 with the recorded
document IDs when the unit and every lesson have verified IDs. Only a Site Administrator or the
Subject Administrator for the plan's subject-grade can download that file. With verified unit and
lesson IDs alone, the JSON export writes 1.2.0. Otherwise it writes 1.1.0. The Word and PDF files carry
their own document ID (§9). Document IDs are identity, not content (issue 1177): like unit and lesson
IDs they are outside the release fingerprint, and an upload that matches a saved release without
document IDs adds the file's IDs to that version (§7, Release identity and age). That is the only write
an upload makes to an existing version's document IDs. Versions people saved from it earlier keep none.

**Generates up to six documents per bundle**, in Word and PDF. Every bundle produces the Lesson Plan (`*_CBE_LessonSequence`), the Compact Teacher Guide (`*_CompactTeacherGuide`) and the Student Summary Table (`*_StudentSummaryTable`). The guide opens with a unit overview and starts each lesson on a fresh page. The student table lists the lessons and leaves three columns blank for learners to fill. `FINAL_EXPLANATION` supplies both its student document (`*_FinalExplanation`) and the corresponding marking key (`*_FinalExplanation_TeacherKey`). `SUMMARY_TABLE` supplies the filled Summary Table (`*_SummaryTable`). All regenerate from the one bundle.

**The teacher key follows the plan's existing read access (decided 2026-10-06):** anyone who can read and export a plan can export its key, it travels in the whole-zip downloads and in email-a-doc, and it is labelled "Teacher Key" (shortened from "Teacher key — not for students" on 2026-12-05, issue 621; the Guide still says the key holds the exemplar answers and is not for students). Any future public library must **never** serve it (allowlist public deliverables rather than denying the key). Before this split (to 2026-10-06) the single Final Explanation was titled "Student Assessment Document" yet printed the exemplars.

**Final Explanation and filled Summary Table content are optional (confirmed 2026-06-26).** The generator skips the corresponding documents when those groups are empty. Ingest flags missing groups with an informational note. The Lesson Plan still has a completeness check (`validateGeneratable`). See `docs/DECISIONS.md` 2026-06-26.

### Modeling rules
- Model the bundle as **native Payload nested fields** (groups/arrays), **not a JSON blob** — native fields are what unlock free per-field validation, field-level access control, and versioning. A blob forfeits the reuse Payload is chosen for.
- **Handout drawings** (§5) use a system-only text field containing one figure's JSON, like slide figures. The builder owns the six families' open-ended `spec` grammar and the shape primitives, so native fields cannot represent a figure losslessly. Handout sections, text, table cells and cards still use native rows and fields. A system-only layout field records the uploaded key order and which arrays were empty, so rereading native rows reproduces the file including optional fields.
- **Canonical production interchange and storage format is JSON.** ARES `.js` data modules are
  authoring inputs, not complete Lesson3 uploads unless they already contain the same mandatory 1.0.0
  fields. Any supported development extraction path must still produce and validate the complete JSON
  contract; uploaded code is never executed.
- **`summaryTablePrompt` (in `LESSONS`) and `SUMMARY_TABLE.lessons` are distinct content** serving different documents — not duplicates. Both are edited; label each by the document it feeds.
- **Worldwide identity (2026-10-19, extended 2026-10-29 and 2026-12-03).** The list in
  `lib/identity/collectionClasses.ts` classifies every collection.
  - **Shared.** Users, lesson plans, lesson plan versions, decks, deck versions, supporting files,
    messages, discussion topics and replies carry a UUID `uid`. Every saved version can be shared,
    whether it is Official or a teacher's saved candidate. Sync between schools is future work.
  - **Local.** Favourites, private drafts, discussion participation, notes for later and Payload's own
    records stay on the school installation.
  - **Reference.** Subjects use their name. Subject-grades use the subject name and integer grade.
  - `uid` is generated on create by a field hook — never accepted from a caller, trusted writers
    included — and never changes; the database enforces NOT NULL and UNIQUE. A person's `uid` is read
    like their email (themselves and Site Administrators); a plan's or version's by anyone who can read it.
  - `releaseFingerprint` is `ares-content-v1:sha256:<hex>` over fixed, frozen normalisation rules
    (`lib/identity/releaseFingerprint.ts`, pinned by test vectors), so two schools uploading the same
    release agree it is the same version. Only ingest sets it (through the request context); a
    teacher's save copies release content but never the fingerprint. A rule change is a new format.
    The one exception is leaving out document IDs (issue 1177). It changes no fingerprint of a bundle
    without them, and a migration recomputed the stored fingerprints that had them, with every
    ancestry key and every version in Recently deleted that repeated one.
  - All of these are identity, not content: `DROP_KEYS` keeps them out of copies and "no changes"
    comparisons.
  - The installation id lives with the site settings, shows on Manage → System, survives a restore of
    the school's own backup, and must be replaced (`scripts/reset-installation-id.ts`) when a prepared
    database is copied to set up another school (OPS). The identity reset clears the previous
    school's retained names of deleted accounts.
  - Shared records store the school that created them in `originInstallation`. The system stamps it
    on create and fails the create if the installation id cannot be read. A person's origin is read
    like their uid. The two series parents use natural keys and have no origin field. A lesson plan
    uses the subject-grade and sub-strand. A deck adds the lesson number.
  - Alongside the local `sourceVersion`, `mergedFrom` and `lineage`, a lesson plan version records
    `sourceVersionKey`, `mergedFromKey` and `lineageKeys`, aligned
    index-for-index with `lineage` (same order, same cap). A key is the ancestor's release fingerprint
    if it has one, else its uid; `local:<installation>:<serial>` names an ancestor deleted before keys
    existed. Keys are plain text, so they survive the ancestor's deletion. Combine still finds its base
    by local ids; switching it to keys is later work (`lib/identity/ancestorKey.ts`).
  - A deck version can have one parent. On create it records the parent's release fingerprint
    or uid in `sourceVersionKey`. Its `lineageKeys`
    append that key to the parent's list and keep the newest 2,000 entries, oldest first. These text
    keys survive deletion. The migration recovers the surviving chain and uses uids for historical
    deck imports whose original upload JSON is unavailable.
  - New deck imports carry an `ares-deck-v1:sha256:<hex>` fingerprint over the original deck spec
    and teacher-aids JSON. The canonical input uses explicit null for a missing aids file. The same
    spec with and without aids therefore yields different fingerprints. V1 is frozen and any new
    rules need a new format. The one exception is leaving out document IDs (issue 1201), which changes
    no fingerprint of files without them. The upload's change detector is separate. A confirmed replacement
    keeps the local deck, its uid and every version a person saved (issue 772). Replace creates a
    new 1.0.0 in a new round with its own fingerprint and the old Official as its source; Add as a
    new version creates the next whole version. Nothing is deleted locally, so copies already
    shared with other schools are unaffected.
  - A supporting file records `contentHash` as `sha256:<hex>` of the stored bytes whenever its
    file is uploaded or replaced. Schools can use it to recognise identical bytes they already
    have. Files uploaded before this change may retain a null hash.
  - A supporting file from ARES also records its `documentId` (issue 1215), read from the file at
    import. It is system-only: no request can set it, and only the import supplies it. The Word file
    and its PDF share the ID. The database allows one file for each document ID and file type. Files
    stored before this change keep an empty ID.
  - The copy reset replaces the installation id, all shared uids and origins, and every local or UUID
    ancestry key in one transaction (`lib/identity/resetIdentity.ts`). Each distinct old key maps once,
    including an ancestor whose row is gone. Release fingerprints and supporting-file hashes stay.
    It refuses while any other client is connected to the database.

### ARES resource links (mandatory lesson data; resolved upstream)

The definitive 1.0.0 JSON contract includes **`LESSONS[].resourceLinks`**. It is required for every
lesson and has exactly five buckets: `predict`, `observe`, `explain`, `dqb`, and `model`. Each bucket
contains `video`, `reading`, and `fallback_search_url`; a video/reading value is either a complete
resource record or `null` when ARES found no recommendation. A resource record preserves ARES's full
metadata: `title`, `source`, `content_type`, `direct_url`, `search_url`, `search_terms`,
`exact_search_url`, `has_transcript`, and `tier`.

⚑ **A `null` slot is stored as an empty group, and means `null` on export (2026-10-05).** ARES emits
`video: null` / `reading: null` whenever its relevance matcher finds nothing suitable (upstream
`DESIGN_link_selection_v2.md` §4.8; 54 of the 95 current Grade 10/11 files carry some). Payload cannot
persist a `null` group (it throws on write → HTTP 500), so ingest stores an empty group and the export
adapter restores `null`; the JSON the generator receives is identical to what ARES wrote. The empty
group is an internal storage form only: an uploaded `{}` or partially populated record is still a
contract violation (`isEmptyResourceGroup` in `ingest/resourceLinks.ts` is deliberately strict).
Rendered, a null slot is one short line, "No video" or "No reading" ("No ARES resource" when both are
missing), which opens the search in `fallback_search_url`.
See DECISIONS 2026-10-05.

ARES resolves these links before it writes the downstream JSON artifact. Lesson3 **does not run** the
Python recommender or its SQLite index at upload or render time. It strictly validates the supplied
map, stores it losslessly as system-only native Payload fields on each immutable version, and renders
the stored links. Only `http` and `https` URL schemes may become document hyperlinks.

The lesson-level map must not be normalized into `framework[]`: framework phase rows may repeat or omit
a canonical phase, while `resourceLinks` still carries all five buckets. The former optional
`framework[].resources` seam and separate Resource-column plan are retired by the clean-slate 2026-07-19
cutover.

---

## 4. The generator contract (fidelity rules)

DOCX fidelity is owned entirely by ARES's generator. Editing must stay within its input grammar. From `docx_kit.js`:

- Every content field is a **plain string**.
- `\n` → a new paragraph.
- A line beginning with **`- ` or `• `** → a bullet (the generator adds its own marker).
- **No inline markup** is parsed (`**bold**`, `*italic*`, `>`, `#` render literally). All styling, colours, and numbering are applied by the generator, never from content. **One exception, in the fields upstream parses tables in** — Final Explanation `instructions`, `sections[].prompt` and `.exemplar`; lesson `overview`; and the four framework fields `learnerExperience`, `teacherMoves`, `sensemakingStrategy`, `formativeAssessment`: **two or more consecutive** lines that begin with `|` are rendered as a real **table** (`| a | b |` rows; a separator row such as `|---|---|` is ignored; the first row is the header). A single `|` line is ordinary text (it is usually maths, `|x| = 3`) — which also means a header-only table (one row, no body) prints literally. In `instructions`, `prompt`, `exemplar` and `overview` the table is drawn in place; in a framework column it is too wide for the cell, so upstream leaves a `(table below)` pointer there and prints the table full-width in a row of its own under that phase. Nothing else about the grammar changes, editing stays plain strings, and no table-editing UI exists. In any of those fields that contains a table, a parenthesized `(https://…)` stays visible text rather than a clickable link (the table wins). (Before the 2026-10 re-pins only `prompt` and `exemplar` were table-capable; `tests/unit/vendorProvenance.spec.ts` pins the list and upstream's table rule.)
  In the teacher key, a question with a table stands above its answer instead of beside it.
- **Raised and lowered characters:** typed forms such as `2^(1/2)` and `x_A`, and characters such as `⁻⁴` and `₂`, are
  printed as ordinary characters, raised or lowered (upstream's `notation.js`). The stored text does not change.
  A parenthesized address is left as it is, so `(https://…?x_axis=4)` can be read and typed, except in a field
  with a table. A raised or lowered character in an address is printed in its coded form (`%E2%82%82` for `₂`).
- **Broken characters** (U+FFFD, or half of an emoji) are left out when a file is made, because upstream refuses to
  write them. The stored text does not change, and no save or download stops (issue 1284).
- The required lesson-level **ARES resource links** are read from stored `resourceLinks` (see §3) and
  rendered beneath the phase label inside Section C's first cell, or in a full-width row under a phase with
  little text. There is no separate Resource column, no live Python/SQLite lookup, and no user-editable resource field.
  An ARES link is printed in the one form upstream's `ares_links.js` gives it; a stored link without such a form is
  printed as it is. A link that ARES rated a partial match has the note "Related topic: not an exact match for this
  lesson.", found by lesson ID, phase and title, so a plan without lesson IDs has no such notes.
- **`framework[].phase` is a controlled vocabulary** — phase names drive colour-coding and resource lookup; an unknown phase silently degrades output. Phase is a fixed dropdown, never free text.
- **Document attribution (three levels since issue 1165; supersedes the full block in every document):**
  the text is Mark's, in `generator/config/attribution.yaml`, and his generator places it. The Lesson Sequence
  has a short header under its title. Every lesson plan document has one line as its page footer, on
  every page: the Lesson Sequence, Final Explanation, teacher key, Summary Table, Compact Teacher Guide and
  Student Summary Table. The presentation's title and last shown slides and every teacher aid page
  have the same credits. The names are the links. No web
  address is printed. The licence the final text names is **CC BY-NC-SA 4.0**.
  - **`mode: draft | final` in that file is the only switch.** Lesson3 follows upstream's value, `draft` until
    teachers sign off: the text then says "DRAFT for teacher review and pilot use in SeaVuria and ARES
    partner schools only" and grants no licence. Neither text is written in code. The value is part of both render versions, so after a switch and a
    restart every cached file is rebuilt. Any other change to the file must accompany a bump of both.
  - PDF inherits the text from DOCX; it is never a PDF-only overlay and never repeated prose in lesson
    content. The year is a **fixed, configured copyright year** (2026 for this release, upstream's own value), so re-rendering a
    stored version in a later January does not change its bytes; changing it must accompany a
    `GENERATOR_RENDER_VERSION` bump.

  The PDF fidelity gate was retired 2026-07-20 (DECISIONS 2026-07-20): **DOCX is the gated layout
  deliverable**, and a change like this is checked by the DOCX fidelity gates plus a visual inspection of
  representative PDFs.

Because `generateOne()` is deterministic on the stored strings, **regeneration is byte-stable** — store the field strings, and the document reproduces exactly. Integrate the generator via a Payload hook/endpoint; refactor ARES's `generateOne()` to accept a data object instead of a file on disk.

---

## 5. Editing

**Principle: edit the data, never the document.** DOCX/PDF are build artifacts, regenerated on demand. There is no Word round-trip.

- **Presentation:** a document-shaped view (sub-strand → lessons → phases → fields). Phase 1 uses Payload's admin edit screen (nested field panels); invest in clear field **labels and descriptions**. Phase 2 builds a custom React editor only if needed — it reuses the same model, access rules, and versioning, so phase-1 work is not thrown away. The **role-tailored, minimal-UI principle (§13)** governs every screen: a role sees only the controls it can use.
- **Widgets:** prose fields are **plain multi-line text boxes** (newline = paragraph; a `- ` line prefix, ideally via a small "bullet" toggle, makes a bullet). `framework[].phase` is a **controlled dropdown**. No rich-text editor — simplicity *is* the fidelity guarantee.
- **Live preview is the one early custom add** (not built into the admin): a "Preview as Word/PDF" action that runs the real generator on the working copy before saving a new version. This is the trust-builder for the Word-centric stakeholder.
  - **Preview is always DERIVED from generator output — never a parallel HTML renderer.** A hand-built HTML template would be a second source of layout truth that can drift from the actual DOCX and mislead the teacher (and re-introduces the "HTML is lossy" problem rejected for storage). The preview generates the real DOCX in-process from the working copy, then displays it.
  - **Two fidelity tiers:** (1) a fast in-browser **content preview** = real DOCX → HTML via `mammoth` (faithful content + table structure; styling/colours are intentionally dropped — adequate because teachers edit prose and the generator owns visuals); (2) an **exact** check = the real DOCX download and/or DOCX→PDF (§9). Trigger via a preview button / custom edit-view component, not continuous live-preview (don't regenerate per keystroke).
  - **Preview runs on the working copy** (its whole purpose); export is available for every saved valid version. Official status is a default/trust marker, not an export permission boundary.
- **Validation on save:** required fields present, framework cardinality intact, phase ∈ vocabulary — reject anything that would produce a broken document.
- **Plan identity is immutable after ingest:** the `LessonPlans.subjectGrade` relationship is set
  once when the plan is uploaded and cannot be changed through the admin form, REST API, or Local API
  update — including by a Site Administrator. Correct a wrongly categorised plan by deleting it and
  uploading it again; an exceptional in-place data repair requires an explicit migration.

#### Links inside prose (Plan A, 2026-10-18)

Link insertion stays inside the plain-string grammar. While editing, the toolbar's single
**Insert link** action is available only for the four framework columns: Learner experience,
Teacher moves, Sensemaking strategy and Formative assessment. It is hidden during Combine review.
It is disabled until the cursor is placed in a linkable field; focusing another textarea clears the
target. Existing links in other prose fields still render as before.

The dialog accepts complete `http://` and `https://` addresses and an optional plain-text label,
trimmed, single-line and at most 120 characters. It inserts `Label (http://…)` at the cursor, or
`(http://…)` without a label. Parentheses in the address are escaped; label parentheses are plain
text. No markup or hidden link metadata is stored. Web/PDF links open separately so they never
replace a page holding unsaved work. The existing generator's table-text exception still applies.

**Store ARES links in ARES's own form:** `http://ares.local/…` or
`http://ares.local:8069/…` for Kolibri. The shared HTTP/HTTPS parser first produces a normalized URL
(host casing, default ports, escaping spaces). Then match only known ARES bases by exact origin
(scheme, host and effective port) and a whole path prefix. Strip the matching prefix before adding
the canonical ARES base; retain query and fragment. Choose the longest matching prefix, with Kolibri
winning an equal-prefix tie. Unknown origins, ports and unmatched prefixes receive no ARES rewrite.

Known defaults are HTTP/HTTPS `ares.local` and `demo.aresedu.dev` site roots, `ares.local:8069`
Kolibri roots and the demo's `/kolibri` prefix, plus `localhost`/`127.0.0.1` and their port 8069 — an
address copied on the ARES machine itself, which works only there and is never tracked (Mark, ARES,
2026-10-20/21). **Navigation is dropped:** on any matched ARES address, `?prev` and everything after it
is removed (Kolibri's `?prevName=…&prevParams=…` is the main source; it is never needed to reach the
source). Other websites keep their addresses as typed. Optional `ARES_SITE_URL` and `ARES_KOLIBRI_URL`
add exact installation bases, including their ports and path prefixes. Comma-separated
`ARES_HOST_ALIASES` adds exact hostnames/IPs at the normal HTTP/HTTPS site ports and Kolibri port
8069; it does not authorize every service port on those machines. For example, an unconfigured
`ares.local:8082` address stays unchanged. `ares.edu` is not a default alias.

**Tracker addresses are kept as copied** (`/tracker/local_launch.html`, `external_launch.html`,
`kiwix_launch.html`, `?target=…`): ARES counts a visit only when the link goes through its tracker
(Mark, ARES, 2026-10-21), so only the base is replaced and the target is never unwrapped. All of this
is a local string transformation, never a network lookup. Plan A does not
rewrite stored versions or generated document destinations; that remains separate Plan A+.

Labels must not introduce another renderable parenthesized HTTP/HTTPS link or begin (after
leading whitespace) with `- ` or `|`. Rejection preserves the input and explains the correction;
ordinary parentheses, bare addresses and web-like prose such as `phet.colorado.edu` remain allowed.
Label validation and document rendering share the same pure link tokenizer. Labelled insertions
add separating spaces when adjoining words need them, preserving existing whitespace and avoiding
an extra space before closing punctuation. Bare-address insertion retains its existing behavior.
Focusing another form control clears the remembered insertion field. Focusing Insert link itself
or its dialog preserves it, including mouse, Enter and Space activation.

ARES PDFs normally live under `/modules/`: open the PDF in ARES and paste its address. The optional
Rock PDF picker appears only after the server confirms `PDF_LIBRARY_DIR` is configured and readable.
Both environment templates leave that setting commented out. The folder is flat, read-only and
operator-managed; Lesson3 cannot upload, rename, replace or delete files there.

**Configuring the folder alone requires sign-in to open PDFs.** Only the explicit setting
`PDF_LIBRARY_PUBLIC=1` makes `GET /api/resource-library/file/:token` anonymous, independently of
`PUBLIC_LIBRARY_ENABLED`. Unset, empty, `0` and every other value retain authenticated opening;
an inherited `PDF_LIBRARY_DIR` never opts an upgraded installation into public serving. Both
settings are required for public files. `GET /api/resource-library` always requires sign-in for
every role. An unconfigured folder returns 404 for files, regardless of the publication flag. Serving
retains the filename/path checks, no symlinks, non-hidden `.pdf` extension,
25 MiB limit, exact `%PDF-` signature and `nosniff`. Oversized files return 404, like missing files.
Read only the signature before streaming from the same open descriptor, with bounded queues and
reads capped at the verified file size; completion, cancellation and read errors close the handle.
Tokens encode filenames and are not access secrets.
Inserted PDF targets use the browser's current absolute origin. Listing failures do not block
pasting an address. This optional folder is not part of lesson public discovery or resource backups.

The dialog's **New feature** note is removed after a term of school use with no reported link
problems, with that removal recorded in DECISIONS. Search, resource uploads and resource versioning
remain outside this scope. System-owned ARES `resourceLinks` remain unchanged.

### Editing surface — a wider-screen affordance; 640px or narrower is view-only (decided 2026-07-28)

Lesson-content editing is offered only at **viewport width > 640px** (i.e. blocked **at 640px or narrower**). The primary editing surface is inexpensive Kenyan laptops (**1280×800 is common and must stay editable even when the window is not maximised**); tablets are secondary; **phones are explicitly not an editing device** — the framework table and a ~3350px lesson body do not fit, and keeping phone editing would mean owning unbuilt mobile-reflow work indefinitely. At 640px or narrower the lesson page's **Edit** button, the version editor's **Edit / Save / Cancel**, and the `?edit=1` deep-link intent are all unavailable, replaced by a short *notice* that names the remedy (rotate / widen / larger screen) so the absence is explained, not read as a bug or a lost role.
- **Presentations are the exception (issue 655, 2026-12-07).** A presentation is edited only
  through its words, slide by slide, and the slide editor has a phone layout (the slide list becomes
  a sideways strip above the fields), so Edit presentation and `?edit=1` work at every width.
  Lesson plans keep the rule above.
- **This is progressive disclosure, NOT an authorization boundary.** Viewport is not a device class: a landscape phone or "request desktop site" clears 640px, and that is fine — bypassing it just yields the cramped editor. Server-side RBAC is untouched and **no endpoint gets a viewport check**. The notice names *screen space*, not a device, for the same reason (a split-screen tablet can be blocked; a landscape phone can pass).
- **Everything else stays at every width:** viewing, both previews, downloads/exports, Share, email, messaging, favorites, version history, **Make Official**, **Delete** ("editing needs room, deleting does not"), user administration incl. promote/demote, guide, auth. The boundary is the lesson-content editor, not Manage or `/admin`.
- **Behaviour:** at 640px or narrower, **new edit intent is neutralised on initial load** (a mount-time JS guard; needed because `?edit=1` seeds `editing` during SSR, so CSS alone can't decide the mode without a hydration mismatch). **An edit session already underway is not cancelled when the viewport is resized** — the guard evaluates once on load, never on resize, so a user who narrows the window mid-edit keeps Save/Cancel. The CSS button↔notice swap is cosmetic; the guard is what decides edit mode.

### Field-level edit permissions (maps directly to Payload field access control)

Save as new version runs native form validation before recovery preparation, source-deletion
consent or the save request. Incomplete fields are identified by lesson/phase position, marked inline
and the first is revealed and focused. Phase names use a fixed dropdown over the existing controlled
vocabulary; typing is not a separate search/selection step. Adding a sixth phase is permitted once its
name is selected; this does not impose a five-row maximum. The server retains its validation gate and
returns actual field paths and labels; the editor displays the detailed reasons rather than only the
generic validation heading (operator correction 2026-10-23).

- **Teacher with editing access for the subject-grade:** prose values — `slo.*`, `overview`, `framework[].{learnerExperience, teacherMoves, sensemakingStrategy, formativeAssessment}`, `teacherReflection`, `summaryTablePrompt.*`, `SUMMARY_TABLE.lessons[].{observed, learned, explained}`, lesson `title`, `FINAL_EXPLANATION.instructions`, `sections[].prompt`.
- **Subject Admin only:** `META.*` (except the identity fields below and the no-op fields in *System*), `framework[].phase`, `duration`, structural changes (add/remove/reorder lessons & phases), and **assessment answer keys** — `sections[].exemplar`, `rubric[*]`.
- **Site Admin only (amended 2026-07-05):** `META.subject`, `META.grade`, `META.substrand_id` — corruption-repair fields, not curation. Subject/grade only label the printed document (the plan's `subjectGrade` relationship is the categorization truth, fixed at ingest), and `substrand_id` is the re-ingest matching key (§7) — a wrong edit silently redirects future re-uploads. A Subject Admin's submitted values are preserved from the source (`hooks/fieldSplit.ts`); the fields render read-only for them.
- **System (never editable):** `LESSONS[].resourceLinks`; `LESSONS[].number` (set by order); `SUMMARY_TABLE.lessons[].number`.
- **Stored faithfully, but never editable by anyone (amended 2026-08-23):** `META.outputDir`, `LESSONS[].substrand`, `LESSONS[].aresKeywords`. These are ARES contract data the generator receives verbatim, so they are stored losslessly — but *editing* them cannot change anything observable, which made them controls the system does not honour. `outputDir` is described by the contract itself as "not consumed downstream" (its only upstream reader is the CLI's file-writing path, which Lesson3 does not use). `substrand`/`aresKeywords` are arguments to `getAllPhaseResources()`, and Lesson3's bridge is positional — it takes each lesson's already-resolved `resourceLinks` in order and ignores the arguments. ⚑ Hidden and read-only, **not** protected by field-level `access`: these are optional subfields inside open arrays, where Payload field access nulls the value instead of retaining it (DECISIONS 2026-07-04). The whitelist in `hooks/fieldSplit.ts` is the write-time authority, and it is secure by default. Administrators pass through that whitelist, so `preserveStoredAresFields` in the same file restores these three from the source for every role (operator decision 2026-10-29).
- **Presentations (owner decision 2026-12-07):** presentation structure is fixed for every role;
  lesson plans are unchanged. Words on slides and in speaker notes (`visibility() === 'prose'` in
  `app/src/decks/fieldShape.ts`) are editable by a teacher with editing access and by
  administrators. `notes.answer_key` (in any notes group), `slides.minutes`, `unit_map_minutes`,
  `goals_minutes` and `safety.minutes` are editable by subject-grade and Site administrators only
  (read-only for teachers; `summary.minutes` stays fixed, owner answer 2026-12-07). The Summary's
  answer key is `summary.answer_observe`, `answer_learn` and `answer_explain` (administrators
  only): the builder writes those into the Summary's notes in place of `summary.notes.answer_key`,
  which is therefore hidden and kept as stored. On a check-for-understanding part-1 slide, the
  `notes.ordered` rows labelled `LOOK FOR` and `WHAT EACH WRONG ANSWER MEANS` are its answer key,
  administrators only too (issue 718). Everything else marked `structure` (phase, layout and type,
  `check_for_understanding`, block types, templates, figures, timers, resources, quiz links …) is
  read-only for **every** role, and no role may add, remove, duplicate or reorder any array entry
  (slides, blocks, list items, table rows, key words, glance rows …). `system` fields stay hidden.
  Structure arrives only from ARES, in a new file through Upload ARES files. `deckFieldAccess` in
  `fieldShape.ts` states the rule, and `deckFieldSplit` (`decks/storage.ts`) enforces it on every
  save: a locked value that differs, or a changed array, is refused with a 403 naming the field.
  Before the save is written, `deckLinkChanges` (`decks/linkCheck.ts`) compares the new snapshot
  with the version it was edited from, and refuses the save if the Safety slide would appear or go (the builder adds it before the
  phase slides when there are safety rules, moving every later slide), or the slide count, order
  (by row id when both carry the same ids; otherwise an unchanged slide in another's place, or the
  same values in another order) or phases, whether a slide is a check
  for understanding, a block's type, template, figure, picture or order, the cover picture, a
  slide's resources or quiz links, or a resource's match setting (`glance.resource_notes` key and
  `match`: a `do_not_use` resource loses its hyperlinks on the teacher-only resources slide) would
  change. The same check runs when a signed-in caller moves a presentation's Official pointer
  (Make Official or a direct write to `decks.officialVersion`): the new Official is compared with
  the **current** Official, not with the version it was edited from or the ARES import it descends
  from (owner decision 2026-12-07). A words-only edit of an older version whose link changed is
  therefore refused, and so is a version that restores an import's link over a changed Official.
  Matching the current Official moves nothing teachers have now, so a words-only edit of an Official
  that an older version had already changed is accepted. A deck with no Official yet has nothing to
  compare, so its first Official is accepted. An ARES import (it has a `releaseFingerprint`) is not
  compared: its structure is ARES's. A version saved before this rule cannot move a link either.
  With the rule above it never fires; it is the backstop that no link moves.
- **`SUMMARY_TABLE.lessons[].title` is Subject-Admin-only (amended 2026-08-23):** it was rendered as teacher prose and listed in `SUMMARY_LESSON_PROSE`, so the implementation was wider than the teacher grant above, which names only `{observed, learned, explained}`. Mirroring it from the lesson title would be tidier still, but that changes generator input and is a separate decision.

> **Vocabulary note.** Editing is a *capability*, not a user type. It is presented as **"editing
> access"** granted to a Teacher, never as an "Editor" account. The stored `editor` assignment value
> is an implementation identifier retained for compatibility; it does not define a fourth type.

### Unsaved-work durability — edit recovery (amended 2026-07-20; reconciled 2026-09-12)

**Invariant: a teacher's in-progress edits must survive session expiry, browser crash, forced
refresh, device sleep and accidental tab close.** This is a product guarantee, not a nicety.

**Implemented:** server-owned captures, client capture/restore, and the pre-expiry flush and
screen-clearing policy below. Both historical expiry paths (Payload's navigating timeout and
IdleLogout's non-navigating logout) are addressed by this integration. The guarantee remains the
last confirmed capture, not every keystroke: debounce, network failure and offline work have the
limits specified below. If the final flush is unconfirmed, the explicit unsafe-work screen policy
below takes precedence over automatic clearing. Known limit (audit F-C63-004, accepted by the
operator 2026-10-29): when capture AND token refresh both fail at a foreground expiry, Payload's own
expiry timer still navigates away and the uncaptured text is lost; closing it would mean overriding
Payload's Auth provider. Full design and dated implementation history:
`docs/DESIGN-working-drafts.md`.

Saving holds Payload's processing lock across recovery preparation, submission and navigation;
native prose and structural controls must not accept changes after the submitted snapshot is taken.
A rejected or failed save releases the lock without clearing the dirty form.

**Vocabulary — what users see is a "draft" (operator decision 2026-10-17, superseding the
2026-07-20 reservation).** A *draft* is a user's private, **unnumbered** copy of changes not yet
saved as a version; a *version* is a **numbered** save (1.0.1, 1.0.2 …). The feature's internal
name stays **edit recovery** — the collection is `edit-recovery`, the endpoints are `/recovery`,
and the code says "capture" — exactly as the stored `editor` value survived the "Editor" account-type
rename (CLAUDE.md). The UI says **"Draft saved automatically · <when>"**.
*Why the reservation was lifted:* it held "draft" for unofficial saved versions on the evidence of a
Guide sentence ("Your drafts live in Manage → My saved versions") that no longer exists — by
2026-10-17 no screen or Guide text used the word for versions. Its worry was that calling an
automatic backup a "draft" would tell a teacher a VERSION had been saved; with an explicit "Save as
draft" beside "Save as new version", the two are named apart instead. ⚑ **Never call a numbered
version a draft**, in UI text or Guide: "Your saved versions" lists versions; "Your drafts" lists
drafts, each "Based on version 1.0.4".
*(A `Draft` status pill also exists in `LibraryBrowser.tsx`, but it is dead code — catalogue rows are
built with `status: 'published'` hardcoded. If `status` ever goes dynamic, that pill would call a
version a draft and must be renamed first.)*

**What is guaranteed, precisely.** The guarantee is **the last server-confirmed capture survives** —
not every keystroke. Three windows are necessarily outside it and must be stated rather than implied:
work typed during the **debounce interval** before a capture fires; a capture **in flight** when the
process dies; and any editing done while **offline** — client-side persistence is disqualified by the
shared-machine rule (§13), so there is no durable copy anywhere until the server confirms one. The
editor therefore shows a **save-state indicator with the confirmed timestamp**: that timestamp is the
observable contract, and a failed or backed-off capture must say so rather than fail silently.

- **Captures are stored SERVER-side**, in a user-owned `edit-recovery` collection — never in
  `localStorage`/`sessionStorage`/IndexedDB (§13).
- **A capture is not a version.** `edit-recovery` is a separate mutable collection creating no
  lesson plan or deck version rows, so the immutable-version model (§6) is untouched and no version
  churn is introduced.
- **Each row belongs to exactly one version**, of a lesson plan or of a deck, and a plan row also
  carries its lesson plan. Database CHECK constraints refuse any other row, so a version delete that
  skips the cleanup hooks fails instead of leaving a draft nobody can open or expire.
- **No client-facing collection surface.** `read`, `create`, `update` and `delete` are all closed on
  the collection, and it is hidden from the admin panel. Every operation goes through custom
  endpoints on `lesson-bundle-versions` and `deck-versions`. Each call loads the source and checks
  the caller's editing access before writing with `overrideAccess`. This is the **documented
  Payload-first gap** (§13). The `start` operation needs an atomic upsert keyed by user and source
  version, which the default REST API does not provide.
  **Only `start` may insert or reactivate a row.** Capture is a compare-and-set UPDATE of an existing
  *active* row and returns 409 when the row is missing, retired, or its revision has moved — an
  upserting capture would recreate a retired row, which is the resurrection retirement markers exist to
  prevent, and would make the explicit start optional. Closing `read` is what makes "a user who has lost
  editing access cannot restore" true by construction rather than by accident; closing `delete` is
  what stops an owner erasing their own retirement marker (below).
- **Content is a sparse prose overlay stored as JSON** — a deliberate, bounded exception to the
  native-nested-fields rule (§3 / `AGENTS.md`), which governs the canonical content of record. A
  capture is not lesson content: it is a sparse map of prose leaves keyed by row id, restored by
  overlaying onto the current source. Native fields cannot express it — every field would be
  optional, sparseness would be lost, and a capture written against an **older field shape** could
  not be stored at all, which would make the schema-drift rule below impossible.
- **The projection is derived from the existing prose whitelist**, not from top-level keys: the
  `*_PROSE` constants in `lib/proseFields.ts` used by `hooks/fieldSplit.ts`, which
  `tests/unit/proseWhitelistDrift.spec.ts` already pins mechanically to the `canEditProse` field
  factories. So system and admin-only data —
  `resourceLinks`, `framework[].phase`, `duration`, `number`, answer keys — cannot enter a capture as
  **content** by construction, and a future admin field is excluded automatically. A capture must never
  become a second, weaker channel for data the field-split protects; on restore it supplies prose only,
  and `applyEditorFieldSplit` remains the write-time authority.
  - **Row ids are keys, not content** — the one apparent exception, stated explicitly because the two
    rules read as contradictory otherwise. A row id appears only as a **map key**, used to align the
    overlay with the source's rows. On restore each key is validated against the current source and an
    unrecognised one is dropped, never created; ids are never written back as field values, and an id
    is not a value a capture can change (structure is not editable here at all).
- **v1 covers prose only, and the UI must say so.** Subject Admins edit structure, phases, durations,
  rubrics and answer keys in the same editor; none of that is captured, because a structural change
  alters row identity and a sparse overlay has nothing stable to key on (admin-scope recovery would
  be a different storage model, and is deferred). The save-state indicator is therefore
  **role-aware**: unqualified for prose-only editors, explicit for administrators that structural and
  answer-key changes are not backed up. A generic "saved" shown to an administrator would be false.
- **Fencing: server-issued generations, plus revisions.** A **generation** fences retirement across
  editing sessions; a **revision** fences individual writes. They are not interchangeable, and
  **every** write and every retirement needs a revision precondition — an ordinary capture bumps
  `revision` but leaves `generation` untouched, so a generation check alone cannot notice that another
  tab has captured newer work.
  - **`start` is atomic, and is a no-op on an already-active row.** Clicking Edit performs an explicit
    `start` — never the client's choice, never implicitly created by a capture — implemented as a
    single upsert (`INSERT … ON CONFLICT (user, sourceVersion) DO UPDATE … RETURNING`) returning
    **both** `generation` and `revision`. One statement, because two simultaneous first starts would
    otherwise race the unique insert and two starts against a retired row would race reactivation; the
    race loser must read exactly the winner's values, not fail and not a moved-on version of them.
    Reactivating a retired row **advances** the generation (fencing any stale tab holding the old one)
    and takes a **fresh** `baseUpdatedAt`/`schemaVersion`, or the new session would inherit the retired
    generation's baseline. Resuming an **active** row must change nothing at all — `start` fires on
    every Edit click in every tab, so any mutation there would invalidate the preconditions other tabs
    hold, and bumping the revision on resume would 409 the caller's own first capture.
  - **Capture** carries `generation` + `expectedRevision`; a stale or missing generation is **409,
    never an implicit restart**.
  - **Every endpoint that advances the row returns the resulting token** — `{generation, revision,
    updatedAt}`, from the same atomic statement — and the client adopts it. A client left holding the
    token it *sent* would 409 its own next write against a conflict it caused itself.
  - **`updatedAt` is set explicitly by every raw-SQL write.** Payload maintains that column on its own
    update path and the column default fires only on INSERT, so a raw upsert leaves it stale unless
    told otherwise — and expiry keys off "untouched since the cutoff", so a reactivated old marker
    would be re-expired immediately. Reactivation restarts the clock; resume preserves it, which means
    the TTL measures the age of the captured **content**, not of the session.
- **Retirement is one state transition with four callers, and every caller carries a precondition.**
  Save-as-new, explicit discard, 30-day expiry and Site-Admin cleanup all atomically clear `content`,
  mark retired, set `updatedAt`, and advance the **revision** — one shared function, so "the same
  transition" is testable rather than aspirational (which also means expiry cannot live in
  `scripts/prune-db.sh` as SQL). **None hard-delete the marker.** The precondition differs per caller,
  and each is applied inside the atomic update itself, never as a read-then-write:
  ⚑ **Retirement does NOT advance the generation** (amended 2026-08-06; earlier wording said
  "revision/generation"). The two counters have one meaning each and the boundary is where a SESSION
  begins, not where one ends:

  - **`revision`** advances on every write to the row, retirement included — it fences concurrent
    writes, so a tab holding a pre-retirement revision must be refused.
  - **`generation`** identifies the active editing SESSION, and advances only when a new one begins —
    i.e. at REACTIVATION, in `start`. Retirement ends a session without beginning one, so it leaves
    the generation alone.

  Advancing it in both places would double-count: one retire-then-reactivate cycle would move the
  generation by two, and "which session am I in" stops being answerable by comparison. Retirement is
  therefore `content := NULL`, `retiredAt := now`, `updatedAt := now`, `revision += 1`; reactivation is
  `retiredAt := NULL`, `content := NULL`, fresh `baseUpdatedAt`/`schemaVersion`/`updatedAt`,
  `generation += 1`, `revision += 1`.

  - **save-as-new** and **discard**: `generation` **and** `expectedRevision`.
  - **Site-Admin cleanup**: the `revision` returned by the metadata endpoint, so an operator cannot
    clear a capture that changed between looking and acting.
  - **expiry**: the revision read when the row was selected, plus still-active and still-untouched-
    since-the-cutoff, all evaluated in the update. The cutoff term alone already defeats the race (every
    advancing write sets `updatedAt`), so the revision is defence in depth — carried anyway so the rule
    has no exception and expiry's safety does not depend on an invariant maintained elsewhere.

  Retirement on save joins the save-as-new transaction — inside the semver retry attempt, so it can
  neither half-apply nor double-apply — and a precondition failure there fails the **whole save** with
  409 rather than retiring newer work; unlike a semver conflict, it is **not** retryable.
  A save **always keeps its source version**, with or without a recovery token (issue 1052). The
  removed `deleteSource` option is refused with 400 whatever its value; a version is deleted only
  with its own Delete button or in Manage. Tokenless saves still create the new version normally.
- **Save flushes first, and the two flush failures differ.** Save pauses capture, flushes, and awaits
  any in-flight write. A **transport** failure (network, 429, 5xx) is ignored and the save proceeds —
  the version save is the operation that matters and the capture is only insurance, so blocking a real
  save on failed insurance would invert the priority. A **409 is not ignored**: it means another tab
  holds newer work, so proceeding would retire it. That case surfaces the conflict instead.
- **Retirement markers live as long as their source version.** A content-free marker is what stops a
  stale tab recreating a superseded capture, and the staleness check cannot cover that case
  (versions are immutable, so a stale tab's `baseUpdatedAt` still matches). Rows are removed only by
  the explicit parent cascades on `lesson-bundle-versions` and `users` — the required-relationship /
  `ON DELETE SET NULL` pattern already used for favorites.
- **Restore requires a choice.** Continue editing offers to restore the draft. Save as new version
  in view mode can restore the exact draft just confirmed in that tab, as described below.
  Restore is refused (view/discard only) when the capture's schema version or base source version
  no longer matches. On a 409 the stale tab must
  surface its content read-only so the user can copy it out — silently discarding real keystrokes
  would defeat the purpose of the feature.
- **The restore prompt offers Edit my draft · Discard draft and edit original · Exit edit mode.**
  The heading shows the draft's date when available. The prompt explains the coloured changes and
  says where to find the draft in Manage. Discard asks for confirmation before removing the draft
  and opening the saved version for editing. A copy-only draft offers discard and exit.
  *Exit edit mode*, Escape and a backdrop click leave the editor with the draft untouched.
- **Expiry still clears the screen.** Clearing the editor at logout is itself a privacy control on a
  shared machine, so the rule is *capture the working copy, then clear* — never "stop unmounting".
  Both expiry paths must clear.
- **Caps:** per-user **active** capture count (~20; tombstones excluded, or a prolific editor would
  be locked out) and a hard per-capture byte limit. The count cap may be enforced approximately — an
  improbable concurrent create yielding 21 is not an integrity problem — but the byte limit is hard.
- **Cross-device recovery is intended:** a capture follows the account, so work started on a school
  machine can be resumed elsewhere — surfaced through the same explicit restore prompt.
- **Site Admins see existence, never content:** count and metadata plus an authorized
  retirement/cleanup operation (for "this teacher's capture is stuck"), served by the same
  content-free endpoint. There is no admin read bypass for capture content.

#### Drafts — Save as draft, Discard changes, Your drafts (decided 2026-10-17)

Operator question: can a teacher put work aside without saving a version each time? Edit recovery
already keeps unsaved work on the server, across devices, for 30 days — so the answer is to make
that **visible and deliberate**, not to add a second store. ⚑ **No separate drafts collection**: a
full-snapshot store would carry admin and system fields, which is the "second, weaker channel" this
section forbids. The user-facing word is **draft** (vocabulary note above). No schema change.

- **Editor buttons: "Save as new version" · "Save as draft" · "Discard changes".**
  - *Save as draft* flushes the capture and leaves edit mode **only after the server confirms the
    content on screen** (the same `isSafe` test the pre-expiry flush uses); on any other outcome the
    editor stays open with the work in it, because leaving clears the screen. Unlike Save, a
    transport failure is not tolerated — there is no other copy. The form is locked during the
    flush. Disabled on a pristine form. An administrator is asked first, because only prose is
    captured and structural or answer-key changes would be discarded. Afterwards: "Your draft is
    saved until <date>. Find it in **Manage** tab, under Your drafts."
  - *Discard changes* replaced Cancel, which reverted the screen but left the automatic draft on
    the server — a less reliable Save as draft under a misleading name. It now confirms ("Discard
    your unsaved changes? This cannot be undone."), retires the draft, and reverts. A pristine form
    just leaves edit mode, without asking and without touching an existing draft.
- **"Continue editing"** replaces the Edit label (editor and lesson page) whenever the signed-in
  user has a draft on that version — a server-side existence check (`hasUnsavedWork`) at page load,
  updated in the editor by Save as draft and Discard.
- **"Save as new version"** appears beside Continue editing on the version bar for lesson plans and
  presentations. It restores a draft confirmed by Save as draft in that tab when the revision still
  matches, then runs the usual version save, which starts with the save box below. A draft the user has
  yet to see or a draft that needs Combine review opens the usual restore prompt. A changed draft stops
  the save and shows the out-of-date warning.
- **The save box** (issues 1295 and 1296; `components/LessonControls/SaveBox.tsx`). *Save as new version*
  opens a small box before anything is saved. It names the changed slides, or up to three changed parts of
  a lesson plan ("Lesson 3 · Explain Phase and the final explanation", then "and 2 more"), and the new
  version number, and asks "Why did you change it?" with the forum's tags (up to three) and a note of up
  to 500 characters. Both are optional. The form is checked before the box opens. Cancel saves nothing and
  keeps the edits; a refused save shows its message in the box, with the reason still there. The number is
  asked for when the box opens (`GET /:id/next-version` on either version collection, for those who may
  save the version), because a colleague can have saved since the page loaded. It is not reserved: the
  save works it out again under its lock, so the box says "This should make version 1.0.3". For a Combine
  the box sends the second version too (`?mergeParent=`), because the save goes into the newer round of
  the two (§6). When a lesson
  plan save affects its presentations or supporting files, that warning comes after this box, and Cancel
  there returns to the box with the reason still in it.
- **Version history** (issue 1295; `components/LessonControls/VersionHistory.tsx`), under More while
  viewing a presentation, lists the versions the reader may open, newest first, each with who saved it,
  when, and the reason and note given in the save box. This includes a version that changed no numbered
  slide, such as one that changed only the goals.
- **"Your drafts" on Manage**: the caller's own drafts (active, non-empty captures), each row with
  its subject-grade, **"Based on version 1.0.4"** (never "Version 1.0.4" — the number belongs to the
  version, not the draft), saved date and **kept-until date** (last write + 30 days, the date the
  nightly expiry honours), plus Continue editing (opens the editor, where the restore prompt takes
  over) and Discard (the existing discard endpoint, with the rendered precondition). Rows are listed
  only where the restore path would accept them: the version is readable and the caller still has
  editing access. Server-rendered from the session user; no listing endpoint.
  **Placement (Proposal B, operator decisions 2026-10-22, superseding "above the accordion"):** a
  panel inside Manage → Lesson plans (`plans.drafts`), after "Your saved versions" (`plans.mine`), for
  every role that can open Manage (only people who can edit; see §"Manage by document type"), present
  even when empty (with an empty state). Drafts never open on their own; the
  closed heading shows the count ("Your drafts (2)"). A teacher's Manage page still opens straight
  onto "Your saved versions". **"Your saved versions"** lists every numbered version the caller saved
  (authored), in every subject-grade where it is still readable, including their own Official
  versions (marked Official, never deletable); each row offers only what the server would accept
  (Delete, Continue editing, Compare to Official). Subject-grade and Site administrators get the same
  two panels; their administrative lists follow. Design:
  `docs/archive/PLAN-forum-dialogs-and-manage-personal-work-2026-10-22.md`.
- **Bringing an ordinary draft together with newer work (2026-10-18):** a restorable ordinary
  draft's restore prompt may name a readable newer version in the same plan sharing a surviving,
  readable common ancestor, proved by recorded lineage. Prefer the highest numeric newer ingested
  release when available; otherwise choose only the highest numeric newer descendant of the draft's
  version, as proved by its recorded lineage. Never suggest sibling teacher versions. The release
  case alone permits shared ancestry without direct descent: teacher 1.0.1 and ARES 2.0.0 can share
  1.0.0. Its prompt says “There's a newer ARES release, version {newer}. To bring your changes onto
  it, save your draft as a version, then combine it with {newer}.” For a descendant, it says “Version
  {newer} builds on version {source}. To bring your changes together, save your draft as a version,
  then combine it with {newer}.” Saving the restored draft creates an ordinary Not Official version;
  a **Combine with {newer}** action then opens the existing Combine review through `combineWith`.
  The save itself never opens or commits a combination. Suggestions are optional: failures do not
  block restoration or save. URL hints contain only a version id, are checked against the caller's
  readable same-plan choices, and grant no access. Read-only captures and unfinished Combine drafts
  keep their existing behavior. A new numbered version does not invalidate a draft's immutable
  source. Actual source/schema mismatches remain copy-only. No new draft storage or endpoints.
- **The 30-day retention is stated** wherever drafts appear. It is unchanged (operator confirmed 30
  days, 2026-10-17).
- **Deleting a version warns when it discards drafts.** The parent cascade removes captures with
  their version, so the deliberate delete paths — the editor's Delete and Manage's version list —
  fold a warning into their existing confirmation. ⚑ **A new, bounded disclosure:** `GET /:id/recovery/unsaved-count` returns `{
  otherUsers, includesCaller }` — counts only, never names, times or content — and only to a caller
  for whom `canDeleteVersionDoc` holds, the one audience whose decision it changes. Advisory and
  fail-open: a refused lookup leaves the confirmation as it was. Whole-plan deletion (Site Admin) is
  not covered.

---

Combine recovery metadata is a second, bounded JSON overlay on the same closed, owner-only
`edit-recovery` row: only `mergeParent` (a plain version id) and `resolvedKeys` (field keys), capped
at 64 KiB, 1,000 keys and 512 characters per key. It is transient, non-exported session state,
not content of record. The bounded JSON envelope keeps this session state beside its sparse prose
overlay, written and retired by the same atomic statement; it grants no content or editing rights.
Capture writes it atomically with prose under the existing revision fence, checking only bounded
metadata shape; invalid optional metadata is dropped without rejecting prose. It performs no parent,
ancestor or comparison lookup. Ordinary drafts store SQL NULL. Stored metadata remains untrusted:
restore returns it, shape-checked, to its owner only, and the editor's next request — Combine preview —
is the one place that authorizes the pair (readable, same plan, editing access), charges the preview
budget and computes the current conflicts; keys that no longer match a conflict simply stop counting.
A preview refusal (400, 403, 404) continues the text as an ordinary draft, with an explanation; any
other failure (an exhausted budget, a timeout) offers *Retry combination* and keeps the second parent
(simplify, 2026-10-18: restore used to repeat the whole comparison itself, and a rate limit there
permanently dropped the second parent). Authentication, source authorization and capture fencing are unchanged. Deleting the editing
source still cascades its draft away; no draft is retained after source deletion.

### Offline or Online school (David, 2026-12-15, issue 897)

One setting, `features.onlineSchool` on System Settings, decides which internet features appear. Most
schools have no internet or have it only now and then (**Offline**); some have their own connection
(**Online**). The setup form asks it first, as two large buttons (**Offline school setup**, **Online
school setup**), and saves it in the same transaction as the school details and first administrator;
first-register refuses a missing or non-boolean value with 400. A Site Administrator can change it in
Manage → System → Features (the password-confirmed Save, with provenance). The migration set existing
installations (any with an account) to Online, so they keep what they showed; a new database reads
Offline until setup chooses. A server set up on an earlier release that has no account yet also
reads Offline until setup chooses: the migration cannot tell it from a new database. It is **display only**: no permission or endpoint changes, and email is
not affected.

- **Offline hides** Check online for teaching materials on `/setup` (the Kenya Lessons link for
  downloading the ZIP on a phone with mobile data stays, David); the internet source on the Update
  page (phone, USB key and server image stay); the two Donate buttons in the Guide footer; the GitHub
  link in the Technician guide (the sentence already names the manual and section). The ARES Education
  and SeaVuria logos on the sign-in pages and their names in the Guide footer show without links.
- **Outside links.** On an Offline school, a link in a lesson's web view or a discussion post whose
  address is not this server (the Host the reader used, or `SERVER_URL`) and not `ares.local` (any
  port) gets a small **needs internet** label (`lib/outsideLink.ts`). Relative links are inside. Word
  and PDF output never change.
- **Online rules.** Never download a big file by itself: check, show the size, wait for a tap. A lost
  connection is normal, not an error: "Last checked 3 days ago. Couldn't reach the internet today."

### Standard and Advanced tools (operator decision 2026-10-20)

A site-wide **Advanced tools** switch (Manage → System → Features, the same password-confirmed Save
and provenance as Discussions) decides whether the less-used tools are shown. **Default off
(Standard)** — existing installations also start in Standard. The switch is **display only**: it
changes no permission, no endpoint and no stored content, and every hidden action keeps its own
server-side authorization. One list (`lib/advancedTools.ts`) names the advanced actions and one
resolver (`resolveMode`, today the site switch alone) decides the mode.

- **Advanced adds** **Combine versions** and **Show details** to the editor’s **More ▾** menu,
  and the **Email** section in the lesson page’s **Share ▾** and **Presentation ▾** menus.
- **Lesson reading details are everyday** (operator decision 2026-10-23): every signed-in reader,
  including teachers without editing access, can choose **Show details / Hide details** below the
  version information. Closed on arrival, it displays Saved by (display name), Based on version,
  Created and Last modified for the selected saved version. Reads retain the caller's access;
  source labels resolve only within the plan's readable versions. A version with no
  author shows **ARES upload** and one with no source shows **First version**; inaccessible related
  records are **Unavailable**. The editor sidebar's existing
  Advanced toggle is unchanged.
- **Insert link is everyday**, at the end of the Lessons row. Both editors put **Help** and,
  while editing, **Discard changes** in **More ▾**. The lesson plan’s **Preview ▾** offers
  **Quick preview** and **Formatted PDF**.
- **Advanced never reveals what the person cannot use:** no Email section without email set up, no
  Combine without editing access and two versions. More ▾ is absent when it would be empty.
- **The newer ARES release suggestion shows in both modes** (operator decision 2026-10-26, superseding
  the same day's Advanced-only ruling). A new ARES release is when teachers most need Combine, so it is
  the one way to start a Combine that Standard keeps. It uses the existing `?combineWith=` handoff,
  with editing access required.
- **Otherwise Standard hides only the ways to START a Combine** — the More item, the "Combine with
  {version}" shortcut after a save, and the restore prompt's suggestion to combine with a newer version. A
  Combine already under way (its draft, conflict choices, Retry, Save, Discard) carries on in either
  mode, and switching mode never changes anyone's drafts.
- First increment: the editor and the lesson page only. Manage is unchanged.

## 6. Versioning

- The versioned unit is the **whole sub-strand bundle**. Each save is an **immutable snapshot**.
- Store a stable Lesson Plan identity separately from immutable Lesson Bundle Version snapshots.
- Add **semver** (`x.y.z`) and an **official-version pointer** on the Lesson Plan. First uploaded/imported version is **1.0.0 Official**; default edit bump is **patch**; user may choose patch/minor/major. At most one official version per lesson plan.
- The current **Save as new version** endpoint allocates the next patch; upload/import allocates
  whole majors (§7). A future patch/minor/major chooser must first add explicit ingest provenance:
  release ancestry must never mistake a teacher-chosen whole major for an ARES release.
- Any version regenerates its documents (up to four) on demand.
- **Diff:** Payload's field-by-field version compare is adequate to start. Later, add a concise **"what changed" summary** for teachers (e.g. *"Lesson 3 · Teacher Moves edited"*) layered on top — not a replacement.
- Optimistic concurrency to prevent clobbering concurrent edits.

- **Release provenance:** `aresReleaseId` (indexed text) and `aresReleaseDate` (calendar date text)
  are system-only, ingest-context-set on create, immutable thereafter, null on teacher saves and
  legacy releases. They are excluded from content equality and editable forms.
- **Official change record:** system-only `officialChangedAt`, `officialChangedFrom` and
  `officialChangedBy` are stamped by field `beforeChange` hooks whenever the pointer changes,
  including first ingest, import and Make Official. A system import has no actor; related deletions
  clear the nullable references. Existing rows are not backfilled. Submitted audit values are ignored.

- **Curation approval (issue 1333):** a lesson plan or presentation version may carry the time a
  Site Administrator marked it as approved by SeaVuria's curation committee, the approving account
  and an optional decision date or number. The mark belongs to the saved snapshot and stays when the
  Official pointer moves, or when the version is deleted and restored. Deleting the account clears
  the link. Save, Combine, private drafts and imports start without approval.
  Starting fresh for a different school clears approval from the ARES releases it keeps.
- Making an edited version Official can record the mark in the same transaction. A Site
  Administrator can also add or remove the mark on the current Official version without moving the
  pointer. Classroom Navigator shows a version from `/api/v1/classroom/current` when
  `matchesAresRelease` or `approvedByCuration` is true, and otherwise keeps its ARES copy.

### Rounds and replaced versions (issue 770)

An upload can **replace** a lesson plan or presentation instead of adding a release to it (the upload
screens are #771 and #772). The groundwork is one shared function, `replaceSeries` in
`lib/replaceSeries.ts`, for both series.

- **Rounds.** Lesson plans, presentations and their versions have a whole-number `round`, default 1.
  Version numbers are unique per (parent, round, semver), so a replaced plan or presentation can
  start again at 1.0.0. `round` is local and system-only. It is never editable. It is dropped with
  `uid` and `releaseFingerprint` from content comparison and from exported and copied data. Rows
  that existed before the change are round 1. The database column keeps `DEFAULT 1`, so Recently
  deleted can restore a row held before rounds existed. An update never writes `round` or
  `replacedAt`, not even the value it read: only `replaceSeries` changes them, in SQL.
- **Replace.** `replaceSeries(req, series, parentId, incoming)` runs under the caller's locks and
  transaction. It adds 1 to the parent's round. It stamps `replacedAt` on the imported versions of
  older rounds: lesson plan versions with a release fingerprint, and presentation versions with a
  release fingerprint or, for imports made before fingerprints existed, the 1.0.0 with no author and
  no source. "No author" alone is not enough: deleting an account clears the author on that person's
  versions. It creates the incoming version as 1.0.0 in the new round, with `sourceVersion` set to
  the old Official, and makes it Official. A version someone made is never stamped, deleted or
  changed. Every write that a replace could make stale waits for it on the parent's row lock and
  then reads again: a write of the Official pointer (including Make Official) and the ordinary
  delete. None of them makes a replaced version Official or deletes one.
- **Numbering in a round.** Save as new version, a draft save and Combine number within the source
  version's round. A Combine result goes into the newer of its two rounds. Saving from an older
  round's version continues that round's numbers (2.0.2 → 2.0.3). Combine's review names each side
  with its label, for example "Use 1.0.1 (based on an older plan)’s text", because after a replace
  the same number can name two versions. If both sides still read the same, each also says
  "this version" (the one open in the editor) or "the other version". The Combine picker and the
  presentation version switcher add the save date where two choices would read the same. When a save
  or upload adds a lesson plan or presentation version, numbers in Recently deleted still count as
  taken in that round (`lib/semver.ts`). Once a held version is deleted for good, its number is free
  again. If the upload's version number changes after the review, the import asks the user to check
  the files again before it writes anything. Replace still starts at 1.0.0 in a new round. The
  Classroom Navigator note rule (§6a) answers `version_gone` for a note on the purged one.
- **Labels.** A version that is not replaced, in a round lower than its parent's, reads **Based on
  an older plan** or **Based on an older presentation** wherever its number appears: the lesson
  page, the versions list, the Compare pickers, the catalogue's pinned favorites, the editor, Manage
  → Your saved versions and the administrators' lists. Site administrators see a replaced version
  labelled **Replaced**.
- **Hidden.** Read access (`lib/versionReadAccess.ts`) hides replaced versions from everyone except
  Site administrators, in lists and by id. A person can still open a replaced version by id in the
  editor while their own draft on it holds unsaved work and they can still edit in its
  subject-grade, so the draft still opens, previews, combines and saves. Only the editor gets this,
  for that one version: the admin editor view of it and the editor's own requests (recovery, Save,
  the unsaved previews, the slide preview and Combine's starting version). The native read by id,
  exports, downloads, the stored-version preview and every other page (the lesson page among them)
  return 404 or leave it out, as for anyone else. Three
  system reads still see them, and none shows them: Combine's
  common-ancestor lookup (the preview leaves the ancestor's number and text out for a caller who
  cannot read it), the draft newer-release suggestion, and the lesson page's newer-release prompt,
  which finds the release a teacher's saved version was based on. A replaced version can never be
  made Official, so it is never published, and the prewarm jobs skip one. The catalogue's version
  counts leave replaced versions out except for Site administrators. Replaced versions are not in
  the Manage cleanup lists or Your saved versions.
- **Manage → Replaced plans and presentations.** Site administrators only, and shown only when the
  list has items. Search by title above the Lesson plans and Presentations tables. Each row shows
  the title, version, subject and grade, date replaced and days left. **Open** offers preview
  and downloads (Edit appears only for the viewer's own draft on it). Tick rows in either table
  and choose **Delete selected**. **Delete everything** at the top deletes the whole list,
  including items hidden by search. Each action checks the Site administrator's current password
  once. Both use the normal delete, so each version goes to Recently deleted. A restored version
  comes back still replaced, in its old round. The ordinary delete refuses a replaced version
  for everyone, Site administrators included. This covers the collection route and the editor's
  Delete. In Recently deleted, only Site administrators can see or restore a held replaced version.
  The endpoints are `GET /api/replaced-items`, `POST /api/replaced-items/delete` and
  `POST /api/replaced-items/empty`. The selected delete takes up to 250 pairs of kind and ID and
  deletes them in one transaction. A missing or live version returns 404 and rolls back the whole
  selection. The delete routes return 400 for a missing password or an invalid selection and
  401 for a wrong password. All three routes return 401 when signed out and 403 for other roles.
- **One year.** The nightly deleted-items job also deletes replaced versions older than
  `REPLACED_ITEMS_RETENTION_DAYS` (default 365), through the normal delete, recorded as deleted by
  *Automatic cleanup*.
- There is no way to make a replaced version Official again. The migration cannot be undone after a
  replace: `down` refuses while any plan or presentation is past round 1, or while Recently deleted
  holds one past round 1 or a replaced version.

### Recently deleted

- Deliberate deletes hold a copy for 30 days by default. This includes whole lesson plans and
  presentations, their saved versions, and supporting files. The same rule applies when an upload
  replaces a presentation or picture. Save as new version and Make Official never delete a version
  (issue 1052): Make Official asks only "Make this the Official version?", and Cancel does nothing.
  The removed options (`deleteSource` on save-as-new; `deletePrevious` and
  `expectedPreviousOfficialId` on make-official) are refused with 400 whatever their value. A whole lesson plan includes its presentations and supporting files.
  Private drafts go with their version and cannot be restored.
- Manage → **Recently deleted** shows the item, version, who deleted it, when, and the days left.
  Site administrators can restore everything. Subject-grade administrators can restore individual
  versions and supporting files in the subject-grades they administer. Teachers with editing access
  can restore versions they authored where they still have editing access. Both listing and restore
  use current authority. Whole lesson plans and presentations are reserved for Site administrators.
- Search by title to find items. **Restore everything** counts and restores the items shown that
  can be restored. Items with a known conflict and items refused during a restore appear in
  **Can't restore** sections at the bottom, grouped by reason, with no tick boxes. The counts
  above leave them out. A refusal also leaves the other restores to finish. Open the page again
  after fixing the problem to try the item again.
- Restore uses the original database IDs, worldwide IDs, ARES unit and lesson IDs, version numbers,
  author, dates and lineage. An individual version is Not Official. A whole lesson plan or
  presentation keeps its Official version. References from surviving versions are put back when
  their ancestor is restored. The saved lineage and worldwide ancestry keys are kept when an
  ancestor is still gone. A deleted account's author or Official-change reference stays empty.
  Classroom Navigator can look up the display name by permanent account ID (§8).
- A subject-grade cannot be deleted while Recently deleted still holds items for it that can be
  restored: they return under the same subject-grade ID, which a recreated subject-grade would not
  have (issue 1183). The refusal (409) says how many items there are and the last day they can be
  restored. Items past the retention period do not count, even before the nightly job purges them.
- If the parent is gone, restore the whole lesson plan or presentation first. Restore refuses a
  reused identity or version number, a document ID that a presentation, handout, lesson plan or
  supporting file has taken meanwhile (issues 1201 and 1215: a deleted item does not keep its document
  IDs, so its files can be uploaded again), a supporting file from ARES whose place now holds a file
  with a document ID, one with a document ID whose place now holds an ARES copy without one ("A newer
  copy of this document is already here, so this one cannot be restored."), a clash with current ARES
  content, or a missing required reference or file. A failed restore leaves the held item and current records as they were.
- A presentation or supporting file follows its lesson if the Official version moved it while the
  item was held. If the lesson cannot be found, the item appears under **Documents without a
  lesson** in Manage.
- The hold and delete commit together. The hold stores a private, temporary adapter snapshot in
  JSONB so it can preserve hidden metadata and nested row IDs across all five record types without
  maintaining a second authoring schema. The held copy has no Payload collection, field-level API
  or generator surface. Restored content returns to its existing native fields. File bytes stay
  under their immutable names in the supporting-files store and are included in backups. The
  nightly Payload job purges expired holds and their file bytes. Operators can set
  `DELETED_ITEMS_RETENTION_DAYS` (default 30).

### Presentations (beta)

Each lesson can have one presentation. A presentation attached to a permanent ARES lesson ID follows
that lesson when its number or the sub-strand number changes. Older attachments use the existing
subject-grade, sub-strand and lesson-number match, or a local lesson key after a structural save.
Presentations use their own version history and Official pointer. An import starts at version 1.0.0. A save creates
the next patch as Not Official. Site and subject-grade administrators can make a version Official
for the subject-grades they administer.

Teachers can mark a saved version as their favorite from the presentation version bar or
**Manage → Presentations → Your saved versions**. On the lesson page, the **Presentation** menu
also has a star and shows **Your favorite** with PowerPoint and PDF downloads when it differs
from the Official. If the current Official is newer, the menu and **Your saved versions** show
both version numbers and a link to open the Official. Newer means a higher round or, in the
same round, a higher version number. The notice appears on the page and the favorite stays on
the chosen version until the teacher changes it (§10).

When an administrator saves a lesson plan, the server compares the candidate with its source and
requires confirmation for changes that affect presentations, teacher aids or lesson-matched
supporting files. The warning names the affected documents and the reasons. Drafts and teachers'
text saves need no confirmation. A confirmed structural save updates the attachments in the same
transaction as the new version. Every retained version shows a tracked attachment at the matching
lesson's number in that version. Permanent ARES lesson IDs identify lessons when available. Local
lesson keys carry the identity of older lesson rows into saves. Attachments from a removed lesson
are hidden, and administrators of that subject-grade or the site can delete them or reattach them
to a lesson in the Official version from **Lesson removed** in Manage. Deleting a whole
presentation requires a Site administrator.

The presentation spec uses nested fields. Text in the spec follows the lesson plan’s plain-text grammar. A teacher
with editing access can change slide text, the text in speaker notes, goals, key words, big ideas and
what each check for understanding is about. Administrators can also change answer keys and minutes.
Nobody can change the rest of the structure (phases, slide order, timing notes, pictures, quiz
links) or add, remove or reorder anything (§5, owner decision 2026-12-07). The build log, figure
coverage and prompts used to make pictures are system fields. Quiz links store HTTP or HTTPS
addresses for Kolibri. The unit and lesson IDs, a check for understanding's question, options and
answer (`slides[].cfu`, `cfu_id`), the lesson's expected and held-back checks and the exit ticket
come only from ARES (issue 712). They are system fields, and a save that changes one is refused
for every role. The editor shows a check's question, its options labelled A–D and the correct
letter as locked values (under **Details**, "Fixed by ARES"), and the quick preview draws
the question with its options on part 1 and the question on part 2 (issue 718); the rest of the
check and the IDs stay hidden. The speaker notes of a check-for-understanding slide stay editable in
their fixed order (`notes.ordered`), the only notes the builders read on that slide, except that on
part 1 the rows labelled **LOOK FOR** and **WHAT EACH WRONG ANSWER MEANS** hold the answer key
(the correct answer and what each wrong one shows), so only administrators change them, as with
every answer key. A Teacher with editing access sees them locked, and a save of theirs that changes
one is refused with a message naming the slide. The rule follows the row's label, which nobody can
change, and the slide's part, not the row's position (operator decision 2026-12-11, issue 718).
Like every answer key, those two rows are not kept in drafts: a draft never captures them, and
restoring an older draft that holds them puts back only its other text.

**Three optional slide fields (issue 1277).** An ARES file may have these. They come only from ARES:
no role can change them, a save that tries is refused, and every save keeps them. The editor shows a
cue and vectors as locked values.

- `hero.omit_art: true`: the title slide has no picture. `hero` is then exactly
  `{ "omit_art": true }`; otherwise it has all of `art_id`, `prompt`, `alt` and `icon`. The editor
  shows no **Cover** section, and nothing looks for a cover picture.
- `slides[].materials_cue`: one line of text that says where a slide's task is printed. An upload with
  line breaks in it is refused.
- `slides[].blocks[].vectors`: a list of column vectors, each with a `name` and its `rows` of text.
  A list ARES sends empty is kept as an empty list.

The vendored ARES builder at `59481c4a` renders these fields (issue 1283). Presentations that use
them are prepared in the background and can be downloaded as PowerPoint and PDF. The builder
includes finished print figures and approved SVG drawings with a PNG fallback. It finds these
drawings beside its own files. Lesson pictures still come from the upload.

The builder stamps every presentation with one fixed date and the lesson's ARES IDs as Keywords,
and Lesson3 keeps its file as written. It checks the plan's IDs against a ledger that Lesson3 makes
for each build. A lesson plan version without ARES IDs cannot build presentations, and downloads say
so in plain words.

The editing screen is slide by slide, in three columns across the page (up to 1720px, issue 1258):

- **Slide list.** **About this lesson**, then one entry per slide: a thumbnail with "3 · Root hair
  cell" beneath it. The chosen entry is outlined and scrolled into view.
- **Big slide.** *Previous* and *Next* with "Slide 6 of 26" above it; **Show real slide** and **Note
  for later** below it. It is a **Quick preview**: a simplified HTML approximation that follows typing
  after a short pause. The thumbnails are the same drawing, which scales with its width.
- **Tabs.** Every field `entrySections` returns is in exactly one (`entryTabs`,
  `components/DeckEditor/model.ts`), and the chosen tab stays chosen on another slide.
  **Teacher notes** has the speaker notes, and for About this lesson `goals_notes`, `unit_map_notes`,
  `before_class` and `do_not_show`; a note the person may not change is locked in its place.
  **Words on the slide** has the other words they may change, and a slide's minutes and time note.
  **Details** has the remaining values, as text.

Items of one list share a heading, a check slide's ordered notes are headed by their rows' own labels,
and a table block is edited as a table. The columns are designed for 1366×768: they fill the window
below the control bar and each scrolls on its own. When the editor is narrower than 1100px the list is
beside one column, with the slide above the tabs. At phone width the list is a sideways strip above
the fields, and presentations can be edited there (§5).

The quick preview draws the slide roughly as the builder does (issue 1259): the phase's name and
colours, dotted lists, tables, tinted boxes, a check's STOP band with options A to D (still four
boxes when it has no stored answers), and the dark title slide for About this lesson. The slide's own
pictures load as they come into view, through the supporting files' existing addresses and access
rules, and are matched to the lesson as in a download. A picture the reader cannot get that way (never
uploaded, or drawn by the builder or kept beside its files) stays a box labelled "Picture", and a
diagram, which only the builder can draw, a box labelled "Diagram".

**Show real slide** (issue 656) builds the unsaved presentation with the real builder from the same
inputs as a download (the lesson plan version, default its Official one, and the stored pictures),
converts it to PDF and returns the selected entry's page (the title slide for About this lesson) as
a one-page PDF. The quick preview stays, and below it the editor shows the builder's errors and warnings for
the whole presentation in plain words, naming the slide each was written on
(`decks/buildMessages.ts`; a message it does not know is shown as written, under "Other notes from
the builder"), and *Open the real slide* opens the page in a new tab: the admin page's security
policy (`object-src 'none'`) lets no PDF show inside it, and the app has no PDF-to-image step. Once
the form holds other content (typing, Discard changes, Save as draft, a restored draft) the link and
the messages, and any build still running, are dropped. It is
`POST /api/deck-versions/:id/real-slide`, with the gate of editing that version, the export rate
limit and a conversion slot; nothing it builds is cached. **Save as new version** runs the same
build (no PDF) with the editor's lesson plan version (`?planVersion=`, default the Official one) and
refuses the save, listing them, when it has a builder problem that the version being edited does
not have on the same page (the quoted numbers and slide title aside); warnings never block, and
Save as draft does not build.

**Compare** (issue 1302): `/decks/<id>/compare?from=<version id>&to=<version id>` compares two saved
versions of a presentation, words only. It is the lesson plan's Compare page with one row per slide
(`components/Compare/renderComparePage.tsx`): the same version pickers, summary, list of changed
areas, *Changes only* switch, defaults and "no longer available" notice. Removed words are red on the
left, added words green on the right.

- The rows are **About this lesson**, then "Slide 4 · Root hair cell". Slides pair by position. A slide
  in only one version says "Not present in this version" on the other side.
- A row holds the **Words on the slide** and **Teacher notes** tabs under the editor's own field names
  (`decks/compareVersions.ts`), as an administrator sees those tabs, so answer keys and minutes are
  compared for every reader. The **Details** tab, pictures and icon names are not.
- Text is drawn by the prose grammar everywhere, list entries and table cells included. A blank entry
  of a list or table with other text in it shows as "—", so text that moves to another entry is a change.
- The diff, pairing and cache are the lesson plan's (`diffAreasCached`, `generator/htmlDiffCache.ts`),
  under their own cache key and `DECK_COMPARE_FORMAT_VERSION`, which is bumped when the text of a row
  changes. Presentations also ask it to keep symbols such as `<` and emoji whole (`wholeSymbols`).
- A person can compare the versions `deckVersionRead` lets them read. Someone signed out, or who can
  read no version, gets the not-found page. A link naming a version they cannot read, such as a
  deleted one, gets the "no longer available" notice, even when only one version is left. Otherwise a
  person who can read only one version gets the not-found page.
- *Compare* is in the lesson's **Presentation** menu when the viewer can read two or more versions.
  *Compare to Official* is in the presentation editor on a version that is not Official, and opens in
  a new tab. It is a button when viewing, and in *More* while editing, where the bar has no room for it.

A presentation version can also store teacher aids in system-only nested fields. ARES supplies
`L<n>.aids.json`. Each handout has `kind`, `title` and `sections`. The `slide`, `intro`,
`answers` and `documentId` fields are optional. A section can hold a `figure` and `after_figure`
text printed below it. Table cells are text or `{ figure }`. Cards are text or `{ text, figure }`,
with the drawing below the card text. Teacher Notes print “No slide listed” when the handout
omits its slide or leaves it blank.

A figure is `{ family, spec }` with optional `alt`, `width` and `tall`, or
`{ w, h, shapes, alt }` with optional `width` and `tall`. The families are `drawing`,
`geometry`, `grid`, `graph`, `atoms` and `circuit`. The shape types are `rect`, `text`,
`line` and `ell`. Shape colours are six hexadecimal digits. Coordinates may be negative, with an
absolute limit of 100,000 drawing units. Shape sizes and radii are zero or more, up to 100,000.
Pen widths and font sizes are limited to 1,584 and 819 points respectively. The shape figure's
frame and requested print sizes range from 0.001 to 100,000.
Upload errors name the field. A drawing the builder cannot draw gives an error naming its handout.

No role can edit teacher aids. Saving a new version from the editing screen or from a restored
draft carries over the source version's aids. Supplied unit and lesson IDs are system fields.
They carry over unchanged and do not count as a change to the presentation's content.

**Document IDs of a presentation (issue 1201).** The spec may have a `documents` group with permanent
IDs (`ARES-D-` and 8 characters) for `Presentation`, `TeacherNotes` and `ReferenceFigures`, and each
handout in the aids file may have its own `documentId`. All are optional. An unknown name, a malformed
ID, an empty group or an ID used twice refuses the file. The IDs are system-only fields: the
spec's group is stored on the presentation and on each version, and a handout's ID on its own row, so
it never depends on the handout's position or title. A teacher's save carries them over from its source
version, and IDs sent with a save are ignored. A save that waited while an upload added IDs to its source
version gets 409 and asks for a reload. Document IDs are identity, not content: they are outside the
content comparison and the fingerprints. §7 describes adding them by upload.

**Document IDs in presentation files (issue 1212).** Mark's builders write the IDs into the files (§9),
and stop with an error when only some of a presentation's documents have one. With any ID, the
presentation, its teacher notes and every handout need theirs; `ReferenceFigures` stays optional, and a
presentation without teacher aids needs only the IDs in its spec. An upload with incomplete IDs is refused,
and the message names the missing ones. So is one whose handouts name another unit or lesson than its
presentation, or than its lesson plan where the presentation names none. A version stored before this rule may have incomplete IDs: all its
files are made without document IDs, as if it had none, and the server logs a warning. The builders also
need the unit and lesson IDs. Lesson3 takes them from the lesson plan version when the spec has none (for
teacher aids of a plan version without IDs, from the aids), and gives the aids those of the spec when the
aids have none. *Show real slide* and the check before a save
build without document IDs, since nobody keeps those files.

Signed-in users can download the Official presentation in PowerPoint or PDF from **Share → Download one
document → Presentations** on the lesson page. The presentation uses the lesson plan version open on that page.
The existing Gotenberg sidecar converts the PowerPoint file to PDF with one page for each slide shown
during the slideshow, matching Mark's PDFs. The PowerPoint keeps the hidden teacher slides. Both
downloads use the export cache. Its key includes the presentation version, presentation render
version, lesson plan version, the pictures used and any document IDs in the spec.
Both logos appear on every slide. The credits appear on the title slide and last shown slide.
In draft mode, the names link to the organisations in the copyright line. Printed speaker notes,
teacher notes and handouts keep the credits on each page.

**The deck builder runs in a child process (issue 1265).** It is synchronous JavaScript, so inside the web
server one build stopped every page until it finished. Every PowerPoint build (download, ZIP, *Show real
slide*, the check before a save, preparation after an upload) therefore runs in its own Node process
(`decks/runner/buildDeck.ts`), as the teacher aids already did. At most two builds run at once and the
others wait. A build that crashes or takes more than five minutes is a failed build, and the site keeps
running.

**A teacher's own notes in Classroom Navigator (issue 1093).**
`GET /api/v1/classroom/lessons/{lessonId}/my-notes` (contract: `docs/CLASSROOM-MANAGER-API.md` §6)
returns the speaker notes of the signed-in person's favorite presentation version (§10), at the slide
and PDF page positions of the Official presentation. The text is read back from the PowerPoint the
builder made, never composed again (`lib/classroomNotes.ts`). Both PowerPoints use the download's
render path, with the lesson plan's Official version, and its export cache. `writtenForOlderVersion`
follows the same rule as the "newer Official version" notice, and is also true if the two versions
have different numbers of slides. Someone with no favorite, or without editing access on the
subject-grade, gets `favoriteVersion: null`. Only the caller's own favorite is ever read, for a Site
administrator too. The school key gets `403 teacher_only`.

Signed-in users can also download teacher aids with `GET /api/decks/:id/download?as=aids`.
Like the presentation download, it accepts `planVersion` and `deckVersion` and defaults to the Official
versions. It returns `<prefix>_L<n>_TeacherAids.zip`, containing `Lesson<n>_TeacherNotes.docx`
and one Word file per handout. Handouts use “Student number”. The ZIP keeps the Word builder's
files byte for byte. When a slide has a `figure`, `diagram`
or `table` block, the ZIP also contains `ReferenceFigures.pdf` with those slides for printing. Each
file carries its own document ID when the presentation has them (§9). A lesson without handouts gets the
same ZIP without handout files; its teacher notes come from the spec (issue 1315).
The ZIP uses the export cache with a key that includes the presentation version, presentation render version, lesson
plan version, aids content, any document IDs and the presentation pictures used to generate the
reference PDF.

Teachers with editing access and administrators can choose **Edit presentation** on the same row. The
shared editing screen opens the Official presentation version. **Save as new version** opens the saved
version with its own PowerPoint and PDF downloads. Use the presentation version list to reopen a saved
version. Downloads from the lesson page still use the Official presentation version.

Each presentation version stores the title of the plan lesson it was made for, in the system-only
field `planLessonTitle`. The title is read from the plan’s Official version when the
version is created, whether by import or by a save. When the lesson page’s lesson title differs from
that record, the presentation row shows “This presentation was made for “<title>”. The lesson plan has changed
since.” Downloads still work, and nothing is blocked or deleted. A presentation made before this field has no
record, and shows nothing.

**Save as draft** keeps presentation text privately under **Manage → Presentations → Your drafts** using the same
edit-recovery rules as lesson plans. Drafts keep text on existing rows. For an administrator's
changes to answer keys or minutes, save a new version.

Administrators add ARES presentations through **Manage → Upload ARES files**. The upload
uses the permanent IDs when the file has them. See §7 for how to check a match or choose a
destination for an older file. Replacing a changed presentation on the website requires explicit
approval by a Site administrator. Nothing is deleted: the presentation is kept with every version
and draft a person made, and the review offers the same **Replace** / **Add as a new version**
choice as for lesson plans (issue 772, §7).

### Manage by document type

Manage is the frontend page `/manage` (issue 1116). Until then it was Payload's own dashboard, and it is
not a Payload screen restyled: Payload has no screen for these tasks, and drawing ours over its admin
styles made Manage look like a different site. It uses the site's top bar, column, page heading, buttons
and open/close boxes (`.doc-disclosure`, as on the lesson page), and nothing in it is drawn with
`@payloadcms/ui`. Its reads and endpoints are the same, with the signed-in person's access. A signed-out
visitor is sent to sign in and then back to the same sections; a Teacher without editing access is sent to
Lessons.

Manage shows the boxes the signed-in person can use under five plain headings (issue 1142), in this order:

- **People:** Waiting for you (while someone is waiting; open on arrival, with the count in its title),
  People, Add people, Roles & Access.
- **Lesson Materials:** Upload lesson plans, presentations and documents; Lesson plans; Presentations;
  Clean up documents; Recently deleted; Replaced plans and presentations.
- **School:** School name and features, Subjects and grades, Term dates.
- **Reports:** Usage.
- **Server:** Installation status, Backups, Update Content Manager.

A heading with no box for that person is not shown. School and Server are for Site administrators only.
At 640px or narrower, Subjects and grades, Roles & Access, a person's access and Clean up documents are
read-only and say to use a computer. The lesson plan editor says to open the page on a computer. The
presentation editor, which still works on a phone, says that editing is easier on a computer. This is
layout only: the server's permissions do not change with the screen.

The old links to the Users and System boxes still work and open the first of their boxes. The upload is an
open/close box like the others, and
its form opens in place with its picker, check, receipt and any import in progress kept while the box
is closed. `/ares-upload` still opens the same form on its own page. All Site administrators and
subject-grade administrators can open the upload. The Getting started checklist links to that same
row on a new site.

The **Your saved versions** and **Your drafts** lists belong to their document type.
Both show, even when empty, to everyone who can open Manage. Only people who can edit open it
(a Teacher with editing access, a Subject-grade administrator or a Site administrator); anyone else
who follows a Manage link, including a deep link to one of these panels, lands on Lessons and sees no
Lesson plans or Presentations section. A Teacher whose editing access was removed everywhere does
not get Manage back to reach old saved versions (owner decision 2026-12-12, issue 756). Site administrators can
browse or search for presentations and confirm deletion. Deleting a presentation
removes its versions and drafts. Deleting a lesson plan still removes its presentations.
**Clean up documents** is available to Site and Subject administrators. Subject administrators
see and delete stored documents only in the subject-grades they administer. **Not linked to a
lesson** brings presentations and documents that need reattaching into one list. Deleting a whole
presentation remains a Site administrator action. **Possible duplicates** groups stored documents
by sub-strand, lesson and kind, and also groups files with identical content across the caller's
scope. **Find and delete a document** lets administrators search, filter and sort stored
documents. Presentation pictures are omitted. Each list loads when opened. Deleting a file sends it
to **Recently deleted**. The **Upload** panel is the entry point for adding documents.

### ARES release presentation (Part 1b, approved 2026-10-26)

- A version with `releaseFingerprint` shows its semver and **ARES release 14 Nov 2026** (full calendar
  date) in the lesson header, versions list and version details when ARES supplied a date. Otherwise
  the version number stands alone. Catalogue rows keep their compact version text.
- For 30 days after an upload or command-line import makes an ARES version Official, the lesson
  page says **Updated by <name> (from ARES) on <day>**. It uses the Site Administrator's display
  name when available and says **Updated from ARES on <day>** otherwise. The day comes from
  `officialChangedAt` in the reader's time zone via `LocalDay`. A second line names the version
  in `officialChangedFrom` only when it has not been replaced and the reader can see it in
  **Versions & details**.
- The audit record stays on the plan. The system records `officialChangeSource` alongside
  `officialChangedBy`, which holds the uploader or the person who used Make Official and is cleared
  if that account is deleted. Make Official does not show an upload notice. For older stamped plans
  with no source, an ARES Official and an empty `officialChangedBy` still identify an import.
- In either mode, a Teacher with editing access whose own latest saved version has a surviving
  ARES ancestor older than the current ARES Official sees **Combine them?**. A version already based
  on the current Official has no suggestion. Missing/unproven ancestry yields no suggestion. The button
  opens the existing Combine preview on their saved version with Official as the other parent; at
  640px or narrower it explains the wider-screen requirement instead, as Edit does.
  **Not now** dismisses the suggestion until reload, in component state only; nothing is stored.
- The upload confirmation groups **Will become Official**, **Waiting for the subject-grade
  administrator** and **No change**, with full release dates, before/after versions and older-content
  warnings. Missing taxonomy shares that round. The server's token and confirmation gate are unchanged.

### Combine versions (approved 2026-10-17; phase 3b adds the screen)

Two teachers can each save from the same version (e.g. 1.0.1 and 1.0.2 from 1.0.0). **Combine
versions** reconciles them into a new version (1.0.3). Operator decisions: the feature is approved;
**a Teacher with editing access may combine** versions in their subject-grade; the UI calls it
**"Combine versions"** (not "merge"). Design summary — the detail lands with the build:

- **A combine is an edit session with two parents, not a new write path.** The merged prose arrives
  as an edit-recovery-shaped overlay on one parent, shown with the existing restore-preview diff;
  conflicts are settled in the normal editor; Save is the unchanged `save-as-new` plus one recorded
  second parent. Preview, validation, the no-op guard, the stale-source guard, the field split and
  semver retry all apply as they do today. **Never auto-committed**, even with zero conflicts.
- **Base:** the newest surviving common ancestor. `sourceVersion` is nulled when a version is
  deleted, so ancestry needs a delete-proof record (a plain-id lineage list plus a second-parent
  link); if no common ancestor survives, every difference is a conflict.
- **Alignment requires both shape and reliable correspondence** — regenerated row ids cannot pair
  versions, and matching shapes cannot detect a reorder. Multiple lessons require distinct, unchanged
  system upload identities (`substrand`, `aresKeywords`, `resourceLinks`) in the same order. With
  a usable ancestor, a resource update may instead pair lessons by `substrand` and `aresKeywords`,
  only when those remaining keys are unique and unchanged in order. The original strict match stays
  available when resources are unchanged, including plans whose resource identities distinguish
  repeated keywords. Multiple framework, section and summary rows still require unique, unchanged
  phase/title labels in the same order. Ambiguous or reordered arrays are refused until stable row
  identity is built. An unaligned ancestor is ignored, yielding a two-way comparison of aligned sides.
- **Protected fields:** administrator content and system-owned `resourceLinks` are compared separately.
  With a usable ancestor, take a sole changed resource side; distinct updates on both sides refuse
  `system`. Equal resource maps remain safe. Without a usable ancestor, differing maps still refuse.
  Administrator fields retain their existing one-sided-change rule. The result must start from one
  parent containing all selected protected fields: if the administrator and resource choices require
  opposite parents, refuse with `admin-resource` and explain the incompatible changes rather than
  synthesize a protected-field overlay. Teacher prose is still
  the only overlay applied in the editor.
- **Per prose leaf:** one side changed → take it; both made the same change → take it; one emptied
  and one edited → conflict; both changed differently → paragraph-level three-way merge (the grammar's
  `\n` paragraphs and `- ` bullets), conflicting where the same paragraph was edited. No
  character-level merging: it can splice two rewrites into a sentence nobody wrote.
- **Work is bounded across the whole document.** One preview admits at most 100,000 values and
  6,000,000 string characters across all three inputs. Paragraph merges share 2,000,000 work units
  (LCS cells and hunk comparisons); each LCS table also stays below 1,000,000 cells. A prose merge
  exceeding its remaining allowance becomes a controlled field conflict. Paragraph-merge inputs and
  output are bounded at 1,000,000 characters and merged output at 200,000 lines; lines are appended
  iteratively.
- **Combining does not make anything Official**; that stays an administrator action.

**Phase 2 — built (2026-10-17): the engine and a read-only preview.** Nothing is written yet.
- `lib/combine/engine.ts` (`planCombine`) and `lib/combine/diff3.ts` (`merge3`) — pure, DB-free. The
  plan names the version to START from, an edit-recovery-shaped `overlay` keyed by that version's
  rows (only fields whose combined text differs from it), the automatic `changes`, and the
  `conflicts` (each with ancestor, A and B text and a reason: `both-edited`, `emptied`,
  `no-ancestor`). Refusals are `structure`, `admin-both`, `admin-resource`, `system` and `size`, each with a plain message.
  Rows pair through `captureAnchors`' document order — the same walk edit recovery uses — and "prose"
  is the field split's whitelists, so the three features cannot disagree about either.
- `GET /api/lesson-bundle-versions/:id/combine-preview?with=:otherId` → `{ a, b, base, plan }`.
  401 unauthenticated; 400 for a missing/malformed/identical `with` or versions of different plans;
  404 for either version unreadable; 403 without editing access for the subject-grade. A refused
  combine is a 200 with `plan.ok: false`. Wire-tested (`tests/http/combinePreview.http.spec.ts`).
- Phase 3a replaces the original, lossy `sourceVersion` ancestor walk with delete-proof lineage
  (below). The preview remains read-only.
- `DROP_KEYS`/`SERVER_REL_KEYS` moved from `endpoints/versionEdit.ts` to `lib/versionContent.ts`
  (unchanged values), so the save no-op guard and the engine share one definition of content.

**Phase 3a — data and save support (2026-10-18), before the Combine screen.**

- `mergedFrom` is the optional second-parent relationship alongside `sourceVersion`. Both links may
  become null on later deletion. `lineage` is a native array of plain numeric ancestor ids, without
  foreign keys to those ancestors. Every creation path stamps the deduplicated union of both parents
  and their lineage; submitted lineage is never copied. Provenance is excluded from content equality
  and cannot bypass the no-op guard.
- Lineage retains the **newest 2,000 distinct ancestor ids per version**, ordered by serial id.
  Older ids are dropped rather than preventing future saves. A full window cannot prove complete
  ancestry, so preview conservatively uses two-way comparison when either input has a full window
  (even at the exact cap). It must not silently select an older common ancestor from partial history.
  Migration backfills surviving chains without changing content or timestamps, using the same window.
  Already-deleted links cannot be reconstructed. Cyclic legacy chains fail migration explicitly.
  Reapplying the migration retains recorded deleted ancestors within the bounded window.
- The common ancestor is the **highest numeric semver** among surviving, readable common ancestors
  in the same plan; ties use newest creation timestamp, then highest id. Semver is unique per plan,
  so the latter two are defensive. Both parents participate, including in histories with multiple
  common ancestors. When no common ancestor survives, the engine falls back to two-way comparison.
- `POST /:id/save-as-new` accepts optional multipart **`mergeParent`**, separate from `data`.
  An empty string is treated as absent, allowing an ordinary save. A non-empty value must name a
  different, existing, readable version of the same plan, and the caller needs current editing access. Invalid/self/cross-plan inputs are 400, missing/unreadable parents 404, insufficient
  editing access 403, unauthenticated requests 401. The server records provenance; it does **not**
  certify submitted prose as a correct combination or rerun the merge engine at save time.
- **A Combine save deletes neither parent** (`deleteSource` is refused with 400, as for every save).
  The parent plan
  is locked and both parents re-read after waiting, coordinating with native version deletion.
  Existing field split, stale/no-op guards, semver retry, transaction rollback, recovery-token fencing
  and closing authority checks remain in force. Combining never moves the Official pointer.

**Phase 3b — screen and safe draft resumption (2026-10-18).**

- On a saved version, **Combine versions** appears only with editing access and at least two
  readable versions of the plan. The existing 640px editing-width rule applies. Save/discard an
  existing edit before starting a combination.
- Choose another version and **Review combination**. Automatic prose changes use the existing
  escaped restore diff; conflicts show both texts labelled by version. Refusals explain unreliable
  row correspondence, administrator changes on both sides, different uploads or size bounds.
  With no usable common version, every differing field requires a choice.
- **Continue in editor** explicitly switches to the engine-selected starting version, **URL included**,
  before applying its overlay. Existing drafts are offered before any overlay can replace them.
  The prose overlay is validated in full and applied to native form fields without the networked
  form-reset request. This starts an edit session, never an automatic numbered save.
- Conflict buttons are **Use {version}’s text** and **Write my own**. Custom text starts from the
  version being edited. Every conflict needs an explicit choice; choices remain changeable until
  saving. Both the Save handler and button block while any choice remains. The existing prose
  fields and custom textareas share Payload form state, so draft capture and Save see the same text.
- **Save as new version** sends the second parent separately from content. It offers no source
  deletion and saves Not Official; Official stays unchanged. The existing server authorization,
  field split, no-op check and recovery fencing remain authoritative.
- **Already included** is shown only when a conflict-free engine result, with its overlay applied,
  is content-identical to the descendant. An ancestry relationship alone is insufficient. Other
  combinations with no changes say **Nothing to combine.**
- An unfinished combination captures the bounded metadata described in §5. Restoring preserves
  captured prose, reruns preview and requires choices for conflicts missing from the saved resolved
  list. The comparison may have changed, so the screen asks the teacher to review remaining choices.
  A missing or unreadable second parent falls back to an ordinary draft with an explanation.
- Failed comparison loading after restoring prose and failed overlay application offer **Retry
  combination**. Retrying a restored comparison never reapplies or replaces the recovered text.
  Save remains blocked until comparison/choices are ready; Save as draft remains available.
- Save-as-new identifies an unavailable parent in its own 404 JSON response, alongside the existing
  `errors` array: `unavailable: 'source' | 'secondParent'`. Deleted and unreadable versions produce
  identical responses. Every save takes the plan lock before creating a candidate, then refreshes
  the caller and checks editing access before re-reading its source. Combine also rechecks its
  second parent under that lock, source first; if both are unavailable, the source takes precedence.
  An ordinary save whose source was deleted while it waited returns `unavailable: 'source'`,
  with no candidate committed. Source and draft deletion semantics remain unchanged; revoked
  access returns 403 without an unavailable marker. Only an explicit `secondParent` response converts the
  live edit to an ordinary edit, explaining that its text is still on screen. Other 404s preserve
  both-parent provenance and allow another save attempt; the client makes no follow-up parent reads.
  Restoring an earlier ordinary draft explains that the newly selected combination was cancelled.
- If the editing source is deleted mid-session, Save explains the deletion and leaves the current
  text on screen for copying. **Its draft is deleted by the existing cascade and is not retained or
  recreated.** If only the other parent disappears, the text can continue as an ordinary draft.

The metadata and screen are separate commits in the same PR. Advanced draft rebasing onto another
version remains a later phase, alongside stable row identity and support for structural drafts.

---

## 7. Upload / import

- Lesson plans follow the definitive ARES JSON contract (any accepted revision, §3). The first version is **1.0.0 Official**.
- **Clean contract cutover (2026-07-19):** `schemaVersion: "1.0.0"` is intentionally re-baselined to
  the new mandatory-`resourceLinks` shape because the old Lesson3 corpus was permanently deleted before
  replacement. There is no legacy compatibility mode or backfill: a former 1.0.0 file without
  `LESSONS[].resourceLinks` fails pre-flight. Any later contract change after this baseline is live must
  receive a new schema version. The optional `LESSONS.json` manifest can name any revision accepted in §3.
- **Plan and lesson IDs.** R2 resolves a known unit ID first, so moving a sub-strand number within its
  subject-grade keeps the same plan. The subject-grade is fixed. For an unknown unit ID, look only at
  the current Official versions of plans in the same subject-grade that have no unit ID. A single
  matching sub-strand name (with surrounding spaces trimmed) identifies the plan even if its number
  changed. More than one matching name is ambiguous. If no name matches, a saved plan at the
  incoming number blocks a new plan unless another file being saved in the same upload binds that
  plan by name. The new plan then depends on the file that binds it. Folder and large ZIP imports
  check and save those files together. Earlier versions of a plan are kept when it is renumbered,
  and existing presentation and document links follow lessons that can be matched in the new
  release. Files without IDs still look up the number across saved versions and can update plans
  awaiting their first IDs. An identified plan requires its unit ID, and each previously bound
  lesson keeps its own ID across renumbering or reordering. A lesson ID
  belongs to one plan, and the plan retains that ownership after individual versions are deleted.
  A new release that leaves out an active lesson ID retires that lesson after individual approval.
  Its ID stays reserved to the plan. A later release that includes the retired ID is refused.
  A verified copy of a retained shorter version still reports that it is already here, including
  when it arrives with a new manifest. The older-release rule still applies to dated uploads that
  contain a retired lesson. A conflict tells
  the administrator which IDs to check. Uploads check the IDs before writing and again under the
  transaction locks.
- **Upload surfaces.** The dev-only CLI (`app/scripts/ingest.ts`, `payload run`) accepts `.js`
  and `.json`. **Manage → Upload ARES files** uses `POST /api/ares-upload`.
  Site administrators can bulk-upload all supported kinds. Subject-grade administrators can
  bulk-upload presentations, their teacher aids and their pictures in their assigned subject-grades.
  They can also approve a release that retires lessons in those subject-grades. The check names
  the retired lessons and counts the files that will be hidden. Approval requires ticking the release.
  The release records the retired IDs on upload. The presentations and lesson-matched supporting
  files stay on the current Official version while it still includes the lesson. They go to
  **Lesson removed** in Manage in the same transaction as the move to an Official version
  that leaves out the retired lesson.
  Teachers cannot bulk-upload. On 2026-12-17 the unused standalone lesson plan, presentation
  and supporting-file upload forms were removed, along with their routes
  (`/api/lesson-plans/upload`, `/api/decks/upload`, and `/api/supporting-files/import`) and the
  supporting-file CLI. The app uses `POST /api/ares-upload` for ARES files.
- **Extract `.js`/`.json` data to canonical JSON. Never `require()`/execute an uploaded `.js`** (arbitrary code execution). ARES's `extract_generator_data.py` is the model for safe extraction. The `.js` path (`app/src/ingest/extract.ts` → `extractAresData`) is a static **`acorn` AST parse that evaluates ONLY pure data literals** — strings/numbers/booleans/null/arrays/objects, plus **constant folding of `+` string concatenation** (the ARES `'a\n' + 'b\n'` multi-line-prose pattern; operands are themselves evaluated as literals, so nothing dynamic slips in) — and **rejects** anything executable or dynamic (a call, identifier reference, member access, non-`+` operator, template-with-expression, spread, getter, `__proto__` key). No `require`/`vm`/`eval`/`Function`. The `.json` path (`extractAresJson`) is `JSON.parse` (no execution surface) with matching structural guards (non-object root, recursive `__proto__` rejection, required groups). Both share the same downstream pipeline. Highest-risk surface → security-reviewed (re-review the web upload before exposing it).
- **Resolve `subjectGrade` by EXACT `(META.subject, META.grade)` match.** Nothing is ever created silently.
- **Web upload offers to create missing taxonomy (amended 2026-10-21; supersedes "never auto-creates").** When pre-flight finds that files name a Subject or a SubjectGrade that does not exist, the upload writes nothing. It returns every missing item across the whole request (all files in all ZIPs), deduplicated and grouped as *new subject with its grades* or *new grade for an existing subject*, with the files that need each, beside the other per-file rejections. Files that need no new taxonomy also wait, so the Site Administrator makes one decision and gets one result. The Site Administrator ticks the items to create. The server checks the saved upload against those choices and refuses approvals for items the files do not need. It creates approved taxonomy and writes the lesson plans in the same transaction, so a failed write leaves no orphan Subject or SubjectGrade. Files whose taxonomy was not approved are rejected as before; the rest import. The created Subject name and grade are exactly `META.subject` (trimmed) and `META.grade`; the dialog cannot rename them, because `META.subject` labels the printed document — a wrong name is fixed in the file. A new SubjectGrade has no Subject Administrator until one is assigned.
  - **Near-miss names.** Two Subjects must never differ only by letter case or whitespace: such a name is not offered for creation, and its files are rejected with the existing name to correct the file to. A name that is *similar* to an existing Subject, or to another new name in the same upload (for example `Maths` and `Mathematics`), is shown unticked with the question "New subject, or a misspelling of **Mathematics**?". Choosing *new subject* creates it; choosing *misspelling* rejects its files with that message. The upload is never mapped onto the existing subject.
  - **The dev CLI is unchanged:** missing taxonomy remains a hard, actionable failure there. Seed taxonomy before importing with the CLI.
- Create the Lesson Plan and version snapshot via Payload's Local API. The dev CLI is atomic and
  accepts a file or directory. Upload ARES files accepts loose files, folders and ZIPs with nested
  folders. The review identifies supported files and reports unreadable or unrecognised files.
  The import can write the valid files even when others are malformed. Imports from a checked copy
  return the selected rows and imported identifiers, which may be empty. A direct upload is
  limited to 64 MiB of files. Large ZIPs are sent in parts and processed as background jobs, with
  limits of 4 GiB compressed and 8 GiB expanded. The reader counts actual archive directory entries
  and stops inflating entries at the applicable byte limits, including 5 MiB per plan JSON.
- **Upload/import creates version 1.0.0 as Official.** Later edits create additional Not Official versions by default. Site Admins and matching Subject Admins can make any retained version Official; doing so only moves the official pointer and does not duplicate content.
- **Replace (issue 770).** A replacing upload calls `replaceSeries` (§6, Rounds and replaced
  versions) instead of allocating the next major. The new version is 1.0.0 Official in the plan's or
  presentation's next round. Release numbering, the release-age check and the newest-release lookup
  compare rounds first: a newer round's release is newer whatever its number, and the next ARES
  major is counted within the current round only.
- **ARES releases (Part 1a, approved 2026-10-26).** The optional root `LESSONS.json` describes
  one ZIP or supported-import directory: `format: 1`, `release: {id, date}` (calendar `YYYY-MM-DD`),
  a supported `schemaVersion`, `minProgram` (numeric program version) and `files` mapping relative paths
  to `{sha256, kind?}`. Missing kind means `lesson-plan`. Unknown kinds wait for a program update
  without parsing. Unsupported format, contract or minimum program, or a malformed manifest refuses
  that set. Missing/unlisted files warn. A checksum mismatch warns "Looks damaged" and still validates
  and imports the file. Without a manifest the release is not stated.
- **Release identity and age.** With a manifest, the release id identifies a release per plan:
  same id and fingerprint is already here; same id with different content refuses the whole set.
  A new id is a new release even if its content restores an earlier retained release. The release
  checks include versions held in **Replaced plans and presentations**. Content or a release id
  that matches one of those versions is refused with the date it was replaced. A date earlier than
  the plan's newest dated ARES release is not imported; equal dates are allowed. Without a manifest,
  matching the latest release's fingerprint means the plan is already here, and matching an older
  retained release is flagged in the confirmation preview. Teacher saves never suppress a release.
  Unit, lesson and document IDs are outside the `ares-content-v1` fingerprint. When R2 supplies IDs for
  identical latest release content or matches the same named release, the upload can bind those IDs
  to that saved version after proving
  the lesson mapping. This keeps its version number, content, timestamps and Official selection.
  The saved version keeps its original release details and records the R2 manifest's release ID
  and date when the IDs arrive under a new release name. Repeating the upload reports that the
  release is already here. When an R3 file matches a saved release with the same unit and lesson IDs
  and no document IDs, the upload adds the file's document IDs to that version. It writes nothing
  else: no new version, and the same number, content, Official selection, timestamps and release
  details. This holds with or without a manifest, and for the latest release also when the manifest
  gives a new release ID (which is not recorded: the IDs themselves are recognised next time). A
  release that already has the same document IDs is already here. Different document IDs refuse the
  plan. A version's unit ID (which comes with its lesson IDs, §4) and document IDs are part of the name its
  Word and PDF files are cached under, and of its Classroom Navigator tag. The unit ID is also part of the
  name of its cached lesson page and comparisons, because the lesson IDs add "Related topic" notes. So from
  the commit on, nothing made without the IDs is served for it. The files are deleted after the commit, and
  new ones are prepared if the version is Official.
  A teacher's save with the same content is recognised only when its document IDs are the file's own
  (or neither has any), as when someone uploads their own export. It never receives IDs.
  When the current plan and one it replaced hold the same content, an upload is matched to the current
  plan. It is refused as the replaced plan when it names that plan's release, or matches only that
  plan. Duplicate identities in a batch
  are refused. A legacy file with an empty sub-strand ID has no legacy match.
- **Official on import.** A new plan starts at 1.0.0 Official. On the combined upload review, a
  Site administrator chooses once for all incoming plans that would take over from an ARES Official.
  The question has three answers and none is selected at first; Import stays blocked until one is
  chosen (issue 908). **Replace (start again at 1.0.0)** keeps the plan and its permanent IDs and
  creates Official 1.0.0 in a new round through the shared replacement writer. Old ARES versions
  stay in the replacement archive for a year, and people's saved versions show **Based on an older
  plan**. **Add as a new version** makes the next whole major in the current round Official and
  keeps the full history. Either choice moves attached presentations and supporting files with their
  lessons and pre-warms the new Official's artifacts. **Don't update these** keeps the plans and
  presentations already here and imports none of the changed items, nor the files that are imported
  only with them (their pictures, handouts and the presentations of a changed plan). The same one choice covers changed
  presentations in the upload (issue 772, see the presentation upload rules in §7); it is shown when
  at least one plan or presentation would take over from an imported Official. The upload asks for the current password when
  approving these changes. The new release uses the next whole major and waits for the subject-grade
  administrator when a teacher's version is Official or there is no Official. Subject-grade
  administrators keep their existing permission to approve releases that retire lessons.
  All release and Official decisions run in read-only pre-flight and again inside the write
  transaction after the sorted subject-grade and plan locks, before any release is written. A
  conflict found under the locks rolls back the whole request. Confirmation also covers new R2
  plans and any files they depend on to reuse a number.
- **Bound confirmation in Upload ARES files.** The check is read-only. The import requires
  a token for the checked copy and a confirmation of the chosen changes. The token binds the
  update mode, file content, release, destination and current Official. A missing, expired or
  stale token returns 409 and writes nothing. A replacement selected for import also requires
  the current password. Missing taxonomy and Official changes appear in the same review.
  Reports show which releases move the Official, wait for review, are unchanged, or are refused.
  After commit, each affected subject-grade administrator receives one internal message per
  upload from its Site Administrator, listing moves and releases
  waiting for review. Message failures are logged and reported without undoing the import. The
  supported CLI sends no messages.
- **Supported production import:** `docker compose run --rm -v /media/stick/lessons:/import:ro migrate
  npx payload run scripts/import-lessons.ts -- /import [--yes] [--replace-plans]`. It shares the web's partial-import
  and confirmation rules; prompts for missing taxonomy and Official updates. `--yes` accepts exact
  new taxonomy, declines similar names and confirms bulk replacements. Lesson retirements require
  individual confirmation without `--yes`. Use `--replace-plans` to start a new round for changed
  ARES Official lesson plans and presentations; without it both come in as the next whole version.
  Changed decisions stop it. Exit
  codes: 0 done (including unchanged, older and waiting files); 2 some files rejected; 3 set refused;
  4 not confirmed; 1 operational error. The dev-only `scripts/ingest.ts` retains its atomic revision
  behavior and requires pre-existing taxonomy.
- **Release ancestry (approved 2026-10-19):** re-ingest records the highest numeric surviving
  ingested release of that same plan/sub-strand in the existing `sourceVersion` (“Based on version”)
  relationship, independently of Official and teacher patches. Only trusted ingest creates whole
  major `N.0.0` versions; authored or two-parent versions are excluded. The initial release has no
  predecessor. Selection occurs inside the subject-grade transaction and shared plan lock, before
  creating the new release; the existing hook carries predecessor lineage into it. With no surviving
  release the new version remains a root and Combine falls back conservatively.
  Migration `20261019_120000_release_ancestry` audits existing plans and links only unlinked,
  unambiguous, consecutive whole-major releases with matching nonempty sub-strand identity and no
  author/second parent. Existing relationships and closures without a surviving source are preserved;
  gaps, inconsistent identities and cyclic plans are reported and skipped. Recompute descendant
  lineage with the existing 2,000-id cap, preserving recorded deleted ancestors. Metadata-only SQL
  leaves snapshot content, semver, authors, timestamps and Official unchanged. Rerunning is safe.
  Migration down is intentionally a no-op: the added links are harmless to earlier code and
  may be used by later versions. Do not obstruct later batch down/reset/refresh operations or erase
  their provenance. Restoring a pre-migration database backup can undo the data repair if necessary.
- **Validate against the schema on upload/import, plus a generator-completeness gate (same rules as §5).** Schema-required fields are not sufficient — the generator dereferences groups the schema leaves optional. `validateGeneratable` (`app/src/ingest/validateGeneratable.ts`) requires: `META` present; each lesson has `slo`, `summaryTablePrompt`, a complete and valid `resourceLinks` map, and ≥1 framework phase; every `framework[].phase` ∈ the controlled vocabulary. Enforced before any version is saved; export then trusts validated-in data.
- **Resource handling (§3):** validate and store the already-resolved `LESSONS[].resourceLinks` exactly;
  do not run the recommender, infer missing buckets, or silently drop unknown/malformed resource fields.
- **Bulk import of supporting files (#514).** A Site Administrator can choose a ZIP or folder in
  **Manage → Upload ARES files**. The app checks the batch before writing. Match the case-sensitive
  file prefix with `META.filePrefix` in each plan's current Official version.
  `<prefix>_<Kind>.docx|.pdf` attaches to the whole sub-strand.
  `<prefix>_L<n>_<Kind>.docx|.pdf` attaches to an existing lesson number in that version. The kinds
  are `QuickCheck`, `AnswerKey`, `StudentMaterials`, `MaterialsTeacherKey` and `AssessmentMaterials`.
  A missing or ambiguous match appears as **Check this** with a reason. A Word or PDF file must
  pass a content check for that format. The same SHA-256 hash for the same sub-strand, lesson
  number and kind appears as **Unchanged**, including files added individually. After confirmation,
  import the matched files through the supporting-file collection. The confirmation binds the
  report and the bytes to import. If either changes, show the new report before saving.

  **Lesson Quick Checks and Answer Keys (#684).** For a plan with lesson IDs, include the
  `<prefix>_quiz.json` list from the same build in **Upload ARES files** or the combined server-folder
  import. These imports recognise the ARES builder’s `Subject_G<grade>_SS<id>_Name_L<n>_<Kind>`
  names alongside the file-prefix names. The list maps the stem to the lesson ID and names the
  unit ID. Attach the Word or PDF copy to that lesson in the Official plan even if its number has
  changed. The report shows **Check this** for a missing list, an unknown or conflicting ID, or an
  ambiguous stem. A different lesson title adds a warning. The list and PowerPoint and HTML copies
  are reported for information and are not stored.

  **Files with ARES IDs (#1215).** The file names and the quiz list above are only for files with no
  ARES properties. They stay until every ARES file has its IDs. The server reads the properties (§9)
  from each Word, PowerPoint and PDF file, within fixed limits: `custom.xml` up to 256 KB, in UTF-8 or
  UTF-16, with no document type declaration, so no XML entities; and for one PDF, up to 32 MB of
  unpacked parts and 1,000,000 values. A damaged file stops only itself.

  - **Reading.** A file with any ARES property never falls back to its name. A missing, malformed or
    contradictory value, or an unknown `docPropsVersion`, shows **Check this** with the reason. So does
    a Quick Check or answer key without a `quizId`, a name with an empty value, a name given twice, a
    Word or PowerPoint value that is not text, and a PDF whose details cannot be read with certainty.
    A PDF is read as a PDF reader reads it (`ingest/pdfDetails.ts`): the cross-reference table gives
    the information dictionary in use. When that has no ARES property, or cannot be reached, the rest
    of the file is searched, so that details in another place are never missed.
  - **File type.** A file to be stored must also be one that Payload accepts when it saves it. A
    damaged Word package or PDF shows **Check this**, so it cannot stop the rest of the import.
  - **Placing.** `unitId` and `lessonId` find the sub-strand and lesson in the Official plan, or in a
    plan from the same upload. The file name, folder and quiz list are not used. An unknown sub-strand
    or lesson, or a lesson from another sub-strand, shows **Check this**.
  - **Kinds.** `QuickCheck`, `QuickCheckAnswerKey` (stored as `answer-key`), `StudentMaterials`,
    `MaterialsTeacherKey` and `AssessmentMaterials` are stored, as Word or PDF. The report names every
    other ARES kind as information: Maandalio makes the lesson plan documents, presentations, teacher
    notes, handouts and reference figures itself, and does not keep the rest.
  - **Replacing.** For one document ID and file type, the same bytes are **Unchanged**. Different bytes
    are a replacement, with the choice and password of every other one, and the old file moves to
    Recently deleted in the same transaction. A PDF beside its Word file is a second format, not a
    replacement. When the file's ARES release date is older than the stored file's, the stored file
    stays unless the administrator ticks that row. The server folder import always keeps the stored
    file and says so.
  - **`replacesDocumentId`.** The new document replaces every stored format of the old one, if both have
    the same kind and sub-strand. Otherwise it shows **Check this**.
  - **Conflicts.** These show **Check this**: an ID that another kind, sub-strand or lesson uses, or a
    lesson plan document, presentation or handout, here or in the same upload; two different files in
    one upload with one ID and type; two formats of one document that name different documents to
    replace, or different quizzes; and another ARES document already in the same place, when the file
    does not say it replaces it. Files of kinds that are not stored are compared too. The rest of the
    upload still goes in. The server folder import also leaves out only that file, says so, and ends
    with exit code 2.
  - **Stored files without IDs.** A file with an ID replaces the ARES copies without one that have its
    sub-strand, lesson, kind and file type. The review lists each. A stored file is an ARES copy only if
    its title is an ARES name of that kind. A file a person added under another name is never touched.
    After that, a file without an ID is refused for that place, kind and file type.
  - **Reattaching.** A document that lost its lesson keeps its ID. **Reattach** in Manage moves all its
    formats together. It is refused (409) when another format is in a different lesson, or when the
    chosen lesson has another ARES document of that kind, by the same rule as a restore.
  - **Report.** It says how many supporting documents and presentations were placed by document or
    lesson ID, and how many by file name, quiz list or title, and marks each of the second group. A
    file that was refused or shows **Check this** because of an ID counts in neither.

### Upload ARES files together

Choose individual files, a folder or a ZIP. Files in nested folders are included. The combined
check reports every file once before it writes any lessons, presentations or supporting files. The
upload works at every width, phones included. Phones hide the Folder picker and the drop box.

A root `LESSONS.json` can declare `lesson-plan`, `lesson-deck` (also `deck-spec`),
`teacher-aids`, `deck-art`, `supporting-file`, or `quick-check-list`. A declared kind still has to pass its content
check. An omitted kind in a manifest entry means `lesson-plan`. A declared kind the program does not
know waits for a program update without being parsed. Without a declaration, one registered content
check must pass. The check skips files with no match or more than one kind match. Upload data never
executes. The combined upload accepts a whole grade in one ZIP up to 4 GiB that expands to at most
8 GiB. It allows 12,000 directory entries per ZIP and 9,000 files per batch, of which up to 5,000
can be JSON. The synthetic 728-lesson grade (5,891 files, 1,523 of them JSON) fits with at least 50%
to spare. The check reads the actual directory count and the declared sizes before it opens a file,
and stops a file whose inflated bytes pass its declared size or fail its CRC. Files and ZIPs checked
in a single request are read into memory, so they keep the older limits: 256 MiB for a ZIP and
512 MiB expanded across the batch. Individual JSON files still have a 5 MiB limit, presentation
pictures 10 MiB and other files 512 MiB. A ZIP sent in parts counts JSON by content, as a single
request does, so a JSON object under another name counts too. It is checked one unit at a time.
Pictures and Word or PDF documents stay in the ZIP until they are written; each check reads a
document again to confirm it is the copy indexed. The rest of one unit may hold at most 256 MiB,
with parsed JSON counted at 24 times its text (the densest JSON measured took 21 times), or the
check stops and names the unit. An import checks each unit again under its locks and keeps only
the first check's locks, rows and token meanwhile. The original upload
endpoints retain their own limits.

For a transfer over 64 MiB, choose one ZIP. The browser sends it in 8 MiB parts so each request
fits through the public site. The app keeps one in-progress transfer per administrator and up
to four at a time. It accepts a part only at the current end and verifies the total size before
opening the ZIP. The browser retries a failed part after about 2, 5 and 10 seconds, then pauses.
Resume asks for the owner's current offset and sends the remaining parts. Returning to a paused
page tries Resume once. After reopening the page, picking a ZIP with the same name, size and
last-modified time offers to resume it. A paused transfer expires after an hour without activity.
Cancel upload removes its parts immediately. The app never extracts the archive onto disk.
Before it accepts the first part, the app checks free space. The temporary folder needs room for the
ZIP, and the file volume (`ARTIFACT_CACHE_DIR`) for what it expands to, plus 5 GiB on each disk.
One disk holding both needs all three. Otherwise it refuses with HTTP 507: "The server doesn't
have enough free space for this upload. It needs about N GB more." The browser reads the expanded
size from the ZIP's directory and sends it with the first request. It refuses a ZIP over 4 GiB, or
one that expands past 8 GiB, without sending any part; so does the server (HTTP 413). If the
browser can't read the directory, or a sender leaves the size out, the server assumes the most the
ZIP could expand to: 1,032 times its size (the limit of deflate), up to 8 GiB. The check
repeats this with the expanded size the server reads. Set up this school sends a ZIP the same way.
The check saves no lesson plans, presentations or supporting files. It keeps a private temporary
copy of the ZIP or the direct upload for its administrator. **Import** uses that copy by ID and
checks its bytes and the confirmation before saving. The copy is removed after import, on cancel
or a new check, or after an hour without activity. An expired check asks the administrator to
check again and keeps their file selection. Old temporary files are also swept at server start
and on later uploads.

A ZIP sent in parts is checked and imported by an `aresUpload` background job. Files checked in a
single request stay synchronous. The job reads the ZIP from disk one entry at a time and groups its
files into units as the server folder import does. The check and import keep a presentation with
the incoming plan chosen for it. A picture shared across units has one report row and is saved
with each lesson that uses it. Both import routes check a named release across the whole set
before writing any unit. The job can use a subject or grade it created for an earlier unit and
still checks for other changes before writing. The page
shows "Reading the ZIP… X of Y files", then "Checking… X of Y lessons" and "Importing… X of Y
lessons" when the ZIP holds lesson plans, or "… X of Y files" when it doesn't. A count of files counts
the same files as the review's "Found N files": no folders, no Mac system files, and a picture
checked with several units once.
The job carries on if the page closes. `GET /api/ares-upload` returns the administrator's latest
background upload: its state and progress, and its report or receipt once it ends. With
`?uploadId=` it returns that upload, or 404 if it belongs to someone else. Reopening the upload
screen shows the progress or the result. One upload job runs at a time per server. A second waits
and shows "Waiting for another upload to finish…". Import signs the choices against the check as a
direct upload does. Only one request can start an import from a checked ZIP. The job checks each
unit again before it commits it, and stops at the first
unit that changed or failed. The receipt names the unit, and its files marked Added stay imported.
The job runs as the administrator who queued it, with their current permissions. Background
uploads live in the server's memory, so a restart forgets them and their temporary copies are swept.
The server folder import remains the fallback when the browser cannot send the file.

The upload checks lesson plans first. A plan added by the same upload, or a release that will become
Official, can also supply destinations for its presentations and supporting files. A file that needs one of
these plans is imported only when the plan is imported. An updated plan waiting for a subject-grade
administrator keeps its current Official version as the destination for other files.

When a presentation spec has a `lessonId`, find that lesson in the Official plan and verify its
`unitId` if the spec supplies one. If the titles, folder or file name disagree, the upload warns
and names the destination it found by ID. An unknown lesson, a mismatched unit, or more than one
spec for the same lesson ID stays under **Check this**. A manual choice that points elsewhere is refused. An `L<nn>.ids.json`
file can confirm the IDs in the spec with the same file number in that folder. A disagreement holds
the spec for checking. The IDs and `L<n>.layout.json` companion files appear in the report as
information and are discarded after the upload.

Use the title list for a presentation without a lesson ID or an older plan with no lesson IDs.
The list must match the count and order of the plan's lessons. Compare each
short title with the matching part of the lesson title after normalising case and punctuation.
The position of the presentation's own short title gives its lesson number. If the file path supplies a
subject, sub-strand folder, grade or lesson number, check it against that match and the plan's
`META.outputDir`. If the titles and hints disagree, or there is no single title match, show
**Check this**. The administrator can choose a sub-strand and lesson for that file and check
the new choice without changing the other files.

Teacher aids go with a matching presentation spec in the same folder. Where both carry a lesson ID,
the IDs must match. Otherwise, the importer looks for matching titles and falls back to the same
`L<n>` when needed. The upload skips unmatched aids files.
If an aid names a slide title missing from the spec, the report shows a warning. A valid PNG,
JPEG or WebP named for an `art_id` referenced by a presentation can be included in the same set.
Matching picture bytes are unchanged. The report warns about older pictures that a replacement
moves to Recently deleted after the new copy commits.

The check labels each file **New**, **Unchanged**, **Replaces existing** or gives a reason it
cannot be imported. Replacements are red and nothing approves them at first. New plan versions
follow the release rules above. A plan's previous Official stays in its history.

**Review layout (issue 908, operator decisions 2026-12-15).** The review groups problems by type and
gives each group one recommended action:

- Under "Found N files", one **Decide before importing** box holds every question: the one question
  for changed lesson plans, presentations and pictures (heading "N presentations have changed", or
  "lesson plans", or "lesson plans and presentations"; answers Replace, Add as a new version, and
  Don't update these, with a "Show the N presentations" disclosure), each row with its own choice
  (a lesson retirement or a replacement that touches people's work keeps its own tick; a
  presentation that needs a destination keeps its pickers), new subjects and grades, then the
  password box and Import and Cancel. Nothing below the box asks for a decision. Without an answer
  the server refuses the import (400) and writes nothing; the answer is part of the signed choices.
  Replace and Add are offered only when a changed lesson plan or presentation takes over an ARES
  Official; changed pictures and handouts alone get "Update them" and "Don't update these". A plan
  or presentation with its own tick that takes over an Official (a lesson retirement, for example)
  gets its own Replace or Add question ("For each plan you tick below") unless the changed files'
  answer already chose one. The server refuses (400) any import that selects such a row without
  Replace or Add, so it never picks one by default.
- **Needs your attention** lists presentations whose lesson plan isn't on the site as one group, by
  sub-strand with a count each ("upload the lesson plans for these sub-strands, then upload this ZIP
  again"), and presentation specs that couldn't be read as one group, named by subject, sub-strand
  and lesson ("ask Mark for corrected files"). A handout counts with the unreadable presentation
  in its own folder for the same lesson. Unused pictures count with the unreadable group when there
  is one. Other problems are listed one by one.
- A picture or handout that only follows a presentation (waiting for its presentation's decision, or
  imported only with a changed one) is counted with that presentation's group or row, never listed as
  its own problem. The check marks these with display-only fields (`follows`, `waitingForPlan`,
  `unreadable`, `companionKey`, `orphan`) that stay out of the confirmation token.
- `L<n>.buildlog.json` files are a known kind that is never kept or read. With unused ID files they
  are counted on one folded line under **Everything else** ("Skipped N build logs and N unused ID
  files."), after the per-kind lines and the ID-file line, and before the Mac-files line.
- The import report uses the same groups, one line each with Show details: lesson plans and
  presentations replaced (or added as new versions), other changed files updated, changed files not
  updated, added new, not imported because the lesson plans are missing, not imported because they
  couldn't be read, other files not imported, already here, older releases not imported because the
  site has a newer one, and skipped.

A changed presentation or aids file never deletes the presentation, its versions or anyone's
drafts (issue 772, operator decision 2026-12-12). The presentation row is kept, so its id, uid and
lesson attachment stay; the `importFingerprint` on it is updated to the new files. The review's one
choice for lesson plans applies (**Official on import** above):

- **Replace (start again at 1.0.0)** writes through `replaceSeries`: the new
  presentation is Official 1.0.0 in a new round. The imported versions go to **Replaced plans and
  presentations** for a year. People's versions and drafts stay, marked **Based on an older
  presentation**. Row text: "Replaces the Official (version 1.0.0) with a new version 1.0.0.
  2 saved versions stay, marked 'Based on an older presentation'."
- **Add as a new version** makes the presentation the next whole version in its current round
  ({N}.0.0, based on the newest import still in sight) and Official. Everything stays.
- When a person's version is Official (or there is none), neither applies: the new presentation is
  saved as the next whole version and waits for the subject-grade administrator, as for lesson plans.
  The row is **New** and says so.
- Uploading again the files of a replaced presentation version is refused: "This is the
  presentation that was replaced on {date}. Nothing was imported." The same files as the current
  import are **Unchanged**. A replaced version is recognised by its release fingerprint, or, when it
  was imported before release fingerprints, by its stored content (spec and teacher aids without
  their IDs). Upload ARES files and the folder importer both enforce this rule in
  `writeImportDeck` under the presentation's lock.

Uploading the files of the current import again, now with document IDs, adds the IDs to that version
and to the presentation (issue 1201). It makes no new version and changes nothing else, and versions
people saved from it earlier keep none. The row is **New** and says so, and only a Site administrator
can approve it. The file must have all its IDs (§6). Those that are not stored yet are filled in; an ID that differs from the stored one refuses the file, and
so does one that a stored handout has when the file gives it to another handout. An ID
that another presentation, a handout of another presentation or a lesson plan already has is refused,
and so is one ID in two presentations of the same upload. The refusal says what kind of document has the
ID, and gives its title only to a Site administrator. A lesson plan file is refused in the same way
when any saved version of another plan, a different document of the same plan, a presentation or a
handout already has one of its document IDs. When two lesson plan files in an upload share an ID,
both are refused and each message names the other file. The other files can still be imported.

Every upload of lesson plans or presentations holds one lock while it checks and writes
(`aresPlanIdentity`), whatever the subject and grade, so two uploads at once cannot take the same ID. Uploads of supporting files hold it too, and one check
(`documentIdHolders`) covers every kind of document: a lesson plan or presentation file is refused when
a stored supporting file has one of its IDs. Each
presentation's IDs are checked again just before they are written, because a lesson plan in the same
upload is written first. If that plan has taken one, the import stops and nothing is saved.

Only a Site administrator can approve a changed presentation on the website (decision 2026-12-10);
the server folder import uses the operator's approval. Nothing a person saved is at stake, so all
these rows are covered by the review's one question for changed files. The teacher aids and
pictures go with the new version as before, with one exception: pictures belong to the lesson, not
to a version, so while the newest import waits behind a person's Official (that Official was not
saved from it), new bytes under a picture name already stored are **not** written. They would change
what the person's Official shows before the subject-grade administrator chooses. The picture row
stays **Unchanged** with a warning naming the picture.
Once the new version is Official, uploading the files again brings the picture in. A picture name
not stored yet is added as usual. The review token covers each row's Add text whichever option is
selected, so the tokens for both options from one review stay valid. The per-plan endpoint
(`POST /api/decks/upload`) was retired on 2026-12-17. Upload ARES files is the app’s upload route.

If any selected item is marked **Replaces existing**, enter your current password on the
confirmation screen. The server uses the sign-in password check and the same rate limits.
The check applies to the signed confirmation for that import. Imports adding only New items
do not need a password.

**Import** writes the new files and the approved replacements in one database transaction.
Unchanged, refused and unresolved files are skipped. The signed confirmation binds the user,
the files, the destinations, the versions seen during the check and the exact replacement
choices. The server rechecks the decisions under the existing write locks. Changed files, choices
or saved versions require the administrator to check the files again.

---

## 8. Roles & authorization

- **Curation approval:** only a Site Administrator may set or remove the mark on a saved lesson
  plan or presentation version. Content Manager records the school's decision without trying to
  verify the committee's approval. Everyone who can read the version can see its mark, and only
  Site Administrators can see who approved it.

- **A student user type is expected (2026-12-13):** it will be its own auth collection and gets
  nothing by default: it is treated as signed out (`staffUser` in `access/staffUser.ts`) until
  access is granted on purpose. A unit test fails the day another auth collection is added. The one
  beside `users` today is `classroom-keys`, a program's key that no person signs in with (below).
- **Authority after waiting:** native user/plan updates and user/plan/version deletes acquire the
  shared administrator lock and relevant target/plan row lock before refreshing the caller and
  evaluating Payload access. This deliberately serializes those native mutations across plans;
  trusted `overrideAccess` writes retain their own authorization contract. A refresh rejects a
  missing, disabled or unverified account, or a revoked authenticated session, and uses current
  roles/assignments. Save-as-new and Make Official also recheck before committing their transaction;
  Save must still satisfy the current field split and any source-deletion permission. Failure rolls
  back the entire operation, including draft retirement and deletion cascades.
- **Account deletion.** The Users delete hook saves the account's permanent `uid` and last display
  name in `deleted_staff` in the same transaction as the deletion. Those are the table's only
  fields. Classroom Navigator uses the saved name to show who certified a lesson or ran a test.
  This begins with deletions made after the migration.
- **Open self-registration (decided 2026-07-09):** anyone may create an account from the login
  page's Sign up link (standard Payload create); new accounts are plain **Teachers** — the
  privileged fields (`roles`, `assignments`, `_verified`) are create-gated, and signups are
  rate-capped per address + site-globally. Password reset is Payload's native forgot/reset flow,
  emailed to the frontend `/reset-password` page. **Without email (amended 2026-11-01)** a Site
  Administrator's `reveal-reset-link` hands over the same token in person: as a link and QR code
  (built on the saved School address for teachers, else the administrator's browser address, never
  `ADMIN_URL`; see First sign-in below), and as a short one-time code
  (8 characters, 15 minutes, 5 tries, only an HMAC stored) that the person trades with their email
  on Forgot password (`redeem-reset-code`) for that token. The reset code itself never sets
  a password. **New accounts require confirmation once before sign-in (Payload
  `auth.verify`).** Site Administrator approval is the default on all sites, including existing
  installations. The sign-up form tells the teacher to contact their Site Administrator after
  creating the account. In Manage → System → Features, a Site Administrator can choose
  **Emailed link** under **New accounts are confirmed by** when `SMTP_HOST` is set. The switch uses
  the same password-confirmed save and change record as the other features. A failed settings read
  or missing SMTP configuration means Site Administrator approval. The switch governs new accounts.
  The account and its email job are saved together, and the worker retries delivery after save.
  The link opens `/verify-email`. The teacher can also ask the Site Administrator for approval.
  Password reset and sharing use their own email rules.
- In both modes, Site Administrators see the waiting count on Manage and in the top menu.
  **Manage → Users → Pending approvals** lists each waiting account with its sign-up date.
  **Approve selected** and **Approve all** apply the usual Site Administrator verification update to
  the submitted accounts. Approve all covers the accounts shown on the list. Existing emailed
  links remain usable until consumed or cleared. There is no resend endpoint. **Changing an
  account's email is Site-Admin-only** (a self-service change would claim an unproven address).
  The verify endpoint is rate-capped site-globally.
- **Add people (#698, #1014, #1465).** Only a Site Administrator may add teachers in Manage → People →
  Add people. Typed rows, delimited text and the first worksheet of an Excel Workbook (.xlsx) use
  the same import. A file holds up to 500 people and may include headings. Without headings the
  columns are First name, Last name, Email and optional Password. Recognized headings may come in
  any order, once each. Text uploads support commas, semicolons and tabs, with UTF-8 (including a
  BOM) or Windows-1252. The report counts ready accounts and sign-in codes
  separately and gives a reason and line number for each skipped row. Existing email addresses
  are skipped without changing the account.
- A blank password makes an approved Teacher with a sign-in code and `first_sign_in_pending`
  true. A supplied password must have 8 to 1,024 characters and contain a non-whitespace
  character. Payload stores it using its normal password hashing. The account is verified and
  ready to use, with `first_sign_in_pending` false and no sign-in code. People shows the Access
  grid for ready accounts immediately. The import discards the file. Plain passwords stay out of
  responses, reports, sheets, job records and diagnostics.
- **Ask them to choose their own password when they first sign in (#1014).** This optional box
  starts unticked. It sets the system-owned `mustChangePassword` field for accounts created
  with a password. The frontend and admin shells send those users to **Choose your password**.
  REST reads redirect there and REST writes are blocked while the flag is set. Sign-out and the
  password change remain available. The password change endpoint requires the user's current
  session and asks for a different password twice. It clears the flag with the password change
  in one transaction. First sign-in then continues to **What do you teach?**.
- **First sign-in with a code.** When at least one row needs a code, the upload shows an A4
  sign-in sheet with the school name, the sign-in page address (`/login`, issue 982), its QR
  code and the names and codes of those teachers. The sheet can be posted in the
  staff room or cut into slips. The address is the saved **School address for teachers**
  (`system-settings.schoolAddress`, issue 979), else the address the administrator used to open
  Manage. The server reads the saved address when it makes the codes or the reset link and sends
  it with them, so a change saved in another tab applies at once. Make a password reset and its QR
  code use the same address; emailed links still use
  `ADMIN_URL`/`SERVER_URL`. The setting is an origin only (http or https, host, optional port),
  saved by a Site Administrator through the password-confirmed System Save. Setup's first step
  fills it with the browser's origin when it is empty and not a loopback address. Each code uses the reset-code format and HMAC, bound to its account
  and issuance token. It works once, expires after `SIGNIN_CODE_TTL_DAYS` (14 days by default),
  and stops working after five wrong tries. Only the hash of the code is stored. A Site
  Administrator can issue replacements for eligible pending accounts from the upload report or
  an individual account. Replacement invalidates the old code. People marks teachers who
  still need to sign in with a code.
- At **First time? Use your code**, the teacher enters their name, email, code and password.
  Email and code prove the claim. Choosing an app under **Confirm and go to:** (or choosing
  **Confirm** when the Classroom Navigator setting is off) sets the display name and password,
  uses up the code and signs the teacher in as one transaction. A disabled or unverified account
  cannot use its code. Every refused claim has the same response and timing floor.
- **The code as a one-time temporary password (issue 982).** On the ordinary sign-in page
  (`POST /api/users/login`), when Payload refuses an email and password and the password has the
  shape of a code (`normalizeResetCode`: any case, dash optional), the server checks it as that
  email's first sign-in code, inside the same `withLoginCapacity` slot and after the same login
  rate budget. The check charges one of the code's five tries before comparing, and refuses an
  expired, used, replaced, disabled, unverified or elevated (any role or assignment) account. A
  valid code starts no session: the answer is `{ firstSignIn: { name } }` with no cookie, and the
  correct code's try is given back in the same transaction as the charge (if the refund fails, both
  roll back). The page then shows **Choose your password** (name filled in and editable, new
  password twice). Choosing an app under **Confirm and go to:** (or choosing **Save and sign in**
  when the Classroom Navigator setting is off) redeems the code through
  `POST /api/users/first-sign-in`, which checks it again. First sign-in refuses
  the code itself as the new password (any case, with or without the dash), on both pages, so the
  printed code cannot keep signing in. Every refused pair, whether a plain wrong password or a
  refused code, is Payload's own wrong-password answer (same 401 and body) after one timing floor
  counted from before the password check, so nothing shows whether the account exists or holds a
  code. A real password shaped like a code
  signs in normally, because Payload checks it first. `/first-sign-in` stays as a second way in.
- **One sign-in with Classroom Navigator (issue 1088).** The contract is
  `docs/CLASSROOM-MANAGER-API.md` §3–§4 (agreed `v1`); this records how Content Manager meets it.
  - **Setting.** `system-settings.features.classroomManager`, **Classroom Navigator is installed on
    this server** in Manage → System → Features, saved through the password-confirmed System Save.
    On by default; the `classroom_manager` migration adds the column with `DEFAULT true`, so
    existing servers are on too. A failed settings read is off. Display only: it grants nothing.
    ⚑ **Until Classroom Navigator is written, this checkbox and the account menu's Classroom
    Navigator link are broken on purpose** (David, 2026-12-22 and 2026-12-28): the link leads
    nowhere yet. Don't "fix" them or treat a dead link as a bug; e2e tests here check Content
    Manager's own behaviour, not where the link goes.
  - **Sign-in page (issue 1217).** The shared Boresha Learning page shows **Sign in and go to:**
    with two equal buttons, **Classroom Navigator** first and **Content Manager** second, while
    the setting is on. The first goes to `/login?then=classroom` (`CLASSROOM_MANAGER_HOP`); the second
    keeps the checked `next` path. The browser remembers which button was pressed. Enter goes to
    the remembered app, or to Content Manager on a new browser. `?then=classroom` (exactly that
    word) makes Classroom Navigator the Enter destination for that visit. With the setting off,
    there is one **Sign in** button. The account menu opens the same fixed hop in a new tab.
    Classroom Navigator's button is blue and Content Manager's is green, on every page that shows the pair.
  - **First password.** The sign-in code forms and the required password change offer the same
    two buttons under **Confirm and go to:** while the setting is on. Choosing Classroom Navigator
    carries the fixed hop through the first-sign-in teaching grid when it is due. Choosing
    Content Manager keeps the normal setup destination. A required password change keeps a
    Classroom Navigator choice as the Enter destination on `/choose-password?then=classroom`.
  - **The redirect (`login/page.tsx`).** A signed-in person at `/login?then=classroom` is sent to
    `/cbe/` on the request's own `Host` name, without the port, over `https` exactly when
    `SERVER_URL` is https (the switch that makes the cookie `Secure`), else `http`
    (`classroomManagerUrlFor`). ⚑ `X-Forwarded-Host`, `X-Forwarded-Proto` and `Forwarded` are never
    read: on the usual direct-port server nothing proves a proxy sent them, and Next.js keeps what a
    caller sent. An HTTPS proxy must pass `Host` on (docs/OPS.md "Going public"). Nothing from the
    query or a body becomes part of the address, so there is no open redirect; a host carrying a
    path, user name or backslash is refused. With the setting off, before the account is set up
    (`mustChangePassword`, which `getSession` sends to Choose your password first, or
    `firstSignInPending`), or without a usable host, the word is ignored and the usual `next`
    landing applies. A signed-out visitor is never redirected. **What do you teach?** still comes
    first when it is due (below): its `next` is then `/login?then=classroom`, the one sign-in-page
    address `what-i-teach` accepts, so Save or Skip for now goes on to Classroom Navigator.
  - **Account menu.** A centred blue **Go to Classroom Navigator** button (`.btn.btn--primary`)
    below the name and email, above **Change display name**; shown only while the setting is on,
    greyed out (a disabled button) until the account is set up. It opens in a new tab (David,
    2026-12-21), so the Content Manager page stays open.
  - **"Who is this?"** `GET /api/v1/classroom/me` (`endpoints/classroomMe.ts`) answers exactly
    `id` (the person's `uid`), `name`, `email`, `siteAdministrator` and `sessionExpiresAt` (the
    `expiresAt` of the session the request signed in with), `no-store`. Payload's `GET /api/users/me`
    is not reused: it answers 200 with `user: null` when signed out, returns the whole readable
    account and the token. Everything else is `401 {"error":"not_signed_in"}`: signed out, expired,
    an ended session, a non-staff login, a disabled or unconfirmed account, and (beyond the
    contract's list) an account that has not finished setting up, because Content Manager's own
    pages refuse it until then. The REST gate lets this one GET through while a password must be
    chosen, so it answers JSON rather than redirecting to an HTML page.
  - **Keep-alive and sign-out** are Payload's own `POST /api/users/refresh-token` and
    `POST /api/users/logout`; `tests/http/classroomSignIn.http.spec.ts` shows both work with only
    the cookie and answer with a `Set-Cookie` that can be passed on.
  - ⚑ **Cookie-only calls under strict CSRF.** With `SERVER_URL` set, Payload keeps a cookie only
    with an allowed `Origin` or a `Sec-Fetch-Site` header, and Classroom Navigator's server sends
    neither. So the REST gate (`app/(payload)/api/[...slug]/route.ts`, `classroomServerCall`) passes
    `GET /api/v1/classroom/me`, `POST /api/users/refresh-token`, `POST /api/users/logout`,
    `POST /api/v1/classroom/key` and the two staff GETs on as same-origin when they carry NEITHER
    header. A browser always sends one
    of them, so its requests meet Payload's check as before. The cookie handling is covered by
    `tests/unit/classroomManager.spec.ts` and `tests/int/classroomServerCalls.int.spec.ts`.
  - ⚑ **A renewal from Classroom Navigator is not undone by an open editor tab.** Payload's admin
    timers (and `IdleLogout`) hold the deadline of the last renewal this tab saw, and logging out at
    it would end the shared sign-in in both apps. So in the last 90 seconds, and again at the
    deadline, `IdleLogout` asks `GET /api/users/me` for the cookie's real `exp`; a later one goes to
    Payload (`setUser`), which moves its own reminder and logout timers. No answer, or the same
    deadline, and the deadline stands. A tab that wakes after its deadline can have Payload's own
    timer post a logout first, so `IdleLogout` also wraps the global `fetch`
    (`IdleLogout/expiryLogoutGuard.ts`): a `POST <api>/users/logout` sent at or after the tab's
    last known deadline, and not explicit, is an expiry, and is not sent while `/me` says the
    cookie ends later. That tab then shows Payload's signed-out page while Classroom Navigator keeps
    working. ⚑ An explicit Log out is ALWAYS sent, even after the old deadline, or a shared computer
    would stay signed in for the next person: the avatar menu's Log Out marks its request
    (`x-explicit-logout`), and every Log out Payload offers goes through its `/admin/logout` page,
    whose logout is explicit. `tests/unit/expiryLogoutGuard.spec.tsx` sends the logout with
    Payload's own request helper and pins how Payload sends it, and that only that page's view
    calls Payload's `logOut()`.
- **Classroom Navigator staff (issue 1089, contract §8).** `GET /api/v1/classroom/staff` returns
  `{ staff: [...] }` with all current accounts. Each entry has `id` (the permanent `uid`),
  `name`, `email`, `siteAdministrator` and `active`. An account waiting for approval or with
  sign-in turned off has `active: false`. `GET /api/v1/classroom/staff/{id}` returns that same
  entry for a current account, `{ id, name, deleted: true }` for a deleted account, or 404 for
  an unknown ID. The endpoints require a signed-in Site Administrator or the school key (next item)
  and send `Cache-Control: no-store`. A signed-out request gets 401. A signed-in Teacher, Subject
  Administrator or Site Administrator who must still choose a password gets 403.
- **Classroom Navigator's school key (issue 1090, contract §7).** One key that lets Classroom
  Navigator read the staff list, and the Official content addresses of contract §5 as they are
  built, when nobody is signed in. ⚑ **It is a program's key, not a person and not a fourth user
  type.** It is the one row of its own Payload auth collection, `classroom-keys` (`useAPIKey`,
  `disableLocalStrategy`), so it arrives as `req.user` with that `collection` and `staffUser`
  refuses it like any login that is not from `users`.
  - **Every other door is shut.** The collection has no REST or GraphQL routes (Payload's sign-in,
    refresh and `me` included), refuses every access, its key fields too, and is hidden from the admin
    panel. The REST gate and `proxy.ts` answer 401 to a request that carries a key anywhere but
    `isClassroomKeyAddress` (`lib/classroomManager.ts`), before any endpoint, page or server action
    runs. A new address the key may read goes in that list and wraps its handler in `classroomRead`
    (`endpoints/classroomAccess.ts`).
  - **Judged by the key alone.** Payload tries the cookie when a key fails, so a request that carries
    a key is never answered as the person whose cookie came with it: a bad key is 401.
  - **Making it.** `POST /api/v1/classroom/key`, for a Site Administrator who has finished setting up
    their account, by the server-only port and not from another website, answers 201 with the secret
    once. Payload stores it encrypted (with `PAYLOAD_SECRET`) and never returns it. Making a key
    removes the old one in the same transaction, under one lock.
  - **Revoking it.** **Manage → System → Features** says whether there is a key and when it was made;
    **Revoke key** asks for the password. ⚑ A replacement is a new row, and `classroomRead` checks the
    key again after the handler has its answer, so a request already running when the key was
    revoked or replaced gets 401 too.
  - **"From the server itself" is a port of its own** (`lib/serverOnlyPort.ts`, started by
    `instrumentation.ts`). Both Compose files publish container port 13001 on `127.0.0.1` only, as host
    port `1` + the main port (13001). It hands each request to the app's own port with a header holding
    32 random bytes this process made up; making and using a key need that header, or get 403
    `not_from_server` before the key is judged. ⚑ **Never decide this from the main port.** That port is
    on the school network, and Docker can show a device there (over IPv6, or behind a hotspot the server
    runs) as the same gateway address a call from the server has, with any `Host` it likes. On the
    server-only port `lib/fromThisServer.ts` then turns away the app's other containers (the caller must
    be loopback or the container's gateway, by the address the sign-in limits use, so
    `AUTH_TRUSTED_PROXY_CIDRS` counts), anything a proxy passed on, and any `Host` but a loopback one.
    If the port cannot open, the app runs and logs it, and no key can be made or used. Docker Engine
    before version 28 let a device on the same network segment reach a loopback-published port by
    routing to the container, so a server that also runs a Wi-Fi hotspot needs version 28 or later.
    `scripts/test-restore-db-stack.sh` asks both ports from the server and from its network address.
  - ⚑ **The current key is named outside the database** (`lib/currentClassroomKey.ts`): the file
    `classroom-key/current` on the data volume holds the current key's `apiKeyIndex`, and a key works
    only while its row is that one. A restore, an undo or a go-back changes the database and not that
    file, so a key revoked or replaced since stays dead from the first request, and one that is still
    current keeps working. The file is written, synced, before the change commits; without it no key
    works. Manage shows a key only when it works.
  - **Copies.** Starting fresh on a copied server removes the key.
- **What do you teach? (#699, #923, #1014).** On first sign-in, imported teachers
  and other teachers without editing access see this page before the tour. **Save** stores the
  ticked subject-grades in the user's private `teaches` list. **Skip for now** leaves that list
  as it is. Either finishes the step
  for the account. **What I teach** in the account menu reopens it with saved choices ticked;
  a Site Administrator has no such menu item, and at `/what-i-teach` sees "As Site Administrator
  you can already edit everything." and **Continue** instead of the grid (#856). The rows are the
  current Subjects that have at least one Grade 10–12 subject-grade (also in the review grid). The
  columns are Grades 10, 11 and 12. A grade opens when the first plan for that grade exists
  anywhere on the site. Cells with no plans show a dash. Only the account owner can read or save
  their list, and the data migration starts existing accounts with their assignments and editing
  requests, including decided requests. Site Administrators start with an empty list.
- After saving, **Would you also like to help edit?** offers the saved cells where the teacher
  has neither editing access nor an existing request. It starts with no boxes ticked. **Ask for
  editing access (N)** sends the selected requests through the bulk request endpoint, and **No
  thanks** continues without making any requests. If there are no eligible cells, Save continues
  straight to the next page.
- **Message the Site Administrator** (#856) on the same page sends the teacher's note as one
  Message to every Site Administrator (`POST /api/messages/to-site-administrators`). The server
  chooses the recipients and ignores any the caller sends. Each Message is created through the
  Messages collection, so the sender is the session user and the daily `message` limit and length
  rule apply, as for the lesson page's Request editing access message.
- Each cell selected in the optional editing step saves one pending editing access request for the
  signed-in teacher and subject-grade. The lesson page’s **Request editing access** saves the same request and still
  sends a Message to administrators. While the signed-in teacher's own request for the plan's
  subject-grade is pending, the lesson page shows a disabled **Editing access requested** in its
  place (#729); a decided request does not count. The daily limit still applies server-side to
  repeated messages for a pending request. Each decision records its status, administrator and time. A new request after a
  decision receives a fresh ID.
- **Manage → Users → Pending approvals** includes waiting accounts and editing access requests.
  The number by **Manage** in the top menu and the banner on Manage count everything waiting for
  this administrator (#728): waiting accounts for a Site Administrator, plus the pending requests
  they may decide. A Subject-grade administrator's count covers only requests in their own
  subject-grades; a Teacher with editing access sees no number. The banner names each kind, for
  example "1 new account and 3 editing requests are waiting for your approval". No Message is sent
  for a request made from the grid. A Site Administrator can review all requests. A Subject-grade administrator sees only their
  subject-grades and the teachers who requested them. The review grid includes any additional
  grades requested from lesson pages. Approve selected and Approve all apply to the requests
  shown for the chosen teachers. In a teacher’s grid, the row and column boxes select their
  requests, **Approve N** grants the checked cells, and **Refuse all** closes the requests shown
  for that teacher without a grant. Approval uses the regular assignment checks and records a
  Message that names the subjects and grades granted. The grant, decision and Message save
  together. A grant made from Roles & Access also closes the matching request.
- **First-user bootstrap (amended 2026-12-12).** An installation with no accounts shows
  **Set up this school** at `/login`. A technician can complete the form in a phone or computer
  browser. It first asks Offline or Online school (see "Offline or Online school"), then requires
  the school name, the ARES school code, the first Site Administrator's name
  and email address, and a password entered twice. The code starts with `ARES-S` and has four to
  six digits, for example `ARES-S0035`. It is trimmed and saved in upper case.
  School details, the administrator's account and session, and the setup user ID and time
  (`setupBy` and `setupAt` on System Settings) save in one transaction. The first successful
  submission uses Payload's native first-register operation, verifies the account, and signs in the
  Site Administrator without sending email. The browser opens **Set up this school** at `/setup`. The existing Installation ID stays with the server.
  Ordinary anonymous `POST /api/users` is refused while the users table is empty, so a direct request
  or stale `/signup` page cannot strand an unverified first administrator. An advisory lock allows
  only one setup to succeed. Once any user exists, first-register returns 403 and `/login` shows
  sign-in. An internet-facing empty installation must be deliberately bootstrapped before exposure.
- **Set up this school.** Only a Site Administrator can open `/setup`. Manage shows the link until
  the administrator finishes or skips setup. The five parts cover school details, teaching materials,
  teachers, backups and a summary. Choose teaching materials already in Lesson3, ZIPs in the server's
  incoming folder, or a ZIP sent from a phone or computer. The server lists the ZIPs itself and the
  browser uses its IDs. The installation mounts `SCHOOL_INCOMING_DIR` read-only into the app.
  A ZIP can have only some of the materials. A date from `LESSONS.json` takes precedence over the
  newest file date inside a ZIP. The review labels the file-date guess. The newest available copy of
  each item wins. An equal date keeps the copy in Lesson3. Plans match by unit ID, presentations by
  lesson ID, pictures by their art name within the lesson, and supporting documents by their existing
  attachment and file type. Supporting documents with ARES IDs follow the upload's rules (issue 1215):
  copies with the same document ID and type are the same material, and a copy with an ID wins over one
  without. When plans in the selected ZIPs give the same document ID to different units or document
  kinds, both files are refused. Copies of the same document across ZIPs can still use the same ID.
  Older plans and presentations can use the normal upload's legacy
  matching. The review shows counts by source and date, names plans with no presentation, and lists
  each stored supporting document that will move to Recently deleted. It says why an older document was
  left out, and which ARES documents are of kinds that are not stored. The server folder import
  prints both.
  If a large ZIP upload pauses during setup, choose the same ZIP again within an hour to continue.
  **Use these** starts one background import with the standard replacement at 1.0.0 where that
  replacement can move Official. A person's Official version retains the standard upload protection.
  The importer writes winning plans before their dependants and checks the selection again before
  saving. Within each pass, it works from the oldest source to the newest. Teachers can use the
  server while files are being prepared. The setup progress record keeps a JSON list of the plan
  and deck version IDs being prepared and the start time. This is job status, contains no teaching
  content, and is read only by Site Administrators.
  The teacher step uses the standard Add people import and printable sign-in sheet. The backup step
  shows the existing disk and USB backup status. The summary shows the school, code, Installation ID,
  teaching materials, teachers added, backups, app version and the person who set up the school.
- **Copied-school decision.** While a different hardware ID is pending, every page opens
  **This server was set up before**. It shows the school name, the recorded setup date
  and name when available, and counts of accounts, saved lesson plan and presentation versions,
  and discussions. The server limits requests to sign-in, sign-out and the two decisions.
  **Keep everything** requires a signed-in Site Administrator of this installation. It confirms
  the pending hardware ID and keeps the school's records and identity.
  **Start fresh** works without an account. The technician types the copied school's ARES school
  code from the ARES school list or the school's ARES server. The page and its API responses
  withhold the stored code, and the confirmation token is keyed with the server secret.
  Five wrong codes lock Start fresh for 15 minutes across all callers. The server checks the
  code before starting the required encrypted pre-change backup. The reset clears the school details,
  accounts, retained names of deleted accounts, school-made versions, drafts, discussions,
  messages and related private records in one transaction. It keeps the ARES releases, uploaded
  presentations and supporting files.
  If a removed version was Official, the latest release in the current round takes its place when
  available. Replaced releases stay in the archive.
  The reset gives the installation and kept records new worldwide identities, confirms the new
  hardware and opens **Set up this school**. A backup or database failure keeps the old school
  and the pending decision.

| User type | Scope |
|---|---|
| Teacher | Global baseline — view/export Official versions. Editing access may be granted for specific subject-grades. |
| Subject Administrator | Per subject-grade (at most one) — structural + admin-only fields, mark official, grant and revoke **editing access** within that subject-grade, and **hand administration over** to one of that subject-grade's existing editors (see D6a below: they may not *remove* an administrator, their own row included) |
| Site Administrator | Global — everything, incl. user/role/taxonomy management |

- **Version read access (David, 2026-12-16, #921).** In each subject-grade where a teacher
  lacks editing access, the server permits only the Official version of each lesson plan and
  presentation. Teachers with editing access and Subject Administrators can read retained versions
  in their own subject-grades. Site Administrators have global access. The replaced-version and
  unsaved-work rules in §6 still apply. Payload version lists omit inaccessible versions. By-id
  reads, exports, previews, downloads and teacher aids return 404 for them. A shared lesson page
  link to a retained working copy of that plan opens the current Official with a notice. A retained
  presentation link opens the Official presentation for that lesson when it is on the plan.
  Missing and replaced links keep their unavailable behavior. Messages and Discuss keep the stored
  label and link for retained versions. Compare links require both versions to be readable.

- **Canonical user model (amended 2026-07-29; clarified 2026-08-17).** There are **three user types**:
  *Teacher*, *Subject-grade administrator*, and *Site administrator* (sentence case). **"Editor" is
  not a user type.** An `editor` assignment is a per-subject-grade *editing-access capability*, so a
  Teacher who holds one remains a **Teacher** and shows a separate **"Editing access: …"** scope line.
  The stored assignment value remains `'editor'` and the access functions continue to enforce it;
  retaining that internal identifier does not restore the retired account class. The accurate title
  *Subject-grade administrator* is used wherever the scope is not shown beside it (the grant is one
  subject-grade, not a whole subject).
- **Subject** = academic discipline only. **SubjectGrade** = subject + **integer** grade; the assignable unit roles attach to. Display as "Grade N". "Math Grade 4" and "Math Grade 5" are independent.
- **Grade range (decided 2026-10-14):** subject-grades use whole numbers **1–12**, enforced on the
  server. Manage → Subjects and grades offers grades from a pre-populated dropdown (its "+ Grade"
  control lists only the Grade 1–12 columns not already shown). Grade remains a numeric field, with no
  separate Grade collection or administrator-managed grade list. Revisit this model only if grades need
  additional attributes, such as alternate names or banding.
- **Deleting a subject-grade** (unticking its box) is refused while it has lesson plans or saved
  versions, or while Recently deleted can still restore items to it (§ Recently deleted). Role
  assignments do not block it; they are removed with it.
- Per-subject-grade scoping is expressed inside Payload access functions.
- Promoting a Subject Admin where one exists **auto-demotes** the prior holder to a Teacher with editing access for that subject-grade, in one transaction.
- ⚑ **D6a — appointing and vacating a Subject Administrator. ASYMMETRIC as of 2026-08-19; read the
  amendment below before the original rule, which it changes.**

  **The original rule (operator decision, 2026-08-16): only a Site Administrator may appoint or
  vacate a Subject Administrator.** A Subject Administrator manages **editing access** within their
  subject-grades and nothing above it — they may not appoint their successor. The earlier wording
  "manage scoped roles" did not disambiguate this, and the shipped code did not either:
  `enforceAssignmentScope` gated *which subject-grade* a touched row belonged to and never inspected
  the row's `role`, so a Subject Administrator could write a `subjectAdmin` row inside a grade they
  administered — and, through `autoDemotePriorSubjectAdmins`, demote themselves in the same write.
  "At most one per subject-grade" combined with "the incumbent chooses their replacement" is an
  unusual governance property for a role that also controls marking versions Official.
  **This is a server rule, not a UI one.** The guard lives in `enforceAssignmentScope` and covers
  every write path including the generic `PATCH /api/users/:id`; the routes
  (`/:id/{assign,unassign}-subject-admin`, both Site-Admin-only **until the amendment** — see below)
  assert it a second time so a caller gets an honest 403 on
  the route they used. Pinned in two places, deliberately — **three since the amendment, listed under
  it; do not read this sentence as the current inventory**: `tests/unit/enforceAssignmentScope.spec.ts`
  drives the hook directly for every branch (grant, revoke, role change, the narrowness case, and the
  system-cascade exemption), and `tests/http/userAssignments.http.spec.ts` proves the refusal over a
  real request on both the route and the generic PATCH. ⚑ The branch cases are NOT in the wire spec,
  and that is the point: they were, until an earlier test in the same file appointed a new
  administrator and — through `autoDemotePriorSubjectAdmins` — demoted the very account those
  assertions used as their caller, so the refusal came from collection access and the test passed
  with the guard deleted.
  **Forward-only.** An installation deployed before this guard may already hold `subjectAdmin` rows
  written by a Subject Administrator. The rule changes what is permitted from now on; it does not
  retroactively invalidate those grants and must not try to.
  **A Subject Administrator still SEES who administers their subject-grade** — scoped information
  they already effectively hold. Removing the control without showing the fact would leave them
  unable to answer a question they legitimately need answered; leaving the control while refusing the
  write would teach them the app is broken.

  ⚑ **AMENDED 2026-08-19 (operator decision): A SUBJECT ADMINISTRATOR MAY HAND ADMINISTRATION OVER,
  BUT MAY NOT TAKE IT AWAY.** The rule above is split around the mechanic it was built on:

  - **Adding** a `subjectAdmin` row is permitted inside a subject-grade the actor administers. Given
    ≤1 and the auto-demote cascade, that IS a handover: the actor loses the role in the same
    transaction. The action is append-only in form and self-demoting in effect, so it cannot be used
    to accumulate power — which is what made the original prohibition safe to relax.
  - **Removing** one stays Site-Admin-only, whoever the row belongs to. Nobody may eject an
    administrator, and nobody may resign by deleting their own row.
  - ⚑ **The successor must ALREADY hold editing access in that subject-grade.** This is the
    operator's blast-radius narrowing: a mis-click can only reach somebody already trusted with this
    subject-grade's content, and it makes a handover two deliberate steps (grant editing access, then
    promote) rather than one. Read from the target's rows as they stood **before** the write, so a
    single `PATCH` cannot grant both at once.

  **Why the relaxation, when the original reasoning still stands.** The concern was governance: "at
  most one per subject-grade" plus "the incumbent chooses their replacement" is unusual for a role
  that controls marking versions Official. What changed is the direction of the asymmetry, not the
  concern. An administrator leaving a school can now hand their subject-grade to a colleague without
  a Site Administrator in the loop, while nobody can be *stripped* of the role except by a Site
  Administrator — so the failure mode the original rule prevented (an administrator being displaced
  by someone at their own level) is still prevented. A Site Administrator remains the only route
  back: a handover cannot be undone by the person who made it.

  ⚑ **Provenance, added with the amendment (operator decision 2026-08-19).** Every `assignments` row
  now carries system-written `grantedBy` / `grantedAt`. The audit query recorded for D6a "cannot
  distinguish a legitimate Site-Admin grant from a self-appointment", because the data did not carry
  the answer; a handover is irreversible to the person making it, so "who did this, and when" needs
  an answer in the data rather than in someone's memory. On **every** row, not just `subjectAdmin`
  ones — editing-access grants are the more frequent audit question and the migration costs the same.
  Nullable with no backfill: a row that predates this knows nothing about its own origin, and a null
  means *unknown*, never *nobody*. ⚑ It is scoped to the **life of the row** — revoke an assignment
  and the record of who granted it goes with it, so the question is answerable only while the
  assignment stands. Answering it afterwards would need an append-only grant log, deliberately not
  built.

  **Where the amended rule is pinned** (the sentence above about the branch cases still applies):
  `tests/unit/enforceAssignmentScope.spec.ts` for every branch, `tests/int/subjectAdminHandover.int.spec.ts`
  for the cases needing a database including the demote cascade, and
  `tests/http/userAssignments.http.spec.ts` at the wire in **both** directions — the permitted route
  handover, the refusal to delete one's own row, and a three-step sequence in which the identical
  generic `PATCH` is refused, then permitted once the target gains editing access, which is what
  identifies *which* rule a 403 came from now that there are two.

  **In the UI:** a Subject Administrator gets the fact, one control over it (hand over to an existing
  editor, with a confirmation naming the self-demotion and that only a Site Administrator can give it
  back), and **no remove control**. Where the subject-grade has no editors yet, the panel says how to
  proceed rather than showing nothing — silence produces the same "the app is broken" reading as a
  refused click.
- `class` is a reserved keyword — the entity is always **SubjectGrade**.
- **Email privacy:** non–Site-Admins never see other users' email addresses; attribution shows username.
- **Amended 2026-08-02 — one carve-out, for granting editing access.** A **Subject Administrator**
  sees the email addresses of the users listed in **Manage → Roles & Access** (named *Editing access*
  until 2026-08-18) for their *own*
  subject-grades: both the current editing-access holders and the candidates in the grant picker.
  Operator decision.
  **Rationale:** granting editing access is an authorization decision, and a display name is not an
  identifier — two teachers can share one, so a name-only picker lets an administrator grant edit
  rights over a subject's content to the wrong person, with no way to notice. The address is the
  only identifier the system already holds. Withholding it made the *privacy* rule safe at the cost
  of making the *authorization* act unsafe.
  **Bounds — this is a carve-out, not a repeal.** `emailReadAccess` (the `users.email` field access)
  is UNCHANGED: still Site-Admin-or-self, so the REST/Local API and every other surface keep hiding
  addresses from Subject Admins. The carve-out is delivered by a trusted server-side projection in
  the Manage view only. Teachers without an administrative role see no part of this section.
  ⚑ **State the exposure honestly: the grant picker necessarily lists the WHOLE roster.** An earlier
  draft of this clause said the carve-out "reaches only the subject-grades that administrator already
  administers." That is true of the *current editing-access holders* list, and FALSE of the
  *candidates* list: to
  grant access you must be able to pick anyone, so `addable` is every non-Site-Admin user with no
  assignment in that subject-grade — effectively every teacher in the system. A Subject Administrator
  therefore sees **every non-Site-Admin user's address**, not only those of people in their subjects.
  That is inherent to a grant picker rather than an implementation choice, but it is a materially
  wider exposure than the sentence it replaced implied, and it is the thing to revisit if this is
  ever narrowed (a search-as-you-type picker that resolves addresses only for a chosen candidate
  would bound it). Site-Admin addresses are excluded because site admins are not grantable.
  See `docs/DECISIONS.md` 2026-08-02.
  **The Roles & Access table (issue 1141, 2026-12-22)** also shows a Subject Administrator the
  subject-grades they do *not* administer, greyed and closed: the administrator's display name and how
  many people can edit, never an address or who those people are.
- **User directory (amended 2026-07-02, with messaging):** every authenticated user may read the
  roster of user **display names** — messaging's user picker requires it (§10 "any user may message
  any user"). This deliberately relaxes the earlier self-only read tightening (2026-07-01) at the
  collection level ONLY: emails stay owner/Site-Admin-visible and roles/assignments stay
  field-hidden from non-admins, and server-side authorization decisions that depend on admin-only
  fields keep using trusted server projections, never client-visible data (DECISIONS 2026-07-02).

---

## 9. Generation, export & sharing

- Export any version, Official or Not Official, as **DOCX** (every document it has) and **PDF**, via the embedded generator.
- Print, save-as-PDF/DOCX, and email-as-attachment are in scope. **PDF, email-out, and message links/attachments are confirmed in scope** (see §10): a lesson artifact is referenced by **(version, document, kind)** where `kind` is `docx | pdf` — a stable, access-gated, version-pinned URL (generation is content-stable, so it resolves deterministically). There is a **single document layout** (the earlier standard/compact "layout"/`format` axis was removed 2026-07-03): one five-column framework table, no separate Resource column, with the stored ARES video/reading links rendered inline beneath the phase label. Only the deliverable `kind` varies. Email attaches freshly-generated bytes; messages link the URL. Persisting/caching artifacts is a later optimization, not required first (generate-on-demand behind stable URLs avoids reintroducing a media/storage layer).
- ⚑ **A PHONE OFFERS NO WORD *DOWNLOAD* (≤640px, operator decision 2026-08-29).** Neither the
  per-document pill nor the `.zip`. Word by **email** is unaffected at every width, as is every
  format on every larger screen. Reading and printing are the PDF's job; the only reason to want the
  `.docx` over the PDF is to edit it, and editing it in a phone's Word app forks the document away
  from the system — no version, no Official pointer, no provenance — which is what §0's
  "edit the data, never the document" exists to prevent. **This is progressive disclosure, NOT an
  authorization boundary** (the same framing §5 applies to the ≤640px editing rule): the endpoints are
  unchanged and no handler gets a viewport check. ⚑ It is drawn on WIDTH and must stay so — Windows
  tablets are in real use and must keep the `.docx`, and they report a coarse pointer, so a
  `pointer: coarse` query would hide it on exactly those devices. Reasoning: DECISIONS 2026-08-29.
- **PDF = convert the generated DOCX, never a parallel renderer** (one source of layout truth — the same rule that limits the mammoth view to a *content* preview). A semantic converter (Pandoc, HTML→PDF) reinterprets layout and would not match the approved DOCX, so it is disqualified for the exact artifact.
- **PDF converter — DECIDED AND SHIPPED (this bullet said "OPEN decision… decide by fidelity test" until 2026-08-21).** The engine is **Gotenberg wrapping headless LibreOffice**, in a sidecar container, called behind the swappable `docxToPdf(buffer)` seam (`src/generator/docxToPdf.ts`). The 2026-06-14 constraints it had to meet are unchanged and were met: **faithful**, **free**, **fully offline / no cloud**, self-hostable. ⚑ The golden-file fidelity test this bullet promised as the deciding mechanism was **never the acceptance route and no longer exists** — `scripts/pdf-fidelity-check.ts` was retired 2026-07-20 because its Word-vs-LibreOffice methodology had already been abandoned and its parser was broken (DECISIONS 2026-07-20).
- **Document IDs in the files (issue 1165).** When a version has document IDs (§3, R3), each Word file
  carries its own as custom properties (`documentId`, `kind`, `unitId`, `docPropsVersion`), written by the
  vendored generator, with the document and unit IDs as Keywords. The converter keeps Keywords and drops custom
  properties, so `docxToPdf` then adds the same names to the PDF's document information dictionary
  (`generator/pdfIdentity.ts`). It reads them from the DOCX being converted and appends one incremental
  update, so the converter's own bytes do not change. Other keywords already
  in the PDF stay, after the IDs. A PDF it cannot add them to is an error, never a PDF without its IDs. A document with no ID of its own gets none of this, in Word or PDF: every document of a
  version from before 1.3.0, and any kind the ARES file left out. The IDs are not visible on the page.
  Presentations follow the same rule (issues 1201 and 1212). The vendored deck builder writes `documentId`,
  `kind` (`Presentation`, `TeacherNotes` or `Handout`), `unitId`, `lessonId` and `docPropsVersion` into the
  PowerPoint file, the teacher notes and each handout, with the three IDs as Keywords. When the PowerPoint
  file has a `documentId`, its PDF gets that file's identity, and otherwise the PDF is not changed.
  `ReferenceFigures.pdf` has no Office file behind it, so it gets its `documentId`, `kind`, `unitId`,
  `lessonId`, `docPropsVersion` and Keywords from the spec, when the spec has an ID for it.
  ARES writes the same names into the files it makes itself (issue 1215), with `quizId` in Quick Checks
  and `replacesDocumentId` when a new ID takes over from a retired one. The upload reads them to place
  and replace Quick Checks, answer keys and materials (§7, Bulk import of supporting files). Those files
  are stored and downloaded exactly as they came.
- ⚑ **THE OPERATIONAL LIMITS OF THAT CHOICE (measured 2026-08-21).** They are LibreOffice's limits plus the caps deliberately placed around it, and they are written here because every one of them is invisible until it bites:
  - **Throughput is CPU-bound and roughly two conversions at a time, by design.** `cpus: 2.0`, `mem_limit: 1024m` on the sidecar; `PREVIEW_PDF_MAX_CONCURRENT` = 2 for the synchronous editor path (`lib/conversionLimit.ts`) and `JOBS_AUTORUN_LIMIT` = 2 for the queued export path. Each conversion is multi-second. Rate is capped separately (`previewPdf` = 10/min/user).
  - **Timeouts are matched on purpose:** the sidecar's `--api-timeout=120s` and the client's `GOTENBERG_TIMEOUT_MS` (default 120 000). The queued path retries; the synchronous preview does not — it 503s.
  - ⚑ **THERE IS NO AUTOMATED PDF FIDELITY GATE.** DOCX is the authoritative layout deliverable and PDF is a faithful-but-unverified derivative, so a PDF-only regression is caught by eye. This matters because **PDF is what most teachers open** — it is the anonymous public download format, and the teacher-facing default is served inline.
  - **Fidelity depends on fonts, and the server's fonts affect ONLY the PDF.** A DOCX merely *references* Arial and renders correctly in Word on any machine that has it; the conversion is the only place the server's own fonts matter. Stock LibreOffice substitutes Liberation Sans for Arial, whose vertical metrics shifted **table row heights** versus Word — hence the local Gotenberg build with real Microsoft core fonts (`gotenberg/Dockerfile`).
  - **The sidecar image cannot be built offline, and cannot be freely redistributed with the fonts in it.** The font installer downloads Microsoft's cab files at build time under an EULA that forbids vendoring them; the supply-chain pins fail loudly (by design) when Debian moves, and re-pinning needs network. See `docs/archive/NEXT-SESSION.md` for the packaging consequences.
  - **Single point of failure, and the cache is what makes public serving cheap.** If the sidecar is down every PDF path throws `PdfConversionError`. Official versions are pre-warmed into the artifact cache on becoming Official, so public downloads should be **cache hits, not conversions** — and `ARTIFACT_CACHE_MAX_BYTES` (default 8 GB, holding both kinds per version) is therefore a capacity decision, not a tuning knob: once it thrashes, a cheap path silently becomes an expensive one with no code change.
  - ⚑ **`lib/conversionLimit.ts` is an IN-PROCESS counter.** The day the online tier runs two app containers, the concurrency cap becomes 2-per-instance rather than 2 overall; a shared (Postgres-lease) bound is noted there as an unbuilt follow-up.
- Generation can take seconds for large bundles — run it without blocking the UI and show progress; stream/queue as appropriate on the chosen host.
- **Per-document serving + pre-warm (teacher-first track, 2026-07-08).** Besides the whole-export
  .zip, each deliverable is individually downloadable at its (version, document, kind) URL
  (`GET /:id/export/doc?doc=<tag>&as=docx|pdf`), served from the artifact cache: **PDF inline**
  (opens in the browser — the teacher-facing default), DOCX as attachment. When a version becomes
  Official (make-official or first ingest), both kinds are **pre-warmed** into the cache via the
  Jobs Queue, so teachers effectively read stored official PDFs/DOCX; the cache stays a disposable
  optimization, never a storage layer of record.
- **Classroom Navigator downloads** (issue 1091,
  [contract §5](docs/CLASSROOM-MANAGER-API.md#5-reading-lesson-content)). Staff and the school key can list
  and download Official content across all subject-grades, using permanent ARES unit and lesson IDs.
  The list gives a tag derived from the existing artifact cache identity and says whether each
  Official version matches the school's newest retained ARES import. A cold download starts
  preparation through the existing export and presentation render paths and returns `202` with
  `Retry-After`. A failed preparation or a missing complete cache entry after the build returns
  `503 preparation_failed` with a retry time. A completed file carries the list's tag as its `ETag`.
- **Supporting documents.** Add files through **Upload**. A file can cover a lesson or the whole
  sub-strand. Files with ARES IDs are placed and replaced by those IDs. Files follow the sub-strand across version changes. Signed-in users can download them
  from **Supporting documents** in the catalogue, where generated documents appear first and uploads
  follow by kind. Use **Manage → Clean up documents** to find and delete stored documents.
  Removing a sub-strand removes its uploads.
- **Public artifacts (direction decided 2026-08-12; launch corpus/licence still open):** public
  discovery may serve a generator-derived online preview and PDF for a deliberately public Lesson
  Plan's **current Official** version. This is a narrow public route, not anonymous read access to
  `lesson-bundle-versions`; non-Official versions are never public. Anonymous PDF requests are
  serve-only from pre-warmed artifacts and must not become an unbounded Gotenberg trigger. **PDF is
  the only anonymous download format. Word/DOCX requires an authenticated account because it is the
  editable artifact.** Public UI omission is not the access boundary: every public artifact handler
  must reject DOCX server-side. Favorites, editing, internal messaging and version history also
  remain authenticated. See `docs/DESIGN-public-library.md`.

---

## 10. Cross-user workflows (confirmed in scope, 2026-06-14)

These are **features of "The App"** (§2) — common to every role, role-aware per §13. Confirmed
wanted (Phase 2+ track; build order per §2 open decisions). All are ordinary Payload
collections / endpoints / hooks + the Jobs Queue — none affects the generator/versioning core.

- **Browse / search / filter** lesson plans and versions by subject-grade, official status, contributor, favorites.
- **View + export/print**, and **email a document** to any address (server-side send; SPEC §9/§11).
- **Internal messaging + notifications** — any user may message any user, optionally attaching/linking a
  bundle; the recipient is notified of waiting messages. (Supersedes Lesson2's inbox; a
  deletion-request flow can ride on the same messaging substrate if wanted.)
  Every message, the system-generated upload summary included, is limited to 5,000 characters
  (operator decision 2026-10-27). A summary lists as many lessons as fit and ends “…and N more. See
  Lesson Plans for the rest.”; the upload report always lists every lesson. Internal lesson paths
  render as links, with normal lesson-page authorization.
  Specific-version links keep a server-generated label after version or lesson deletion and show
  "this version is no longer available" without substituting the Official version. Whole-lesson
  links carry no version label and retain their existing behaviour. A reply identifies its original
  message; the server verifies the caller is its recipient, chooses the original sender as the reply
  recipient, and copies the reference, including an unavailable-version label. Browser labels are
  ignored. Migration backfills labels only where a referenced version survives; older references
  already cleared by deletion cannot be distinguished from whole-lesson links.
- **Presentations** are emailed, messaged and discussed the same way (issue 654): one presentation
  from its lesson's Presentation menu, or every presentation of a version as one PDF `.zip` from
  Share. Bulk PowerPoint ZIP download and email were removed by owner decision on 2026-12-24; single
  presentation PowerPoint remains available. A message or post references either a lesson version or a presentation version, never both,
  with the same server-written label and read checks. A presentation file of 10 MB or more is emailed
  as a sign-in link instead of an attachment. A presentation link opens the lesson plan page at that
  lesson with its Presentation menu open (DECISIONS 2026-12-07).
- **Discussions** — a forum for existing signed-in users, with chronological replies, title-only search,
  saved-version references, and an unread dot (blue in the list, white in the header) for contributors and authors of versions referenced
  by a new topic. Authors can edit their own posts for 15 minutes and withdraw them at any time (see
  "Edit and withdraw" below). Site Administrators can pin topics, mark them Handled, irreversibly
  redact titles or posts, and delete whole threads. Manage → System provides a password-confirmed off switch;
  while off, only Site Administrator reading, redaction and deletion remain. Design and release order:
  `docs/archive/DESIGN-discussions-2026-10-09.md` §16.
  - **Edit and withdraw** (issue 1235, rule changed by the owner on 2026-12-24). Only a post's author can
    do either, and only while the forum is on; a Site Administrator has no exception and redacts
    instead. `POST /api/discussion-topics/:id/edit` `{ "title", "body", "expectedEditedAt" }` and
    `POST /api/discussion-replies/:id/edit` `{ "body", "expectedEditedAt" }` work for 15 minutes after
    posting, then answer 403. `expectedEditedAt` is the post's `editedAt` when the author opened it (null:
    never edited); if the post was edited since, the answer is 409 and nothing is written. The server
    writes `editedAt` and the post shows "Edited". The old text is not kept. References and tags cannot
    be changed. `POST …/:id/withdraw` works at any time and cannot be undone: it erases
    the text, and a topic's title, and writes `withdrawnAt`. "Withdrawn by the author" stands in its
    place, and the post, its replies, its reference and its tags stay. A withdrawn or redacted post
    cannot be edited (409). Both actions refuse a browser on another website or port (403). REST updates
    stay closed to everyone.
  - **What a post is about** (issue 1192). A post with a reference may also name one lesson
    (`refLesson`), one slide (`refSlide`, presentations only) and up to three tags (Mistake, Unclear,
    Too long, Idea). The server checks each against the referenced version and refuses a lesson or slide
    that version does not have. With a presentation it writes the lesson itself. It also writes
    `refLessonKey`, the lesson key the usage counts use. A presentation whose lesson is no longer in the
    Official version keeps its own key, never that of the lesson now at its number. It writes `refDeck`,
    the presentation, which stays when the referenced version is deleted, and the post's date. A slide
    number is its place in the presentation editor's slide list, starting at 1. Every composer says,
    under the text box, not to write students' names or ID numbers.
  - **Most discussed** (`/discuss/most-discussed`), for everyone who can read the forum, counts posts
    per lesson plan (`refPlan`), lesson (plan and `refLessonKey`), presentation (`refDeck`, all its
    versions, deleted ones too) or slide. **A slide row is one slide in one presentation version**,
    because a rebuild can renumber the slides; its label says "(rebuild N)" after a replacement, because
    version numbers start again, and a deleted version has no slide rows. A lesson that was given an
    ARES ID after posts were written about it is still one row: its local and ARES keys, in any version
    of the plan, are matched when the counts are read. A topic and its replies count toward what the
    topic refers to; a reply also counts toward its own reference, once per item. Redacted and
    withdrawn posts do not count; replies under such a topic do. The order is by different teachers (posts by deleted
    accounts add none) or by total comments. Filters: subject, grade, period (this term by the term
    dates in use, or in a holiday the term just ended, up to its last day, or the last 90 days when none
    are set; this year; all time; by each post's own date), tag and status. The tag is each counted post's
    own, so a tagged topic does not bring its untagged replies. The status is the topic's, and its replies
    follow it: Open (the default) counts topics not marked Handled, and the others are Handled and All.
    It is one SQL aggregate, 50 rows a page, with
    one more read for the lesson keys at the lesson level. Each row links to `/discuss?about=…`, the
    topics about that item, including topics where only a reply refers to it, but not topics with no
    post left that counts. While the forum is off, the page and its data are refused to everyone. Posts
    written before issue 1192 have no lesson key or slide, so they count only toward their lesson plan
    and presentation.
  - **Handled** (issue 1193). A Site Administrator marks a topic as dealt with, or as open again, with
    `POST /api/discussion-topics/:id/handled` `{ "handled": true | false }`, while the forum is on. The
    server writes `handledAt` and `handledBy`. Everyone who can read the topic sees "Handled" on it and in
    the list. A new reply does not change the mark.
  - **Most discussed as a CSV file** (issue 1193): `GET /api/discussion-topics/most-discussed.csv`, Site
    Administrators only, with the page's filters and order in the URL and every row, not one page. ARES
    and Seavuria staff combine the files of several schools, so the columns and their order are fixed:
    `school name, ARES school code, level, subject, grade, lesson plan, unit ID, lesson number, lesson
    title, lesson ID, presentation, version, slide, different teachers, topics, replies, total comments,
    newest post, mistake, unclear, too long, idea, status`. Unit and lesson IDs are the permanent ARES IDs,
    blank when there is none. The lesson is the one the row's posts recorded, never the one the
    presentation is attached to now, so attaching a presentation to another lesson does not move older
    feedback. If the posts do not all name the same lesson, or one recorded none, its number, title and ID
    are blank. They come from the Official version, or the newest version that still has the lesson, so
    the number can differ from the one on the page, which is the one the newest post names. `version`
    (with "(rebuild N)", as on the page) and `slide` are filled in for slide rows only. The four tag
    columns count the row's posts with that tag. `newest post` is a date in Kenya. Cells that a
    spreadsheet would run as a formula are made plain text.
  - **Most edited** (issues 1295 and 1296; `/discuss/most-edited`), for everyone signed in, shows which
    slides, and which parts of a lesson plan, teachers changed most when they saved a new version, and
    why. It counts edits, not posts, so it stays while the forum is off: the **Discuss** menu item then
    opens it directly, without the *All discussions* and *Most discussed* tabs and the *Start a
    discussion* button. The forum's own pages and data stay refused then.
    - **What a save records.** *Save as new version* writes these fields on the new version, in the save's
      transaction (`fields/savedChange.ts`): `changeTags` and `changeNote`, the optional reason, checked
      by the forum's own rules; on a presentation `changedSlides`, the slides whose content differs from
      `sourceVersion`, numbered as `refSlide` is; `changeCountUnknown`, set instead when the two have a
      different number of slides; on a lesson plan `changedParts` (below); and `releaseBase`, the imported
      version it descends from, found by following `sourceVersion` back. Deleting a version clears the
      link to it; the release is then found from `lineageKeys`, which keep every ancestor's key. When the
      import itself was deleted before this was recorded, the oldest version left that was based on it
      stands for it. The server works them out, and never takes them from the document sent. An upload, a
      replacement and an import are not edits and write none, and a version restored from Recently deleted
      keeps what it had. The migrations filled in the versions saved before this, without a reason. For
      lesson plans that includes the versions in Recently deleted at the time, and those saved from one of
      them; for presentations it does not.
    - **The parts of a lesson plan** (`lib/planChange.ts`). Each entry has the part, and for a part of a
      lesson the lesson's permanent key and its number then. The parts of a lesson are each phase any of
      whose rows changed, and each other changed field: title, duration, specific learning outcomes,
      overview, teacher reflection and lesson summary prompts. The parts of the plan itself are the unit,
      the final explanation and the summary table. A lesson that was added or removed is one part,
      "Whole lesson". Lessons are matched by key, so moving one changes no part, and neither does a
      change to the document settings alone. The key is the ARES ID, else the local key the lesson had
      first: each save carries it on in `changeLessonKeys`, so a new title does not start a new row. It is
      not `lessonKeys`, which decide where presentations are attached and stay as they were. A combination of two versions is compared with the version it
      was saved from, and counts once, for the person who saved it.
    - **What counts.** One edit is one saved version that changed the slide or part, dated when it was
      saved. Different teachers are the versions' different authors (deleted accounts add none). Notes for
      later and uploads never count. **A row is one slide in one presentation and one `releaseBase`**,
      because a new release can renumber the slides; its label ends with that release's version number.
      For a lesson plan a row is one part of one lesson, or of the plan, in one `releaseBase`. A lesson
      that got its ARES ID later is still one row, as in Most discussed.
    - **The page.** Filters: subject, grade, period (as in Most discussed) and reason. Order: different
      teachers or total edits. **Slides** come first, then **Lesson plans**, each with its own pages of 50
      rows. One SQL aggregate (`lib/mostEdited.ts`) serves both sections and the CSV file.
    - **The versions behind a row** (`/discuss/most-edited/versions`) are listed with author, date,
      reason and note, read as the reader. Only a reader of those versions gets the link: a teacher who
      can see only the Official version sees the row without one. A note is shown only here and in a
      presentation's version history (§5).
    - **CSV file:** `GET /api/discussion-topics/most-edited.csv`, Site Administrators only, with the
      page's filters and every row. The columns and their order are fixed: `school name, ARES school code,
      level, subject, grade, lesson plan, unit ID, lesson number, lesson title, lesson ID, presentation,
      release, slide, part, different teachers, edits, mistake, unclear, too long, idea, newest edit`. The
      slides come first (`level` is `Slide`, `part` is blank), then the lesson plans: `level` is `phase`
      for a lesson phase and `plan part` for anything else, `part` is its name as on the page, and
      `presentation` and `slide` are blank. For a lesson plan, the lesson has the number
      on the page and the title it had in the newest version counted, not those of a later release. For a
      slide, the lesson is the one the presentation is attached to now; one attached only by number (from before lesson keys) takes the Official version's
      lesson with that number. `release` is the imported version's release fingerprint, the same at every
      school that uploaded the same file, so joined files never mix two releases: version numbers are each
      school's own. An import from before fingerprints has its own worldwide ID there.
  - **Notes for later** (issue 1194, collection `feedback-notes`). A teacher often sees a problem in the
    middle of a lesson and has no time to write a post. A note is a quick private draft about one lesson
    or slide, to finish and post later. Classroom Navigator can send notes too (issue 1294,
    `docs/CLASSROOM-MANAGER-API.md` §6a), so every note is made by one function, `createFeedbackNote`
    (`lib/feedbackNotes.ts`).
    - **What it holds.** Its owner, one lesson plan or presentation version, the lesson, slide and tags
      under the same rules and validators as a post, up to 500 characters of text, `writtenAt` and
      `source` (`maandalio` or `classroom-manager`). It needs text or a tag. The server writes the
      lesson key, lesson plan, presentation and label, as for a post. A `writtenAt` in the future is saved
      as the time received. `originalVersionLabel` and `originalSlide` say where a note from
      Classroom Navigator was first written, when its version had gone or the builder adds its slide
      (such as the title). They are only shown, and kept with the topic posted from the note (Posting,
      below). The slide is the PowerPoint slide number; `refSlide`
      is converted from it, because it counts only the presentation's own slides. The PowerPoint also
      depends on the Official lesson plan it was built with, so a slide note is refused
      (`version_gone`) when the plans that can have been used would number the slides differently.
    - **One version, or none.** A note from Classroom Navigator names a version by its number. Deleted
      versions still in Recently deleted are looked at too, so a note is never moved to an older version
      with the same number. A slide note on a presentation made before the lesson plan's Official version
      last changed is refused when an Official version of that plan has been purged for good, because
      nothing still says which slides that version had. The lesson plan and presentation rows stay
      locked from the look-up until the note is saved, so a promotion cannot take the version away in
      between.
    - **Access.** Any staff user can make a note, with or without editing access. Only the owner can
      read or delete it: a Site Administrator gets 404 like anyone else. Nobody can update one. While
      the forum is off, notes are refused and hidden for everyone. Signed out, every route answers
      401. Saving and deleting refuse a browser on another origin. Deleting an account deletes its
      notes.
    - **Repeats.** `clientNoteId` is unique per owner. `POST /api/feedback-notes` answers a repeat with
      200 and the note already saved, also when that note has since been posted or deleted. One
      owner's notes are saved one at a time, so notes arriving together cannot pass the limit.
    - **Deleting** sets `deletedAt` and clears the text, tags and references. The row stays, hidden
      everywhere, so that a late repeat does not bring the note back.
    - **Limit.** 200 waiting notes per owner (neither posted nor deleted).
    - **Posting.** A new topic may carry `noteId`. The topic's own transaction then sets the note's
      `postedTopic` and `postedAt`, and refuses the topic when the note is not the author's, is deleted
      or was already posted. `postedAt` stays when the topic is deleted, so the note does not go back to
      waiting.
    - **The slide it was written for** (issue 1478). In the same transaction the server copies the note's
      `originalSlide` and `originalVersionLabel` to the topic, so its reference says "Lesson plan ·
      Version 1.0.0 · Written for slide 8". It copies them only when the topic names the note's own
      version and lesson; for a presentation, also its own slide. A presentation's lesson is compared by
      its permanent key: a new number for the lesson keeps the slide, and attaching the presentation to
      another lesson drops it. The form shows "Written for
      slide 8" with **Remove**, which sends the virtual field `withoutOriginalSlide` so that nothing is
      copied. The two fields are ignored when a browser sends them, and cannot be changed after posting.
      They are never written to `refSlide`, and Most discussed does not read them: the post counts for
      its lesson only.
    - **Never counted**, in Most discussed or in the usage counts.
    - **Where.** _Note for later_ is on each lesson of the lesson plan page and on the slide shown in the
      presentation editor's preview. The list is at the top of `/discuss`, under a box that asks the owner
      to review the waiting notes. The box is not shown when only posted notes are left.
    - **Number waiting** (issue 1477). The menu shows how many of the signed-in person's own notes are
      waiting, beside **Discuss** and its unread dot. At 0, while the forum is off, or when the count
      fails, it shows no number. `GET /api/discussion-topics/nav-state` answers it as `waitingNotes`, for
      the caller only, so the menu can follow a note that is saved, posted or deleted. Nobody is given
      the number of another person's notes, and no note is posted or sent by itself.
- **Favorites** (per user, **per version**, with role-split semantics — teacher-first T4,
  2026-07-08): for users with edit rights on the subject-grade a favorite **pins that snapshot**
  (decided 2026-07-06); for everyone else the star **follows the plan's current Official** — the
  row is re-pointed when the pointer moves (and so survives a later delete of the old Official). Design
  in DECISIONS "version browser design" + "T4 build notes".
  **Presentation favorites** use the same role split, with one favorite per person per
  presentation. Starring another version of that presentation moves the star. Payload's
  native Favorites collection accepts one readable target per row, a lesson plan version or a
  presentation version. The server sets the owner and derives the presentation from the version.
  A unique owner/presentation index and the presentation lock keep the move atomic. When
  Official moves, the same transaction re-points favorites belonging to people without editing
  access there. Deleting a version, its presentation or the account removes the corresponding
  favorites. Lesson plan favorites remain per version.
  **My favourites** lists the lesson plans and presentations the person has starred and can
  still read. Search, subject and grade filters and the count cover both kinds. Each presentation
  shows its name, lesson number, subject, grade and sub-strand. Choosing it opens the lesson
  with its Presentation menu open. A version that is not Official shows `vX (pinned)`.
  Removing a star removes that row immediately.
- **Translation** (e.g. Swahili) and **AI features** (summaries, etc.) — server-side outbound
  services behind endpoints/jobs, rate-limited (§11); AI uses the current Claude API/models.

---

### Usage counts (issue 877)

ARES steers its materials by what teachers use, so Content Manager counts, per **week**, how often
each lesson plan, lesson and file is opened, downloaded or emailed, and how many different people
were active. The counts hold no names. This issue stores the numbers only; the Usage panel, term
dates and charts come later.

- **Grain.** One row per week (Monday start, Africa/Nairobi time) × action × scope, with a count.
  The week is the finest grain anywhere: no count row holds a user id, an IP address, a day or a
  time (`usage-counts` has no timestamps). Scope is the school, or a lesson plan (its subject-grade
  and plan key) and, where the action is about one lesson, the lesson (its lesson key). A plan's key
  is `ares:<unitId>`, else `plan:<id>`; a lesson's is `ares:<lessonId>`, else the local key the
  repository already tracks it by across versions (`lessonKeysAt`), so plans and lessons without ARES
  IDs never share a row. A supporting file counts against its lesson's key in the plan's Official
  version.
- **Actions.** `plan-opened` (the lesson plan page is sent), `lesson-opened` (a lesson is expanded;
  the page sends one `navigator.sendBeacon` per lesson per page view to
  `POST /api/lesson-bundle-versions/:id/lesson-opened?lesson=<n>`, 204, no body, counts only),
  `presentation-viewed` (the editor's *Show real slide* preview, the one presentation preview the
  server sends; only when it sends a slide, not the builder's notes alone), `download-word` / `download-pdf` (a lesson plan document or ZIP),
  `download-presentation` (one presentation, or one per lesson in the plan's ZIP, counted when the
  page reports that the whole ZIP arrived, once per ZIP sent and for the lessons in that ZIP:
  `POST /api/lesson-plan-presentations/:id/downloaded`, 204, no body),
  `download-quick-check` / `download-answer-key` / `download-other` (a supporting file by its kind,
  counted where Payload serves it, `upload.handlers`, only when Payload sends the whole file: not a
  file the app cannot open for reading nor a byte-range request; presentation pictures are never counted; teacher
  aids count as `download-other`), `emailed` (a plan, a presentation or each lesson of the
  presentations ZIP, counted by the email job once the mail server took it, for the person who asked;
  never through Payload's console adapter, which only logs when the app started without SMTP),
  `edit-saved` (a new version of a plan or one of its presentations), `forum-post`
  (a topic or reply: the plan its topic is about, whatever a reply attaches, else the school. The
  post keeps the key of the row it was counted on (`usageKey`, never returned by the API); when its author
  withdraws it, that row goes down by one, and a post withdrawn before it was counted never is. The author
  stays an active user. Redaction changes nothing. A post written before `usageKey` existed gets the key of
  the row it was counted on from a migration (issue 1249): the row of its week and its plan, under either
  the plan's `plan:<id>` or `ares:<unitId>` key (a plan can gain its ARES ID later); or, for a topic with no
  plan, the school's row, unless a row of a plan that no longer exists is in its week (that post may have
  been counted on the deleted plan). A post that matches no row, or two, stays counted),
  `favourite-added` and `sign-in` (the school only: every session Payload issues, through the users collection's
  `afterLogin` hook, so sign-in, password reset and the school's first registration; and the
  teacher first sign-in, which issues its own session. The password re-check before a Save is not a
  sign-in).
- **The lesson beacon and the ZIP report** answer 401 signed out, 403 for a non-staff login (the only
  exceptions to "a non-staff login is signed out", named in the unit sweep), 404 for a lesson or
  plan the caller cannot see (or a download already reported), else 204.
- **Who counts.** Every signed-in staff user (`staffUser`), administrators included. Signed out,
  a non-staff login and system work (imports, prewarm, jobs, no `req.user`) are never counted.
- **Failure is silent.** Counts are written on the pool, outside the caller's transaction; a failed
  count is logged and the action goes on. Code inside the caller's transaction (collection hooks,
  sign-ins) starts its count only once that transaction commits (`onCommit` in `lib/txDb.ts`,
  wrapping the drizzle session's commit: Payload has no after-commit hook), so an action that rolls
  back is never counted.
- **Atomic.** `INSERT … ON CONFLICT ("key") DO UPDATE SET count = count + 1` (raw SQL: Payload has no
  atomic increment), so parallel requests never lose a count.
- **Unique users.** For the school and each subject-grade, per week, per term and per year (terms:
  see "Term dates" below). A person is active in a subject-grade when they did any counted action on a plan
  or lesson there; signing in alone makes them active in the school only. While a period runs, a
  seen list (`usage-seen`: period, scope, user id, first active week; of two writes the earlier week
  stays, whichever finishes first) records who was active. The
  nightly `usageCounts` job (20:50 UTC = 23:50 Nairobi) writes, for every week of a running period up
  to the current one, a `unique-users-so-far` row: the people active from the period's start to the
  end of that week, each counted from their first active week. So every weekly number is exact
  however late it is written, and "the first 5 weeks of Term 2" compares exactly. For each ended
  period it writes those weekly numbers and the final `unique-users` row and deletes its seen list,
  in one transaction holding an advisory lock (`usagePeriods`) alone; marking a user seen holds it
  shared and skips a closed period, so a late action cannot recreate a closed seen list or be
  counted twice. A closed period keeps only numbers. After the server was off, Payload runs the job
  soon after start and it closes every missed period with its weekly numbers.
- **No data versus 0.** A single `counting-started` row records the week counting began (written at
  start-up, by the job and with every counted action, only when missing, so it is never later than
  the first count, even after a copied school starts fresh); screens show "–" before it and 0 after.
- **Access.** Site and Subject Administrators read every count row; Teachers read none. Nobody
  creates, changes or deletes a count through the API. Nobody reads the seen list through the API.
  Counts are kept for good and go into the normal backups. Clearing a copied school deletes both
  tables, since they describe the first school.
- **Term dates (issue 878).** The Kenyan secondary-school terms ship with the app
  (`app/src/data/term-dates.json`, each year with its Ministry of Education circular), so a school
  server that is never online has them. A Site Administrator may correct a listed term for this school
  in Manage → System → Term dates (for example an early closing), through the password-confirmed
  settings Save; a correction is stored in `system-settings.termCorrections` and wins over the shipped
  date. No change moves a day that has come into or out of a term (the seen list already holds who
  was active then): a term that has started keeps its first day, a new first day must be after today,
  a term that has ended keeps its dates, and a changed term cannot end before today. A term's final
  number is keyed without its week, so a late action finds the term closed whichever dates it read.
  These rules' today is the real day in Nairobi; only the test stack fixes it (`TERM_DATES_TODAY` in
  `docker-compose.test.yml`, `lib/termDatesToday.ts`), so the wire and browser tests can change a
  term whatever the date. No installation template offers it. `lib/termDates.ts` is the one helper: for a date (Nairobi), the
  running term, or the last finished term during a holiday, else "Term dates not set" (before the
  first known term, or in a year the dates do not cover); a term's label ("Term 3, 2026"), its
  Monday-start weeks, the same term last year and the term before. Term unique users are counted like
  weeks and years, keyed by the term (`periodStart` = `2026-T3`, stable when its dates are corrected);
  an action in a holiday is in no term. The nightly job closes a term the night after its last day.
  Fetching newer dates online comes later. Clearing a copied school deletes its corrections.

## 11. Operations

- **Offline release updates (#846).** The release contains an offline update tar and checksum for
  each supported Linux architecture. Each tar carries the regular release bundle, all of its pinned
  images, and a plain-text manifest binding the release and platform to file hashes and image IDs.
  CI checks both Docker image indexes against the pins and records their hashes in the manifest.
  The terminal updater uses the existing school server tools to verify the package and available
  space, loads and verifies the images, and starts Compose
  with pulls disabled after taking the pre-migration backup. The offline path uses disk or USB backup
  destinations. The previous deployment remains available through the next successful update, with
  its location and image references in `out/ops/update/previous.json`. The updater publishes progress
  with atomic, best-effort writes to `out/ops/update/status.json` for the existing read-only app
  mount. A rejected preflight leaves the last successful result visible.

- **Signed updates (#847).** The release signs `lesson3-online-deploy.tar.gz` and each offline update
  file with `ssh-keygen -Y sign -n lesson3-update`, using the `LESSON3_UPDATE_SIGNING_KEY` secret, and
  attaches the `.sig` files in the same draft-then-publish step. The job fails, before any GitHub
  call, if the secret is missing, if its signatures do not verify against the `update-signers` of
  the previous release tag (the bundle's own only when no earlier release has one), or if the
  bundle's `update-signers` holds no valid `ares-lesson3` key. Each installation keeps `update-signers` (OpenSSH allowed-signers, principal
  `ares-lesson3`, namespace `lesson3-update`). Updates run the **installed** updater
  (`update.sh --bundle FILE` for a downloaded bundle, `--from FILE` for an offline file). It
  verifies a private copy of the file against the installed `update-signers` before unpacking,
  loading or the backup; the incoming copy is never consulted. A refusal reads "This update is
  damaged or not from ARES. Nothing was changed." The new `update-signers` is installed only once
  the new version answers, so a release signed by the current key can introduce a new one
  (rotation, OPS Part 2). An installation without `update-signers` updates on checksums once and
  trusts the shipped key afterwards. `status.json` gains `signature`: `pending`, `verified`,
  `refused`, `no-trusted-key` or `override`. `ALLOW_UNSIGNED_UPDATE=1` is a terminal-only override
  for ARES staff that prints a warning and records `override` (after an earlier success, a refused
  preflight keeps that success and adds `unsignedOverride`); the browser update path never sets it.
  The installer and the ARES image preparation check that `ssh-keygen` can verify a signature
  (`install.sh --check-signing`); an installation without `update-signers` checks it before its
  first signed-era update.

- **Update Content Manager in Manage (#849).** A Site administrator can use **Manage → System →
  Update Content Manager** on school Wi-Fi. `UPDATE_BROWSER_CONTROL=1` enables the page and API for
  the installation. The default is off. The app rechecks the sign-in password and account for
  update and deliberate go-back. Go-back also requires typing `GO BACK` and accepting the loss
  of work saved since the dated copy. The confirmation names the installed and chosen versions.
  - **On demand.** A systemd socket in `out/ops` starts the root host worker. The wire accepts
    one fixed command: `status`, `find`, `check-online`, `download VERSION`, `verify ID`,
    `update ID` or `go-back`. It admits one job plus status. The app writes a short-lived
    audit ticket containing only the authenticated actor and what they confirmed. The host
    keeps progress and audit records outside Postgres. The page polls through a switch-over and
    shows the last ten update and go-back results.
  - **Sources.** Discovery reads the image folder, completed phone uploads and
    `ARES/lesson3-updates/` on read-only USB mounts. It returns opaque IDs. Choosing a file
    copies it and both sidecars into a root-only holding folder under `/var/lib/lesson3-update/incoming/`
    and checks the installed ARES signing key before the app offers confirmation. Phone files use
    the resumable part transfer with a separate, Site-admin-only upload kind and a 2 GB limit.
  - **Internet.** An explicit check fetches only `lesson3-update-version.txt` from the latest
    release. The page shows the signed bundle's size and an estimate for a fresh server based on
    the release's offline package. A separate download checks the small bundle, then pulls its
    pinned images. The installed updater receives the verified file via `--from`, checks its
    signature again and uses those local image pins. A browser job cannot use either terminal
    override. If a signed update stops in an early step and the previous version still answers,
    the browser can retry the same verified file. Technicians finish an interruption during the
    switch-over with the original terminal procedure.

- **Going back to the previous version (#848).** If a new version does not start, the server goes
  back to the previous one by itself, with nothing lost; after an update that worked, a deliberate
  go-back stays possible until the next update, without internet or the backup password.
  - **Go-back copy.** Right after the pre-update backup, with the app stopped, the updater keeps a
    plain copy (`pg_dump -Fc` plus the supporting files, in `restore-db.sh`'s archive layout) in
    `/var/lib/lesson3-update/go-back/` (folder `0700` owned by root, copy `0600`: it is the whole
    database without a password, so only root may read it, and only an update run as root keeps one;
    one run as another login keeps none and keeps the earlier rule below). `previous.json` records it as `goBack`/`goBackAt`; `goBackAt` is the moment the
    app stopped for the copy, the cutoff a deliberate go-back names. Going back keeps it; it is
    deleted only when a later update succeeds. The folder may serve several installations, so each
    copy is named for its own (`lesson3-go-back-<key>-<UTC>.tar`, `<key>` the first 16 hex digits of
    the SHA-256 of the installation's real path), and a success retires only that installation's
    older copies: those in the folder, and those its update records (`releases/*/go-back`) point to,
    so a copy left in a folder `LESSON3_GO_BACK_DIR` named before is retired too.
  - **Room to go back.** Once the copy is written and before any migration, the updater checks that
    the previous release's staged restore would fit (its own rules: the whole copy, supporting files
    included, in the temporary folder; the database on its volume); if not, it removes the copy,
    starts the app again and stops unchanged. `go-back.sh` checks the same before it asks.
  - **Run as root, backed up as the backup login.** School updates run with `sudo`. The encrypted
    pre-update backup then runs as the owner of `out/ops` (`runuser`), whose rclone settings and
    browser jobs it belongs to. A go-back copy may hold no account (before the first administrator);
    `restore-db.sh --go-back` accepts that, a drill does not.
    Updating from a release whose `restore-db.sh` lacks `--go-back` makes no copy and keeps the
    earlier rule (stop and call ARES).
  - **Where the steps live.** In `scripts/lib/go-back-steps.sh`, used by `update.sh` and
    `go-back.sh`. The installed updater installs a release, and the one from #847 installs the
    `scripts/` folder but no new file at the top, so steps only beside `update.sh` would be missing.
  - **Order (commissioning design §10a).** Stop every service (a migration of the failed release
    may still run); put the previous deployment files back
    (not `.env` or `update-signers`); bring up the previous release's `postgres` service alone (the
    failed release's may differ or have stopped); restore the copy through the **previous** release's
    staged restore (`restore-db.sh --go-back`, design A1, so its own migrate image checks it); start
    the previous images; check `/login`. Restoring through the new release would migrate the copy
    forward.
  - **Automatic.** A new version first starts WITHOUT the app's published port
    (`.update-private-compose.yaml`: its Compose file minus the app's `ports`) and is asked on `/login`
    from inside its container. Before the app is stopped for the copy, what Compose resolves from that
    file (`config --format json`) must have no `ports` and no `network_mode` in any service, or the
    update is refused unchanged. When that start fails, or the migration and the first answer on
    `/login` together take more than five minutes (Compose waits for the migration, so it is run under
    `timeout`), `update.sh` goes back,
    writes `status.json` result `went-back` ("Version X did not start, so Content Manager went back
    to version Y. Nothing was lost.") and exits 3. If going back fails, it stops with everything kept
    and says to call ARES. Once the new version answers it is given its port (phase `publishing`).
    If that start fails before Docker ever ran an app container with a published port (`StartedAt`
    still zero: another program holds the port, say), nobody could reach it and it still goes back by
    itself. Once it ran with its port (phase `opening`, also written when that cannot be told) it is
    checked again on it; from then on people may have saved work on it, so a failure stops, keeps the
    new version and says to call ARES, and never goes back by itself. Every Compose call on the way to
    going back is time-limited: the private probe (`docker compose exec`, its time plus 2 seconds) and
    the log printed after a failure (15 seconds).
  - **An unfinished restore** (a restore journal in any state but `provisional`, `accepted` or
    `undone`, which `restore-db.sh` would not start a go-back over) stops an update and a deliberate
    go-back before anything is stopped or changed. Both hold the restore lock (`out/ops/.restore.lock`)
    from before they read the journal until they exit, so no restore starts meanwhile (one could swap
    the database after the copy, and going back would then lose that work); the restore that goes back
    inherits it (`RESTORE_LOCK_INHERITED=1`, descriptor 9). A power cut leaves no lock, so
    `restore-db.sh` refuses any other run while `.go-back-pending` exists or `.update-pending` holds a
    go-back copy before `opening` (or cannot be read).
  - **Restore files.** Going back runs the staged restore as root, the only account that can read the
    copy. On a school server `out/ops` belongs to the backup login, whose browser jobs open
    `.restore.lock` and hard-link the journal; so the lock is created for that owner first, and the
    lock, journal, `restore.log`, `restore-retained/` and `restore-history/` are given back to the owner
    of `out/ops` after the restore, also after a failure, and by the run that carries on after a power
    cut, also when the restore had already finished.
  - **Deliberate.** `go-back.sh` prints the update time and that work saved since then will be lost,
    and changes nothing without `--confirm GO-BACK`. It refuses plainly when there is no previous
    version, its images or files are missing, or there is no copy.
  - **Power cuts.** Both paths are journaled (`.update-pending/phase`, `.go-back-pending/`) under one
    kernel lock (`flock` on `.update.lock`); running the same command again resumes and never starts
    over half-way. An interrupted automatic go-back carries on from what is on disk, before the update
    file is unpacked or space-checked again; the file must still be the same (method and verified
    checksum). So does an update interrupted once its go-back copy was taken (`copied`, `activating`,
    `publishing`, `opening`): it uses the verified files it kept in `.update-pending/` (`bundle/`,
    `activation-compose.yaml`) and loads, pulls and space-checks nothing again. Between the two renames that replace the `scripts/` folder, both commands read their
    helpers from `.go-back-replaced/` without moving anything; only the go-back carrying on, under
    the lock, finishes the replacement, keeping `.go-back-replaced/` until `scripts/` is complete. A finished deliberate go-back closes its journal with one rename. An automatic
    go-back does all its closing work while still pending at `went-back`, then archives the update
    to `releases/<old>-to-<new>.went-back-<UTC>/` and marks it `closed`; a record left at `went-back`
    (power cut between the two) is closed by the next `update.sh` run before anything else, which
    exits 3 and does not try the new version again. The school boot
    service does not start the app while an update is past its go-back copy or a go-back is
    unfinished (until `went-back`); it holds `.update.lock` from that check until the app has started,
    so an update cannot take its copy in between.
  - **Room and time limits.** Before the copy is relied on (and before `go-back.sh` asks), the room the
    previous release's restore needs is checked in the temporary folder, on the database volume and on
    the attached files' volume, added up for places on one filesystem. On the go-back path every step
    of that restore that waits on a container is time-limited, also on `--resume`. `restore-db.sh`
    unpacks into one folder per installation with a fixed name (`$TMPDIR/lesson3-restore-<key>`), which
    the next run holding the restore lock removes first, so a power cut never leaves a second copy; a failed check
    after the swap names ARES, never `--undo`. If the newer schema records its files folder in a way
    the previous release cannot read, the go-back goes on and keeps those files (folder unknown).
  - **The newer database** is kept as `lesson3_before_restore_<id>` until
    `restore-db.sh --discard-previous`. Its journal ends `accepted` with `goBack: 1`; a later live
    restore of any kind supersedes it and keeps it, with that database, in `restore-retained/`.
    `--undo` is refused for it, and the backup status page says "Went back to the version from before
    the last update" and that it cannot be undone (not the "can still be undone" of a confirmed
    restore).

- **Colours and headers (David and Mark, 2026-12-25, issue 1244).** Both Boresha Learning apps share
  Mark's colours. Each value is one token in `app/src/app/app-tokens.scss`; `boreshaColours.spec.ts`
  checks that every text colour has at least 4.5:1 contrast. Blue is for links and buttons, green only for
  the Content Manager button and the line under the header, navy for page titles, teal for the school
  name, gold only for the short line under a title. Success, warning and danger keep their own colours.
  - Every signed-in page, Manage and the editors: a blue-to-teal header with a green line under it,
    **BORESHA LEARNING** in small capitals over **Content Manager**, and white links, dot, badges and
    focus outline. The home link's accessible name is Content Manager.
  - The Boresha Learning icon (issue 1305), a blue B in a green graduation cap on a white tile, is at the
    left of every header, 44px. Beside the sign-in pages' name and line it is 60px, and on a phone 36px. It
    is decoration (empty `alt`). The proxy lets the file through while a copied school waits for its choice
    or the site cannot start.
  - Sign in, Create an account, First sign-in and Forgot password: the same header without the green line,
    with Boresha Learning, one line about it (shorter at 960px and narrower), and the ARES Education and SeaVuria
    logos. Each logo opens its site in a new tab; on an Offline school it is not a link.
  - The browser tab icon (the plain white B on blue) and the Word, PDF and PowerPoint files keep their own colours.
- **School name (Part 2, approved 2026-10-26).** The optional `system-settings.schoolName` is trimmed
  single-line plain text, at most 80 characters, with no control characters. Empty clears it; existing
  installations have no name and display no placeholder. A Site Administrator sets it through
  **Manage → System → Features**, using the existing password-confirmed Save, settings lock and
  freshness token. No change history is kept for this label; the settings' last-saved timestamp remains.
  The trusted `scripts/set-school-name.ts` operator command uses the same validation and lock for
  commissioning. Ordinary global REST writes stay forbidden; reads stay Site-Administrator-only.
  A server-side render-cached projection selects only the name for public display and omits it if the
  read fails. It appears as the sign-in page's heading (with Boresha Learning in the header),
  in the tab titles of the reset-password, verify-email and **What do you teach?** pages and of any
  page with no title of its own, at the top of the avatar menu, and under Lesson Plans, Discussions
  and Manage headings. The hub may use **Kenya Lessons · all schools**. Never in the top bar, a logo,
  generated documents, emails or the public Explore page. Without a name, no school name is shown and those tabs keep
  their own wording. Every main page's tab reads `<page> · Content Manager`, with or without a
  school name: Lessons, Discuss, Messages, Manage, Guide, or the lesson plan's own title.
  The sign-in, create-account, first-sign-in and forgot-password tab titles name Boresha Learning.

- **ARES school code.** Site Administrators can see the saved code next to the Installation ID in
  **Manage → System → Installation status**. They can enter or correct it under **Features** using
  the same password-confirmed Save as the school name. Installations set up earlier may have no
  code or setup record. A code correction preserves the setup user ID and time.

- **Wrong-clock warning (added 2026-10-19).** An offline server cannot set its own time and can come
  back years off after a power cut, which breaks draft expiry, dates and sign-in timeouts. Manage
  shows Site Administrators "The server and this device show different times" when the server's clock
  and the administrator's device differ by more than an hour. It compares instants (time zones alone
  never trigger it), reads the server's time fresh from Site-Admin-only `GET /api/server-time` once
  when the warning appears (never a timestamp cached in the page), never re-checks while the page
  stays open, and shows nothing if the check fails. A reading whose round trip took over 30 seconds is
  discarded, so a device that slept mid-request cannot invent a discrepancy (#417 review).

- **Search engines (#873).** Every installation tells search engines not to list it unless
  `SEARCH_ENGINE_INDEXING` is exactly `1` (independent of `PUBLIC_LIBRARY_ENABLED`). While off, every
  HTTP response carries `X-Robots-Tag: noindex, nofollow` (added at server start in
  `instrumentation.ts`, because `next.config.ts` `headers()` is fixed at build time), every HTML page
  has a `noindex, nofollow` robots meta tag, and `/robots.txt` is `User-agent: *` / `Disallow: /`.
  With `1`, none of these appear and `/robots.txt` says `Allow: /`. No sitemap yet. The header is
  added in Node's `writeHead`, so requests held while the server starts get it too; `/robots.txt`
  is outside `src/proxy.ts`, so it answers while the site cannot start or a copied-school decision
  is pending; the hand-written startup and preview pages carry the meta tag as well.

- **Error tracking / observability** (e.g. Sentry) — **required before PUBLIC exposure; optional on a
  trusted-LAN local installation** (amended 2026-09-01). The original wording said "required before real
  users", which read as a blanket prerequisite and would have made every school install non-compliant
  while the capability sat deliberately off. It splits by posture, the way backups and `SERVER_URL` do:
  a school server on a trusted LAN has Docker's JSON logs, plus the push heartbeat **if the operator has
  configured one** (§11 below — it is optional setup, not automatic), and shipping error data off-box is
  a governance decision there, not a default. On an internet-facing host it is required.
  ⚑ **No backend is adopted today** — self-hosted GlitchTip rejected (shared failure domain with the app
  it watches), hosted Sentry deferred (external data flow). `docs/OPS.md` → "Error tracking" is canonical
  for the state and the reasoning.
- **Automated, encrypted backups** (Postgres dumps and supporting files); snapshot before migrations.
  Copies sent to `backups.kenyalessons.org` leave out the data in all Notes for later tables
  because notes can contain learners' names.
  Supporting files live in the `supporting-files` directory of the app's named volume at
  `ARTIFACT_CACHE_DIR`. The database and its file directory stay paired during a staged restore,
  swap and undo. Each destination has a `files/` pool alongside the backup streams. Each distinct
  supporting file is encrypted with `age` to the backup's recipients and stored at
  `files/<plaintext-sha256>.age`. The outer encrypted archive holds
  `database.dump` and `supporting-files-v1.tsv` (stored name, plaintext size and SHA-256). It is
  accompanied by a plain `<backup name>.files` containing only the required hashes and a
  `<backup name>.files.sha256` to detect damage to that list. Each pool records its recipient set.
  Changed recovery keys require new backup folders and leave the earlier folders recoverable with
  their original keys.
  - Under the backup lock, upload only missing or wrong-length pool objects and verify every
    referenced object's exact encrypted size before publishing the archive and its list. Disk and
    USB copies are verified and flushed before an atomic rename publishes them into the pool.
    Record success once the archive, metadata and pool objects are all present. After retention and only
    after success, prune unreferenced pool entries across all four streams including `premigrate`.
    If any retained archive lacks a verifiable list, warn and keep the pool. This includes older
    archives as their filenames have the same shape.
  - Restore reads pooled files from the same destination as the archive. `--local-file` uses
    `../files/` relative to the stream folder or the path given with `--pool-dir`. Restore decrypts
    and checks size and SHA-256 before creating the target database, and reports how many files
    are missing or wrong. Old database-only and combined archives remain supported.
  **Two optional
  destinations, at least one enabled** (Part 3a, 2026-10-26; `docs/OPS.md`):
  - **Server disk:** `BACKUP_DISK_DIR`, default `/var/lib/lesson3-backups`; an explicit empty value
    disables it. The default folder needs root to create, so until it exists, and while no disk backup
    has ever succeeded, the backup skips the disk copy and the status page says "Disk backup: None set
    up" (2026-10-27). A folder someone chose, or one that has held a backup, must work: those are errors. Keep it outside Docker volumes. This is the sole destination allowed on the root
    device. It protects against bad updates, deletions and database corruption, but **will not survive
    disk failure, theft, fire or a reinstall wipe**, which the status page states explicitly.
    Keep the newest daily, weekly and monthly copies by default (`BACKUP_DISK_DAILY_KEEP`,
    `BACKUP_DISK_WEEKLY_KEEP`, `BACKUP_DISK_MONTHLY_KEEP`), plus one older monthly copy as described
    below. Keep the newest `premigrate` copy by default (`BACKUP_DISK_PREMIGRATE_KEEP`).
    Before copying, free bytes must cover the new archive, its metadata and any missing or
    replacement pool files, plus `BACKUP_DISK_MIN_FREE_BYTES` (default 5 GiB, or 5368709120 bytes).
    USB uses the same check with `BACKUP_USB_MIN_FREE_BYTES` (default 256 MiB),
    with its own "backup drive is nearly full" finding. Encrypted staging reserves 5 GiB by default
    and uses the disk copy's margin when that copy shares the staging filesystem.
  - **USB or cloud:** `BACKUP_RCLONE_REMOTE`, an absolute mounted path or rclone remote such as
    Google Drive. Keep 7 daily, 3 weekly and 3 monthly copies by default (`BACKUP_DAILY_KEEP`,
    `BACKUP_WEEKLY_KEEP`, `BACKUP_MONTHLY_KEEP`), plus one older monthly copy as described below.
    Keep `premigrate` snapshots for 90 days by default (`BACKUP_PREMIGRATE_RETENTION_DAYS`).
    One dump and one outer archive feed both copies; a destination error never stops the other copy.
    After both are attempted, a real error yields a nonzero exit, including partial success.
  - **Older monthly copy:** After keeping the newest monthly copies, keep the oldest remaining
    one no more than 183 days old. Determine its age from its UTC filename timestamp.
    `BACKUP_DISK_LONG_KEEP_DAYS` and `BACKUP_LONG_KEEP_DAYS` change the limit for disk and USB or
    cloud respectively. Set either to 0 to turn off the extra copy for that destination. Each
    successful backup prunes its own stream on its verified destination and protects the new copy.
    A pruning failure is a warning.
  - USB normally stays plugged in for automatic backups and is taken away when someone
    can; reconnect it when it returns. Release-bundle updates accept a working disk-only backup
    destination. The updater keeps per-destination pre-update records with its recovery files.
  - **USB absence is neutral, recorded as "not connected".** It never creates a missing USB folder
    on the boot disk, and does not fail a successful disk backup. A connected local external
    destination must be on a different device from `/`, carry a regular, non-symlink
    `.lesson3-backup-volume` sentinel, and retain its mount identity through the copy. An unsafe
    mount or a missing sentinel on a mounted drive is an error. A drive only protects against fire
    or theft when someone takes it away from the server.
  - **Classroom Navigator's backup (2026-12-27, #1331).** After its own copies, and at each hourly timer
    run even when none of ours is due, `backup-db.sh` copies Navigator's newest backup, named by
    `/var/lib/ares-cbe-backup/latest.json`, to `navigator/<name>.age` on the server disk and the USB
    drive. It is encrypted to the same recipients and the newest `BACKUP_NAVIGATOR_KEEP` (default 7) are
    kept. The file holds learners' names and marks, so it never goes off-site or to a `remote`
    destination. The setting's name is not trusted for that: the folder must really be on a disk in the
    server, or on a USB drive for the USB copy, never on a network share or network disk. Every disk under
    it must have a known local connection, and for NVMe the controller is asked. Navigator's folder is read only
    and untrusted: exact file name, plain files, no links, and size and SHA-256 checked on the bytes that
    are encrypted. An older file never pushes out a newer copy; that is recorded as a failure. **Our own success never depends on
    it:** the result has its own record (`out/ops/backup/<disk|usb>/navigator.json`) and its own line on
    the Backups page, and changes neither our records nor the exit status. Our listing, pruning and
    restore never touch `navigator/`, and neither does the backup taken before an undo.
  - **One installation per destination:** `.lesson3-installation` at the destination root holds the
    installation UUID read through Postgres. Missing or invalid database identity prevents writes.
    First use adopts an unmarked destination, including existing older Lesson3 backups. A foreign,
    malformed or symlink marker refuses writes and pruning; identity is rechecked before copying
    and pruning. Claiming a destination never overwrites an existing marker.
  - ⚑ **Backup monitoring cannot be a healthcheck ping offline.** "Did the backup run?" needs a local
    answer — surfaced on **Manage → System → Backups**. (Built 2026-08-21 as one "most recent backup"
    row; replaced 2026-10-21 by design A2–A5, `docs/archive/DESIGN-backup-recovery-2026-10-21.md`.)
    `scripts/backup-db.sh` writes one record per destination and stream,
    `out/ops/backup/<disk|usb|remote>/<stream>.json`, atomically and
    under an `flock`: `lastSuccess` with `coversUntil` (when `pg_dump` began), one `lastAttempt`
    (`seq`, `at`, `outcome: success|failure|notConnected`, plus stage/reason for failures), and the last
    31 `coversUntil` values (version 2). Before writing backups, the script converts old
    failure/not-connected fields into the newest `lastAttempt`, including existing destination folders.
    The script moves pre-3a stream files and the legacy version-1 status file once into the
    external destination's folder, archiving duplicate older files under `pre3a/` when newer evidence
    exists. The app reads only that one directory layout, including relocated version-1 evidence;
    malformed records cannot revive archived successes. The page
    states separate facts, each up to date / attention / unknown, with **no overall "Protected"**:
    freshness judged separately by `coversUntil`: disk and cloud use `BACKUP_MAX_DATA_LOSS`
    (default one week). USB uses `BACKUP_USB_MAX_AGE` (default 30 days). A fresh disk must never
    hide an overdue USB. During the first two hours of host uptime, a copy past its limit is grey
    and shows its date while waiting for the next backup. After two hours, or if uptime is unknown,
    it is overdue. Overdue USB says to plug in the drive. A failed last attempt is reported immediately.
    The routine line shows when records began during the first week. After the first week, if it has
    no backup in the last seven days, it waits for the next backup during the same startup period.
    Other facts include the last attempt, the agreed `RECOVERY_TARGET_TIME`, who recovers
    (`BACKUP_RECOVERY_CONTACT`), where the key is kept (`BACKUP_KEY_HELD_BY`), an open restore, and
    **"Full recovery: Not yet tested"** until Phase B's acceptance test passes. `RECOVERY_TARGET_TIME`
    has no default and reads "Not agreed" when unset. A missing or malformed record is never evidence that no
    backup exists. Facts are **read-only**: recorded operational state is allowed, but never
    operator-authored on this screen.
  - **Browser backup jobs (2026-12-13, #828).** A Site Administrator can run jobs in
    **Manage → System → Backups** when the server sets `BACKUP_BROWSER_CONTROL=1`.
    School first start enables the switch. Other installations default to the status view.
    **Back up to USB** makes a new copy, checks the encrypted archive and its file list, then
    unmounts and powers off the drive before saying it can be removed. **Back up now** makes a
    disk copy when USB is unset. **Choose a backup** lists the available copies newest first,
    including online copies. **Check a backup** unlocks the school's recovery key with the
    backup password, checks the backup in a disposable database, then removes the test copy.
    The app sends the password once over the local socket. The host gives it to age through a
    private terminal. It is kept out of files, logs, process arguments, environment and database.
    A check can safely run on a trusted school network and uses the same trusted backup
    destinations as the technician's restore command.
  - **Browser backup setup (2026-12-13, #829).** The same page, and the Backups step of **Set up
    this school**, run `scripts/setup-school-backups.sh` through the same socket with three more
    fixed jobs: `usb-list`, `setup <drive id|none|resume>` and `set-time <HH:MM>`, plus
    `setup-start`, which reports where setup is and suggests a four-word password when a new key is
    needed. In Manage, the setup, backup and backup picker buttons share a row that can wrap.
    Opening setup closes the picker and hides the other two buttons until setup stops, finishes or
    is cancelled. Jobs and open restores remain visible. A step that needs a reply can be cancelled
    locally, clearing passwords. `usb-list` offers only drives Ubuntu mounted under `/media/<login>` that are on a USB
    disk and not on the root filesystem; setup turns a listed id back into a folder itself and never
    takes a path from the app, mounts or formats anything. The page shows the suggestion once and
    the technician types it back; the host compares both before anything is read or written. The
    recovery sheet is shown once, printable, from the page's memory; the password is never saved
    or sent back. The sheet appears after the host has checked the paper password against the saved
    key once more. The sheet stays waiting until the page reports it on screen (`sheet-shown`);
    after that every sheet request is refused. A page closed before that shows it later with the
    paper password (`setup-start` reports `sheet`). A stopped setup resumes from its
    checkpoints, and a different password never replaces a saved key. Until a key exists the drive
    can be chosen again, so a drive refused as full or holding another installation's backups is
    replaced, not kept. Setup counts as finished only once its receipt is published, and the first
    backup must reach every chosen place. Before setup, Back up now writes ARES-only backups to
    `<disk folder>/before-setup`, apart from the places setup uses. School first start makes the disk folder for the backup login and copies
    ARES's recipient from `/etc/ares/lesson3-backup-recipient`; without it setup stops with "The
    ARES recovery key is missing. Contact ARES." The school timer runs only once setup has written
    `out/ops/backup-setup.json`. Where the schedule is the login's crontab (the Rock), the page
    sets the time; weekly and monthly copies follow 10 and 20 minutes later.
  - **Browser restore (2026-12-13, #830).** A Site Administrator selects a listed backup with
    **Restore this backup**, sees its date and place and the work that will be lost, and enters
    the backup password and types the backup's date in Kenya. The app checks the date before it
    sends the corresponding UTC date to the host. The host checks the date against the archive
    name and confirms the backup is still listed. The same staged restore script
    checks the password, verifies the staged copy and swaps it in. The password uses the same
    private input as a check. The app polls the journal during the restart and checks the host
    job lock before treating an unfinished receipt as an interruption. The journal ties
    **Undo restore** and **Finish the restore** to the specific browser restore, checked under
    the same lock as the database swap. Undo asks for the word `undo` and warns about work saved
    since the restore. A daily timer removes the retained copy once the 30-day deadline passes,
    including a copy retained after undo. A completed browser restore or undo allows a new
    restore. Undo acts on the latest restore. Earlier copies keep their original deadlines.
    If the new restore is reversed before approval, the earlier journal becomes current again.
    Before deleting, the timer checks that the copy still has
    the same database identity and still refuses connections. An interrupted or failed check
    keeps its safety copy.
    The technician's typed-name discard remains available for terminal recovery.
  - The socket activates a short-lived host service for one fixed job at a time and allows
    a status connection alongside it. It uses the
    backup owner's existing login. The app records the person, time, job and result and shows the
    latest ten backup jobs. The host records the restore actor, time, selected backup or restore
    reference, and result outside the database, so they survive the swap. The page reads the
    latest receipt and the restore journal from the read-only operations mount. Both app and
    host require `BACKUP_BROWSER_CONTROL=1`. At school boot, an already approved swap that could
    leave the app unavailable is resumed on the same machine before starting the app. An
    interrupted staged copy can be cleared with **Finish the restore** in the browser.
  - **School timer.** Five minutes after boot and once an hour, the backup login checks whether
    today's daily copy, a weekly copy at intervals of seven local calendar days, or this month's
    monthly copy is due. Each label is made at most once a day in routine operation. The check
    and writes share the backup lock. The timer needs no overnight uptime. The Rock keeps its
    cron schedule.
  - ⚑ **DECIDED 2026-08-22 — TWO RECIPIENTS. Key custody had made an OFFLINE school unable to restore
    its own backups.** The rule below is deliberate and works for an internet-connected deployment: the
    ciphertext can travel to wherever the identity is held, which is exactly how the 2026-08-22 drill
    passed. An **offline** school has no equivalent move. Their server dies; they hold a rotated USB
    drive of correct encrypted dumps; the only thing that can read them is at ARES, and there is no
    network to carry either the key to them or the drive to ARES. Recovery becomes a physical shipping
    problem, during an outage, for a school that has just lost its lesson plans. Three candidate
    answers, none obviously right and none chosen:
      1. **Per-school identity, sealed offline** — printed or on a USB in the head teacher's safe. The
         school can recover alone; the risk custody was protecting against (a stolen server yielding
         readable backups) partly returns, though a safe is not the server.
      2. **Two recipients** — encrypt to ARES *and* the school, so either can decrypt. `age` supports
         multiple recipients natively, so this is a one-line change to `backup-db.sh`, and it keeps
         ARES's copy working while giving the school independence.
      3. **Accept it and say so** — offline recovery requires ARES involvement, written into the
         deployment plan and the school's expectations rather than discovered during a crisis.
    ⚑ **The operator chose (2), two recipients, on 2026-08-22 and it is BUILT.** `BACKUP_AGE_RECIPIENT`
    (ARES) plus an optional `BACKUP_AGE_RECIPIENT_SCHOOL`; `backup-db.sh` passes both to `age` and
    either identity decrypts independently, so no key is ever shared. Manage → System reports which
    state an installation is in ("Backup recovery"). Two properties worth keeping in mind:
      - **Forward-only.** `age` cannot retro-encrypt what is already uploaded, so backups written before
        the school's current key was configured need the earlier school key or ARES. The panel says so.
      - **A duplicate is refused.** The same key in both variables would look two-recipient and grant
        nobody new the ability to decrypt; the script dies rather than shipping that illusion.
    ⚑ This DOES reduce the guarantee below — a school now holds an identity that can read its own
    backups, so a stolen school box plus a stolen safe is a different risk than before. That was the
    accepted trade: an offline school unable to recover its own data is the worse failure.
  - **School setup and key custody (Part 3b):** `scripts/setup-school-backups.sh` prepares the USB
    sentinel and installation marker; suggests four OS-random words from the credited EFF large word
    list or accepts a custom password of at least 12 characters typed twice; and requires a typed-back
    check of the written password before creating the key. `age-keygen` pipes the private identity
    straight into `age -p -a`; the unlocked identity is never written. Only complete, synced locked
    ciphertext is staged/published as `school-recovery-key.age` beside the disk and USB/cloud backups.
    Interrupted setup reuses that saved key, never replaces it after a wrong password, and resumes
    durable nonsecret checkpoints. A new setup may replace an earlier **public recipient** when it
    has no saved locked identity (operator decision); earlier backups still need their earlier key or
    ARES. ARES's recipient is unchanged. The password appears only on the terminal recovery sheet,
    never in any file, log, receipt, process argument or environment variable.
    Setup writes the school public recipient, installs the operator's cron schedule when the
    school timer is absent, refreshes only the app on its installed image to load the settings, and
    proves the first backup with a full disposable-database restore drill. Its public setup receipt
    records the recipient and dates; Manage reports "Password-locked (set up …)" only for a valid
    receipt matching its configured recipient. The recovery sheet names the school, installation,
    destinations, password and three steps: plug in the drive, run restore, type the password.
    Independent school recovery needs the locked identity, its password, the encrypted backup and
    its destination's file pool when present. ARES keeps its private identity as the independent safety net. Without a school key,
    recovery still needs ARES; legacy manual school identities remain supported.
  - **Restore into the live database is staged, never destructive (design A1, 2026-10-21).**
    `scripts/restore-db.sh --force-prod` restores into a separate `lesson3_incoming_<UTC>`, checks it
    there (every table counted; the backup's migrations must be a prefix of the installed software's,
    so a backup from newer software is refused; the installed migrations applied to that copy only; a
    lesson plan read through the Local API and rendered as DOCX and PDF), and only after a typed
    confirmation stops writers and swaps it in with two renames in one transaction. The previous
    database is kept until `--discard-previous` (scheduled after 30 days for browser restores);
    `--undo` puts it back, taking a backup first because
    undoing loses work saved since. Every step is journaled so an interrupted run is completed or
    reversed, never guessed. A restore that passes shows that backup came back on that server; it is
    not evidence that an installation can be rebuilt elsewhere. `docs/OPS.md` is canonical.
- **CI/CD** so build/deploy is not bound to one machine.
- **Rate limiting** on expensive endpoints (generation, auth). Generation: per-user export/preview buckets + per-user/per-recipient/site-global email caps. Auth (amended 2026-10-25 for F-C23-001/002/003): `login` per client+requested identifier and per client, with bounded in-flight password work and no account-wide lockout or shared site-wide login budget. Client identity comes from the TCP peer; forwarded addresses require explicit trusted-proxy configuration. Equal password work and generic credential failures cover existing and absent accounts while native Payload verifies credentials. `forgot-password` retains per requested address + global outbound-mail budgets. Enforced in the Users hooks and protected login/settings endpoints; see `docs/SIGN-IN-PROTECTION.md` for configuration, NAT and overload limits.
- **Retention (decided 2026-07-04; prune cron is tracked Phase-3 work — see `docs/DECISIONS.md`):** completed export job rows 14 days; email + message-ping job rows 180 days (they are the data-egress audit trail); failed job rows 90 days; `rate_limit_counters` rows 7 days. Nightly `scripts/prune-db.sh` alongside the backup crons.
- **Admin session timeout.** Auth `tokenExpiration` = **2 hours** (was 15 min; changed 2026-07-04 — too short in practice), enforced server-side (the auth cookie and JWT expire together; an expired token can't be refreshed). A client `IdleLogout` provider (`app/src/components/IdleLogout`) enforces the deadline on the wall clock (interval + focus/visibility) so idle or backgrounded tabs of the editors (`/admin`) terminate promptly, not just on the next request. Manage does the same (`components/Manage/ClearAtSessionEnd.tsx`): it offers "Stay signed in" one minute before (Payload's `refresh-token`), hides the page at the deadline, asks the server once whether the sign-in was renewed elsewhere, and otherwise clears; the other frontend pages are refused at the next request (known gap, §13). Revisit the window as part of the pre-public-exposure checklist. See `docs/DECISIONS.md`.
- Offline target later: a single Node + Postgres deployment on a local box.

---

## 12. Knowledge currency

Node/Payload move faster than older stacks. Before implementing against Payload, the `docx` package, or Next.js:
1. Read the installed package source / official docs; **trust installed source over memory.**
2. **Pin versions**; upgrade on our schedule, not the weekly release train.
3. Treat any pre-2026 recollection of Payload APIs as suspect (Payload 3 is a Next.js-native rewrite).

References: Payload (`payloadcms.com/docs`), the `docx` npm package, ARES `cbe-generation-system` (see `docs/EXTERNAL-DEPENDENCIES.md`).

---

## 13. Conventions & constraints

- Manage calls the subject/grade setup area Subjects and grades, and retains at most two accordion
  levels. Under Lesson plans, "Your saved versions" and "Your drafts" come first, followed by
  "Delete a plan (all versions)" and the administrators' "Delete individual versions".
  "Set an Official version" comes last and appears for Site administrators when a plan has no
  Official version selected. System shows Features before Installation status. Old upload panel
  links open and focus the top-level Upload ARES files row.

- Login and the Guide footer show the installed application version, supplied automatically by the
  release image. Source deployments identify an exact release tag or their commit; local development
  shows "Development build". An unlabelled production build shows "Version unavailable". Both pages
  share the display component.

- Desktop is the primary interface for the current audience. Phone layout fixes must preserve
  desktop usability and be checked at desktop widths as well as on phones.

- Manage account lists use the same compact name-and-email presentation as Roles & Access:
  name and muted email sit on one line when space permits, with natural wrapping on narrow screens.
  Account type/status and expandable account actions remain available.

- Keep scope controlled; do not invent features not listed here.
- One runtime: resist re-introducing a second language on the core path.
- Structured data is canonical; the editor's grammar must stay a subset of the generator's input grammar (§4).
- Critical rules enforced server-side (access functions, hooks, validation), never only in the UI.
- **Role-tailored, minimal UI (applies to EVERY user type).** The user-facing interface must be
  as clean, lean, and self-evident as possible — a user should grasp the main functionality at a
  glance. **Show only what the current user can actually do:** any action a role cannot perform
  must not appear at all — *not even disabled/greyed-out*. A Teacher (no edit rights) sees no edit
  controls; a non–Site-Admin sees no "create Subject/Grade"; etc. Most users are Teachers, so the
  Teacher view in particular is view/export-only and uncluttered. This is consistent across all
  roles. It is a presentation rule **layered on top of** the server-side access control (§5, §8),
  never a substitute for it — hiding ≠ securing; access is still enforced server-side.
- **Shared computers are the deployment norm (confirmed 2026-07-20).** Teachers overwhelmingly work
  on shared school machines. Two standing consequences:
  1. **Never persist user content client-side** (`localStorage`, `sessionStorage`, IndexedDB). Such
     data outlives logout inside the browser profile and is readable by the next person at that
     machine; namespacing by user id prevents an accidental *restore*, not *exposure*.
  2. **Session expiry stays, and must clear the screen.** The walk-away case is the normal case, and
     the next person at the keyboard may be a student rather than a colleague — so the 2-hour token
     and `admin.autoRefresh: off` are deliberate, and an indefinitely self-refreshing session is
     explicitly rejected. Durability of unsaved work is solved by server-side **edit recovery** (§5),
     never by weakening expiry.
     ⚑ **Known gap (recorded 2026-10-09):** only the two editors (`IdleLogout`) and Manage
     (`ClearAtSessionEnd`, issue 1116) clear the screen at expiry. The other frontend pages, the
     Messages composer and the planned Discussions composer included, do not yet. This is a
     frontend-wide follow-up, and when fixed it applies to every frontend page alike.
     No frontend page holds an exception to it (`docs/archive/DESIGN-discussions-2026-10-09.md` §16.1).
- **Reserved words — a name that already means something else is a bug, not a preference.** `class`
  is reserved: the entity is always `SubjectGrade`. **`draft` means a private, unnumbered draft**
  (edit recovery's user-facing name, decided 2026-10-17, §5) and never a numbered version; a version
  is never called a draft. Before naming a new concept,
  grep the frontend and the Guide for the word: a label that asserts something the code does not mean
  spends other people's attention, exactly like a stale docstring.
- **Payload-first.** Before adding any new custom endpoint, editor, permission layer, workflow,
  or persistence code, first check whether Payload already provides it — through collection
  config, access control, field/collection hooks, versions/drafts, admin config, the Jobs Queue,
  or the Local API. Build custom only when Payload genuinely cannot; when you do, **document the
  specific gap** in a code comment and/or `docs/DECISIONS.md`. The point is to keep the system
  leaning on Payload's tested machinery rather than re-implementing it.
- Document any deviation from this spec here.
