# Vendored ARES deck builder (do not edit)

Current pin: `bac9344d6c2865859cc1d683202dfb49a608d4a9` (branch `lesson3/builder-set-2026-12-25`, coordination #297, 2026-12-30).
Copied from GitHub at that commit and checked against its `data/lesson3_builder_set_2026-12-25/FILES.csv`: `lib/measure.js` only.

- Text is measured with HarfBuzz as WebAssembly (`harfbuzzjs`, exactly 0.10.3, MIT) instead of `@napi-rs/canvas`. The canvas binary stops with "Illegal instruction" on a processor without AVX, such as the Celeron N5105 of the school servers, so no presentation could be made there.
- Only `harfbuzzjs/hb.wasm` is read, with `require.resolve`. Nothing is downloaded or compiled at installation.
- Mark: all 771 presentations and the three builder-set examples are the same files as before, byte for byte. So deck render revision stays 23.
- Upstream's `test_measure_widths.json` (346 widths of the old library) is `app/tests/fixtures/lesson3_builder_set_2026-12-25/measure_widths.json`, checked by `app/tests/unit/deckMeasure.spec.ts`.

### Previous pin `59c66f87`

`59c66f870ad80f4b1a58ec15b08fcd385100f5e9` (coordination #297, 2026-12-30).
Copied from GitHub at that commit and checked against its `data/lesson3_builder_set_2026-12-25/FILES.csv`: `build_deck.js` and the new `assets/logo_ares_education.png`. `assets/logo_ares_trimmed.png` is removed.

- Mark's final logos: the ARES Education logo (letters over EDUCATION, no map) and the same SeaVuria picture, smaller, at fixed places on the slide. The white panel behind them on dark slides is smaller too.
- The space kept free for the logos is unchanged, so nothing else on a slide moves.
- The sign-in page's `public/logos/ares-logo.png` is the same file.
- Deck render revision 22 → 23.

### Previous pin `6ac1e812`

`6ac1e812b8c197ca176c585ec4591edcce5cc8d1` (issue 1308, coordination #297).
Copied from Mark's local snapshot, verified against its `SHA256SUMS`: `build_deck.js`, `lib/resources.js`, `lib/blocks.js`, two print figures, `config/attribution.yaml` and the new `generators/lib/ares_links.js`.

- The resources slide and its notes print ARES links in the agreed form (`http://ares.local/go/?k=...`), as the Word documents do. `ares_links.js` is the same file as the plan generator's `src/generator/vendor/lib/ares_links.js`. Update both together.
- `documentLink` throws for an ARES link that has no agreed form. An older plan may hold one, so `src/decks/runner/buildDeck.ts` prints that link as it is, as Lesson3 does in the Word documents.
- The note of hidden slide 3 names the resources slide only when the lesson has resources.
- `phys_barriers_predict.png` and `phys_bucket_inset.png` have corrected labels, with new alt text in `lib/blocks.js`.
- `config/attribution.yaml`: comments only.
- Deck render revision 21 → 22.

### Previous pin `77dd3241`

`77dd3241f9cf4b8e776a31d4707f641c0f9f98ee` (issue 1285, coordination #297).
Copied `build_deck.js`, `lib/attr.js` and `config/aids.schema.json` from Mark's local snapshot, verified against its `SHA256SUMS`.
Slides place credits on the title and last shown slide and keep both logos throughout.
Lesson3 accepts handout drawings and keeps the Word files exactly as the aids builder wrote them.
Deck render revision 20 → 21.

### Previous pin `59481c4a`

`59481c4afda6553bcfdcc85b04829609cf745b83` (issue 1283, coordination #297). The files came from Mark's local snapshot with `SHA256SUMS`.

- The deck builder draws a title without artwork, prints a materials cue and lays out editable column vectors. It also places the 366 print figures (upstream tree `4e3c44bad834e8113da9bfcfa1f4011b3e8e65e0`) and the 48 approved drawings, each with an SVG and PNG fallback.
- The aids builder prints “Student number” on handouts and can draw figures in sections or cards. Lesson3's handout upload rules still refuse those figure keys.
- The authoring schema adds the two `hero` forms, `cfu_id`, `materials_cue` and `vectors`. Lesson3 keeps its merged schema and the upload rules from issue 1277.
- The builder can crop a Venn diagram to its ink. Lesson3's existing check uses the drawn outer border to locate the labels relative to their sets.
- The vendored `config/attribution.yaml` is from this pin. Both builders in Content Manager use `app/src/generator/config/attribution.yaml` through `ATTRIBUTION_YAML`.
- Deck render revision 18 → 19. The lesson plan renderer uses its own pin and revision.
- Issue 1284 brought that shared file to the same bytes as this one, so Mark's PowerPoint byte fixtures use the normal credits file. The teacher aids are zipped by the plan generator's `normaliseOfficeZip`, which now prints real raised and lowered characters. Deck render revision 19 → 20.

## Earlier pins

Source: https://github.com/markknit/cbe-generation-system branch `p2/grade10-run` at `dfb6a1fd` (`dfb6a1fd53b5a49284cd9a7101caf0d921e6f96f`), copied 2026-12-23. `config/attribution.yaml` is from branch `p1/document-ids` at `269c24446`, the same file the plan generator uses. `lib/figures.js` changed first (issue 1160); SHA-256 `2ed5ce27cf2237de667ebb57b96bc2179a0d6f8b2505fc63afb1407bd9ee96cf`. Changes: `7b42f36` fit periodic table symbols to their cells; `5f51dd3` wrap periodic table colour keys; `dfb6a1f` repair 16 visible figure faults. `build_deck.js`, `build_aids.js` and `lib/attr.js` followed (issue 1165). The copy before these was `93656718` (2026-12-14). Mark built his 771-lesson Grade 10 package with `93656718`; he used `3e77c2b6` for the earlier package of 404 decks. MIT licence (`LICENSE`). The previous copy was `00a97790` (2026-12-13), before it `3e77c2b6` (2026-12-13), before it `010ac349` (2026-12-12). Earlier Grade 10 packages used `f0556b30`; the re-issued pilot package (coordination release `pilot-json-art-2026-12-11`) used `e97ea246` from the same branch. Earlier copies came from branch `p2/pilot-v2-cfu-2026-12-09` at `5ea4959b` (2026-12-10) and branch `presentations` at `cd13c577` (2026-11-30).

Pin `8b31a5f80` (`8b31a5f80ecff074ea5a2df58ce53c205b5fa83d`), copied 2026-12-24 (issue 1212, coordination #356): `generators/lib/document_ids.js` (new), `build_deck.js`, `build_aids.js` and `lib/normalise.js`. No other vendored file under `generators/presentations/` changed between `dfb6a1fd` and this commit; the files outside that folder stay at the pins above.

- Both builders write the document IDs of the spec and the aids file into `docProps/custom.xml` and the Keywords. They stop with an error when only some of a presentation's documents have an ID, when the spec or the aids file has no unit or lesson ID, or when the two name different lessons. Files without document IDs do not change. Lesson3 fills in the unit and lesson IDs (`decks/index.ts`, `decks/buildAids.ts`) and leaves out incomplete document IDs (`deckBuildInputs` in `decks/renderVersion.ts`).
- `document_ids.js` is the same file as the plan generator's `src/generator/vendor/lib/document_ids.js`. Update both together.
- `lib/normalise.js` renames the random hyperlink relationship IDs, as the plan generator's does. `decks/buildAids.ts` still zips each teacher aid again with the plan generator's `normaliseOfficeZip`: this builder writes UNIX ZIP headers, and aids without document IDs must keep the bytes they had.
- `DECK_RENDER_VERSION` 17 → 18.

Changes since `93656718` (issue 1165), upstream commit `30e982f`; only `build_deck.js`, `build_aids.js`, `lib/attr.js` and `config/attribution.yaml` changed:

- One linked credits line (`file_footer` for the YAML's `mode`) on every slide, in place of the long line on the first and last slides and the short one between them. A line that does not fit on one row is a build error.
- `build_aids.js` prints the same line as the page footer of every teacher aid. The Word library gives those links random relationship IDs, which upstream's `lib/normalise.js` did not rename until `8b31a5f80`. Lesson3's `decks/buildAids.ts` passes `ATTRIBUTION_YAML`, so the aids use Lesson3's fixed-year copy.
- `DECK_RENDER_VERSION` 16 → 17.

Changes since `00a97790` (issue 870), applied from the supplied upstream diff; only `build_deck.js`, `config/deck_generation.yaml` and `data/quiz_registry.json` changed:

- 120-minute lessons (`c68c2a4`): `deck_generation.yaml` lists `lesson_length_overrides` for the two Specimen Collection lessons (`ARES-L-M0PYXAVZ`, `ARES-L-1GR929NQ`). A lesson listed there whose duration reads "3 x 40 minutes (120 minutes …)" is a 120-minute lesson; any other lesson with that duration is still refused.
- Hidden teacher-only summary (`ce144e4`): a spec whose `summary.teacher_only` is `true` gets a hidden Summary Table slide with a "Teacher only · hidden" pill, the subtitle "Use after collecting all independent work." and the notes time "teacher review after collection". Upstream's `deck_spec.schema.json` did not change; Lesson3's own schema (`src/decks/spec.ts`) accepts the field.
- Quiz registry paths (`34db7d9`): `source` paths follow the Biology and Physics KICD renumber (for example `SS1.2_Chemicals_of_Life` → `SS1.4_Chemicals_of_Life`, `SS1.1_Pressure` → `SS1.2_Pressure`). Hashes and quiz IDs are unchanged.

Changes since `3e77c2b6` (issue 844): exact Maths subject list for black-and-white figures (Essential and Core Mathematics too). Only `build_deck.js` changed.

Changes since `010ac349` (`bad41a55`, `7a4a0bbf`, `edccc14f`): `build_deck.js`, `lib/attr.js`, `lib/resources.js` and `config/attribution.yaml` carry Mark's final credits. The title and last slide link the first mention of each organisation and the licence using their names. The credits recognise Kenyan teachers and use “(with AI assistance)”. The resource slide spells the source SeaVuria.

Changes from `f0556b30` to `010ac349`: the unit map leaves out an empty 'So far:' line.

Changes since `e97ea246` (issue 783), applied from the supplied upstream diff for `build_deck.js`:

- An optional `goals_caption` appears in bold red below the goals on the goals slide (`e06fab57`, Mark's decision 21 of 22).
- Long unit maps fit above the footer by using three or four columns, including the 34-lesson Periodicity unit (`9771d0d3`).

Changes since 5ea4959b (issue 749), in `build_deck.js`, `lib/blocks.js` and `lib/figures.js` only (`git diff 5ea4959b e97ea246` of those files; upstream's new `test_*.js` files are not vendored):

- `build_deck.js`: the ID ledger path comes from `ARES_ID_LEDGER`; `ARES_ID_LEDGER=none` skips only the ledger lookup, and the ID format checks and the spec-against-lesson check still run (coordination #23, `03a24824`). The unit map fits 16-lesson units above the footer (`0bc05a23`).
- `lib/figures.js`: Venn (sets) and tree (probability) figure families, graph histogram, faint black-and-white grid lines, legend below the x-axis label, blank axes, labels moved clear of strokes, colliding tick labels dropped (`ac1b72cb`, `73054866`, `30d1475a`, `42365050`).
- `lib/blocks.js`: no icon image when icons are off; columns/rows/head/tiles (`73290ef1`).

Two faults in this `lib/figures.js`, found in review and to be fixed upstream. Lesson3 does not edit the file; `src/decks/figureGuards.ts` wraps `buildFigure` and `drawFigure` and refuses such a figure with an error (a figure that passes is drawn exactly as upstream draws it):

- A histogram's frequency polygon (`series`) skips the series checks the other graph kinds run, so a point outside the axes is drawn beyond the figure. Lesson3 runs upstream's own line-graph series checks on it.
- Label placement can move a Venn diagram value into a different set, with no error. In the `e97ea246` builder, upstream's documented real-number example in a 4 × 3 in box drew −7 inside ℕ and 1, 7 outside it. Lesson3 refuses a Venn diagram whose value labels end outside their own region, or whose set names enter or leave a set.

Changes since cd13c577 (issue 712), in `build_deck.js`, `build_aids.js`, `lib/figures.js`, `lib/quizlinks.js` and the new `lib/normalise.js`:

- A check-for-understanding slide whose spec carries `slides[].cfu` is drawn as a two-part slide ("PART 1 OF 2: ANSWER", "PART 2 OF 2: REASON") from that item's question and four options; the banner reads "STOP – CHECK FOR UNDERSTANDING" (en dash). Speaker notes may carry `notes.ordered` (label and lines, in the approved template's order), which both builders print as given.
- A spec with `cfu_expected` (the unit's CFU items for this lesson) turns quiz links off for the deck.
- An optional `exit_ticket` in the spec.
- The ID check (`checkIds`): the lesson data must carry `META.unitId` and the lesson's `lessonId` in ARES form, the spec's `unitId`/`lessonId` must match them, and both must be active in `data/id_ledger.json`. Lesson3 does not ship that ledger: Lesson3 sets `ARES_ID_LEDGER=none` (`src/decks/index.ts`, before every build).
- Fixed dates via `lib/normalise.js`: every file the builders write (the .pptx and each .docx) has `2026-01-01T00:00:00Z` in docProps/core.xml and as every ZIP entry's date, and the .pptx has `<unitId> <lessonId>` as its Keywords. The same inputs give the same bytes, so Lesson3 no longer re-zips them.
- Maths figures (`lib/figures.js`) in black and white.

Changes since 51033f4: the System-A look (top phase bar, square tabs, emoji icons off unless `DECK_ICONS=1`), real light micrographs, quiz icons numbered in deck order (`quizlinks.js` `seq`/`total`), and the teacher-aids builder `build_aids.js`. Changes from 163af651 to cd13c577: a fixed "STOP - CHECK FOR UNDERSTANDING" slide layout for check-for-understanding slides (placeholder question until the unit's pre/post exists), the lesson-at-a-glance slide lists the big ideas and "Where the stops are", 6 more micrographs (13 in all), and `lib/art.js`'s default art folder (Lesson3 overrides `artPath`, so that default is unused).

The folder **mirrors upstream's layout** because the builder finds its config, logos and quiz registry relative to its own path (`lib/theme.js`: ROOT = three levels above `lib/`). Keep that shape when moving it.

- `generators/presentations/`: `build_deck.js`, `build_aids.js` (teacher notes and handouts as .docx, uses the `docx` package), `lib/`, `assets/` (Python helper scripts left out, including `ref_figures.py`).
- `data/micrographs/final/*.jpg` and `data/micrographs/used.json`: the 13 light micrographs placed by art ids `micro_*`, with their credits. Eight are CC0, two are public domain, `micro_stomata_surface` is CC BY 4.0, and `micro_onion_epidermis` and `micro_blood_smear` are CC BY 2.0; the builder prints each credit on the slide. Sources are in `used.json`. Upstream's `raw/` folder and `index.json` are left out.
- `config/`: `deck_generation.yaml` (theme, phase colours, logo paths), `attribution.yaml` (footer), `deck_spec.schema.json`.
- `data/logos/Seavuria_Logo.png`, `data/quiz_registry.json` (the quiz source files it points to are not included; a lesson with a registry entry needs them).
- `fixtures/`: pilot spec `L1.spec.json` + `.manifest.json` (Biology SS1.1 Cell Structure) and its lesson data `Biology_Cell_Structure_data.json` from `data/outputs/v2` on the same commit. `L9.spec.json` is upstream's cd13c577 sample `data/presentations_specs_biosample/Biology/SS1.1_Cell_Structure/L9.spec.json`, written under the new CFU rules.
- `fonts/carlito/`: Carlito TTFs (SIL OFL 1.1, see COPYRIGHT; Debian fonts-crosextra-carlito 20230309). Not from upstream: `lib/measure.js` needs them in `~/.fonts/carlito` or `/usr/share/fonts/truetype/crosextra`.

Runtime npm dependencies: `pptxgenjs` (upstream ^4.0.1), `js-yaml`, `jszip`, `harfbuzzjs` 0.10.3 (text measurement; WebAssembly, no native binary, no install script).

Checked 2026-11-28: `node generators/presentations/build_deck.js fixtures/Biology_Cell_Structure_data.json 1 fixtures/L1.spec.json out.pptx` builds 21 slides (the manifest says 21). The only errors are 4 missing AI illustrations, which are not in git upstream; `DECK_ALLOW_MISSING_ART=1` turns them off.

Re-checked 2026-11-29 at 163af651: the same command still builds 21 slides with the same 4 missing-illustration errors. With icons off, pptxgenjs also prints `addImage() requires either 'data' or 'path' parameter!` three times for the fixture: an upstream call site still passes a null icon path. The image is skipped and the deck is unaffected.

Re-checked 2026-12-01 at cd13c577: the same command, with `DECK_ALLOW_MISSING_ART=1`, builds 21 slides with 0 layout errors (the same three `addImage()` messages). ⚑ The pilot spec predates upstream's CFU rules and flags seven slides as checks for understanding. The new builder draws each of those as the fixed STOP slide, which shows a placeholder question and leaves out that slide's title, text and pictures. Specs written under the new rules flag one or two slides, with a `PLACEHOLDER CFU` text block.

Re-checked 2026-12-10 at 5ea4959b, through Lesson3's wrapper (`tests/unit/deckPilotV2.spec.ts`, with P2's Plant Nutrition L01 and L09 specs in `app/tests/fixtures/pilot-bio-2-1/`): both decks build with no `id_ledger.json` on disk, L09 has its two-part CFU slides, and two builds give the same SHA-256. The CLI command above now stops at the ID check, because the vendored fixture's lesson data has no ARES IDs and there is no ledger.

Re-checked 2026-12-12 at e97ea246 (issue 749), through the same test: L01 and L09 build with `ARES_ID_LEDGER=none` and no `id_ledger.json` anywhere under `app/`, two builds give the same SHA-256, builds of different lessons at the same time all succeed, and a spec made for another lesson or unit is still refused.

Plan: `docs/PLAN-presentations-and-quizzes-2026-11-27.md`. Issue #516 wires this in.

## sha256

```
9c531a2a5774730eb2eea7fdaf5f4f36c7ae5bf31d5088b269c92f0f145193a5  ./LICENSE
1e58e6000ce6e508d1a923b2b8819fbf471cbe11424bd3921e71caa52a39ae51  ./config/aids.schema.json
621ef55bbc2a8a3c668203c7561e7422adfad3b8ff4b904beb872176ec505d8e  ./config/attribution.yaml
f5b940af244da42c37eebdeffdaac48c6bd0283c69c2d4736b62fc602b534ee1  ./config/deck_generation.yaml
2bb3bd323e3b66784fca83611448947359835ce5109f7f2f62e6d5b74140751f  ./config/deck_spec.schema.json
e6da24ca872459c84f132f17bb87c989a0cccc4bceb71d4bc0882255281e8ad9  ./data/logos/Seavuria_Logo.png
f0cbb74d6fb3ccdbf6b5b4d647af0888b8baecdd9bfd62ffe05b754c283a505a  ./data/micrographs/final/micro_blood_smear.jpg
fc71b443ef605358016da957aa99fc80384a8fc7d1de96f27717019bfd47ccc0  ./data/micrographs/final/micro_cheek_cell.jpg
5ce668561e516b59363c9be59a6e6656639d04d72cbe6ab056523603bfce3e86  ./data/micrographs/final/micro_ileum_villi.jpg
321f65a4e1fb6b615de5c5316af6f7130ec887cf4f1a2eadc24dedeb39ee6571  ./data/micrographs/final/micro_leaf_palisade.jpg
1df1d0e820ee3ed01cc6373261f21cd297e99f5804b087006f1616876bb87ed2  ./data/micrographs/final/micro_leaf_section.jpg
2ae25a1abf7de242a8ead2668c5ba6873f2edc37ca09bcd33eb1b39b98d340a1  ./data/micrographs/final/micro_lung_alveoli.jpg
501c7cb84f4d7f222fa4d1c6a33aa399fbee577a60df76e19e927beae3269ab0  ./data/micrographs/final/micro_onion_epidermis.jpg
0b9dda5144ff3c651fd0af8f78833a6f24e535a483af2ef3c25f29e587b385f6  ./data/micrographs/final/micro_phloem_sieve_plates.jpg
93be81eb4049b1d3a10d64d2405ab611e90750027de552f71e164bfe79892bae  ./data/micrographs/final/micro_red_blood_cells.jpg
c54add7d13b0f34bba59464a73084153a41d0eaf1a4301e6ddc1f7c3cf5cc513  ./data/micrographs/final/micro_root_hair.jpg
6483321d7297c117c884461f9039ca6896af094c6ea50f739e7c59df6aaccb00  ./data/micrographs/final/micro_root_section.jpg
3a798866741f6a357718a15aabe4af54f49402f218f8ae9d48bdf639653c593a  ./data/micrographs/final/micro_stomata_surface.jpg
f50c1e2b65fcfa09a8d0a534aaba9263f640a31028ecb4a009cd2e4ddb63d481  ./data/micrographs/final/micro_xylem_vessels.jpg
3f48acf982c47983b877bf7cc07fc146d30e35f03881b97a33eb19554453ad03  ./data/micrographs/used.json
661381df46b4a86b5bf32c6c5c6c201bda941c5a5954f941eb882b72e168ee6c  ./data/presentations_art_v5/final/p2_approved_common_bean_a.png
a24aca6a6d7a68cdacbcf5f7aa70538686d0182481c414950fec840a743312e8  ./data/presentations_art_v5/final/p2_approved_common_bean_a.svg
fdf42d4054931430aff16500952df400fc80f97ee22c21e39860d8ce8c5d85ee  ./data/presentations_art_v5/final/p2_approved_common_bean_b.png
165d6dbe24e7a772040053df77c5673483dc86ea5ba0aea6fd00c75629e2a7cd  ./data/presentations_art_v5/final/p2_approved_common_bean_b.svg
f9cf5f4c9eb4f1e280c314fed677c4f9e010a9c20c2a13751f7966aa134b9da2  ./data/presentations_art_v5/final/p2_approved_dodder.png
850d256bd28b66cdd81e16b7b675b7e109e01cc034ab7a02cf122ca33b6582a8  ./data/presentations_art_v5/final/p2_approved_dodder.svg
3298769580eb4f9a94b79f235863b69db9c118790688002de5fda21ea7e541db  ./data/presentations_art_v5/final/p2_approved_epidermal_cell.png
9b1ec5045289eb69681c5854a25969a16efc76b92422aa66c7739df16640e660  ./data/presentations_art_v5/final/p2_approved_epidermal_cell.svg
ceb287bb14f93a5d4fe6808f5c1a2cacda10b7997fffb61c2c3b14b5aefb1c42  ./data/presentations_art_v5/final/p2_approved_epidermal_cell_plain.png
30710ede6e3f8ec966f31ac9e2a29d123a9f4437f6f8b42fa35551baf6ae0e3d  ./data/presentations_art_v5/final/p2_approved_epidermal_cell_plain.svg
6743ff185cb0b9f4ec387b5cb43c092d50517bbd4f81d49dd08279f527bdd109  ./data/presentations_art_v5/final/p2_approved_fibroblast.png
294cc394596f0ba1f44b0aa6ff318f3ff902244eb2ce970cc6bf760b4964d4b4  ./data/presentations_art_v5/final/p2_approved_fibroblast.svg
9c78b42138239e007d75d11958298efa47f5e6b74d82a8e5d44828ca93fe4ebb  ./data/presentations_art_v5/final/p2_approved_galaxy_01.png
a2a5de20b8b2451abec03b074b84a347f6de8647b6d0012e7bd376a4fc31c825  ./data/presentations_art_v5/final/p2_approved_galaxy_01.svg
dcd8177e238296a21934b3136b5d3eddd078844f5640dc5242111dab1186a11f  ./data/presentations_art_v5/final/p2_approved_galaxy_02.png
683aa361ff808dfeccec0b8943b83f9e42c090e0fa36037861c76d61c04d9803  ./data/presentations_art_v5/final/p2_approved_galaxy_02.svg
d7ab7c79d18cbd8489d69c6fe1977a447af8dbfce5f8d9bfbff07c5c0a742fc1  ./data/presentations_art_v5/final/p2_approved_galaxy_03.png
34e1191fe4ce2a2d49d53cc2a805e384f9e6bb327c367866a21170a2e604d419  ./data/presentations_art_v5/final/p2_approved_galaxy_03.svg
fbfa9e4e828c6df1b0c386a9074663d76a33adb24d6fd57b2a3aa4727c86e9f3  ./data/presentations_art_v5/final/p2_approved_galaxy_04.png
2e2a9daa71659f10f5893dc6bcffc39433c5e013bb12309afb7b4d49b3ee74ec  ./data/presentations_art_v5/final/p2_approved_galaxy_04.svg
4f0879a36bdc11c1c2168236c5c7a816d660662ba9372d6155a3667074ec3782  ./data/presentations_art_v5/final/p2_approved_galaxy_05.png
e0d60f549286408adb8e671998fd9a7cb8440be608216ea2b54f3323a4dbb05e  ./data/presentations_art_v5/final/p2_approved_galaxy_05.svg
5dd370019e7374eac31a44bfd6da20e424f68874b06fbcdcd2e30d422fa89e13  ./data/presentations_art_v5/final/p2_approved_galaxy_06.png
09e6002af6cc610c7040867a9235592ec640d3ea3ad04060c3bfedbac76d83f3  ./data/presentations_art_v5/final/p2_approved_galaxy_06.svg
a0f723e3e1755a87e90e5954343a50f97a8a34707ccb46d3f1135892b50be7db  ./data/presentations_art_v5/final/p2_approved_galaxy_07.png
1539c52c504ddcc8745ff602cf3cd22584b85f74fd4cdbc017d9504e667d75c4  ./data/presentations_art_v5/final/p2_approved_galaxy_07.svg
3ee4fa70c7680e7bb23e4a15621f3234497fd5d4a9bf77d00165491f9a54d894  ./data/presentations_art_v5/final/p2_approved_galaxy_08.png
daed0c1175c75584516b1a6edbe287ae9661216f188604e08145edace539bc5f  ./data/presentations_art_v5/final/p2_approved_galaxy_08.svg
ee39c9ebf28a2f33c052d4091c954b8dd4ad1c1946b56cd3e5ae1b628144546b  ./data/presentations_art_v5/final/p2_approved_galaxy_09.png
b19e071f4e361df21311554fc36bca2c819a72002e97ad1fc83a58917842f94e  ./data/presentations_art_v5/final/p2_approved_galaxy_09.svg
91d594f1df3447f677e726083291bd908c177909ecc1bbffb1f09e1bd23a75d2  ./data/presentations_art_v5/final/p2_approved_galaxy_10.png
e6f69a5e3fba65ece717ed23eab6ebf96284efeb39c69cc889c3bd5f254cac36  ./data/presentations_art_v5/final/p2_approved_galaxy_10.svg
9640293b8830dd2111153f1d93bc35ee5110caa45a07720f751a6659143b2191  ./data/presentations_art_v5/final/p2_approved_integumentary_system.png
ff4922ab15ce300604b4e66c1d5b8a968dd82e47c4355ae6955180372bb2f75e  ./data/presentations_art_v5/final/p2_approved_integumentary_system.svg
22491749445b62cc698afb6f566cd21ee289abf4041df260f15b36a4ce51a44a  ./data/presentations_art_v5/final/p2_approved_learner.png
ad1ca3b826e9ec4620f5974295022e8da8f2e0734d2c084c9aa427425894172b  ./data/presentations_art_v5/final/p2_approved_learner.svg
f1046e37c063e5d41b409b0af6f7f4733d6de4ec5f383881eaf1059ef6cbf81c  ./data/presentations_art_v5/final/p2_approved_learner_rope.png
1b0c4c7281bd63bfd65fcc526ad48dc0f8f3582fd88fb4e22cf3d62a65a52112  ./data/presentations_art_v5/final/p2_approved_learner_rope.svg
6418d965b06858b582b0e46099c43c853cb798904b980594d8a13d290f7e0c15  ./data/presentations_art_v5/final/p2_approved_loaded_wheelbarrow.png
3e62ebb4c498490a4d2edc4ac7ec23ba97f70d1b0fd59e64fa98c44be3e2d7a8  ./data/presentations_art_v5/final/p2_approved_loaded_wheelbarrow.svg
fd137375f971a42ea88e71240bf01c74b6aa7f9a2dea8e66e98703b2e6d551c0  ./data/presentations_art_v5/final/p2_approved_macrophage.png
2294ab95235a41f635c0142e03c9491ac0137e7f4bd6a02ec74efa611456a55b  ./data/presentations_art_v5/final/p2_approved_macrophage.svg
31250dce52ff58a1d4d4c223c6e4ee3c2d793c3095a490222e325bc3218d7863  ./data/presentations_art_v5/final/p2_approved_maize_farm.png
c765ac2063a6eb0e324154412fa874bc780a0eb1b4d33e1a0ec23e8b25724e6a  ./data/presentations_art_v5/final/p2_approved_maize_farm.svg
886d81ce67f30c6c1e62c117128c51d4c41cba04e004449c6bff8e0c9e5f0b22  ./data/presentations_art_v5/final/p2_approved_maize_leaf.png
6a4114b52777bb0f29a126d2e19ce3065f3b48b440e81be8ba670864eceede08  ./data/presentations_art_v5/final/p2_approved_maize_leaf.svg
2d305b7832b12375851c8384dc52612fdca9e2fec58f57ace36d3f40427f2720  ./data/presentations_art_v5/final/p2_approved_mayfly_nymph.png
69b7e4f34b9430da31bae7e797827e60c0a1ff8f48fb7ad8dad563adba624cde  ./data/presentations_art_v5/final/p2_approved_mayfly_nymph.svg
bee49df43a2f42744336f7c50eb6c258569007071b76e152f7b9a3a2562d53b4  ./data/presentations_art_v5/final/p2_approved_mosquito_external.png
7b4c72f15bf56529bf012f4b997749ee266907bc8b66c9ba49e70a0154b72360  ./data/presentations_art_v5/final/p2_approved_mosquito_external.svg
3c9fa01716f93c4a2777ef794b65cc2c794edd4f652bfdb0cb3e886bc3d68dac  ./data/presentations_art_v5/final/p2_approved_mosquito_larva.png
27f63cd9a68c4c0918014c24f774917a108284cc9f1e28bdbfe2d69c42a91a56  ./data/presentations_art_v5/final/p2_approved_mosquito_larva.svg
3941e1e396f44be42de7656b1d3f10e47d7e77138d3eb242a0523b5e4e608cc1  ./data/presentations_art_v5/final/p2_approved_mushrooms.png
5c3fb59ec4ab22b1fec43fa75d8d721a32148899157832c36db4fbd7a0a0d61c  ./data/presentations_art_v5/final/p2_approved_mushrooms.svg
b5ea6b4b4bcae20592493891f892b586466fa806d474755567ba54cc181e4f9b  ./data/presentations_art_v5/final/p2_approved_neutrophil.png
7496e2e59c86d9e6d2f8526d75cc2d10a561354bbbf57494c1ebb4493512183b  ./data/presentations_art_v5/final/p2_approved_neutrophil.svg
be7f2682d0f9c96694bc5ef14641451f3a53e12e93ee9c483e7e5da782bca007  ./data/presentations_art_v5/final/p2_approved_nile_perch.png
57d415f02b3c134c9a6745b228806a7b09c4e217b74d428b58c588b9923c7485  ./data/presentations_art_v5/final/p2_approved_nile_perch.svg
297d8281b774d44fa30e3de1a471a96e7b34050a3d9d9647da0ddf704a136e16  ./data/presentations_art_v5/final/p2_approved_pea_a.png
87aab938508b6cad143c84c2e6c5865f4be307b2857e7bbf360d08a7339cfa08  ./data/presentations_art_v5/final/p2_approved_pea_a.svg
6a410f9b2ca866e7b723410ed990a7c0d688e680944122075062e4622d141cbd  ./data/presentations_art_v5/final/p2_approved_pea_b.png
94e0051e4b2265143e95a90038add1ac0b57e845d074abf2f916aa976768da8f  ./data/presentations_art_v5/final/p2_approved_pea_b.svg
49163a563d66e801d93991fdd04180ad2cd6cca8f784959b41940d5e2e303da5  ./data/presentations_art_v5/final/p2_approved_pitfall_trap.png
ce1eb0ab9680d244b0d423b5a9cf6bf89fd7ff1cbd4f815a01b94e190b0bd535  ./data/presentations_art_v5/final/p2_approved_pitfall_trap.svg
a60f353700216847762f6506cb2e2063f3066f6af6a55cf38bc139c7b3cc1c8b  ./data/presentations_art_v5/final/p2_approved_plant_cell.png
e1608ce4976422da75976666e655e8d5f1e96f353005d8ab19ff77590a9d6c93  ./data/presentations_art_v5/final/p2_approved_plant_cell.svg
3f6d0db328335642bd0600f60607e32d29860de2e9887cfd7e1ad15567d85b69  ./data/presentations_art_v5/final/p2_approved_platelet.png
28520996e8c0b74671d94b6559baf35c634d9b4f7901032d06367b521be77a35  ./data/presentations_art_v5/final/p2_approved_platelet.svg
305522ce31af2cf33dc276a3c711b788d4b8006e69925786c5f781ee2ce2cc44  ./data/presentations_art_v5/final/p2_approved_pooter.png
57d3035de478ad3a810ebabf5efac53c7b6945e7897676178ae7fcf70f3661fc  ./data/presentations_art_v5/final/p2_approved_pooter.svg
244568e1879c8e6bc1ab62edf9dd9170965f815ca869fec57a4084ada04b894e  ./data/presentations_art_v5/final/p2_approved_root_nodules.png
1437f21f7e9d49413a5e0ed0eb58b1cdb837ab0eec87c23cb3687006e00cde18  ./data/presentations_art_v5/final/p2_approved_root_nodules.svg
1e02cb1169bbbff3e2549f66bdc1fa1ddb86243382c5e977035fd679825170ea  ./data/presentations_art_v5/final/p2_approved_skin.png
1e96813bbdbb7dbd2e5466332351ff820e8559e81c99558deccea636ac5caa90  ./data/presentations_art_v5/final/p2_approved_skin.svg
0fda455ff7b308a3db77ec63978a86e65a719a65229726e09bf742170dfbe919  ./data/presentations_art_v5/final/p2_approved_skulls.png
2e118ab9e6e930f1853a763e1b1f0fd6bf3d21a76ba2c1a7e1c6779af30eed16  ./data/presentations_art_v5/final/p2_approved_skulls.svg
a2b7baaaf40c339d5f14f01666a17c5c960268fb5fb21161a8d6bb53e2f68feb  ./data/presentations_art_v5/final/p2_approved_squamous_epithelium.png
9303e363b0256fd978e36e9fee4f2b16e43a84760ac70c773afcca80e4ebb6b0  ./data/presentations_art_v5/final/p2_approved_squamous_epithelium.svg
6788929777ae3332f57d33d5e10f0b2c5763bc95608effba3a2284e4908bb0bc  ./data/presentations_art_v5/final/p2_approved_stoma_closed.png
e187a88ffa95570f38f462eeb9cc50dde8d0c00c27f9a1c2af21baaea39f8adf  ./data/presentations_art_v5/final/p2_approved_stoma_closed.svg
39c8cea0e83ce9c5a5d3d5d98b7bcdce9cc8c96c305aae4936d3b98f4ba7acfa  ./data/presentations_art_v5/final/p2_approved_stoma_open.png
4895e192e9cad8cd3407ac4cb8c06cd2e0b7a4208af6e137bee9be54d515183d  ./data/presentations_art_v5/final/p2_approved_stoma_open.svg
bed02bbcc3d3de197bcdf21cd024584312af680ddfff221231b711db5186d724  ./data/presentations_art_v5/final/p2_approved_striga.png
db86328e289b4fa798b973fa1d682090231bf7fa4b3001f5db2d75db43676f24  ./data/presentations_art_v5/final/p2_approved_striga.svg
c533c97736b55d9e45af931d07d06cd70c13e253572ee4f0fb02e070da412549  ./data/presentations_art_v5/final/p2_approved_sukuma_wiki.png
57bb2dfcda46b45480dd02295cfb0eca6c6bc78dd90d5dd3bbd8c500157a4a5d  ./data/presentations_art_v5/final/p2_approved_sukuma_wiki.svg
2299c64a1e2b0767b0fe547ea0a1ff6271ddcb99c73ff0f6ebec61f2d2f64a97  ./data/presentations_art_v5/final/p2_approved_sundew.png
861ee801f06a7309ab3a49e7ffa701f0ed236987ffef9ac5e80e0df4c36576de  ./data/presentations_art_v5/final/p2_approved_sundew.svg
6774d74963f4fbe4aa542f4132ebebbb9ba60ea9cb50fcf9840ee3aec05ff234  ./data/presentations_art_v5/final/p2_approved_sweep_net.png
b4a66817d29f865c1021c916214fde12f8a073dd49114317398260e966d17229  ./data/presentations_art_v5/final/p2_approved_sweep_net.svg
9b1afdfe3f83f272b530dd3330d0d2361b4005a8b80a521fabba7dfdd75ca023  ./data/presentations_art_v5/final/p2_approved_tilapia_gills.png
60e036bb4a8faa1de6bd329a915a2ca8aca7023252768de012f45e66cf141cb2  ./data/presentations_art_v5/final/p2_approved_tilapia_gills.svg
96ee8662c1cc0f949338d06c76e08d7247d738b7cf8bfab89b780ef2e12da971  ./data/presentations_art_v5/final/p2_approved_tullgren_funnel.png
065cd92594a2fcd00807bedf48813d04fc905784f28d0cbaa297887be670969e  ./data/presentations_art_v5/final/p2_approved_tullgren_funnel.svg
133adc268ac1d37cfff4e7319185e039c76a19f5bf2999d70e0d9cab6ebca17a  ./data/presentations_art_v5/final/p2_approved_tuning_fork.png
753af0c518e643a40d38f53dd8448369224d043861222d9ad3d4714acf7f7c9d  ./data/presentations_art_v5/final/p2_approved_tuning_fork.svg
107fb5e69bbb30b316a8b34e5c9304a46a16952bc8a945b5e8b4eb858ea16742  ./data/quiz_registry.json
a2f732ae24898890ecc29a6504b0ae4903e7e84750936da6482620a6ee756c51  ./fixtures/Biology_Cell_Structure_data.json
587b2906bedf29a3c614203adf0721aca58294a9fb8012399e67a0c2e3d393b9  ./fixtures/L1.manifest.json
4e466d7295f7fc7bb7489883e61ad673f5090d07d055b8d9f16bca08fa843ab3  ./fixtures/L1.spec.json
1a64853b9cbe8f94613a7b489893acfb6bd1a9fa2c4eb121e666328380c20a6b  ./fixtures/L9.spec.json
207ec1cf5426235729d4a5b869377e41b6aacf17abd181480096a1a05ef80b65  ./fonts/carlito/COPYRIGHT
bb5d20f79b82599ec72983597437373a80f2d2085fa91fc144fd74e876a594db  ./fonts/carlito/Carlito-Bold.ttf
b32928186c119599e03ca6a1ffc680fdcb7fac95772f4b95d989cf6cd3861517  ./fonts/carlito/Carlito-BoldItalic.ttf
0b019225e58d702bfedcbd35c21696769f8ee115cb6343f84c2f240312450d1c  ./fonts/carlito/Carlito-Italic.ttf
f6418f708baede9789daef5d458c0f53d2a888af9820e8062934e504fedc6595  ./fonts/carlito/Carlito-Regular.ttf
712ad516ff5e49a7d9da0c513a6512f57560649df1e8ef22afd99038db1a70b5  ./generators/lib/ares_links.js
5d1f204602b306668102fe50cb09327bc6ffd5e4cd769e768bce533c6772205f  ./generators/lib/document_ids.js
601a4bf32fed89fff494fdf6540fb086d144c076483964d4bc8ea7f6cf1d1447  ./generators/presentations/assets/emoji/LICENSE-noto-emoji.txt
3b999b9e72b66fb62055769e82550db2a6ef3a49338a99b257e71c7f94ac5379  ./generators/presentations/assets/emoji/ant.png
8d7efa8b2352bce103c3de55bcc6eceb0faa0dd9f2f54adc6e21534eea99406a  ./generators/presentations/assets/emoji/apple.png
85e274a8705cf447b2d9edfcbbf0d4dc53e0ad2dc87aaebdfa143d7c4bfb4648  ./generators/presentations/assets/emoji/arrow_down.png
2d526555626e80c83d125425cfed131d9dc7310c03c3b2e4141b8bb23039c914  ./generators/presentations/assets/emoji/arrow_right.png
4f24dfef956f708d91fc14cd1fb00d525c95eda4072e9b52cd02f5815de7ba9e  ./generators/presentations/assets/emoji/arrow_up.png
00c4bc126717a97d9bf41b00e5672f7448d5dc464ef2d09e08b9afcca177dd56  ./generators/presentations/assets/emoji/arrows_cycle.png
34055e9e0b31820b75c9771e4b37eb4854f06be228516c025a838f1b8d8df550  ./generators/presentations/assets/emoji/atom.png
03b0eeb80051baa59c13f5c45a65c43ca2bb1b94b65e7dea54a951d89b9e415d  ./generators/presentations/assets/emoji/baby.png
2753366e0877a0aef1437e2e1870400767f71747ebe828eb7dfcea4ab4278fcd  ./generators/presentations/assets/emoji/banana.png
925f642f2920598ef165682c3ffe9f4ce664424af631e24b427e77c7a32e0cf7  ./generators/presentations/assets/emoji/bandage.png
93439e0b42e0e6ccd003debdc2c1d8b4c5d8d8f84bff9acf8b33cfe4f57ddc9b  ./generators/presentations/assets/emoji/battery.png
1600250a183109b42716f70e22411008eaaa03bd57d334ea422fed02e40e926a  ./generators/presentations/assets/emoji/bee.png
d64fffb967389d61fb72514d4557bb8054cf16ae9285778101f7eac87b65f18e  ./generators/presentations/assets/emoji/bird.png
614e4847d4740d118ec6396a68836ec7725c5cb6eecfe88a86a999362ebd26c7  ./generators/presentations/assets/emoji/blue_circle.png
db0d9312d74a064b3b4d79c965b4a0e3159e1a70145f755258c61eb12a3c34f1  ./generators/presentations/assets/emoji/bone.png
0bf092aaf2eb67d821e12b8dd95d7f9f9fe165bf89cbbe98f53b1e03f9c20379  ./generators/presentations/assets/emoji/book.png
bf6ef5456018c6f087be2a33d182ea265ed5a23989c3df0b02ceea0bde42034d  ./generators/presentations/assets/emoji/books.png
65b101c56fa5f9b195859a9924cb81a037bbd80276d90898544568dbb265be26  ./generators/presentations/assets/emoji/bottle.png
21693f4e82fbe351a509fb81b0daedad297fb27c1217c88fd0169ea3871bbd28  ./generators/presentations/assets/emoji/brain.png
f719b760a8295bdf8858216f69bec489ce44d748964695da6d77490ca9e92aee  ./generators/presentations/assets/emoji/bread.png
2a47bdb31ff4cf8a61ef8dbb23bb4ae500c22366ef0b17fb6d8b82603ed64510  ./generators/presentations/assets/emoji/bucket.png
31af3062d684f784297deab9a640ed38c29a2add03d78ef1b298926dcd194be3  ./generators/presentations/assets/emoji/butterfly.png
605c65945d9b8bcd1d3855cf96c881149b86fb378eec5ba9c270bd3da7bc0670  ./generators/presentations/assets/emoji/camera.png
57caa3d73c07af61fe0e3f6b459733577d5565988596a6a0db9d79b39a5fcc96  ./generators/presentations/assets/emoji/carrot.png
cce628349f3e35d5a03d049823d9449d3f1889f0b12e5f662a67b03c538ac701  ./generators/presentations/assets/emoji/catalogue.json
9b5a6051081eda2337cd7ce3b883de0d69f7e864c9429c1c48a0654bd6b8508d  ./generators/presentations/assets/emoji/check.png
3033e11e7d7bd5687eca5be0e8a8e5c8fe7f85786c0fdaf687a6b1e2439ca00f  ./generators/presentations/assets/emoji/clipboard.png
54d1d612d32f4174570ac7b4d7af0a8e7896d96c984e72a47329ded26614cfed  ./generators/presentations/assets/emoji/cloud.png
dae885e21791135780c0ef6481aaceecd137d6d1e64f1897c5d048d02fa27782  ./generators/presentations/assets/emoji/computer.png
8561cf823ccb85c085683a71beef67927d890dc58803b8454deaa2c877e968a0  ./generators/presentations/assets/emoji/cow.png
aa88eafec6c432b5939c502fceec3b72a4b759bac4e50ee750644facc455e380  ./generators/presentations/assets/emoji/cross.png
22e0f7c9d41ea292a46bc9525ffc9439b55bbc25e4ad22423d348e70d75f5fb1  ./generators/presentations/assets/emoji/dna.png
38af01c1bd50ee0b2630f2c7d23ed6c74168a8cb3245ce98eb57d58425c5f802  ./generators/presentations/assets/emoji/door.png
f523b07e40891a9765bac75766fc426c4cbcf405eaf9bde95a2657971755a463  ./generators/presentations/assets/emoji/droplet.png
e7d9b352c32438c791e771ce56097972809bd8a978e918c10959c92ef7a2d226  ./generators/presentations/assets/emoji/ear.png
72b5a5bb4d96f2fda0c5a0a63a07fb6bb4779ea21baa75bdfddcc7100eadf531  ./generators/presentations/assets/emoji/egg.png
d815fafb52776522bb3656515e939102bbaa7afd8d5d410fe8e0a24390ba1624  ./generators/presentations/assets/emoji/eyes.png
a0b84fee786f8a052e485f1644b85c294e5a95816b830d59f4ef59e61039c811  ./generators/presentations/assets/emoji/factory.png
24bf25eb9bdb8b89a5254fe303b9d4d8f3f96d722b9a8eff1afdec5cf40369a5  ./generators/presentations/assets/emoji/fire.png
64170ffc41e71265a4566304ddc61c6c9f53f3ef0dae30d34f5aad043f1eea28  ./generators/presentations/assets/emoji/fish.png
4a101fd2642098dd46e104e96d69ab1029fe4c47ce801360753f3343b0ec46cc  ./generators/presentations/assets/emoji/flask.png
bcb1070903553f4c1d8b8fcc31ec8db2af84a1504dd1c6d51598a48e7c5db435  ./generators/presentations/assets/emoji/foot.png
cdbfa980af2abdd88dd0dc458a8cccb6be06be86d8b2b4d701800339266c623d  ./generators/presentations/assets/emoji/frog.png
3aef04d64546df36f2e6efaf220372ea6d84d75589e1c612b621f70e69311cf6  ./generators/presentations/assets/emoji/globe_africa.png
e34b8c5af4abd1f3b4cffd52daee4f5eafcec93d0fc2a0dabd2b5240ce273280  ./generators/presentations/assets/emoji/gloves.png
a23c12e92205a110d9f866773f390cf7a2e4abb6d7639705c8efe8fc4033f952  ./generators/presentations/assets/emoji/goggles.png
e9a6f5d46d586e7ee6f4f315bf536fafdb0bdbe6cb51a5deea1d0842e5ee5de1  ./generators/presentations/assets/emoji/green_circle.png
9aff204c2de5072623df7eae25bc971b09cb2d8a3b15c6cdc5d7b6e2bf30d1ab  ./generators/presentations/assets/emoji/hand.png
622fe626654195732630b7be5683109dc48944001f23688099d03ead4c023bd8  ./generators/presentations/assets/emoji/hands_together.png
ece70d50775522b067df9824e0288a167cc240c08c679805be060936b2a52df8  ./generators/presentations/assets/emoji/handshake.png
1d41a1bc85be895f01f0b07997e3a5619ab3f685e3edbf8c0ad6853d378e6fe0  ./generators/presentations/assets/emoji/heart.png
96badf5fb024f2ebb057ef7d5c58fcc7bec1c68baecd2a58250baf924efff861  ./generators/presentations/assets/emoji/herb.png
c02feaa3819724352163607236741807d24fc77925737b315681b22b8dfee5dd  ./generators/presentations/assets/emoji/hospital.png
56c8ff0a7996d8ef89862e90e1a2939ad49d71a7af38361441c41ef0d1745581  ./generators/presentations/assets/emoji/hourglass.png
4a0915a7c2fc04fcc742e64a7d4424e528dad7b4782be67a10b590992bee2822  ./generators/presentations/assets/emoji/house.png
9e0122bd187ea27f35be72cfd33966c367e801e273e9ea30cb6c6df88fff8ecc  ./generators/presentations/assets/emoji/lab_coat.png
643bac2f331131f83dad26e809dae6eb7d27d98342539378e1a02c2a3ca2c653  ./generators/presentations/assets/emoji/leaf.png
3b57447c18ca9a6bd2df7f17fdf22fb5ee1135bd07fda592e2a34c705060c1c2  ./generators/presentations/assets/emoji/lightbulb.png
20ba944c0ba2d9e067c50754d860ea58df0cfa269b8f630cf9a65e0c847bf03d  ./generators/presentations/assets/emoji/lightning.png
7a872ad8104755c6838c2f4af4a4242398c0a5c86fa84e72b48cd9d236c92705  ./generators/presentations/assets/emoji/link.png
61dc72e8d34d51870196ae3a2fd0644a44e283781fe2ef9d9456a0d8eeec8e32  ./generators/presentations/assets/emoji/lungs.png
0d53b8423bb0591e3e6890317f2efb09b272a7fbfef5a44e05e11fcd4f5c2748  ./generators/presentations/assets/emoji/magnet.png
b101d9b1dce9fee7d8b3270de1141fe87bf921518e4482df419fefb026e0df45  ./generators/presentations/assets/emoji/magnifier.png
8fdcc4fec24102fd967a1b8696f27f6fb6fbb9bb84f41df51dae8a96d10a5b7b  ./generators/presentations/assets/emoji/maize.png
ad404981cfe0f00afeb1479374953a5d8ece19b011488f7cf1773f06fba39a45  ./generators/presentations/assets/emoji/megaphone.png
8e82ef5de620ca9d369120ce07693c83c96a13bc009e64319333fcb624c87119  ./generators/presentations/assets/emoji/memo.png
ad714aa341d429ea02a7156b86c7d99396f01dbbc58a9e2a1564529e55745114  ./generators/presentations/assets/emoji/microbe.png
b810c336c49ca4e0fd029e70736091468c67df45e4f8feb3f3c4e2e09ebc91aa  ./generators/presentations/assets/emoji/microscope.png
90016aa810b27c0324b783c1bbd241e64dd40ac81db39d5d17772623eb054a39  ./generators/presentations/assets/emoji/mouth.png
6b045c171481c0eab16be4967cd1e3e2d93e2f9161de8c727fb143119ae3f354  ./generators/presentations/assets/emoji/muscle.png
4350755b5053d609040ed4f32767b9482dbdef8697bb3c50c6e9d59024b08fc4  ./generators/presentations/assets/emoji/mushroom.png
6c93daaa6f594fb28bce30405ba7d50cbc0a71eba581a17c70006ccd3bef36f7  ./generators/presentations/assets/emoji/onion.png
1acb6b49f4ec670b6639e6b8569d732f8c613a4e0f6d438b18365605255af7f7  ./generators/presentations/assets/emoji/orange_circle.png
99c94ca925fee4b7c2d06f8cdad3fee7cd3164c4d898a5169ffae3cd655d1c8d  ./generators/presentations/assets/emoji/paintbrush.png
42f48597850674e91b13aba3aa556d881aa2ed7a3d4eaab762c261d048d58cfd  ./generators/presentations/assets/emoji/palette.png
1b40bb067546e94b07b50dc2d70b439375039e75fc0efa6f7aee787e720743d9  ./generators/presentations/assets/emoji/pan.png
01766899ede0a34b13132faed154318d8d8765846de34ad7f504322e445acd3f  ./generators/presentations/assets/emoji/pencil.png
7a7b81b06d6da9964a7aaf3f3232edf32429cb9bd5603f307917d672d110ca23  ./generators/presentations/assets/emoji/people.png
978bc12afeba82457f81f5b536d436ace60471edd2f10d634d4dc967daa2494d  ./generators/presentations/assets/emoji/petri.png
f57364c70f0e9d18688f727f79a41272143708643b1da7ba059c8a37d9f2bbcb  ./generators/presentations/assets/emoji/plate.png
ff040ad0796432971de8a9b277da58a1097f362a5f9a50ba974edf4805d4c25b  ./generators/presentations/assets/emoji/potted_plant.png
f9db18ea961aa0464e643bb12130b175501274ded76b3cf476714806870ed7b1  ./generators/presentations/assets/emoji/purple_circle.png
74f34c13142716437f0b5574fda2f9d55335cfd27163b64df884c08cb5e390f4  ./generators/presentations/assets/emoji/pushpin.png
3cd25893942e34f889ef57503a0faa8632fb6871a36addb4980d510f9d100f03  ./generators/presentations/assets/emoji/puzzle.png
6fa0420b0f17380e9964925b7e4fee02abe08642010b5377339f3084c64840ca  ./generators/presentations/assets/emoji/question.png
02c8cfa3a167f5544800088aba9258ce79f1e40ef6d19193c28f344798721459  ./generators/presentations/assets/emoji/raised_hand.png
0bf092aaf2eb67d821e12b8dd95d7f9f9fe165bf89cbbe98f53b1e03f9c20379  ./generators/presentations/assets/emoji/recipe_book.png
0eec80e1a7f3dc3bcf898f70a75211493e4ef5f2372b4ca013e8292564c4ff6a  ./generators/presentations/assets/emoji/red_circle.png
4ca6fcf9ff6ab4fbaa714b9e228d1d994fb47fd26c57d7791442d1110386cebc  ./generators/presentations/assets/emoji/rice.png
f4e43d747a0698ea794720c0dbab0d93f0af46aa6d6a879cf7476d9eccdc6b8e  ./generators/presentations/assets/emoji/ruler.png
250865db37d9fb589a9cc61e1d0c4212d4965215ca6ca6b4ddb1caefcee86562  ./generators/presentations/assets/emoji/salt.png
01ea58e7705ef2d01dc0484c348c9cebb8988c533bd1190b4a687261d8679736  ./generators/presentations/assets/emoji/scales.png
ac29f655a67f7e6e33ad3b6b8b840b89c086b40059b0c600bc801d8fcc509a4b  ./generators/presentations/assets/emoji/school.png
de8665e49d9f7a1d4abf3cdb141cd9f2bd3df74941b8526693778c232bd5e39c  ./generators/presentations/assets/emoji/scissors.png
182bb76bd4f67b0a813ea0e9c015b94acc1405c5624560e08ae5af3a38ddf579  ./generators/presentations/assets/emoji/seedling.png
214b9ff47c06649fbe87b19ca12d2dbc5387dc19119b38737708cbc729e64320  ./generators/presentations/assets/emoji/snowflake.png
4d9f79c3b149dfa6b80bae0b961d5728a97a4d15fc815959d2eda1f7fe0a1968  ./generators/presentations/assets/emoji/speech.png
20e42a797e02d2d345febbfd6af2dd5fd3d035bb69c033dd573103b8a73e4ffe  ./generators/presentations/assets/emoji/spoon.png
34e9cfe858de23b7643b21c8b58872c9c0099b8160a6bff42c79dc0d26e8f497  ./generators/presentations/assets/emoji/star.png
906cf200d371a859d761ff72ff9bb0231b5c7c73686eb3019427b2a7237e5b75  ./generators/presentations/assets/emoji/stopwatch.png
e8e5fb3c0c69c733d88f978b123fb2d9e3cf2eed81840161cebb82a61ebb4a7a  ./generators/presentations/assets/emoji/stove_pot.png
2e191dd224c77e47169f2e6d1e57f39da5de2bf8c55a76d4c8231db57be8c711  ./generators/presentations/assets/emoji/student.png
60e35ea0d682e0ea787333b5952ac3e6168b2bea4d276cd74d615e0599d2f772  ./generators/presentations/assets/emoji/sun.png
5a4648cdcdc881467cc54ef09c6bd8434a4a4f725699c4cd1c3609ecd1b3f937  ./generators/presentations/assets/emoji/target.png
96fb8f678190387b44179eee5e2725d53cebe3274a62054698c40251b738fbef  ./generators/presentations/assets/emoji/teacher.png
43492456bc548bb65ee1dd21ecb3e8708dd4b4d257fc41ffbe2ce37c46a7f51a  ./generators/presentations/assets/emoji/test_tube.png
5c9728a3d76be97eb9c9933afb105f2eefdcd142e8280ed65e3022e1410266b1  ./generators/presentations/assets/emoji/thermometer.png
785169a150cb7a3b66e12155899e7b5fdccb687f3f30ea8efdb8bc96419209df  ./generators/presentations/assets/emoji/thinking.png
8ef102b6a5d928efdae6ff0b492b98157b65ce43cf64489cc4e91105812b6046  ./generators/presentations/assets/emoji/thought.png
9da1afa4fff10e1255bcf39bbd287db97ed0fd32d4bb0533aca282de401bc895  ./generators/presentations/assets/emoji/tomato.png
3a404eab3d2b1f20cef4ef2648ac9445e8fe53b09373b7a01ed271b6f77bbb7f  ./generators/presentations/assets/emoji/tooth.png
d618e62abeffe30996bf3bcda6c7ba4868fe77ed15ec6bbc74107ce79d37e329  ./generators/presentations/assets/emoji/tree.png
0bcb3953b021377ea5846997d19c4d7d988d7fec416312cf4633de4746e569b4  ./generators/presentations/assets/emoji/trophy.png
fb5a365a2214376ce65205f820706a2fa012514c833d3c5abca1f182d69d0449  ./generators/presentations/assets/emoji/video.png
b89ee096456aa8ba6b1867e9477e9f204f14e9d0bc7df55e1271ae9ebf44816f  ./generators/presentations/assets/emoji/warning.png
df7f223cfc250b2789e0268889b5eaf199afa2216320a1304fa300ca657fafac  ./generators/presentations/assets/emoji/yellow_circle.png
d2ca6437d28c32c6e3832791bb03e972e6509fe8baef3aca92ed0fb6423f0499  ./generators/presentations/assets/icon_exercise.png
0bf84e6850eec09b35563316f7362396e700dbac2c41140b53bef5874be190c7  ./generators/presentations/assets/icon_quiz.png
337a7c362c06abcfd0f5da0723075d57a39c5b02f77139e10c8ba61fdf6ae2e5  ./generators/presentations/assets/icon_reading.png
dfc7f3ae6ce81f13370c7c27388ba71ab06003a1ab11288807919aeb8f16feb7  ./generators/presentations/assets/icon_simulation.png
76e5cc0a36f7bc1345c8040a49d29593d4d868984aa73e012e78a9f8ce38e7db  ./generators/presentations/assets/icon_video.png
ed41973f6368295c3004f7aa4d558291bf8ba9487ecfcaa37b36b2f74fd12b38  ./generators/presentations/assets/icon_web.png
9a92a2c17455be86093fb6527da73e8946c5cc2b333dca0934f0b28053f3f94a  ./generators/presentations/assets/logo_ares_education.png
0ffad6ecc6b0d1978c1772944788d25fa047602af969c536677ed6246f4e40a3  ./generators/presentations/assets/print_figures/SF2.png
0d5296d4240531fd17b0cb9b087475737c4e06f9e2a765b36f936be9c3688489  ./generators/presentations/assets/print_figures/activation_energy_paths.png
0baf75c03cc1a8a0bf4dceb1fea1e1f66b61af38acdde41142b6a698b771cea2  ./generators/presentations/assets/print_figures/amoeba_and_leg.png
29368a782a483b38d86a37ba4c0a509f95626ce7f14feca1bae58ca95ea43d5a  ./generators/presentations/assets/print_figures/axes_displacement_distance.png
612c439cfbdf9ef62e5adff5d64a41b47f69d29958d63ea0f4603538d6a03bdc  ./generators/presentations/assets/print_figures/axes_displacement_time.png
c293ef7534f450f550d37d8c5b74d8396ca707c05e237a34f082f1e0368f1c81  ./generators/presentations/assets/print_figures/axes_speed_height.png
722237153311197fa6648bf3d7a3a3262c401d00e6c24304f30d8fdf948c4822  ./generators/presentations/assets/print_figures/axes_two_blank_signed.png
550495f7041e38a1ace29ff4eee6662d56609e8804f1ce2750f8758ae594047b  ./generators/presentations/assets/print_figures/axes_two_repeat.png
31afb1cb8e205e9867d9a28931d8f4e35c9fa7003b89c1b6d5514eb24beed469  ./generators/presentations/assets/print_figures/axes_velocity_blank_values.png
6555fb260140152752dd05721db4ee5298a5a7e0ee0289eb68d377000a465858  ./generators/presentations/assets/print_figures/balance_three_glasses.png
0162d1fee52023d2803d3147661a91756a2c1b91a965f037fbef84753ad49d0a  ./generators/presentations/assets/print_figures/bar_balance_case_d.png
123f8bcc2e239d3c2e19282e6d01f3cde7b914eb0539ff9e3d6377e6ab554c53  ./generators/presentations/assets/print_figures/benedict_tubes_bath.png
8f61600a4fa45d70f27d95a36d0e2677f9a4c8847bd79298e309ab82c4cbe63c  ./generators/presentations/assets/print_figures/biuret_five_tubes.png
495a87f072cfc4ed4b550b020fde8016a5705b70e1c1fa23e216b02adc210a15  ./generators/presentations/assets/print_figures/biuret_three_tubes.png
137771e40a52a7a426037889f4593a167d63aba32ec7a01d0735bd3da3901246  ./generators/presentations/assets/print_figures/blank_grid_axes.png
b93eed2f0fa270e733b34b31919c6629bb069da1f9c3d804044b95da6c5020a5  ./generators/presentations/assets/print_figures/both_signs_images.png
191de4ad2d1ffc9c04787bfdebc13e280c1fec9929fff8d875c0310964e4aacb  ./generators/presentations/assets/print_figures/boundary_angled_start.png
99b789cc8b3eba03286f9739edc312157069b3b72c7938163c2826eebae32262  ./generators/presentations/assets/print_figures/carbon_blank_and_lewis.png
d58b374d53bc3c4793836c37b656c190766607554d3663b718ad2d6c589d8749  ./generators/presentations/assets/print_figures/centre_or_not.png
a0d6be358b0b74aed09ce3c80b86f312e89a73f1f8fecf0acf78252b82dfc19e  ./generators/presentations/assets/print_figures/cheek_cells_labelled.png
2b6e5c7f077d6dd45f384e920b924e674e1d52ad498664d43dfccd4cedb4ba7b  ./generators/presentations/assets/print_figures/circle_angles.png
c1d26a6814dbb9a0cb3443a9d2c92da11a9c30bb64f0dabc266e92c2d250290c  ./generators/presentations/assets/print_figures/circle_chord_and_sector.png
5d585cc168244c3e17a0a51569e0079b44af59919cc054a96132f55bab27602b  ./generators/presentations/assets/print_figures/clinometer.png
b7c6dfd5dde8a84f2517ff5797c46341fa1f0ff2155639e24d48139f6301c4cb  ./generators/presentations/assets/print_figures/clinometer_90.png
ea4f50a12d0f80168c5f5c797bd3379d3a35fb793b28973ec91155adaeab20ec  ./generators/presentations/assets/print_figures/clinometer_elevation.png
457bbbc31de3fb9c8d0283c9823ed1aeacc6cefeb6983451f298433614b3a366  ./generators/presentations/assets/print_figures/clinometer_level.png
294e25cb30546d6658ea2311e297ba04f7b00848e866493d61fa7b793296c17f  ./generators/presentations/assets/print_figures/closed_open_sections.png
51bac7895cbc0727d29d22fe436cdec4783e2557a614b95878c35c16d55e2049  ./generators/presentations/assets/print_figures/conductivity_solution.png
8c9fe97fe8fac7df886047462d677c95f5cb7a70eb06194e8bdbaf34a3a99065  ./generators/presentations/assets/print_figures/cone_cylinder_lengths.png
05fd779c4ea63fa6d798162b3ad98de3651d3b02a0ec1fd72f7749f1be0aa363  ./generators/presentations/assets/print_figures/cone_cylinder_pours.png
fff1d92a469a480e43a034e88e50a0103ccf81c392025e3a6d597a4a248baa4d  ./generators/presentations/assets/print_figures/cone_cylinder_r3h4.png
52ec389266e6beb051499e20530e4d7ee17b0196af66255ec4f100a8c8ac799d  ./generators/presentations/assets/print_figures/cone_nets_full_half.png
63263470db33d6ce356bae65e670faa33ad81fa0ce2711e0c1c7ba1335525805  ./generators/presentations/assets/print_figures/cone_section_frustum.png
5824a7ba57e7387968ce3266fa3eff02fa5f112d92e0ba94f7363dcbafae9f55  ./generators/presentations/assets/print_figures/cone_sections.png
d17073ddf187553c4719bd9ad75298accf1b678838991e6cc1bb4230c75aebb5  ./generators/presentations/assets/print_figures/cone_sector_and_base.png
631cb3820168049e00bd58437e0ac54443dd5ec19b91adc1e4301a928c0a6921  ./generators/presentations/assets/print_figures/cones_full_half.png
72d19b0665aad0a76a763cb7f984888046173d93110cd53b326b9de53c7f92c8  ./generators/presentations/assets/print_figures/corner_plan_blank.png
39dedd274b80919233a65a88fcfbbf3b162477e0344218d473894ae99d9570c3  ./generators/presentations/assets/print_figures/corner_wall_plan_blank.png
39ab7e9e9c9363480c7b13e9aeb8db2f0c18467223377af3f6de09bb7e420182  ./generators/presentations/assets/print_figures/couple_on_beam.png
45b6c86b17b4de11e1c7998829b7b8328100560429a38be991d8b5aa81f14085  ./generators/presentations/assets/print_figures/couple_tf7.png
6c7df27977386893262b377d0367f245aa50e55d466b42e25311d631a3797475  ./generators/presentations/assets/print_figures/cuboid_lwh.png
a6b8a99ff3c50d6c676c20e6904bc55c43a624c0bb0569eea6412df01efa87dd  ./generators/presentations/assets/print_figures/cuo_before_mixing.png
84c79f035f9dc9357e2492380db5b60fbc9b8f3938c20a5023ca8f26f6596b6f  ./generators/presentations/assets/print_figures/cuo_warming.png
51bbfd9ee19845351c6d2ad36af6aa76ca7928e979ed3fbe33eec751f8fa27e6  ./generators/presentations/assets/print_figures/cylinder_cone_same_base.png
457090a909b5b1ad89e9148c233d68a48d3d98e1e3d138ef83a2d6169bf673ef  ./generators/presentations/assets/print_figures/dalton_and_new_model.png
b4f77424c6c0400fabe1009f2a6d6794797ad41b8047e3bc5afcc463b5a407dd  ./generators/presentations/assets/print_figures/dalton_sphere_wide.png
3bf2eae8c6711ce2b3de6c37e5051cb212c71d161113e723a5ea536d9d4f15df  ./generators/presentations/assets/print_figures/dcpip_end_point.png
2d54e384ac3cc1206ce357c1b4aa4bcc2e92c82eb73b0b58068ed8aeec883a87  ./generators/presentations/assets/print_figures/dg6_three_tubes.png
cd54930443b212e1dab76290a0f0de676b8d064be904819f4b7f30830dc80e62  ./generators/presentations/assets/print_figures/domain_three_bars.png
a6bc9f50a9def51ca9a8b6841b055bf700e970e29b3fead23490a10743812450  ./generators/presentations/assets/print_figures/domains_two_states.png
10bac60262d5963ccb363a1d19cfc4207a8f36f46274c90160e3fdc42157d60d  ./generators/presentations/assets/print_figures/double_circulation_blank.png
0ebfb9948a806c35623a8aac4b295aa0a40da93a4d8fcedae987e3621ad1b250  ./generators/presentations/assets/print_figures/echo_wall_plan.png
c3aa0a17d7db0012e0d1edb86f3ad4bb08a5ec44c2a81f6c2b1fb1e40d33d7f2  ./generators/presentations/assets/print_figures/elevation_depression_named.png
4a3aa45591e17feb198159d34fc0ad1558c2e9c726944524023f3f535d4da1a7  ./generators/presentations/assets/print_figures/emulsion_two_tubes.png
d4f9b8f530312c8afca25ec6557ba316a4ef5a08f2ca0c9a0992de99df9541ec  ./generators/presentations/assets/print_figures/equal_circle_angles.png
7ccc877f1e92a7af1ebe8bc51a6fd489efc5bafd96dcd02588c31e12469294d7  ./generators/presentations/assets/print_figures/evaporating_dish.png
36ae085b43f0d810196e0641d78ab51dbbb88db12905e12029183599eaa1de92  ./generators/presentations/assets/print_figures/factor_axes_blank.png
c22e5355d86a7312dc88309623cd33a88591cc37160fab8d5766f05701f4cb50  ./generators/presentations/assets/print_figures/filtration_filtrate.png
44b79b47569ca1739d47bb9d276fe47cefba59b238ccd98619ca7683a1af99af  ./generators/presentations/assets/print_figures/filtration_receiving.png
f0104505c3c3a617921d5bd1952fd36771493ca477d8c919514f4721b45b7fc2  ./generators/presentations/assets/print_figures/five_beakers_named.png
ec39c4d2e075719e7f501038684d5bea46d8be1989b729bc0be6bccac3e91cfa  ./generators/presentations/assets/print_figures/five_particle_boxes.png
03076aacc6abb0210ddc5a518e85a5296d9e8d7d93bb2fc15563ddb6e9cf900b  ./generators/presentations/assets/print_figures/five_samples_tubes.png
9dfca20aed77313830eac90616d6ce62302a60a5d0f6bea1822fdd5eb9b31e4f  ./generators/presentations/assets/print_figures/force_pair_case_b.png
7d5e87be0de588fd8bfb2f218216999393aeea9f568951b68d83039fb91422ee  ./generators/presentations/assets/print_figures/frustum_net.png
893ca8bd5578beeaf7962d0d4aa836763b7926609801586df08d29768c00c1e3  ./generators/presentations/assets/print_figures/frustum_net_and_lid.png
f8d2dd818a822d9bca4dfbac196be112ad95ef2e3b4f8fb046d3315b6964fd07  ./generators/presentations/assets/print_figures/frustum_nets_k.png
b8bc4dde8c4d7816fab28899e18c3ebf1a05ffcf1a8d01d85ce9d701bf022b60  ./generators/presentations/assets/print_figures/frustum_pyramid_heights.png
396d1ddbe1185751935fb831d2c6455d891031ef266a8e97093d22895f6fc022  ./generators/presentations/assets/print_figures/frustum_sector_and_disks.png
9cc096fea03fa49de1cda747ee0759316b32d1d325f630e278ecbc579df33bd9  ./generators/presentations/assets/print_figures/gap_mean_line.png
45f73ae6fbf9e2a2255f63b7a52050d6201aabb08c39b167f20f912fc23343c9  ./generators/presentations/assets/print_figures/gap_wavefronts_start.png
6e65f479603177a1445dd09b10889d9c8d64cfe07df33c5d96a502dc6518e6c3  ./generators/presentations/assets/print_figures/gas_over_water.png
182b05eef9e256b296a52188f4f6e7f013d835495daf05b2c82c14fea7eb1b91  ./generators/presentations/assets/print_figures/gem5_four_setups.png
3c865c37ff6b90defe4e43602b7e8ae707ad5dca858b28a3de3e4231823207ff  ./generators/presentations/assets/print_figures/glucose_curve.png
20d1fc06ea4fb9f276195bd45d164292535471ea602f1ccc535f9045aa18209e  ./generators/presentations/assets/print_figures/glucose_lunch.png
584af9ab826b5cdd890af9abd86a5a9c607a74d6646c471766ec3c79b64ed17c  ./generators/presentations/assets/print_figures/gold_foil_paths.png
ec990d1d1b33f44c99e1e7b5ba347ed34c8e12ddf741fe609cd95756100031ee  ./generators/presentations/assets/print_figures/half_annulus.png
b9602beabdd5388478f293e08485b2aee8747b0a71d0ea215770c2ecc15dfd56  ./generators/presentations/assets/print_figures/half_annulus_and_disks.png
6f787202e34bf378f704d537ceb94ef28107c397611afc732af4d44d722b6dd0  ./generators/presentations/assets/print_figures/helium_orbital.png
10b79d82d45ac72b26bf531b9c2325bdc174783fd027f1a22f3ff0af4955c0ef  ./generators/presentations/assets/print_figures/hemisphere_surfaces.png
3123fe229ec17229b4934106df5c60796274fa85f8de04d7fdbcf634bb929df2  ./generators/presentations/assets/print_figures/indicator_prediction_boxes.png
66292560921948f43dc12366e80d8d1db92f382a63a449726308a6d8a2c16180  ./generators/presentations/assets/print_figures/induced_poles.png
e601ff42a6dd119ae909ca22c98188ed0ec8eac963577263adf35e74472c88af  ./generators/presentations/assets/print_figures/kenya_flag.png
8e9b6d2c573f3e7646a0960570f0ce02a8dc760b27d12e17644fce5d15e062f4  ./generators/presentations/assets/print_figures/leaf_section_and_pore.png
0adfe045a482efc126d1defa90900eee5dae264a09dc4b95d208f2351e8691b6  ./generators/presentations/assets/print_figures/lever_couple.png
d7100943779bf00a389941290fc67e5a518fbafe7fd5f72e71ac9d9ef5428a8f  ./generators/presentations/assets/print_figures/lewis_na_cl_start.png
e6df8c684e1e91e5a9162a6734c211b7032d0a33b514d5ff8068f5eabad3c92d  ./generators/presentations/assets/print_figures/limewater_gas_test.png
1fa34e38ce5075f722aadf1ae027a2f3d432b814d62f82c50f5f30d6a7703bc8  ./generators/presentations/assets/print_figures/longitudinal_wave_lines.png
57b096ad1db540644d30ee5415862e8b881efda712f4636b3132764100d5ed88  ./generators/presentations/assets/print_figures/low_drop_setup.png
39587ee7acb253be73b8c9ac6915d5488c8fcaea64d9d6532e633c2988b7083c  ./generators/presentations/assets/print_figures/magnet_into_coil.png
10e208416b5d9f73dc234746237c0dfb00ebd6548f5674a51fd159f0b0698fd4  ./generators/presentations/assets/print_figures/marathon_splits.png
6f044b4c751c736972e22337fa24f3d87de927a5be6f2771f9270647d6df8f32  ./generators/presentations/assets/print_figures/matatu_gaps.png
df10f2e6be5596090e0cf63801157d236e3165d99959dbc74d39eca88bb0af52  ./generators/presentations/assets/print_figures/mats_cl_br_i.png
98ab212fa3510ae688b3f30dc36aea4c67d591b9d7f803067e261542d4a2aa0e  ./generators/presentations/assets/print_figures/mats_na_mg_al_si.png
996b4922365bab49ce9892a6549ff6ac4058dcd8f908d3e4169fff2fcd1dcf45  ./generators/presentations/assets/print_figures/mats_na_mg_o_cl.png
03d4c1ab39db28069f20e817b4854bcae26a11a9b1639a3c8399bbb2dcea1f6e  ./generators/presentations/assets/print_figures/mg_atom_and_ion.png
60e5061811dbe002ea9f2f55219a903357494839d1efc76148d31dd6094fad32  ./generators/presentations/assets/print_figures/mg_cold_water_tube.png
51b6fa5b19bcb76d155a8fbf667fb4856fa8a243ad2259065e62a593f3116819  ./generators/presentations/assets/print_figures/micrometer_field.png
db400b9d9fc32884952944650f3a9df6e22b62cc35427064cd428de17737878f  ./generators/presentations/assets/print_figures/milky_three_tubes.png
d0dded35bcdffd17eb04ddf11dc7e07a09aa12fb8cf78700c01e29426d5b4977  ./generators/presentations/assets/print_figures/mirror_line_grid.png
33fe0a00ad5c17c32bf39df1ea7f46d3d6d6329617a5f2eac02625cc01313a77  ./generators/presentations/assets/print_figures/mirror_marker_plan.png
3cd06e47ecb717c799f5f0e5a0c3abd18ffae8489c67b6c7fc9503ff93750af1  ./generators/presentations/assets/print_figures/moment_case_a.png
bee89b93c7879f40ef71003f0793079ada88cbf093a946425ff7a2b46aef5252  ./generators/presentations/assets/print_figures/muscle_cell_labelled.png
20cd8aafcf01c4f4027cc0eb65307415d3c954297c9c7918bb44acc5a4ed1582  ./generators/presentations/assets/print_figures/na_cl_shell_frames.png
a43744a3baa2a2813a3eb0e60af6a19a0e78f7cd738fe0568db3656b3ece6a5c  ./generators/presentations/assets/print_figures/nacl_before_after_frames.png
7e9606fd2768f862366dd2026a9027b8cf580f97da06cb55d5e1841303e6c584  ./generators/presentations/assets/print_figures/nerve_cell_labelled.png
f88cac28a22050c0a0c03a6bd3ccdd98d0ba7290cc7a9430f20b56f5b54f3eec  ./generators/presentations/assets/print_figures/net_start_8_by_6.png
0a89205162959024baace296e974c5c219fe260048d19df80c3484fa8ef9b9d2  ./generators/presentations/assets/print_figures/neutrophil_labelled.png
990f7758d4f2d1cd3283dd0b6daa4e3b9c93341e6fea67a3b84034dabad0349f  ./generators/presentations/assets/print_figures/normal_two_angles.png
9d1877e381dbef61250fa365d9d047212f7b4d2001eb8d59645e23f22bafceb6  ./generators/presentations/assets/print_figures/open_wire_closed_path.png
632757fc79d7a1e9667f646f66d188f4d62c092905b8fa605658bd862807d173  ./generators/presentations/assets/print_figures/orbital_ladder.png
ea1566a7e889636875662428057399754e7cf4d970bf979b13c9ea9626d3d1ae  ./generators/presentations/assets/print_figures/orbital_row_empty.png
21e90436360e06dd8198c8ec1b4a61a3eadf4716b51c9946f4d09acbc00414e3  ./generators/presentations/assets/print_figures/orbital_rows_cno.png
bfffefcfd36fed3d67950ad9b22c45face3b74e8231aca47c1fe97577f48bf6c  ./generators/presentations/assets/print_figures/oxidation_ladder.png
d5f2b3e80679dc7dc039223776a4cb446506ae9e01d8f29e53ea5aa4724ca597  ./generators/presentations/assets/print_figures/paper_strip_rise.png
3952f587e96fb7b82b17873688e7a1f3728380a68ef79e663304010d2ea3ac31  ./generators/presentations/assets/print_figures/parallelogram_s_theta.png
4c28079afc17d4b0753900fa9013affefde427d04c6855ef7b0086a19de50f64  ./generators/presentations/assets/print_figures/period3_melting_axes.png
6587b5e8ac78102b37df17a594d05c775d4fb488d45ca7bd5aa6c27b4c80267a  ./generators/presentations/assets/print_figures/periodic36_examples.png
330a2d3a824bbf10bda2f9f006ceb7051e4680df6d68bfd330ac0a305c228423  ./generators/presentations/assets/print_figures/periodic36_families.png
b8d533e8995af2143fe4aa851e2b04c3f38b97b4b97f6c1664ca0edf76638da9  ./generators/presentations/assets/print_figures/periodic_first20_families.png
f3b5600de83659f7079c7cde4a6b3c28e394c4851b49ba0a694b5dcf7ba06cfe  ./generators/presentations/assets/print_figures/periodic_first20_groups.png
b23480c186277d7cc43faa451ee22c1ad03f0ad706607ef191ff9784a9e7b25e  ./generators/presentations/assets/print_figures/periodic_first20_ions.png
2a9b835c5f00211ea1f5863e25b5820d811d275fa00da50191e9178c1e020920  ./generators/presentations/assets/print_figures/periodic_first20_numbers.png
25e21e18d3dbf247f3b0e94b9be1a688def69453638462307ec76549d7f8fbe0  ./generators/presentations/assets/print_figures/periodic_first36_focus.png
8a233102ed4207a5947442c3b09abd42fbeb3d7653bf8aee8e40db7c985e1659  ./generators/presentations/assets/print_figures/periodic_g12hal.png
33828e9d5e46c864ecc2c2ffa6949cab9f1a70bddc2487dc3253d92c59436442  ./generators/presentations/assets/print_figures/periodic_kca.png
4eb0bfcb5efe3e5e0fdce0da05901d237a0675e63a1ca324f7d56c361a12d8e1  ./generators/presentations/assets/print_figures/periodic_lina_mgnear.png
9ceb20875b300d17ad3a6b69450647a142d6ff29eefe75d3591126e5739d3460  ./generators/presentations/assets/print_figures/periodic_na_ar_blank.png
359445869b2420ca9d0d4d5329d871eca437e1dbab86729f862edb2a7956c9bf  ./generators/presentations/assets/print_figures/periodic_period3.png
1d017cc9762a938dff22dc08031023e0182c96080fe5190b8859037e692098e1  ./generators/presentations/assets/print_figures/periodic_period3_ps.png
45ebe8426d9590a0ae34a3f3e4434d858f47685b1d139b0e14e08f40fda0ca27  ./generators/presentations/assets/print_figures/ph_bars_reference.png
b4970756dc170821f9afc02c59f393f29d9b97de1151dbf93c60a6a41ccea4c1  ./generators/presentations/assets/print_figures/ph_scale_indicator.png
5793f15d346a49c53d356f7188093aec52134174fda054327f9e63e443f8f48c  ./generators/presentations/assets/print_figures/phys_ammeter_positions.png
5146c461bce3459df311330e8c207ef7fcea2cd7628b2d2a122f193163f58adc  ./generators/presentations/assets/print_figures/phys_atmosphere_layers.png
8f697c16ccd9db91f0582f14a4056747e5e01501eeb7239b272ba7b776ebf318  ./generators/presentations/assets/print_figures/phys_bag_rule.png
f1c12bd9c692498497be8a50e3811c41fa96753e430f3c7e0751ed9493957151  ./generators/presentations/assets/print_figures/phys_bands_predict.png
85e106bfafc8bb7b87fa76273d3c3dfe15723d62fa6a1520cbfad55b1c3ba263  ./generators/presentations/assets/print_figures/phys_bands_revise.png
19804be84fc5788e63e4569a019264d7d5b209a68c5fa7901a5c31e54f389718  ./generators/presentations/assets/print_figures/phys_bao_plank.png
28b21586455b842a603da4f16691279ce58e49665f1265099d8d7bc4f2f2e31d  ./generators/presentations/assets/print_figures/phys_barrier_edge.png
7352eaae4dead959dca8ce7187b9ebb4dac483a96b16d39561d35e75b9cd5f7a  ./generators/presentations/assets/print_figures/phys_barriers_predict.png
87e2cb1c947749d128964ef71bd70c64c9d028acedbfc906e111742b2e0252ef  ./generators/presentations/assets/print_figures/phys_bars_840.png
e9f4952119fe3c5554416fc250e7613ccc803b18a58668c0716b953d2d4d4394  ./generators/presentations/assets/print_figures/phys_bars_tmb.png
c93d15177344cf898d85ee7a993a1c83758121d415f2fb5383d1403379b6a749  ./generators/presentations/assets/print_figures/phys_beam_balance.png
c5227085341c0832b03e436b85ec9e5d861f6af2a61bb1be260af35b39b567b8  ./generators/presentations/assets/print_figures/phys_belt_pulleys.png
3c8038b2c3e2b181061d03ddf0b84ca96480fbef3c7f370869677606cb5985f8  ./generators/presentations/assets/print_figures/phys_bimetal_iron.png
1a9dcf5da4493aa55aa2930b19d8cac94377a92823e77ed5e808c01de2275e97  ./generators/presentations/assets/print_figures/phys_block_slide.png
ae46a33d19aa8657052bfbbaf5abeb57db025e2789a8c9212a31531f99e68cf4  ./generators/presentations/assets/print_figures/phys_boundary_incident.png
1f761644b4fa905ab3e946fa62187111b7ccd87e7b0491da7a44dd7738714d9f  ./generators/presentations/assets/print_figures/phys_boundary_inset.png
4b4fcf55d26a04d67f8e8158c9fb87404afe26c140690c6a74d46a24a22cfbf4  ./generators/presentations/assets/print_figures/phys_bucket_inset.png
ac3d0d798d0a9b5f865cee9262fbb608fab026aae8bdd87b58cf8bb04c66706a  ./generators/presentations/assets/print_figures/phys_can_and_pear.png
7b3515b56015c3c23cf58574dc36d97eb02482bfcca67c35b32c1a8ebb76f922  ./generators/presentations/assets/print_figures/phys_car_wiring.png
157f33f7e07e8c0b31ca33226b79facd5ac78d380fd860678c2d819965f2020c  ./generators/presentations/assets/print_figures/phys_cg_pair.png
250a947c0be1a6045fb1acd35986581180bfd7d15b13d582d01f56f931ff0cd6  ./generators/presentations/assets/print_figures/phys_clap_marks.png
afeeb557a2b45baf5148414a7e88939db08bed9409bc1de8348adee80a1eac24  ./generators/presentations/assets/print_figures/phys_classroom_tubes.png
c994706fa87548f9a04697ea0a313955577d74c4940396ed001e74b0b1bfb9ec  ./generators/presentations/assets/print_figures/phys_clay_boxes.png
67a1b17e60ab3792beacc8bb5f399683230991c0ee26c6d37c27ba209e9d12f7  ./generators/presentations/assets/print_figures/phys_cliff_85.png
bf7011837f76bbac6d6a07e6bb5414d1f614994719e6fe8fed0ea721ed377f1a  ./generators/presentations/assets/print_figures/phys_cliff_learner.png
547cf6e89f49a4d9dd8646fc633da87f35fda92f72748a49251749b436fb4871  ./generators/presentations/assets/print_figures/phys_cliff_learner_85.png
89b2c3881ff142ab52f8ec185dc07b62409024ef08ad0c72e39f74631ad732fa  ./generators/presentations/assets/print_figures/phys_cliff_ray_40.png
f7c18135c1a9e7bd548de6394dc6094f49f162c805c8f5129958f414d9077487  ./generators/presentations/assets/print_figures/phys_cliff_ray_plain.png
a3fe279112b52773ee4828610f3c86d090641a050a1e9c3497b2c0aee0f26115  ./generators/presentations/assets/print_figures/phys_cliff_ray_surface30.png
1da7a90268452d8c71b48b42bec66e61d6552e027bc27cf910e2bdd40b3dde41  ./generators/presentations/assets/print_figures/phys_cliff_wanjiru.png
428c6bab5d94657cd280742b7f0004d7bafa524bc81b74f6654e086c2b9bffb9  ./generators/presentations/assets/print_figures/phys_clip_gap.png
594504b82d23c115c1afe6a32fe9e8343fb89493f48417058b8d6bab64021429  ./generators/presentations/assets/print_figures/phys_concave_trace.png
bbaa2453a095a12093cf669b66a93865c7fcd531040f23165bbc929cbe1b761e  ./generators/presentations/assets/print_figures/phys_convex_trace.png
73d87660f3043b243d3e078dc3a235fec95a1228e942c95dfc1ab94d4817423e  ./generators/presentations/assets/print_figures/phys_coolant_scale.png
31f9364cebd35e8f9f35065ca2f596963d42d6a0b56c4ef728ff3d9d89e4a58a  ./generators/presentations/assets/print_figures/phys_cracked_bottle.png
12cd8b7b4736245320e949ae6f8b70fdb038ca411ef21f9f6ffaac9e09ccf959  ./generators/presentations/assets/print_figures/phys_crowbar.png
803dde8a356e2460eff5057ff42a8010cfe5c9b277b185257f7f90e1344760ef  ./generators/presentations/assets/print_figures/phys_cu_axes.png
21b4f8ec3eedec3dd46b0ad8f9328dd15af3e70183baad5ff0c0fb2c173972a1  ./generators/presentations/assets/print_figures/phys_dam_wall.png
2538479d5b2b7c085e41dc45e4c59ed65041d306c7be419c8fdf92f721bc375b  ./generators/presentations/assets/print_figures/phys_decay_axes.png
ffd007d7c8bef0a2512ef4b8921caa1c66f9394dfe3f6b0c031284b756836d91  ./generators/presentations/assets/print_figures/phys_decay_one.png
0ef6eb0bdc18fced26f230e16f32d0257ca2b65d093055e03865fd9db7273b5b  ./generators/presentations/assets/print_figures/phys_decay_two.png
1d9c85fb2f562c52da3770d6360f874d0cfa5c0022676b76b5ff59e496a540b9  ./generators/presentations/assets/print_figures/phys_diode_test.png
8a79ee4085f3f34319ea5794fc22744cde0cfdd8fc4e1980f795ee297927865e  ./generators/presentations/assets/print_figures/phys_door_distances.png
00b9370d272ef2e93946d2ea376f8c95c5cea476d597eb3acc921dd9f1187a3e  ./generators/presentations/assets/print_figures/phys_doorway_compare.png
f89ee925553df5717cb07ea39a448617730756e5a9b35a5723a39233fa1555e3  ./generators/presentations/assets/print_figures/phys_doorways_three.png
473df2aeb38742c5231c16c87c89ae7b244590acd1b8b5b08cb0bc7de8634fce  ./generators/presentations/assets/print_figures/phys_doorways_two.png
963e35a8f988a7d994ac3d4bbd0710798f110f0eac9700fe10abe1e458df575d  ./generators/presentations/assets/print_figures/phys_echo_frames.png
9597a05206c486c9889b544bbf2e3854f224fd383733a3d8e3cb1361b8a92680  ./generators/presentations/assets/print_figures/phys_echo_places.png
05d8a6f82b73fde4e054abb7da2a26d6b299d5666314808b626862506237aa0f  ./generators/presentations/assets/print_figures/phys_eclipse.png
dd27aaf4a030998690a97d8390d212cd5ea130118c57b89d1c0cf456ef3843f1  ./generators/presentations/assets/print_figures/phys_edge_diffraction.png
3f2b87dc3eaba58c4e38ec4a7c79e01f5fcb407a9d39799d31254a9b5235a738  ./generators/presentations/assets/print_figures/phys_effects_branch.png
193c1ad02b6b9ccea6d3405490c532fa84a1da005768e8faf43770f1abf3833d  ./generators/presentations/assets/print_figures/phys_electroscope_four.png
ffcf4a971a3f24569e3dfdab5a0c3b689cc9e18165a5c3e784254e9a67fc2942  ./generators/presentations/assets/print_figures/phys_electroscope_pair.png
b24eba9b6105267d2a2a47bbc7d3ac698cc8375f8db428ad5f3996a284269429  ./generators/presentations/assets/print_figures/phys_energy_axes.png
744ef2784bb202f6322e3c46e432b99e5eac754682a5cebb2439a0553f2e9cbc  ./generators/presentations/assets/print_figures/phys_evidence_six.png
c4b6f94bb59b54149d5ff3ca1adee85e66e11b0766a3c6669ed394541bdca349  ./generators/presentations/assets/print_figures/phys_expansion_shapes.png
9ff2aeffae9cc25d886a8846f46a558e7548da752cc166a730d3ed720c4057a7  ./generators/presentations/assets/print_figures/phys_field_electric.png
aa5f1d3c374711ccf6061d33b37560ebc08923d6087e3ee39d9918846be685d0  ./generators/presentations/assets/print_figures/phys_field_magnetic.png
343726ebb973d6a3b9507a38f99ef5fe9b37333061ceaa2cd086e6d898fe60f9  ./generators/presentations/assets/print_figures/phys_field_positive.png
b6212369f1a69f355f220dab583d8ff3147a5467e057ccee4f84a34f6f7bd930  ./generators/presentations/assets/print_figures/phys_fm_waves.png
740d91ec34bbf0a646eb96576d1d560411d6939fb53cf37b21cc69574d95075b  ./generators/presentations/assets/print_figures/phys_focus_window.png
aafea496a816f70047c6ac669ff28617a05a3795719a190781113c05fae35346  ./generators/presentations/assets/print_figures/phys_footbridge.png
ad48d6a8ab338f07c68231976b80864d80f06279a8435f63f2c9b2ab92fba6fd  ./generators/presentations/assets/print_figures/phys_four_frames.png
ccc780db613fe92b67f1306dee04decdbc46dce2ab50a09a38f4ed4e0e00ee42  ./generators/presentations/assets/print_figures/phys_four_lamps.png
ddb46e2a33adba726866438f6274c58f985d1029f57ea370fbd5a4c55626e61e  ./generators/presentations/assets/print_figures/phys_fusion.png
08dc604287067b1b253df6e547ef6044b5adb3d3c89cb4dd75fe6063d607ade8  ./generators/presentations/assets/print_figures/phys_hair_balloon.png
af04d12efa4928a641a419fa9c5c95cc2fe81f414990020eaf49a41003d7910b  ./generators/presentations/assets/print_figures/phys_hall.png
3d6219518d7224623777017b25adf2b9fbf5b2ef02965465236f04f1dbe92cd6  ./generators/presentations/assets/print_figures/phys_harmonics.png
26a219895ff70c779b9f1446ae00cafc7f5778c8df165dc99909575e58a13f5b  ./generators/presentations/assets/print_figures/phys_jerrycan_moments.png
4254ec213744cb72acb4c399fc65edde7489b3257333479d1b453897a084ef43  ./generators/presentations/assets/print_figures/phys_kepler.png
d6616e621d17f8f7646bad70caba6fb5adc1756c23542aa8f284b2ac3fce0715  ./generators/presentations/assets/print_figures/phys_knives.png
fa9cf29aaec4aedc09ac962a6a8117d3a4f366d8c7299e43d5b492428ff283fc  ./generators/presentations/assets/print_figures/phys_lake_depths.png
c3400624353c9424051002353c714b327f4dbe78b44f5e812cc6165b31805069  ./generators/presentations/assets/print_figures/phys_lens_telescope.png
45390571253da8549948fa4b1a0b103fac509869d42d2546ac8c4a88bf600994  ./generators/presentations/assets/print_figures/phys_lever_rule.png
029ad4ee8a8403071ba3bfa221446bff0a2778335bbb0c6a30b33250cbe50d00  ./generators/presentations/assets/print_figures/phys_lightning.png
01d21a481ef98d27258d4c0f452a3af15d4edcf7ebca6869500458528ca5f2db  ./generators/presentations/assets/print_figures/phys_loop_frame.png
67ed776739d68b37df485b8b5b3661a65c482cef9264a5960448d4e821590e9a  ./generators/presentations/assets/print_figures/phys_machine_family.png
3360f48c55588fd87a770d6c0d3110af992bf743d203aafd8652bfcb523baa74  ./generators/presentations/assets/print_figures/phys_metre_rule.png
63c3e0a8b42a9f15678e87cf71a0eff5ff58187272daa661da8c0f403608167a  ./generators/presentations/assets/print_figures/phys_model_stress_strain.png
c83a0324ab234e954cde0b0279e76afbc5a1027cfe9e856c6c553a346c4899d8  ./generators/presentations/assets/print_figures/phys_moon_orbit.png
caa0ddf81f037041f4974105da99e65b7f980dc624a9ce4e833a0ed78ba3ea0e  ./generators/presentations/assets/print_figures/phys_mri_front.png
ee4ce99caf5a68c65e5cd7ea8e35982cabf73c666ec0772c2db898e39bdfe8a8  ./generators/presentations/assets/print_figures/phys_mri_section.png
21ee527e7f001fea5945986c5d07f391f3670cf9529d888a6891a281f96cb52e  ./generators/presentations/assets/print_figures/phys_nz_axes.png
6521c62b631e4a14e002aa7e20120f2716258da21c321d6a72e01a3a819da890  ./generators/presentations/assets/print_figures/phys_nz_plot_two.png
0826886d7c67c7d1e6b2008dec45e2bcc6c41de87abe960c98e990dce5b2b14f  ./generators/presentations/assets/print_figures/phys_nz_u238.png
a8bc48c8ef4f96d37629d78daba99c9075f0c47dd2ff4cfe3fb6d1b6ea392545  ./generators/presentations/assets/print_figures/phys_orbit_planet.png
5a4ca0b7b2a9a258942d8652aba3da5701573207b8e281af974fedc22d9125bd  ./generators/presentations/assets/print_figures/phys_pencil_test.png
e515d6494c8b40d24ef3b4793e4f00d35673887cc02145e85d99ebd33d2a109a  ./generators/presentations/assets/print_figures/phys_pendulum_start.png
7d338efaad784bd9254d5b9adf565021245a947a08e7de4d5d0d8b462cfe6765  ./generators/presentations/assets/print_figures/phys_penetration.png
32a9b573b9a5da91d571cd80efd964440da1cee348fec230d0eb1ce53aad52cf  ./generators/presentations/assets/print_figures/phys_periodic36.png
6b073fdaf7cd6bebf3cf641cf948661742c573123bb0a4f324a0c828dc25750f  ./generators/presentations/assets/print_figures/phys_pinhole_setup.png
324a4ac27df28cc424f40be16a40a2195a8577e2013ac1cc2da729c0d5e8fe4d  ./generators/presentations/assets/print_figures/phys_pull_sack.png
d6f00777687ce20a7ebd86cf306b5619a093763fab1a572e89c80b5bc229ef1f  ./generators/presentations/assets/print_figures/phys_pulley_fixed.png
53ed72bee847441b7fc50981b511c537f08d48fb0771bc3fbd0ce65561ecb0e8  ./generators/presentations/assets/print_figures/phys_pulley_fixed_200.png
82af5efa93846bc5e1a45f8028cbfb5bbc4d12737ccee26141dfa1a9694d7c5e  ./generators/presentations/assets/print_figures/phys_pulley_kitui.png
af66ec974b9d8210686ecbe8f08328affec203ed87b20e0c27d3444ecbe8f9b8  ./generators/presentations/assets/print_figures/phys_pulley_lab.png
82ef4803a9cde9ae74ba906ae7152b2a2031dbfc2b5b9c2c77400ed40ef677a9  ./generators/presentations/assets/print_figures/phys_ramp_lorry.png
f84d5c350f172c6c04847e2300ba3671c5d814b927dc34d52b104570f886664d  ./generators/presentations/assets/print_figures/phys_ramp_trolley.png
98c8f10f1a8e035d39a0fdcbe7c5b2b3810fdda45d3512e624a794aa0b152cf9  ./generators/presentations/assets/print_figures/phys_reflection_40.png
bcdca909c5ffbd463c3b6e28779ff013c0522430a168b12082a9c77017f7e623  ./generators/presentations/assets/print_figures/phys_reflector.png
52f7a5338dfa926980514419212027c69461e7dc16a48a0b3a58f4c5a3fc770b  ./generators/presentations/assets/print_figures/phys_refraction_station.png
8a5e7e233cfb022cba4faf1804b4b413c202c1bfa076564f7f91d9ac58e1a653  ./generators/presentations/assets/print_figures/phys_resistivity_scale.png
0931ea3af5ebcce291aa00555b76b8af3d7c02cf75cdc05759d0dd9ea0feecc9  ./generators/presentations/assets/print_figures/phys_ring_pulls.png
c63244eacce039454ef9151207550094f45a9a3cf5c32369899de86f16a5f9ff  ./generators/presentations/assets/print_figures/phys_ripple_barrier.png
9930db74b3c1e31981a62dfbb0d078e776d69ddea53d5261c0406d24378b1a4b  ./generators/presentations/assets/print_figures/phys_rock_chain.png
5eb74fcb9af2938339d1c648c5809fb6dd17c44970aa4beba011895878517bac  ./generators/presentations/assets/print_figures/phys_rod_graph.png
e89a6115517b3236f25f937130a9d17cc3cc1bfc78bedc57e47140cbe0366afd  ./generators/presentations/assets/print_figures/phys_rods_setup.png
4168d785e0d28dbe110df88d22a7c9dc46dd4cce6b3533ce034c41aa49bc7817  ./generators/presentations/assets/print_figures/phys_rope_axes.png
bfa9c945ac918d1a396b1d4db887a4f801377f7a24d2605c589dd930bf6c5a28  ./generators/presentations/assets/print_figures/phys_rope_curves.png
3c5bb87b6ed04f9734816c619083aa9e0aafabd2229d9fa864cb4f7a7d5a0376  ./generators/presentations/assets/print_figures/phys_rope_pull_grid.png
4b85c2f4df3bd5633b51aea15632d1127b3aa122353fc2166e4723121c2bc439  ./generators/presentations/assets/print_figures/phys_rope_sections.png
9087e337cb8e6ac9750344ba26e7b6ef3ed39ca6f589708fd9fb939ab61061e6  ./generators/presentations/assets/print_figures/phys_rope_timeline.png
d8b9ee654f370d14ba4ce1b7f04e15630740f3e1b19e16cb022aae052f211ece  ./generators/presentations/assets/print_figures/phys_rope_tube_setup.png
6616d0791bcfb81885275666d26e63550d8242dcc7c141576ffc45963e92ec5e  ./generators/presentations/assets/print_figures/phys_seesaw.png
83c80e06bcb08b7e6562e21fd057557f0539f9f0abf627863b33837a63969f83  ./generators/presentations/assets/print_figures/phys_shadow_setup.png
4af0a8b8adda7e3d10d4e5d404397a6de36dbcbb654398fb893b752b2448dff9  ./generators/presentations/assets/print_figures/phys_solar_strip.png
5999237ddb5815e8039c32e87f5dc7a82d1aede7a9a2d540c18569c8f7a7c1ec  ./generators/presentations/assets/print_figures/phys_sound_reflect_30.png
97249a02a28f9d47e9edc4a7d988b99c4ba8e60913bb3a90ba8bdc6b853550d6  ./generators/presentations/assets/print_figures/phys_spanners.png
4b111decc6b42cf9d0032df18701223067291967fd8bb05379b0affabdc3f4b4  ./generators/presentations/assets/print_figures/phys_spreading_three.png
51d52e525812d29525bb142f7d1fe8deddec9dab8bd1854cf38f6bfda97b158f  ./generators/presentations/assets/print_figures/phys_spring_4cm.png
58bc83d9cb4275c4347977eab53389ddc73da7328c993baef9adc83f5f661bb3  ./generators/presentations/assets/print_figures/phys_spring_area.png
9d0caa7cce38b6851e33dd86d925d3d7acbeb8ec021ce6e11dd67dc531729c9c  ./generators/presentations/assets/print_figures/phys_stability_shapes.png
0641e40b87b25ba6583b9a26491817285bf790eca4b08526fce127a038346cfa  ./generators/presentations/assets/print_figures/phys_standing_sum.png
a5f59bf061ae1ae1e17cc3375c6c0e865844a9d1f902207e6efb6bd8eb5c19a0  ./generators/presentations/assets/print_figures/phys_stool_cards.png
b6add633389da5a3c3d196444552b6f6d921a41406763bf3a2856f5853688624  ./generators/presentations/assets/print_figures/phys_stool_feet_model.png
55696d5ad0ce299e090be6151970304f7bf0e777056db1cf4a08b4ac3dba20a1  ./generators/presentations/assets/print_figures/phys_stool_feet_two.png
41947b9c375fbc26e1e3560255807a9a74ffeb164c380156e2b8028fb9ff1c98  ./generators/presentations/assets/print_figures/phys_stool_insets.png
f518ee4d3ebd2ea9b8b0a441a4912b785cf617bd1a9d6eb986f29969c0e5f2af  ./generators/presentations/assets/print_figures/phys_stool_moment.png
d0d71c122599e51ce6fe7e557fefd3425239db2aa6013bb526209795a99152a7  ./generators/presentations/assets/print_figures/phys_stool_widths.png
0a21a17ae79971a2e619981ed3db48e98054c1f1636b9bc09126f34f4c71f901  ./generators/presentations/assets/print_figures/phys_stress_strain.png
403531306b71d7ae1a7ba3baf4cd875a1fb2bf845826ea672a31e518b6c3ef7b  ./generators/presentations/assets/print_figures/phys_stretch_rig.png
669ea0f6535e74ae1f161eb2238b73149a2c5c2f77229b5dc84dee3f0a2d52af  ./generators/presentations/assets/print_figures/phys_string_rest.png
e4b1278c6f745cba3ed7c6a9b2b589617d3cf0944a0fcff9d2aa617a7111a157  ./generators/presentations/assets/print_figures/phys_superpose.png
9ae6cabd28c01990475df58709d719d6fa37aca8189a7646a3c488f9ec362588  ./generators/presentations/assets/print_figures/phys_test_gap_ab.png
8f9ccd55382fe3a8f94e7d28be0692b66dc00e15e876903326b16b98bfd1c924  ./generators/presentations/assets/print_figures/phys_test_gap_closed.png
6d4f6868c370666362747ec13186c1c83a19d5c04b2c484ab7249462ae3537ec  ./generators/presentations/assets/print_figures/phys_test_gap_diode.png
2ea485db3bfe479be7abc243bfb972ebd7fa57bd52b47738e86ac677b3f08e6d  ./generators/presentations/assets/print_figures/phys_test_gap_open.png
86aa578b03232e27a070e853b441626ff2807b875965da3d72384dc2976df7c1  ./generators/presentations/assets/print_figures/phys_thermometer_beaker.png
73cb9b1a2023bf58d9e628afabe821633898afd57c0a22caeba95db172b5bcbe  ./generators/presentations/assets/print_figures/phys_thickness_gauge.png
7dc3fbb382f8a1b27ce18e3114c741debeb56c87dac4ff050037379163c7929d  ./generators/presentations/assets/print_figures/phys_thread_test.png
d2a044bf233cd6ecc97893693a9c815a9b2c557032ced77fa3736cd0cbbefa39  ./generators/presentations/assets/print_figures/phys_three_conductors.png
d270369df5b7f8cb00bb870e861e50133f4c308fe2f8d532bba019630ea7f126  ./generators/presentations/assets/print_figures/phys_tides.png
03afa94e1eba052cea78d379300a914e7f701404c8347a95cf46ba59b3bbe4e6  ./generators/presentations/assets/print_figures/phys_tilt_setup.png
eb701acdeceaeee395c07999c82937160681fd1d51801baab9fa1ae2bc9e8b09  ./generators/presentations/assets/print_figures/phys_tipping_boxes.png
4b008bd7acf37f1d8fa764ddad7d5717ce6df5153c1a564eae8510c188579a9b  ./generators/presentations/assets/print_figures/phys_tomato_pair.png
f5bf0c87d2bf74751effc08f0006557c2c2be27bded6828644416dbb2a317d8c  ./generators/presentations/assets/print_figures/phys_towers.png
c272e4e29f4dc83a073c56ae37cb264b66dc0338478ce281c249b187fdfefea3  ./generators/presentations/assets/print_figures/phys_trolley_ramp.png
8876ef6c5a822f0097627a22e91a3031433223aa25327ac3fb21d7f5b5f7ef3b  ./generators/presentations/assets/print_figures/phys_tube_modes.png
74fa3f3f4ef47448321d9c38bc62d51c1cc20be1803da9cc2cb288cfbdd4470e  ./generators/presentations/assets/print_figures/phys_two_balances.png
11b7fa1ea63ba765889fc2f19aef757f162a4006f961ce695e29c0c9ae7a2801  ./generators/presentations/assets/print_figures/phys_two_boundaries.png
7b61c0480cbd84cfa0b6bed2f7770da5e18404d3b7f6aff08cd3a04a2237b0db  ./generators/presentations/assets/print_figures/phys_two_cups.png
3b9ef55d2b86a108d960cd2d49b4cf670bc1f922f24722e3a0fc61f744090244  ./generators/presentations/assets/print_figures/phys_two_frames.png
1b85b634a0ec407f6ca5a384d3c6f679b8e18ab9fcfa263559c155cf17647aad  ./generators/presentations/assets/print_figures/phys_two_rope_axes.png
c279c8adbb2a7a52724e30814dcc0749a4e7227ce7da29186beb98c910165975  ./generators/presentations/assets/print_figures/phys_two_speakers.png
0cfc1db6eda8b00415d0dd95aef34ec938c5761ed9b902ecfddc0a90ebfb7a4f  ./generators/presentations/assets/print_figures/phys_two_supports.png
924391ad991917e1b6b1fe48caade0f9c597b564a7e76633fa96fbedbab4cf94  ./generators/presentations/assets/print_figures/phys_universe_timeline.png
9bd2d7ba2c2747e426ad87a6170c1b3488f69eade20fc40ad2d40c9309d739a3  ./generators/presentations/assets/print_figures/phys_venn.png
11ee134e4c891671dd6a455ddda71b720fd2f7d2288a83523871049cb3f37193  ./generators/presentations/assets/print_figures/phys_vi_axes.png
8c48d27358cbe3cfb56ed858e6b91106fcfda7b4833f3218c25f3850a6b91f50  ./generators/presentations/assets/print_figures/phys_wall_setup.png
f3244e663f34b70ec24d12b96ab75abfa85973ce474b467157157e333ba81998  ./generators/presentations/assets/print_figures/phys_water_column.png
f2452c05cca42e7b65d071810c468abb03356d466d3d0a6b03bfe4f5b14e2e91  ./generators/presentations/assets/print_figures/phys_water_ice.png
7831fedc57c4827dc13af04218f4feafb592f2d09b87ce6f8f859eb7fe4c78d2  ./generators/presentations/assets/print_figures/phys_well_direct.png
ddf58b3fe851518174cbf5e625620ac00465edede042649e77e5e92a252b7d6e  ./generators/presentations/assets/print_figures/phys_well_heights.png
978431491106a67d07bd133c06a2968b2a1c264d0d173f9b5b91615885a6e0cb  ./generators/presentations/assets/print_figures/phys_well_model_heights.png
b73d6f0b3bbbab725414515cfbeb70b4008173b2d3af8d3e70c4bd71d7c653fd  ./generators/presentations/assets/print_figures/phys_well_model_pulleys.png
7761dc28f75acc8aa742710f7362728a0a7792dca4b2df2330fd49cc3e4089f8  ./generators/presentations/assets/print_figures/phys_well_pulleys.png
959a35329a8b92711f159ae422fb01486c116b83adee4f238c2dd8c4c22bb97c  ./generators/presentations/assets/print_figures/phys_wheel_couple.png
f17824fe3e6980e77848639aa5d056aa1547d46ecd225118d5b874870a7c5b61  ./generators/presentations/assets/print_figures/phys_wire_resistance.png
1c541947c01e16420666f1148b9532f47341798de4fdcd9e2449c6c90be5a951  ./generators/presentations/assets/print_figures/pole_on_level_ground.png
6d0cdb318a6459b0565a539d9179ab9450bbef106c0a489d4e88b8ccb8e2fea9  ./generators/presentations/assets/print_figures/positions_abco.png
037b858ac68f91e9d271b651f5b4aa750e6c439b04da780e7144ca860d2d6dc4  ./generators/presentations/assets/print_figures/positions_dboac.png
4f12e68c120ba8a5e8936318ef9207a54807d6d2b8adc28cd07bc9c8dc632c05  ./generators/presentations/assets/print_figures/pyramid_net_and_height.png
2c7d75fe1b2e12d31d398a68cc5bb0e844512cef84e79f4477ec77498860f239  ./generators/presentations/assets/print_figures/pyramid_starter.png
89a61e99041828bb2e42232abe0d5e4714351bf21b39fa475fe34a2caaa69627  ./generators/presentations/assets/print_figures/pyramid_two_heights.png
e03714376b8dcf9e9eefa35d5b112109dc8d26a98c1000800450d48b29dbf376  ./generators/presentations/assets/print_figures/race_course_40m.png
9e0ad514763e5801f1a9733d3531107e9310a4dacb86c4a0110123c3c7f3fe70  ./generators/presentations/assets/print_figures/reactivity_ladder.png
674ebb928ed9ca0cd4e454afbdf133914ba20373e0e242e37d6113582778b1b6  ./generators/presentations/assets/print_figures/recovery_heart_rate.png
4a4e79216cf02c3186246609a5f20bc3943748ff25f2bc8e026133b34399786c  ./generators/presentations/assets/print_figures/rect_pyramid_sf3.png
08b1ad2f5080e8ba3c9d6c92b77e399091d001c7c768c64102ea8410a25f2fa8  ./generators/presentations/assets/print_figures/red_cell_two_views.png
7169994025e1807f3de816a5efbcde2eccc05895fdd073a464f9ada7c5033576  ./generators/presentations/assets/print_figures/reflection_light_sound.png
22dac7aa95c28c5a22ebf143a06dd99a6533b2139978c23f402f3d77f7bb44da  ./generators/presentations/assets/print_figures/reflection_pairs.png
f2b8741f1cef74ee38cdc37b3682d8f797dfe10e4d65ce011b1100faf69c7fa9  ./generators/presentations/assets/print_figures/reflection_pairs_wide.png
f95c0663589589497c243553d448e62ff2276fefb82eb6c0f4d6f2141ecde932  ./generators/presentations/assets/print_figures/regular_polygon_angles.png
862585457fc6ac0ffa4d76bba7bab188caf6acde9860ea1cf652818f462fb8af  ./generators/presentations/assets/print_figures/regular_polygon_apothems.png
14687c2c87b0c8a15825a23bd33954e51a86aaada78ebe9751ba850485dd89a8  ./generators/presentations/assets/print_figures/respiration_two_stages.png
efaf7f46ae4e9d03d719d0dc634f78bfd506cc599b62a93678867279aa384f05  ./generators/presentations/assets/print_figures/road_mirrors.png
d88a426abb7e41877fed7f382f23f511c37d3ae6582a4419b6d9e77b56a4c37f  ./generators/presentations/assets/print_figures/root_hair_labelled.png
b686ba13a16ff5c80d4ca6e78a05bb9ef699ad899fbaecf08c5d3cc20d1abb4d  ./generators/presentations/assets/print_figures/saliva_tubes_bath.png
870e0b3bc01fcf013145938a00f80c823cd486162f108ccef87fe5a475dbf275  ./generators/presentations/assets/print_figures/salt_two_dishes.png
b2416f141d9401fa53e455ceed020920b9b278c36850d55fea24dea5ed749cce  ./generators/presentations/assets/print_figures/same_angle_two_radii.png
7ad89a4e997fef9fba35a46bf76e605137edbe02dc3c9c2f7aa3344d1fb2165f  ./generators/presentations/assets/print_figures/sf7_net_start.png
42e3d5e4f98566951708879664d3b3257f65124b9501c949b862b6dc3c8253a7  ./generators/presentations/assets/print_figures/sgr_legs.png
003199f973b8bf6c9313c61dfb1d7d9e9a2db1aa1ca4bc1f880d46ff57d3a582  ./generators/presentations/assets/print_figures/shell_comparison.png
6b39b058ba23f030f9be4387fda2b5154e428466deaf474aa415cfb333fd1b54  ./generators/presentations/assets/print_figures/sieve_tube_companion.png
74b5629b39b2961d853f6d8eb3f1df17e065ffa5662326c5f6fa77edf3c3d984  ./generators/presentations/assets/print_figures/signed_tiles_108.png
473b8fad83512cff18e96de23dd2ee816edfe2dc928af714d12c76b861e4de33  ./generators/presentations/assets/print_figures/silica_flattened.png
bf477f012ca53fef72478bd96493dc8afa29fd4c21531340598a3f7677c5487c  ./generators/presentations/assets/print_figures/silicon_tetrahedron.png
010045349810b02befceee27debbd08a4c8d474d433a98d37890e6ba2985ff1e  ./generators/presentations/assets/print_figures/silver_chloride_tube.png
c277b3ffbaea7703b357a7d0208a0a6c6065619ff04c044cf0119053a128a54c  ./generators/presentations/assets/print_figures/similar_solids.png
8a4843c218e1aa03c222bcee354824eaf52bdbd5ae986d0e4d9bb3b49b2453c2  ./generators/presentations/assets/print_figures/similar_solids_wide.png
618b5762a2d666699758a224e83b4dab23a7a376eae6f1dda37a08e1a76491d6  ./generators/presentations/assets/print_figures/similar_triangles_2x.png
3050f3ae411f4f83c8b1f52c628bd886acaab06a1dbe1eaa996cd3f812aa7bdb  ./generators/presentations/assets/print_figures/six_samples_tubes.png
9544f21d0ba177ac9ea8c73a8293c4721247df7c92e96bdde9de0aedf62ca695  ./generators/presentations/assets/print_figures/size_ladder.png
08413302b896699c2cb33a458ad3ae10f19bd93ec32dde5d6d142d40591fad7e  ./generators/presentations/assets/print_figures/soil_dishes.png
ac68917dd7206b6d12da0b33d97e050da64b408777f745348b296d9815b074cd  ./generators/presentations/assets/print_figures/solubility_tube.png
a921621fb018e576b0b04aa9c8fc104bee6e3772860f22e32465e8957fc52e2d  ./generators/presentations/assets/print_figures/sound_two_paths_plan.png
c7296d6931300a576fb47956dae4e569295d1ef6605a3a7c6dbc0573736a6c03  ./generators/presentations/assets/print_figures/sphere_three_diameters.png
dd514f09af6a4fceb6691ee69ed29777229c539b1e8afa2280e713d435468165  ./generators/presentations/assets/print_figures/square_frustum_vc.png
f41a94555a4ef45e885a2ba543ea84da79761719f909ee2a0c8c6c656fa697a8  ./generators/presentations/assets/print_figures/square_pyramid_net_and_solid.png
9a57792af60f953ce5b74d5c0e18b7b7dff35d148976c774caa2028c59bd2f90  ./generators/presentations/assets/print_figures/stool_lid.png
f123eeceb0aae4a19f96fb6b6700b31cf3e8a42af90897c481606801df905f22  ./generators/presentations/assets/print_figures/stroking_one_way.png
518593d81cf8981c18ed7d68bbc7767d5fe277a201dc1fc472fa8660cd6c1dcb  ./generators/presentations/assets/print_figures/survey_start_target.png
f720c7ad7382f9502bda1bb0c9f7e9a4652eddee8153493c93199a91efbb9f13  ./generators/presentations/assets/print_figures/survey_up_down.png
d5efa4bea39d8720c7f3892fcfdf00b0e4bca06ffecf91dce180619ac67b2be9  ./generators/presentations/assets/print_figures/survey_up_down_named.png
b2590138a1de099602c520be054604cba4143888b5e13d965f70f03e708134d7  ./generators/presentations/assets/print_figures/tf1_three_forces.png
aa0b061664e4944e226ec9da265eba7543599691af6cd3f857fa704750c62e3a  ./generators/presentations/assets/print_figures/thermometer_bath_tube.png
cb9cdd1625a04ae0c26a2f1be80f5dbcc666fa0e1b776efcab9d89dfeb04a746  ./generators/presentations/assets/print_figures/thick_bowl_and_dome.png
f8696328bee7a5e1a2b54e9790e3c32237a03e028c861d31b8bba263747d7459  ./generators/presentations/assets/print_figures/thika_long_stretch.png
d807f8c834f03063f4f9c3ddc5c3439d60a321216da45c1a677c71538fa3847a  ./generators/presentations/assets/print_figures/tree_road_paths.png
47bd698e1931eefab14e2865c61d4a46690efd956844127218ed1ea2dd699314  ./generators/presentations/assets/print_figures/tree_road_start.png
547e5440c2f87dea804ded04d9e3649e8c47857908150141ed0a4e989466933c  ./generators/presentations/assets/print_figures/tree_trips_blank.png
dd390607ef48e56b62179005d59145de16365e43bb978df658becbf5d8668a91  ./generators/presentations/assets/print_figures/triangle_abc_sides.png
38624986622b7332c54663b65811eff6c1dd929b53d309f066371365329c7201  ./generators/presentations/assets/print_figures/turkana_cones.png
c8ad80f94df9fa27526621723a5ba44348ab4977e58735c174b97c2f23cfec09  ./generators/presentations/assets/print_figures/two_blank_frames.png
1b80f754acd973b5de2ff7c9bb33e8b4e01adab3b74133e420f3e86bb84b1db1  ./generators/presentations/assets/print_figures/two_down_forces.png
2f4f4d85fd0026f0c7bb9e883252149f52cc3a0637bab968d78e32bf3f942f2b  ./generators/presentations/assets/print_figures/two_hcl.png
d8a485a80eeec79407a6be435c171d317509be2bd8e6afd34306e256541f79b6  ./generators/presentations/assets/print_figures/two_named_frames_h2o_o2.png
eaf5740dff75157dbfa05375d17a0ac6d1c660d54ce5c1cd8341276d2d100a95  ./generators/presentations/assets/print_figures/two_named_frames_n2_i2.png
158513d009530930cba98c5bc1334de4be54238d55103675668e6a31cc757282  ./generators/presentations/assets/print_figures/walls_dimension_section.png
b2b0ca637df7013e895c5ee2851cd24609a4bf601ea9cd7c4b9435101a5a1739  ./generators/presentations/assets/print_figures/water_three_molecules.png
381e0d8b38bee6d4abfc9e92d67fc62d52cfd94bc539309f3a0b826e53f535e2  ./generators/presentations/assets/print_figures/wide_blank_frame.png
d3b0b9e1f6683ee2af47ceb4dca2739cf5ee1b1b948ef024f957b494245d3e9b  ./generators/presentations/assets/print_figures/wire_between_poles.png
b9383f685edeb7259cb0da2858269b082cf1e79de78e56dc5484c36fd3221f48  ./generators/presentations/assets/print_figures/yeast_thermometer_setup.png
e82b0006e5e9adbac58293aa2f1e143b318b7e9f0b9dabad5f1184b718ace664  ./generators/presentations/assets/print_figures/yeast_two_tubes.png
b28b52c3b7a2d2ea8e15131f28d00c2e6a9fc23910077140e2b362274cfea488  ./generators/presentations/assets/print_figures/yeast_water_bath.png
033ef2f0256ef609de9784688c30acac767e8fea8ab83458a8e98cbee2c4fecb  ./generators/presentations/build_aids.js
fd5d7010a27f61d0d7369c5c83d58fdc99b2f653944ca6a76c5cad030eb20d11  ./generators/presentations/build_deck.js
d1d1433ac5f0b0fb210c262025d793caa03e3f36abde0d80be87f3268f249fbb  ./generators/presentations/lib/art.js
62736f311f8a64970cce1fc4aeda7733a30121f9500edeba3e63ee036fef7f10  ./generators/presentations/lib/attr.js
30efc9fa69467f4904f668e2ade1510cd899368acddc0ac697bd0756bf6d2fa0  ./generators/presentations/lib/blocks.js
082e0602c630d0679502a99c207cb40d1ac23ba59a072e804715dd3346970717  ./generators/presentations/lib/diagrams.js
8d3a37dc2b2a6d89dea8846d5de21997a2feb415266e606196a68f85addc7963  ./generators/presentations/lib/diagrams_specialised.js
8d26db6470064a7731be83dade837503568b53f1ed35abd3c5db4748935f7a72  ./generators/presentations/lib/figure_paths.js
1920741e2ff00b9298b776dcce9c739a2542f9f95a4fe2a150d333ae1becb230  ./generators/presentations/lib/figures.js
c8360c8fb8ccd089f7cae02d917a1a5fcde90ce2d2994e824429f97ae764e8ad  ./generators/presentations/lib/icons.js
75daca67451add6ab48ad24f569c0428aa8ba88ce9a171a9e56f85dad2e5a18d  ./generators/presentations/lib/line_drawings.js
4a73ee1b0a78c3ca569487415cee20c66d16e19dbd482470669802eaa211dda3  ./generators/presentations/lib/maize_outline.js
d723fc84308c298636924d30d33deb9d993f7d001cb9b8a56579d20f92a98e44  ./generators/presentations/lib/measure.js
bfa6b82e89436bfdbb417b4b41becd9f8a7c633a15b9328ba378803bcc5f6ba0  ./generators/presentations/lib/model_frames.js
abfc0b126b0213b7739c0140cd2b12c8f5129f4f0c8557339304e52c1b1ebdb4  ./generators/presentations/lib/normalise.js
aa595d00ab802d4fb29963e931e4bcf095a9ace2e2e115641f0c87d6b8976466  ./generators/presentations/lib/notes_page.js
edcafabec3c1d2c625b803603c956b48799331bc7d6af567766112ce56d74b4b  ./generators/presentations/lib/quizlinks.js
d03eb23e8b94dfd96be4ab3b4788ac8e1914aabc2c89cf0b58a893563d943939  ./generators/presentations/lib/resources.js
e3d06b085c75b3a1d6834e40029a924375796a8468b216e6baf364a949c9fabb  ./generators/presentations/lib/svg_picture.js
365a643855b97c20839025f3dcf4216e9f4e97e6fa245d64b715d7e1264cbc51  ./generators/presentations/lib/theme.js
dbafbcde93294c03e07e4275aa3da22a4f8ee324e27ad535a771d757014fb774  ./generators/presentations/lib/typeset.js
62dcd29b905d5f2d725f457ffc31e1f13fb8a6dedaa4a163e93269fa7f016c47  ./generators/presentations/lib/unit.js
a0b9c91d4b73a3440213e5410f5df0501345c9ba9816e0d059487151f68c7364  ./generators/presentations/lib/vector_columns.js
286fb087c6467e486d9e4498b1b373730b69736b55c7390cacd8507c49e378d6  ./generators/presentations/lib/word_figures.js
```
