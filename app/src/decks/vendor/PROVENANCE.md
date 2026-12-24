# Vendored ARES deck builder (do not edit)

Source: https://github.com/markknit/cbe-generation-system branch `p2/grade10-run` at `dfb6a1fd` (`dfb6a1fd53b5a49284cd9a7101caf0d921e6f96f`), copied 2026-12-23. `config/attribution.yaml` is from branch `p1/document-ids` at `269c24446`, the same file the plan generator uses. `scripts/vendor-decks.sh` copies the presentations branch's own copy, so put this one back after running it. `lib/figures.js` changed first (issue 1160); SHA-256 `2ed5ce27cf2237de667ebb57b96bc2179a0d6f8b2505fc63afb1407bd9ee96cf`. Changes: `7b42f36` fit periodic table symbols to their cells; `5f51dd3` wrap periodic table colour keys; `dfb6a1f` repair 16 visible figure faults. `build_deck.js`, `build_aids.js` and `lib/attr.js` followed (issue 1165). The copy before these was `93656718` (2026-12-14). Mark built his 771-lesson Grade 10 package with `93656718`; he used `3e77c2b6` for the earlier package of 404 decks. MIT licence (`LICENSE`). The previous copy was `00a97790` (2026-12-13), before it `3e77c2b6` (2026-12-13), before it `010ac349` (2026-12-12). Earlier Grade 10 packages used `f0556b30`; the re-issued pilot package (coordination release `pilot-json-art-2026-12-11`) used `e97ea246` from the same branch. Earlier copies came from branch `p2/pilot-v2-cfu-2026-12-09` at `5ea4959b` (2026-12-10) and branch `presentations` at `cd13c577` (2026-11-30).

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
- Label placement can move a Venn diagram value into a different set, with no error. With upstream's own documented real-number example in a 4 × 3 in box, −7 ends inside ℕ and 1, 7 outside it; the innermost set's items are also written on that set's bottom line, so they are always moved. Lesson3 refuses a Venn diagram whose value labels end outside their own region, or whose set names enter or leave a set.

Changes since cd13c577 (issue 712), in `build_deck.js`, `build_aids.js`, `lib/figures.js`, `lib/quizlinks.js` and the new `lib/normalise.js`:

