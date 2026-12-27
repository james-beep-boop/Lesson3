# Vendored ARES generator — provenance

The eleven `lib/` files and the config files listed below are copied byte-verbatim from the ARES CBE generation
system and must not be edited locally. (`lib/joined_text.js` is Lesson3's own; see "Lesson3-owned stand-in".)
Lesson3 integration remains outside those files. The fidelity gates, not the
commit label alone, are the acceptance proof for this pin.

## Current library and attribution configuration source pin

- **Repository:** `markknit/cbe-generation-system`
- **Source commit:** `6ac1e812` (`6ac1e812b8c197ca176c585ec4591edcce5cc8d1`)
- **Vendored:** 2026-12-26, from Mark's local snapshot of that commit, checked against its `SHA256SUMS`
- **Attribution configuration commit:** `6ac1e812`.

Since `77dd3241` (issue 1308), `attribution.js` has a new `slideSegments()` for Quick Check slides, which Lesson3
does not call, and `config/attribution.yaml` has new comments. The other library files are the same. The Word
files do not change, so `GENERATOR_RENDER_VERSION` stays 17.

`config/related_topic_links.json` is also upstream's file at `6ac1e812`. Issue 1308 had kept the copy of `59481c4a`,
whose 183 changed titles still start with a number ("05 Plant Diversity…"), so 26 Lesson Sequences left out
"Related topic: not an exact match for this lesson." under some links (Mark's test report of 2026-12-26).
`GENERATOR_RENDER_VERSION` 17 → 18.

### Previous pin `77dd3241` (2026-12-25)

`77dd3241f9cf4b8e776a31d4707f641c0f9f98ee`, with attribution configuration `59481c4a`.

Since `59481c4a` (issue 1285), `build_docs.js` and `docx_kit.js` keep table rows that fit on one page,
and `notation.js` prints ¹, ² and ³ as raised runs and bar digits as Word formulas.
Lesson3 restores the digits and their combining bars when converting the Word document to HTML.
`GENERATOR_RENDER_VERSION` 16 → 17.

### Previous pin `59481c4a` (2026-12-25)

`59481c4afda6553bcfdcc85b04829609cf745b83`, with matching attribution configuration.

Changes since `8b31a5f80` (issue 1284):

- `build_docs.js`, `sections.js` and `docx_kit.js`: Mark's finished layout. A row that fits stays on one page, the
  links of a short phase get a full-width row under it, a question with a data table stands above its answer in
  the teacher key, and the student document asks for a “Student number”.
- `attribution.js` and `config/attribution.yaml`: the credits of 24 December, a fixed year, and the page footer in
  the Lesson Sequence as well.
- New `ares_links.js` (the printed form of an ARES link) and `notation.js` (real raised and lowered characters).
  `normalise.js` applies the second to every file, and refuses to write a file with a broken character (U+FFFD).
  Lesson3 takes those out of the generator's input first (`src/lib/brokenCharacters.ts`).
- New `typed_drawing.js`, which `lesson_contract.js` uses in `checkModule()`. Lesson3 never calls that, so a diagram
  typed with characters stops neither a save nor a download.
- New config: `tight_pages.json` (files with smaller margins, and files whose rows may break over two pages),
  `typed_drawings.json` and `related_topic_links.json`. Upstream's `writeOffice` lets those rows break. Lesson3 does
  not call it, so `generator/index.ts` does the same for `<META.filePrefix>_CBE_LessonSequence`.
- `document_ids.js` and `lesson_ids.js` are byte-identical.

`next build` bundles the JSON files. `typed_drawing.js` joins the path of its own from `__dirname`, which Turbopack
cannot follow, so `next.config.ts` names the real file under `turbopack.resolveAlias`.

`GENERATOR_RENDER_VERSION` 15 → 16. `tests/unit/documentIdsUpstream.spec.ts` pins the bytes of Mark's four documents.

### Previous pin `8b31a5f80` (2026-12-24)

`8b31a5f80ecff074ea5a2df58ce53c205b5fa83d`, with the attribution configuration of `269c24446`.

Changes since `269c24446` (issue 1212, coordination #356): only `document_ids.js` and `lesson_ids.js` changed.

- `document_ids.js` also knows the presentation documents (`Presentation`, `TeacherNotes`, `ReferenceFigures`,
  `Handout`) and writes their IDs into the files. The deck builder loads its own copy of the same bytes,
  `src/decks/vendor/generators/lib/document_ids.js`; `tests/unit/deckVendorProvenance.spec.ts` compares the two.
- `lesson_ids.js` allows ledger records of companion documents and handouts. Lesson3 does not call it.

Lesson plan files were byte-identical, so `GENERATOR_RENDER_VERSION` stayed 15.

### Previous pin `269c24446` (2026-12-23)

`269c244468248ada08f40dddf6282caccf56ea26`, branch `p1/document-ids`.

Changes since `91c4e5fa` (issue 1165, coordination #356):

- New `lib/document_ids.js`. For a version with `META.documents` (contract 1.3.0), `build_docs.js` writes the
  document's `documentId`, `kind`, `unitId` and `docPropsVersion` as custom properties, and the two IDs as
  Keywords. Without `META.documents` nothing is added.
- `attribution.js` and `config/attribution.yaml` carry the three-level credits: a header at the top of the
  Lesson Sequence only, and one footer line on every page of every other document. `mode: draft | final` in the
  YAML chooses the text. Lesson3 follows upstream's value.
- `lesson_ids.js` and `lesson_contract.js` learn the new IDs. Lesson3 calls neither.
- `sections.js`, `docx_kit.js` and `normalise.js` are byte-identical to the previous pin.

`GENERATOR_RENDER_VERSION` 14 → 15.

### Previous pin `91c4e5fa` (2026-12-13)

The library files last changed in `40f4fd2` / `c642ed1`.

Changes since `5a59f41`: `lib/attribution.js` and `config/attribution.yaml` carry Mark's final
credits. The full block adds Teacher Involvement, organisation websites and “(with AI assistance)”.
The short footer links the first mention of each organisation and the licence, with link text in
place of printed addresses. The other six library files are byte-identical to the previous pin.

### Previous pin `5a59f41` (2026-12-11)

- **Library commit:** `5a59f41097b156226241b991b9d5d1be7c6bb209` (`5a59f41`, upstream `main` 2026-12-10). The
  library files last changed in `1eec44dd` (2026-12-10).
- **Vendored:** 2026-12-11
- **Reason:** fixed build date and stable hyperlink ids, coordination #30. New **`lib/normalise.js`** renames the
  docx package's random hyperlink relationship ids (`rIdzvpt38anblp_ahdks-xuq`) to `rIdH1`, `rIdH2`, … in order
  of appearance, and stamps `2026-01-01T00:00:00Z` in `docProps/core.xml` and on every ZIP entry; nothing else
  changes. Upstream's `build_docs.js` `run()` now writes every lesson-plan Word file through it (`writeOffice`).
  Lesson3 never calls `run()`, so `generator/index.ts` passes every `Packer.toBuffer` result through the same
  `normaliseOfficeZip`; the same plan now gives the same DOCX bytes as upstream's builders. `lesson_contract.js`
  checks the format of `META.unitId` / `lessonId` and lazily `require`s the new **`lib/lesson_ids.js`**, vendored
  only so that require resolves (Lesson3 never calls `checkModule()` or the ID ledger). `sections.js`,
  `docx_kit.js` and `attribution.js` are byte-identical to the previous pin. `GENERATOR_RENDER_VERSION` 12 → 13.
  **Previous pins:** `129ffc5` (2026-11-26), `f83db61` (2026-10-08), `b3743ff` (2026-10-07), `6591146` (2026-10-06),
  `a546ee3` (2026-09-19).
- **Upload contract:** `ingest/ares-contract.schema.json` is upstream's R2 schema from
  `8e4a90517c839db7730130d6d5d3d152a364779c` (2026-12-04), copied byte for byte. R0 and R1 are
  frozen as `ingest/ares-contract-1.0.0.schema.json` and `ingest/ares-contract-1.1.0.schema.json`.
  R1 came from library commit `129ffc5`. Ingest checks each file against its own `schemaVersion`.
- **Mirror tag:** none created for this local change. Create one only as a separately approved
  upstream-repository operation.

### Previous pin `129ffc5` (2026-11-26)

- **Library commit:** `129ffc5f86ca3334fe4c0aa91af61af5b67ead4f` (`129ffc5`, upstream 2026-11-09 UTC). Upstream
  HEAD on 2026-11-26 (`d201e611`) has byte-identical library files, schema and attribution config.
- **Reason:** ARES contract revision **R1** (`schemaVersion` 1.1.0). The Final Explanation rubric prints four
  CBE levels — Exceeds (4), Meets (3), Approaches (2), Below Expectations (1) — from the new required
  `belowExpectations` key. `build_docs.js` also drops its silent `|| ''` / `|| []` defaults (the adapter supplies
  strings and arrays) and its `run()` now refuses a module that breaks upstream's data contract, which it
  `require`s from the new **`lib/lesson_contract.js`** — vendored only so that require resolves; Lesson3 never
  calls `run()` or `checkModule()`. `sections.js` throws on an unknown phase label instead of falling back to the
  Observe resources (Lesson3's controlled vocabulary already prevents one). `docx_kit.js` and `attribution.js`
  are byte-identical to the previous pin.

## Previous attribution configuration pin — 2026-10-22

- **Configuration commit:** `d3d2b875d5a2e6e6ad2409f900a4df06fd245c3e` (upstream 2026-10-21).
- Only `config/attribution.yaml` is synced from this revision. (When it was synced the vendored `lib/` files
  stayed at `f83db61`; the library pin above has since moved, and upstream's config is unchanged.)
- The copyright paragraph and lesson footer now name **SeaVuria and ARES Education**. The
  Production & Layout text and "technical implementation by ARES" remain unchanged. The upstream
  `slide_footer` key is retained verbatim but is not consumed by the lesson renderer.
- Renderer revision **10** regenerates DOCX, PDF and HTML previews with the corrected attribution.
  The old cache entries are unreachable and age out normally; no manual cache purge is required.

## Licence — MIT, resolved 2026-09-19

The upstream `markknit/cbe-generation-system` repository adopted the MIT License in commit
`15283e42a49975a0c6e56dbca088e7588ba0c078` on 2026-09-20 UTC, with copyright `2026 markknit`.
GitHub identifies the repository license as SPDX `MIT`.

The upstream license is copied verbatim into this directory as `LICENSE`; retain it with these
vendored files. Lesson3's root `LICENSE` covers Lesson3-authored code under the same license but a
different copyright notice. Matching license terms close the prior redistribution and compatibility
gap without changing the authorship or provenance of the byte-pristine library files.

## Pristine files

| Lesson3 path | Upstream path | SHA-256 |
| --- | --- | --- |
| `lib/build_docs.js` | `generators/lib/build_docs.js` | `a551b6b275e9a7b4fe0f787f0696851c1d9f133e8ce17b16b36a654f8653acb8` |
| `lib/sections.js` | `generators/lib/sections.js` | `ecaae7f168fa40054c5bca9da35f0e97efb51a4217e3549bc107ab6a81a598e1` |
| `lib/docx_kit.js` | `generators/lib/docx_kit.js` | `5cb4b276e643a1c9d302a7ad3578425ec8cf64935be418ca0aadbdddefc0a0c5` |
| `lib/attribution.js` | `generators/lib/attribution.js` | `edebe6e5ca9d6c9e207e0ea6339263eed10da307d6eabfd4d4f8f6abb064f4fd` |
| `lib/lesson_contract.js` | `generators/lib/lesson_contract.js` | `5a5abb353749a577462406a33b17d21811500c2fa7d0bfdd9086e02124d1f2a5` |
| `lib/lesson_ids.js` | `generators/lib/lesson_ids.js` | `2d30cc5dde2df357c623456ba88692974b483e516cbd80f98c6c30c12e1c001c` |
| `lib/normalise.js` | `generators/lib/normalise.js` | `3033fb7b9dfb560c341627d51281c73aa67de465a1667897e7d4115355ac1ba5` |
| `lib/document_ids.js` | `generators/lib/document_ids.js` | `5d1f204602b306668102fe50cb09327bc6ffd5e4cd769e768bce533c6772205f` |
| `lib/ares_links.js` | `generators/lib/ares_links.js` | `712ad516ff5e49a7d9da0c513a6512f57560649df1e8ef22afd99038db1a70b5` |
| `lib/notation.js` | `generators/lib/notation.js` | `3be9ce1fb6cdfd1157f347dab5fd634fe61b5f68bad1899a5defbb0e648f02c7` |
| `lib/typed_drawing.js` | `generators/lib/typed_drawing.js` | `1da3d77d62c27a68144422ba10b6c7ee64847078822151be5ef18a24b76292c2` |
| `ingest/ares-contract.schema.json` | `ares-contract.schema.json` | `b0a96f1cea6847c126dd4faba8a445138b19240aa6d7b5c929456792feefd9fe` |
| `ingest/ares-contract-1.1.0.schema.json` | `ares-contract.schema.json` (R1) | `6a103c32ea4ef00dd919f73918e45cb0dbc7c597cb768f0a77d45ed93063e501` |
| `vendor/config/attribution.upstream.yaml` | `config/attribution.yaml` | `621ef55bbc2a8a3c668203c7561e7422adfad3b8ff4b904beb872176ec505d8e` |
| `config/attribution.yaml` | `config/attribution.yaml` | `621ef55bbc2a8a3c668203c7561e7422adfad3b8ff4b904beb872176ec505d8e` |
| `config/tight_pages.json` | `config/tight_pages.json` | `ff8183845729960041f1fe16c2866e9816c209040d2ee88eeba79a7fc9a3aa2f` |
| `config/typed_drawings.json` | `config/typed_drawings.json` | `9086097328df7a4adb8d15650748482624dc5489d20a354203424a552fc1b796` |
| `config/related_topic_links.json` | `config/related_topic_links.json` | `54110df8d3a09b0844c3e46b7906eb7d221cdc2a6e06a147c0f9b47f7fc24e3a` |

`tests/unit/vendorProvenance.spec.ts` recomputes these hashes from the files on disk, so this table cannot
silently drift from the vendored bytes.

## Attribution config

`lib/attribution.js` reads `config/attribution.yaml` (by default relative to itself: `generator/config/`; in the
production bundle that default does not resolve, so `generator/attributionEnvironment.ts` sets `ATTRIBUTION_YAML`
explicitly). Since `59481c4a` the file is upstream's own, byte for byte, with `year: 2026`: the **configured
copyright year for this generator release**. It is not a claim about when any particular lesson was first published.

Before that, upstream said `year: auto`, the **render-time** year: the same immutable snapshot re-rendered in January
would change bytes, contradicting the byte-stability contract in `renderVersion.ts`. If a later upstream copy says
`auto` again, `scripts/vendor-generator.sh` stops before it changes any file. A new year is a deliberate change
that **must accompany a `GENERATOR_RENDER_VERSION` bump**.

`vendor/config/attribution.upstream.yaml` is a second copy of the same bytes, so a local change to the first one shows.

`mode` stays exactly as upstream has it (`draft` at this pin, by David's decision of
2026-12-23). When upstream switches it to `final`, re-sync this file and the deck builder's copy. No code changes and
no render-version bump: `mode` is part of both render versions (`CREDITS_MODE_STEP` in `generator/renderVersion.ts`), and
`tests/unit/attributionMode.spec.ts` and `creditsModeCache.spec.ts` pin that.
Any other change to the file still needs the bump.

Runtime needs: `js-yaml` (now a direct, pinned dependency; bundled into the server chunks) and the yaml file
(listed in `outputFileTracingIncludes`; the `Dockerfile` only proves it shipped). That the running app finds it and
renders attribution is proved over the wire by `tests/http/teacherKey.http.spec.ts`.

## Lesson3-owned resource bridge

Upstream `generators/aresResources.js` invokes a Python recommender backed by SQLite. It is not
vendored. A Lesson3-owned CommonJS module at `vendor/aresResources.js` occupies the fixed require
location used by pristine `sections.js` and `build_docs.js`.

Since link-selection v2, pristine `sections.js` either queries the ARES content database (only when a
file exists at the exported `DB_PATH`) or — its own supported path for "no database on this machine" —
renders each lesson's own `lesson.resourceLinks`. The bridge deliberately selects the second path: it
exports a `DB_PATH` that cannot exist, a `getAllPhaseResources` that throws if ever called, and a no-op
`takeDiagnostics`. That is order-independent and shares no state between concurrent builds; it replaces
the earlier positional `AsyncLocalStorage` queue, which could prove call count but never call order.
Upstream prints one `console.warn` per lesson on this path; that is accepted, because suppressing it
would mean replacing the global `console.warn` under concurrent exports.

The bridge reproduces upstream's paragraphs, link formatting and keep-together settings, the one-line notes “No ARES
resource”, “No video” and “No reading” with the search link behind them, and the spelling “SeaVuria”. It prints
“Related topic: not an exact match for this lesson.” under a stored link whose lesson ID, phase and title are in
`config/related_topic_links.json`. Links are printed in the form `lib/ares_links.js` gives them. That file throws for
an ARES link without an agreed form; the bridge then prints the stored link, because a saved plan must still
download. It also filters hyperlink targets to `http` and `https`, and never invokes Python, a subprocess, the
recommender, or SQLite.

`vendor/aresResources.js` and `vendor/package.json` are Lesson3-owned integration files. The latter
marks the directory as CommonJS so the ESM application can load the pristine sources via
`createRequire`.

## Lesson3-owned stand-in: `lib/joined_text.js`

`lesson_contract.js` requires upstream's `joined_text.js` inside `checkModule()`, which Lesson3 never calls.
`next build` still resolves the path and fails when the file is missing. Upstream's file and its word list
(`config/known_words.txt`) are deliberately not vendored, so a Lesson3-owned module that only throws holds the
place.

## Re-sync procedure

From the Lesson3 repository root:

```sh
scripts/vendor-generator.sh <path-to-cbe-generation-system-clone> <library-commit-sha> [config-commit-sha]
```

To reproduce this pin, run:

```sh
scripts/vendor-generator.sh <path-to-cbe-generation-system-clone> 6ac1e812 6ac1e812
```

The script copies the eleven library files from the library revision, and the config files from the
configuration revision. Both revisions, and the fixed year in the credits file, are checked before any
vendored file is replaced. Re-check upstream's `sections.js` resource path
and `build_docs.js` imports against the bridge before trusting a new library pin.

`bash scripts/test-vendor-generator.sh` exercises single-commit and split-commit reproduction against
a disposable upstream Git repository whose library and configuration revisions differ.

Then update this record and run, from `app/`:

```sh
npx tsx scripts/fidelity-spike.ts
npx tsx scripts/adapter-fidelity.ts
```

Also bump `GENERATOR_RENDER_VERSION` when output can change so cached DOCX, PDF, and HTML previews
cannot serve bytes from the previous renderer.

The upload contract is not copied by the script: when upstream's `ares-contract.schema.json` changes, copy
it byte-verbatim over `ingest/ares-contract.schema.json` (after moving the old one aside as
`ingest/ares-contract-<old version>.schema.json` if older files must stay accepted), update its row above,
and add the old file to `SCHEMAS` in `ingest/contract.ts`.
