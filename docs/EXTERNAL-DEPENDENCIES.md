# External Dependencies

## ARES CBE generation system

**Repo:** `markknit/cbe-generation-system`

**License:** MIT, adopted upstream in commit
[`15283e42`](https://github.com/markknit/cbe-generation-system/commit/15283e42a49975a0c6e56dbca088e7588ba0c078).
Lesson3 retains the upstream copyright and license text at
`app/src/generator/vendor/LICENSE`; see the adjacent provenance record for the exact vendored pin.

This is the upstream system that produces ARES CBE lesson plans and slides.

### 1. The generated JSON contract (source of truth for Lesson3 ingest)

- **`data/outputs/v2/**/*.json`** — the complete downstream interchange artifacts. The definitive
  Lesson3 1.0.0 contract is `schemaVersion`, `META`, `UNIT`, `LESSONS[]`, `FINAL_EXPLANATION`, and
  `SUMMARY_TABLE`, with mandatory `LESSONS[].resourceLinks`.
- **`app/src/ingest/ares-contract.schema.json`** — Lesson3's enforceable consumer contract: upstream's
  current `ares-contract.schema.json`, byte-verbatim (since R1, 2026-11-26). Older accepted revisions sit
  beside it, frozen (`ares-contract-1.0.0.schema.json`); a file is checked against the revision its
  `schemaVersion` names. Upstream's `CONTRACT_CHANGELOG.md` lists every revision. Upstream `generators/data/SCHEMA.md` remains useful prose documentation but
  is not authoritative when it lags actual output.
- **`generators/data/*_data.js`** — upstream authoring modules. They are not complete downstream
  interchange artifacts when resources are attached later in the build. Lesson3's web upload is JSON
  only, and no supported path ever executes uploaded JavaScript.

### 2. The DOCX generator (source of truth for fidelity)
- **`generators/generate.js`** — CLI entry point (`generateOne()` per sub-strand).
- **`generators/lib/docx_kit.js`** — formatting primitives, brand colours, the field→paragraph/bullet rules.
- **`generators/lib/sections.js`**, **`build_docs.js`** — section/document builders.
- **`generators/aresResources.js`** — upstream resolution/formatting bridge. Lesson3 does not vendor its
  Python-spawning lookup behavior; it consumes the resource data already embedded in JSON.
- Uses the **`docx`** npm package.

Each sub-strand bundle generates three Word documents: `*_CBE_LessonSequence.docx`, `*_FinalExplanation.docx`, `*_SummaryTable.docx`.

### 3. The resource subsystem (resolved upstream; mandatory stored input in Lesson3)

Upstream resolves lesson resources while building its output by:
- shelling out to a **Python recommender** — `src/ares_recommender.py`
- which queries a **SQLite content index** — `data/ares_index/ares_content.db` (override via `ARES_DB_PATH`).
- `getAllPhaseResources({substrand, topic, subject})` → per-phase `{ video, reading }` (each with `title`, `direct_url`, `search_url`); `buildResourceParagraphs()` formats them.

Implications for Lesson3:
- The current upstream build writes the resolved map into every lesson as required
  `resourceLinks.{predict,observe,explain,dqb,model}` before exporting JSON.
- Lesson3 validates and stores that full map as system-only native fields. It does **not** run Python,
  ship the SQLite database, refresh links, or infer resources from `framework[]`.
- The LessonSequence has five columns. Resource paragraphs render beneath the phase name in the first
  cell; there is no dedicated Resource column.
- Fidelity is tested against the current upstream JSON/DOCX pair, including hyperlink relationships
  and targets, so the resolved links themselves are part of the oracle rather than an excluded region.

### 4. Text styling request (not supported)

Lesson3 content remains plain text. Bold, italics, and underlining would require an upstream ARES
contract and generator design—not a rich-text control added only in Lesson3—because the stored grammar,
ingest validation, generator input, DOCX output, existing data, and fidelity gates must agree. The
editor and Guide therefore state plainly that text styling is not supported. Treat any future request
as a coordinated upstream product change and re-run the full contract/fidelity process.

## Integration plan (see `SPEC.md` §4)

- Call the vendored builders in-process with the validated Payload data object; do not write a source
  module to disk or execute uploaded code.
- The editor's input grammar must stay a **subset** of what `docx_kit.js` accepts: plain strings, `\n` = paragraph, leading `- ` = bullet, no inline markup, `phase` from a controlled vocabulary.
- Generation is deterministic on the complete stored snapshot, including `resourceLinks` → stable
  regeneration for a fixed generator-render version.

## Versioning discipline

Pin the upstream generator to a known commit/version. Because fidelity depends on it, treat generator upgrades as deliberate, tested changes — never automatic.

**Current Lesson3 pin:** see `app/src/generator/vendor/PROVENANCE.md`, which is authoritative and
whose hashes `tests/unit/vendorProvenance.spec.ts` recomputes. As of 2026-12-25 that is commit
`59481c4afda6553bcfdcc85b04829609cf745b83` for the eleven `lib/` files and their configuration. The
upload schema is that of `269c24446` (contract revision R3). The separate upstream
license source is the later commit `15283e42` documented above.

## Vendored into Lesson3

The eleven Node generator library files are **vendored byte-verbatim** (not a submodule/npm
dependency), together with the upstream config files they read. See
`app/src/generator/vendor/PROVENANCE.md` for the checksums and the re-sync procedure, and follow
it over this summary if the two ever disagree.

- **Vendored files** (`app/src/generator/vendor/lib/`): `build_docs.js`, `sections.js`,
  `docx_kit.js`, `attribution.js`, `normalise.js`, `notation.js`, `ares_links.js`, `document_ids.js`,
  `lesson_contract.js`, `lesson_ids.js` and `typed_drawing.js` (the last three are required by `build_docs.js`;
  Lesson3 never calls them)
- **Vendored config** (`app/src/generator/config/`): `attribution.yaml` (with a pristine copy in `vendor/config/`),
  `tight_pages.json`, `typed_drawings.json` and `related_topic_links.json`
- **NOT vendored:** upstream `aresResources.js`, because it invokes Python. Lesson3's pure-Node bridge
  prints each lesson's stored links as upstream does and filters hyperlinks to HTTP(S).
- **`docx` and `mammoth` are pinned production dependencies** in `app/package.json`.
  Mammoth supplies DOCX-to-HTML previews as well as test comparisons; it is not test-only.
- **Re-sync:** `scripts/vendor-generator.sh <clone> <library-sha> [config-sha]` (use both current pins
  from `app/src/generator/vendor/PROVENANCE.md`), then re-run the fidelity regression
  (the acceptance gate) before trusting the new version.

> `build_docs.js` already exports builders that return `docx` `Document`s and a `run(dataModule)`;
> Lesson3 wraps the builders + `Packer.toBuffer()` for in-process Buffers without modifying any
> vendored file.

### Grade-label correction (2026-09-19)

Only `build_docs.js` changed between the previous pin and `a546ee3`; the other two vendored runtime
files are byte-identical. Grade 10 assessment-document XML is unchanged. Grades 11 and 12 now render
their actual grade, and missing `META.grade` is rejected. Renderer revision 6 invalidates earlier
DOCX, PDF, and derived HTML cache entries whose labels may have been wrong. The current Physics gate
passes 4/4 and the Payload-adapter gate passes 6/6; their package checks separately prove the older
oracle's resource links and Lesson3's later prose hyperlinks.

### Clean cutover implementation (2026-07-19)

`build_docs.js`, `sections.js`, and `docx_kit.js` were re-vendored byte-pristine from the then-current
`742c8a9` pin. Lesson3-owned glue supplies each stored `lesson.resourceLinks` map without
Python/SQLite, and renderer revision 2 invalidated pre-cutover DOCX, PDF, and HTML-preview cache
identities.

## ARES presentation builder

The ARES presentation builder is pinned at `59481c4afda6553bcfdcc85b04829609cf745b83` (issue 1283).
The source and runtime assets live in `app/src/decks/vendor/`, including the print figures and approved
SVG drawings with PNG fallbacks. `deckVendorProvenance.spec.ts` checks the bytes against the hashes in
`PROVENANCE.md`. The production image checks the same hashes for the runtime assets and code in the
Next.js standalone output. The local `package.json` marks the vendored JavaScript as CommonJS.

- `buildDeck(spec, data, lessonNumber)` accepts the merged ARES deck spec and the same bundle data
  object used by the DOCX generator. It returns the `.pptx` as a buffer and removes its temporary
  files after calling the upstream builder. The PowerPoint and teacher aid builders use the shared
  fixed-year attribution at runtime. Mark's three PowerPoint byte fixtures use it too.
- PptxGenJS `4.0.1` builds the slides. `harfbuzzjs` `0.10.3` (MIT, WebAssembly, so it runs on
  every processor) measures text with the bundled Carlito fonts. Pin it exactly: `require` cannot load
  the 1.x line. Until 2026-12-30 this was `@napi-rs/canvas` `0.1.80`, whose binary stops with
  "Illegal instruction" on a processor without AVX. The Docker base image places the fonts where upstream looks for them. PptxGenJS's
  declared `image-size` dependency is overridden to `2.0.4`, which fixes the two high-severity
  parsing advisories. The deck build uses PptxGenJS's bundled image handling.
  [PptxGenJS runtime](https://github.com/gitbrent/PptxGenJS/blob/v4.0.1/dist/pptxgen.cjs.js),
  [CVE-2025-71329](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq),
  [CVE-2025-71330](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr).
- `scripts/vendor-decks.sh <clone> <presentations-commit>` copies the recorded renderer files and
  prints their SHA-256 hashes. Review additions to the upstream file list, update `PROVENANCE.md`,
  increment `DECK_RENDER_VERSION` and run the pilot unit test through `scripts/in-deps.sh`.
  The pilot sets `DECK_ALLOW_MISSING_ART=1` to exercise the builder's placeholder art.
- `pdf-lib` `1.17.1` (MIT) selects the spec slides with figures, diagrams or tables from the cached
  deck PDF and combines them as `ReferenceFigures.pdf` in the teacher-aids ZIP. It does not render
  slides or call another PDF service route.

## Usage charts

The Usage panel in Manage draws its charts with two packages, pinned and bundled with the app (no
CDN, so the charts work offline). Agreed with the owner from mockups on 2026-12-14 (issue 880).

- [`chart.js`](https://www.chartjs.org/) `4.6.3` (MIT), with its one dependency `@kurkle/color`
  `0.6.6` (MIT). Only the parts the charts use are registered: line and bar, category and linear
  scales, legend and tooltip (`app/src/components/Manage/UsageCharts.tsx`).
- [`react-chartjs-2`](https://react-chartjs-2.js.org/) `6.0.0` (MIT), the React wrapper.
- The panel loads them with `next/dynamic` only when it shows a report, so they are a separate
  chunk that no other page loads.

## Prior implementation (reference only)

The previous build lived in the **`Lesson2`** repository (Laravel 13 / Filament 5 / DreamHost). That repository was deleted on 2026-11-26 as fully superseded; no code was ported from it.