- A check-for-understanding slide whose spec carries `slides[].cfu` is drawn as a two-part slide ("PART 1 OF 2: ANSWER", "PART 2 OF 2: REASON") from that item's question and four options; the banner reads "STOP – CHECK FOR UNDERSTANDING" (en dash). Speaker notes may carry `notes.ordered` (label and lines, in the approved template's order), which both builders print as given.
- A spec with `cfu_expected` (the unit's CFU items for this lesson) turns quiz links off for the deck.
- An optional `exit_ticket` in the spec.
- The ID check (`checkIds`): the lesson data must carry `META.unitId` and the lesson's `lessonId` in ARES form, the spec's `unitId`/`lessonId` must match them, and both must be active in `data/id_ledger.json`. Lesson3 does not ship that ledger: Lesson3 sets `ARES_ID_LEDGER=none` (`src/decks/index.ts`, before every build).
- Fixed dates via `lib/normalise.js`: every file the builders write (the .pptx and each .docx) has `2026-01-01T00:00:00Z` in docProps/core.xml and as every ZIP entry's date, and the .pptx has `<unitId> <lessonId>` as its Keywords. The same inputs give the same bytes, so Lesson3 no longer re-zips them.
- Maths figures (`lib/figures.js`) in black and white.

Changes since 51033f4: the System-A look (top phase bar, square tabs, emoji icons off unless `DECK_ICONS=1`), real light micrographs, quiz icons numbered in deck order (`quizlinks.js` `seq`/`total`), and the teacher-aids builder `build_aids.js`. Changes from 163af651 to cd13c577: a fixed "STOP - CHECK FOR UNDERSTANDING" slide layout for check-for-understanding slides (placeholder question until the unit's pre/post exists), the lesson-at-a-glance slide lists the big ideas and "Where the stops are", 6 more micrographs (13 in all), and `lib/art.js`'s default art folder (Lesson3 overrides `artPath`, so that default is unused).

The deck spec schema (`config/deck_spec.schema.json`) is still the one from `cd13c577`; Lesson3's own schema (`src/decks/spec.ts`) accepts the new fields.

The folder **mirrors upstream's layout** because the builder finds its config, logos and quiz registry relative to its own path (`lib/theme.js`: ROOT = three levels above `lib/`). Keep that shape when moving it.

- `generators/presentations/`: `build_deck.js`, `build_aids.js` (teacher notes and handouts as .docx, uses the `docx` package), `lib/`, `assets/` (Python helper scripts left out, including `ref_figures.py`).
- `data/micrographs/final/*.jpg` and `data/micrographs/used.json`: the 13 light micrographs placed by art ids `micro_*`, with their credits. Eight are CC0, two are public domain, `micro_stomata_surface` is CC BY 4.0, and `micro_onion_epidermis` and `micro_blood_smear` are CC BY 2.0; the builder prints each credit on the slide. Sources are in `used.json`. Upstream's `raw/` folder and `index.json` are left out.
- `config/`: `deck_generation.yaml` (theme, phase colours, logo paths), `attribution.yaml` (footer), `deck_spec.schema.json`.
- `data/logos/Seavuria_Logo.png`, `data/quiz_registry.json` (the quiz source files it points to are not included; a lesson with a registry entry needs them).
- `fixtures/`: pilot spec `L1.spec.json` + `.manifest.json` (Biology SS1.1 Cell Structure) and its lesson data `Biology_Cell_Structure_data.json` from `data/outputs/v2` on the same commit. `L9.spec.json` is upstream's cd13c577 sample `data/presentations_specs_biosample/Biology/SS1.1_Cell_Structure/L9.spec.json`, written under the new CFU rules.
- `fonts/carlito/`: Carlito TTFs (SIL OFL 1.1, see COPYRIGHT; Debian fonts-crosextra-carlito 20230309). Not from upstream: `lib/measure.js` needs them in `~/.fonts/carlito` or `/usr/share/fonts/truetype/crosextra`.

Runtime npm dependencies: `pptxgenjs` (upstream ^4.0.1), `js-yaml`, `jszip`, `@napi-rs/canvas` (text measurement; prebuilt binaries, no install script).

Checked 2026-11-28: `node generators/presentations/build_deck.js fixtures/Biology_Cell_Structure_data.json 1 fixtures/L1.spec.json out.pptx` builds 21 slides (the manifest says 21). The only errors are 4 missing AI illustrations, which are not in git upstream; `DECK_ALLOW_MISSING_ART=1` turns them off.

Re-checked 2026-11-29 at 163af651: the same command still builds 21 slides with the same 4 missing-illustration errors. With icons off, pptxgenjs also prints `addImage() requires either 'data' or 'path' parameter!` three times for the fixture: an upstream call site still passes a null icon path. The image is skipped and the deck is unaffected.

Re-checked 2026-12-01 at cd13c577: the same command, with `DECK_ALLOW_MISSING_ART=1`, builds 21 slides with 0 layout errors (the same three `addImage()` messages). ⚑ The pilot spec predates upstream's CFU rules and flags seven slides as checks for understanding. The new builder draws each of those as the fixed STOP slide, which shows a placeholder question and leaves out that slide's title, text and pictures. Specs written under the new rules flag one or two slides, with a `PLACEHOLDER CFU` text block.

Re-checked 2026-12-10 at 5ea4959b, through Lesson3's wrapper (`tests/unit/deckPilotV2.spec.ts`, with P2's Plant Nutrition L01 and L09 specs in `app/tests/fixtures/pilot-bio-2-1/`): both decks build with no `id_ledger.json` on disk, L09 has its two-part CFU slides, and two builds give the same SHA-256. The CLI command above now stops at the ID check, because the vendored fixture's lesson data has no ARES IDs and there is no ledger.

Re-checked 2026-12-12 at e97ea246 (issue 749), through the same test: L01 and L09 build with `ARES_ID_LEDGER=none` and no `id_ledger.json` anywhere under `app/`, two builds give the same SHA-256, builds of different lessons at the same time all succeed, and a spec made for another lesson or unit is still refused.

Plan: `docs/PLAN-presentations-and-quizzes-2026-11-27.md`. Issue #516 wires this in.

## sha256

```
6bb876fc19734293731f6b8ef3f2bf55573b097ace48ded1eb48d2228130e49b  ./config/attribution.yaml
f5b940af244da42c37eebdeffdaac48c6bd0283c69c2d4736b62fc602b534ee1  ./config/deck_generation.yaml
4d14f94d69aaa436462ac97e7d86a009913de7692b04b9ea4fc5d9a8cd233d34  ./config/deck_spec.schema.json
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
ee0050b4a7927e0f8014a591e6fd3590e4d4b33dd84185f9f04948b8607b8999  ./data/micrographs/used.json
107fb5e69bbb30b316a8b34e5c9304a46a16952bc8a945b5e8b4eb858ea16742  ./data/quiz_registry.json
a2f732ae24898890ecc29a6504b0ae4903e7e84750936da6482620a6ee756c51  ./fixtures/Biology_Cell_Structure_data.json
587b2906bedf29a3c614203adf0721aca58294a9fb8012399e67a0c2e3d393b9  ./fixtures/L1.manifest.json
4e466d7295f7fc7bb7489883e61ad673f5090d07d055b8d9f16bca08fa843ab3  ./fixtures/L1.spec.json
1a64853b9cbe8f94613a7b489893acfb6bd1a9fa2c4eb121e666328380c20a6b  ./fixtures/L9.spec.json
b32928186c119599e03ca6a1ffc680fdcb7fac95772f4b95d989cf6cd3861517  ./fonts/carlito/Carlito-BoldItalic.ttf
bb5d20f79b82599ec72983597437373a80f2d2085fa91fc144fd74e876a594db  ./fonts/carlito/Carlito-Bold.ttf
0b019225e58d702bfedcbd35c21696769f8ee115cb6343f84c2f240312450d1c  ./fonts/carlito/Carlito-Italic.ttf
f6418f708baede9789daef5d458c0f53d2a888af9820e8062934e504fedc6595  ./fonts/carlito/Carlito-Regular.ttf
207ec1cf5426235729d4a5b869377e41b6aacf17abd181480096a1a05ef80b65  ./fonts/carlito/COPYRIGHT
3b999b9e72b66fb62055769e82550db2a6ef3a49338a99b257e71c7f94ac5379  ./generators/presentations/assets/emoji/ant.png
8d7efa8b2352bce103c3de55bcc6eceb0faa0dd9f2f54adc6e21534eea99406a  ./generators/presentations/assets/emoji/apple.png
85e274a8705cf447b2d9edfcbbf0d4dc53e0ad2dc87aaebdfa143d7c4bfb4648  ./generators/presentations/assets/emoji/arrow_down.png
2d526555626e80c83d125425cfed131d9dc7310c03c3b2e4141b8bb23039c914  ./generators/presentations/assets/emoji/arrow_right.png
00c4bc126717a97d9bf41b00e5672f7448d5dc464ef2d09e08b9afcca177dd56  ./generators/presentations/assets/emoji/arrows_cycle.png
4f24dfef956f708d91fc14cd1fb00d525c95eda4072e9b52cd02f5815de7ba9e  ./generators/presentations/assets/emoji/arrow_up.png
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
ece70d50775522b067df9824e0288a167cc240c08c679805be060936b2a52df8  ./generators/presentations/assets/emoji/handshake.png
622fe626654195732630b7be5683109dc48944001f23688099d03ead4c023bd8  ./generators/presentations/assets/emoji/hands_together.png
1d41a1bc85be895f01f0b07997e3a5619ab3f685e3edbf8c0ad6853d378e6fe0  ./generators/presentations/assets/emoji/heart.png
96badf5fb024f2ebb057ef7d5c58fcc7bec1c68baecd2a58250baf924efff861  ./generators/presentations/assets/emoji/herb.png
c02feaa3819724352163607236741807d24fc77925737b315681b22b8dfee5dd  ./generators/presentations/assets/emoji/hospital.png
56c8ff0a7996d8ef89862e90e1a2939ad49d71a7af38361441c41ef0d1745581  ./generators/presentations/assets/emoji/hourglass.png
4a0915a7c2fc04fcc742e64a7d4424e528dad7b4782be67a10b590992bee2822  ./generators/presentations/assets/emoji/house.png
9e0122bd187ea27f35be72cfd33966c367e801e273e9ea30cb6c6df88fff8ecc  ./generators/presentations/assets/emoji/lab_coat.png
643bac2f331131f83dad26e809dae6eb7d27d98342539378e1a02c2a3ca2c653  ./generators/presentations/assets/emoji/leaf.png
601a4bf32fed89fff494fdf6540fb086d144c076483964d4bc8ea7f6cf1d1447  ./generators/presentations/assets/emoji/LICENSE-noto-emoji.txt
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
04992f5ccd7beccbdd6f5471f629fe7b03cb80aa76447d838338be53659739fd  ./generators/presentations/assets/logo_ares_trimmed.png
5d1f204602b306668102fe50cb09327bc6ffd5e4cd769e768bce533c6772205f  ./generators/lib/document_ids.js
87c68460ee0faefe9b4ac971c961d44909b4ee3595a256232d48e6d9ad8bd45c  ./generators/presentations/build_aids.js
617ad0f059f1955c21acae9d563949324af79599045305b7f5faa552cb0b66a4  ./generators/presentations/build_deck.js
d1d1433ac5f0b0fb210c262025d793caa03e3f36abde0d80be87f3268f249fbb  ./generators/presentations/lib/art.js
8dabf1adb901dc412142c44c7274c7a264f06b285da42a66e0fa45855997b6bc  ./generators/presentations/lib/attr.js
862859954a5515afe308684ecfbca7c9922761acc18035f9b298e1a1c86defc2  ./generators/presentations/lib/blocks.js
15da1ca14419893cda11e28f11a5ba2afbb23d5f702bcb342eeb67857cf28573  ./generators/presentations/lib/diagrams.js
07cc8334a5e4026e33eb0511aad42f687cd3130d701dd3fd87ab0f9018041918  ./generators/presentations/lib/diagrams_specialised.js
2ed5ce27cf2237de667ebb57b96bc2179a0d6f8b2505fc63afb1407bd9ee96cf  ./generators/presentations/lib/figures.js
c8360c8fb8ccd089f7cae02d917a1a5fcde90ce2d2994e824429f97ae764e8ad  ./generators/presentations/lib/icons.js
69806b5a102ac4aaa1ea692c24ea0ef4f3f35b59cb5d71d5693dea48965b93a1  ./generators/presentations/lib/measure.js
abfc0b126b0213b7739c0140cd2b12c8f5129f4f0c8557339304e52c1b1ebdb4  ./generators/presentations/lib/normalise.js
edcafabec3c1d2c625b803603c956b48799331bc7d6af567766112ce56d74b4b  ./generators/presentations/lib/quizlinks.js
d44d7851c7ef0960fd66200c11b2c101debf58ebf9c1507ff5b10494804090a3  ./generators/presentations/lib/resources.js
365a643855b97c20839025f3dcf4216e9f4e97e6fa245d64b715d7e1264cbc51  ./generators/presentations/lib/theme.js
62dcd29b905d5f2d725f457ffc31e1f13fb8a6dedaa4a163e93269fa7f016c47  ./generators/presentations/lib/unit.js
9c531a2a5774730eb2eea7fdaf5f4f36c7ae5bf31d5088b269c92f0f145193a5  ./LICENSE
```
