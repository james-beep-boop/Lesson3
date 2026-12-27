import { createRequire } from 'node:module'

import './attributionEnvironment'

const require = createRequire(import.meta.url)
const { attribution } = require('./vendor/lib/attribution.js') as {
  attribution: () => { mode: 'draft' | 'final' }
}

/**
 * Added to both render versions, so switching `mode` in the credits file is enough to rebuild every
 * cached Word, PDF, page and presentation, and to run the start-up clear and warm scan (issue 1165).
 * Half a step, so it can never equal a later whole-number bump. Any other change to that file still
 * needs a bump.
 */
export const CREDITS_MODE_STEP = attribution().mode === 'final' ? 0.5 : 0

/**
 * Cache-busting identity for deterministic derived output.
 *
 * Increment whenever a fixed immutable lesson snapshot would produce different DOCX/PDF/preview
 * bytes because the pinned generator or rendering pipeline changed.
 *
 * 18 (2026-12): `related_topic_links.json` from upstream 6ac1e812, so the Lesson Sequence prints every
 * "Related topic" note Mark's does, and the final wording of the Compact Teacher Guide and Student Summary
 * Table, with their rows kept whole and the summary table's margins (Mark's test report of 2026-12-26).
 *
 * 17 (2026-12): upstream 77dd3241 keeps fitting table rows together and typesets bar digits as
 * Word formulas. HTML previews preserve the same digits as text (issue 1285).
 *
 * 16 (2026-12): re-pinned to upstream 59481c4a (issue 1284): Mark's finished lesson plan layout, the
 * one-line "No video" notes, "Related topic" notes, ARES links in one printed form, raised and lowered
 * characters, and the 24 December credits with a footer on the Lesson Sequence too.
 *
 * 15 (2026-12): ARES document IDs in every Word and PDF file, and Mark's three-level credits (issue 1165):
 * a header at the top of the Lesson Sequence, one footer line on every page of the other documents.
 *
 * 14 (2026-12): Mark's final credits text and links (issue 821). Every cached Word, PDF and preview
 * must regenerate once. The boot-time warm job (issue 757) refills the Official plan cache.
 *
 * 13 (2026-12): re-pinned to upstream 5a59f41 (coordination #30). Every lesson-plan DOCX now goes through
 * upstream's `normaliseOfficeZip`: hyperlink relationship ids are `rIdH1…` instead of random, and
 * docProps/core.xml and every ZIP entry carry 2026-01-01T00:00:00Z instead of the build time. The same
 * plan now gives the same bytes on every build; every cached DOCX/PDF/preview must regenerate once.
 *
 * 12 (2026-11): the Compact Teacher Guide and Student Summary Table join every plan export.
 * Regenerate manifests to include both downloads for existing versions.
 *
 * 11 (2026-11): re-pinned to upstream 129ffc5 (ARES contract R1). The Final Explanation rubric prints four CBE
 * levels — Exceeds (4), Meets (3), Approaches (2), Below Expectations (1) — instead of Excellent / Proficient /
 * Developing (1–2), for every plan: a plan imported under 1.0.0 shows a blank fourth column. The renderers
 * also lost their silent `|| ''` defaults (the adapter supplies strings). Every Final Explanation and teacher
 * key differs, so every cached artifact must regenerate.
 *
 * 10 (2026-10): sync upstream d3d2b87 attribution config — the copyright block and lesson footer
 * name SeaVuria and ARES Education. Vendored renderer libraries stay at f83db61. Every DOCX/PDF/preview
 * must regenerate so old cached attribution cannot be served.
 *
 * 9 (2026-10): re-pinned to upstream f83db61 — a Markdown table in a lesson-framework column now prints
 * full-width in its own row under the phase (a "(table below)" pointer stays in the cell) instead of nested in
 * the narrow column, and a lone `|x| = 3` line is no longer mistaken for a table. Lesson-plan DOCX/PDF/preview
 * bytes differ for any plan with a framework table (and the shared kit changed), so every cached artifact must
 * regenerate.
 *
 * 8 (2026-10): re-pinned to upstream b3743ff — Markdown tables now render in the Final Explanation
 * `instructions` and in the lesson overview / framework prose cells, section headers and student prompts carry
 * keep-with-next (every paragraph now also carries an explicit `keepNext` property), and `richCell` moved into the
 * shared kit. Every generated DOCX/PDF/preview differs, so every cached artifact must regenerate.
 *
 * 7 (2026-10): re-pinned the ARES generator to upstream 6591146 — attribution block and per-lesson
 * footer in every document, the Final Explanation split into a student document (no exemplars) and a
 * teacher key, Markdown tables rendered as tables, and upstream's null-resource wording. The configured
 * copyright year is FIXED (generator/config/attribution.yaml) so this output does not change in January;
 * changing that year is a deliberate act that must accompany a bump here.
 */
export const GENERATOR_RENDER_VERSION = 18 + CREDITS_MODE_STEP
