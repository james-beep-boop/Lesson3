/**
 * Edit-recovery projection — the pure, DB-free half of the feature (design §3).
 *
 * Two directions, and both are total functions over plain data so they can be unit-tested without
 * Payload, a database, or a request:
 *
 *   `projectCapture(doc)`  — form document → sparse map of PROSE leaves, keyed by row id.
 *   `applyCapture(doc, m)` — source document + map → document with that prose overlaid.
 *
 * ⚑ **The whitelists are imported, never restated.** `LESSON_PROSE`, `SLO_PROSE`, … are the same
 * constants `applyEditorFieldSplit` uses at the save boundary, so "what a teacher with editing access may write" and
 * "what a capture may hold" cannot drift apart — and `tests/unit/proseWhitelistDrift.spec.ts` already
 * pins those constants to the `canEditProse` field factories. That inheritance covers the CONSTANTS
 * drifting; it does not cover this file misusing them, so the projection has its own negative and
 * symmetry tests. An admin/system field added later is excluded here automatically, in the secure
 * direction: `resourceLinks`, `phase`, `duration`, `number`, `exemplar`, `rubric`, META, `semver` and
 * `author` cannot enter a capture at all.
 *
 * ⚑ **Row ids are KEYS, never values.** A key locates a leaf; it is validated against the current
 * source on apply and dropped when unrecognised, never created. No id is ever written back as a field
 * value, and no capture can add, remove or reorder a row — structure is not editable through this
 * path (SPEC §5: v1 is prose-only, because structural edits change row identity and a sparse overlay
 * would have nothing stable to key on).
 *
 * Key format is `<scope>:<rowId>`, plus one scope-only key for the singleton group that has no row:
 *
 *   lesson:<id>         title, overview, teacherReflection
 *   slo:<id>            the lesson's `slo` group        (keyed by the LESSON's row id)
 *   prompt:<id>         the lesson's `summaryTablePrompt` (keyed by the LESSON's row id)
 *   framework:<id>      a framework row inside a lesson
 *   finalExplanation    instructions                    (singleton — no row id exists)
 *   section:<id>        a finalExplanation section row
 *   summaryLesson:<id>  a summaryTable lesson row
 *
 * `summaryTable`'s own leaves (`subStrand`, `drivingQuestion`) are admin-only and deliberately absent,
 * matching `applyEditorFieldSplit`, which overlays it with an empty key list.
 *
 * **Captures hold values, not diffs** — but this is still a CONTEXT-LIGHT LEAF MAP, not a snapshot.
 * Storing values rather than deltas means a capture can be read without recomputing against a source
 * that may have moved, which matters because SPEC §5 requires stale and schema-mismatched captures to
 * remain displayable for copy-out. It does NOT make a capture self-explanatory: what it holds is
 * prose keyed by opaque row ids, with no titles, ordering or parentage of its own. For a framework
 * row that has since been deleted from the source, copy-out has an id and some prose and nothing
 * else to say what it belonged to. Making that intelligible is PR 2's problem at the restore UI, and
 * it is a real one — not something this format has already solved. If the hard byte cap bites,
 * revisit here rather than at the cap.
 */
import {
  FINAL_EXPLANATION_PROSE,
  FRAMEWORK_PROSE,
  LESSON_PROSE,
  SECTION_PROSE,
  SLO_PROSE,
  SUMMARY_LESSON_PROSE,
  SUMMARY_PROMPT_PROSE,
} from '../proseFields'

import type { Schema } from '../../ingest/contract'
import { ABOUT_ENTRY, entryLabel, fieldLabel, orderedNoteName } from '../../decks/fieldLabels'
import {
  isAnswerKeyRow,
  nativeName,
  nativeProperties,
  orderedNotesPath,
  rowSchema,
  visibility,
} from '../../decks/fieldShape'
import { deckSchemaNode, deckSpecSchema } from '../../decks/spec'
import { deckSeries, type VersionSeries } from '../versionSeries'

type Doc = Record<string, unknown>
type Row = Doc & { id?: unknown }

/**
 * A capture: `<scope>:<rowId>` (or a bare scope for the singleton) → prose leaves.
 *
 * ⚑ **`null` is a VALUE here, not an absence.** Payload's generated prose fields are `string | null`,
 * and `applyEditorFieldSplit` overlays whatever the submission holds, `null` included. Omitting
 * `null` from a capture would mean a cleared field silently restores its OLD text — the user's
 * deletion is exactly the unsaved edit this feature exists to preserve, so dropping it would lose
 * work in the one direction nobody would notice. A form textarea yields `''` rather than `null`
 * today, so this is defensive rather than load-bearing; it is typed and tested so the answer is
 * recorded rather than incidental. Importing the whitelist synchronises field NAMES, never value
 * semantics — that part is this file's own contract.
 *
 * `undefined` remains an absence: a key the source never had is not captured and never restored.
 */
export type ProseValue = string | null
export type CaptureMap = Record<string, Record<string, ProseValue>>

/** The one key with no row id, because `finalExplanation` is a group rather than an array row. */
export const FINAL_EXPLANATION_KEY = 'finalExplanation'

/** An array field's rows, or none. Exported so Combine versions reads rows exactly as this does. */
export const asRows = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : [])
/** A group field, or undefined. Exported for the same reason as {@link asRows}. */
export const asDoc = (v: unknown): Doc | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Doc) : undefined

/**
 * Row ids are stringified defensively. Payload's array child tables key rows with `character
 * varying` (verified against `lesson_bundle_versions_lessons` and its framework/summary siblings), so
 * `String()` is a no-op today — but a map key must be a string regardless of what the adapter hands
 * back, and this is the single place that assumption lives.
 */
const keyFor = (scope: string, id: unknown): string | null =>
  id === undefined || id === null ? null : `${scope}:${String(id)}`

/**
 * The decode half, exported so the key format never has a second owner.
 *
 * `applyCapture` itself never decodes — it rebuilds keys by walking the source, which is what makes
 * "no id is ever restored as a value" structural. But `ApplyReport.droppedKeys` hands encoded strings
 * across this module's boundary, and the restore UI (PR 2, matrix case 28) has to explain a partial
 * restore, which needs the scope. Without this the only way to get it is `key.split(':')` written in
 * a React component — at which point the delimiter is a wire contract rather than a private detail,
 * and "what if a row id contains a colon" becomes someone else's question to get wrong.
 *
 * Splits on the FIRST colon only, so an id containing one round-trips.
 */
export const parseKey = (key: string): { scope: string; rowId: string | null } => {
  const i = key.indexOf(':')
  return i === -1
    ? { scope: key, rowId: null }
    : { scope: key.slice(0, i), rowId: key.slice(i + 1) }
}

/** A prose leaf: a string, or `null` for a cleared field. Anything else is malformed. */
const isProseValue = (v: unknown): v is ProseValue => v === null || typeof v === 'string'

/**
 * A prose leaf as text: `null` (cleared) and absent both read as `''`. The ONE definition of "empty"
 * for comparing prose — the restore preview and Combine versions must agree about what differs.
 */
export const proseText = (v: ProseValue | undefined): string => v ?? ''

/**
 * Code units the storage column cannot carry, replaced with U+FFFD.
 *
 * ⚑ **This is a RULE, not two special cases**, and it is stated that way because the first version was
 * an instance. Postgres rejects both of these outright — they are not merely awkward:
 *
 *   - an unpaired surrogate → `invalid input syntax for type json`
 *   - `U+0000` (NUL)        → `unsupported Unicode escape sequence: \u0000 cannot be converted to text`
 *
 * The first fix handled surrogates only, and NUL went straight through it — which matters because a
 * JSON request body may legally contain `"\u0000"` and `JSON.parse` yields a real NUL, so it arrives
 * off the wire with no textarea involved. Anything unstorable made `capture` THROW rather than return
 * a result, which is the contract that fix existed to protect. Verified against the live database
 * rather than reasoned about.
 *
 * It belongs HERE, not in the kernel. `pickProse` already owns "what a prose leaf may be", and it
 * already justifies itself with the same design law: prose is `\n`-separated plain text, so a value
 * carrying a shape the grammar forbids is dropped rather than coerced. "Must be well-formed, storable
 * text" is the same predicate — just the half discovered later.
 *
 * ⚑ `applyCapture` does NOT re-normalise, and does not need to: the guarantee on the read path is the
 * COLUMN, not a second sanitiser. `jsonb` physically cannot store either of these, so no capture in
 * the table can carry one, whatever build wrote it. The asymmetry is real and harmless — stating that
 * is better than adding unreachable defensive code and implying it does something.
 *
 * Replaced rather than rejected: this is a recovery feature, and losing a whole capture over one
 * unrenderable code unit is the wrong trade. One replacement character for both, because a rule with
 * two different remedies invites a third.
 */
const UNSTORABLE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\u0000/g

const normaliseProseValue = (v: ProseValue): ProseValue =>
  typeof v === 'string' ? v.replace(UNSTORABLE, '\uFFFD') : v

/**
 * Pick the whitelisted leaves that are present AND are prose values. A number or object under a
 * prose key is dropped rather than coerced: prose is `\n`-separated plain text by design law
 * (CLAUDE.md), so storing one would let a capture reintroduce a shape the editor grammar forbids.
 * `null` IS kept — see the note on `CaptureMap`.
 */
const pickProse = (src: Doc | undefined, keys: readonly string[]): Record<string, ProseValue> => {
  const out: Record<string, ProseValue> = {}
  if (!src) return out
  for (const k of keys) {
    const v = src[k]
    if (isProseValue(v)) out[k] = normaliseProseValue(v)
  }
  return out
}

/** Assign only when non-empty, so the map stays sparse and an untouched row costs nothing. */
const put = (map: CaptureMap, key: string, leaves: Record<string, ProseValue>): void => {
  if (Object.keys(leaves).length > 0) map[key] = leaves
}

/**
 * Visit deck prose through the same native schema and access rules used to save a version. A CFU
 * part-1 slide's answer-key notes rows (`isAnswerKeyRow`, issue 718) are answer keys, which drafts
 * never keep (SPEC §5): they are not captured, restored or named, so a draft from before the rule
 * cannot put an answer-key change into a row the teacher can no longer edit.
 *
 * Headings use the editor's own names (`decks/fieldLabels.ts`), so a change is found where the
 * comparison says it is. The keys are stored in drafts and must not change.
 */
function mapDeckGroups(
  source: Doc,
  visit: (key: string, heading: string, group: Doc, leaves: string[], formPath: string) => Doc,
): Doc {
  function walk(
    group: Doc,
    schema: Schema,
    scope: string,
    heading: string,
    formPath: string,
    rowId?: unknown,
    part?: unknown,
    itemName?: (item: number) => string,
  ): Doc {
    const fields = Object.entries(nativeProperties(schema, scope))
    const leaves = fields
      .filter(([key]) => visibility(scope ? `${scope}.${key}` : key) === 'prose')
      .map(([name]) => nativeName(name))
    const key = rowId == null ? `deck.${scope}` : keyFor(`deck.${scope}`, rowId)!
    const updated = leaves.length ? visit(key, heading, group, leaves, formPath) : group
    const out = { ...updated }
    for (const [name, child] of fields) {
      const path = scope ? `${scope}.${name}` : name
      if (visibility(path) === 'system') continue
      const stored = nativeName(name)
      const fieldPath = `${formPath}.${stored}`
      const node = deckSchemaNode(child)
      const value = group[stored]
      if (node.type === 'object' && asDoc(value)) {
        const at = `${heading} · ${fieldLabel(name)}`
        out[stored] = walk(asDoc(value)!, node, path, at, fieldPath, rowId, part)
      } else if (node.type === 'array' && Array.isArray(value)) {
        const row = rowSchema(node.items!).schema
        const rows = asRows(value)
        // Each ordered note has its row's own label, such as "SAY", in place of the list's name.
        const orderedRows =
          path === orderedNotesPath
            ? rows.map((item) => ({
                label: String(item?.label ?? '').trim(),
                items: asRows(item?.items).length,
              }))
            : undefined
        out[stored] = rows.map((item, index) => {
          if (!asDoc(item) || item.id == null) return item
          if (path === orderedNotesPath && isAnswerKeyRow(part, item.label)) return item
          const rowHeading =
            path === 'slides'
              ? `Slide ${index + 1}`
              : orderedRows
                ? heading
                : `${heading} · ${itemName?.(index) || entryLabel(name, index, rows.length)}`
          const rowPart = path === 'slides' ? asDoc(item.cfu)?.part : part
          return walk(
            item,
            row,
            path,
            rowHeading,
            `${fieldPath}.${index}`,
            item.id,
            rowPart,
            orderedRows && ((note) => orderedNoteName(orderedRows, index, note)),
          )
        })
      }
    }
    return out
  }
  const spec = asDoc(source.spec)
  return spec ? { ...source, spec: walk(spec, deckSpecSchema, '', ABOUT_ENTRY, 'spec') } : source
}

/** Walk the prose a draft can carry, with both its capture key and its live form path. */
function visitCaptureGroups(
  doc: Doc,
  collection: VersionSeries['versions'] | undefined,
  visit: (key: string, group: Doc, leaves: readonly string[], path: string) => void,
) {
  if (collection === deckSeries.versions) {
    mapDeckGroups(doc, (key, _heading, group, leaves, path) => {
      visit(key, group, leaves, path)
      return group
    })
    return
  }

  const add = (
    key: string | null,
    group: Doc | undefined,
    leaves: readonly string[],
    path: string,
  ) => {
    if (key && group) visit(key, group, leaves, path)
  }

  asRows(doc.lessons).forEach((lesson, i) => {
    const path = `lessons.${i}`
    add(keyFor('lesson', lesson.id), lesson, LESSON_PROSE, path)
    add(keyFor('slo', lesson.id), asDoc(lesson.slo), SLO_PROSE, `${path}.slo`)
    add(
      keyFor('prompt', lesson.id),
      asDoc(lesson.summaryTablePrompt),
      SUMMARY_PROMPT_PROSE,
      `${path}.summaryTablePrompt`,
    )
    asRows(lesson.framework).forEach((fw, j) => {
      add(keyFor('framework', fw.id), fw, FRAMEWORK_PROSE, `${path}.framework.${j}`)
    })
  })

  const fe = asDoc(doc.finalExplanation)
  if (fe) {
    add(FINAL_EXPLANATION_KEY, fe, FINAL_EXPLANATION_PROSE, 'finalExplanation')
    asRows(fe.sections).forEach((s, i) => {
      add(keyFor('section', s.id), s, SECTION_PROSE, `finalExplanation.sections.${i}`)
    })
  }

  asRows(asDoc(doc.summaryTable)?.lessons).forEach((sl, i) => {
    add(keyFor('summaryLesson', sl.id), sl, SUMMARY_LESSON_PROSE, `summaryTable.lessons.${i}`)
  })
}

/** Form document → capture map. Pure; ignores everything outside the prose whitelists. */
export const projectCapture = (
  doc: Doc | undefined | null,
  collection?: VersionSeries['versions'],
): CaptureMap => {
  const map: CaptureMap = {}
  if (doc) {
    visitCaptureGroups(doc, collection, (key, group, leaves) => {
      put(map, key, pickProse(group, leaves))
    })
  }
  return map
}

/** Live form paths for the same values that go into a capture. */
export function capturedFormPaths(doc: Doc, collection: VersionSeries['versions']): Set<string> {
  const paths = new Set<string>()
  visitCaptureGroups(doc, collection, (_key, group, leaves, path) => {
    for (const leaf of leaves) {
      if (isProseValue(group[leaf])) paths.add(`${path}.${leaf}`)
    }
  })
  return paths
}

/**
 * Human headings for capture keys, in DOCUMENT order, resolved against the live source.
 *
 * ⚑ **The capture map alone cannot answer "which lesson is this?"** Its keys are `<scope>:<rowId>`
 * with row UUIDs and no ordinal, and the map arrives from a JSONB column, which does NOT preserve
 * insertion order — Postgres reorders object keys by length then bytes. So neither the key nor its
 * position tells you anything a teacher would recognise, and a heading numbered from the map's own
 * order is worse than none: it would confidently label recovered prose "Lesson 2" when the teacher's
 * Lesson 2 was never touched.
 *
 * Walking the SOURCE in the same order `projectCapture` does is what makes the numbering true. A key
 * with no anchor here is a row that no longer exists — the dropped-key case `applyCapture` already
 * refuses to restore (matrix case 28) — and the caller falls back to naming the scope alone.
 *
 * Lives here because this module already owns the key format; deriving headings in a React component
 * would make `<scope>:<rowId>` a contract between files instead of a private detail.
 */
export const captureAnchors = (
  doc: Doc | undefined | null,
  collection?: VersionSeries['versions'],
): { key: string; heading: string }[] => {
  const out: { key: string; heading: string }[] = []
  const add = (key: string | null, heading: string) => {
    if (key) out.push({ key, heading })
  }
  if (!doc) return out
  if (collection === deckSeries.versions) {
    mapDeckGroups(doc, (key, heading, group) => {
      add(key, heading)
      return group
    })
    return out
  }

  asRows(doc.lessons).forEach((lesson, i) => {
    // The lesson's own `number` when it has one — that is what the teacher sees in the editor and on
    // the printed plan; the array index is only a fallback for a row that has not been numbered.
    const label = `Lesson ${lesson.number ?? i + 1}`
    // Three scopes share the LESSON's id (prose, outcomes, summary prompt), so they share a heading.
    add(keyFor('lesson', lesson.id), label)
    add(keyFor('slo', lesson.id), label)
    add(keyFor('prompt', lesson.id), label)
    asRows(lesson.framework).forEach((fw, j) => {
      add(keyFor('framework', fw.id), `${label} — phase ${j + 1}`)
    })
  })

  const fe = asDoc(doc.finalExplanation)
  if (fe) {
    add(FINAL_EXPLANATION_KEY, 'Final explanation')
    asRows(fe.sections).forEach((sec, i) => {
      add(keyFor('section', sec.id), `Final explanation — section ${i + 1}`)
    })
  }

  asRows(asDoc(doc.summaryTable)?.lessons).forEach((sl, i) => {
    add(keyFor('summaryLesson', sl.id), `Summary table — row ${i + 1}`)
  })

  return out
}

/**
 * What to call a captured key whose row is no longer in the document.
 *
 * ⚑ Here rather than in the restore prompt, for the same reason {@link captureAnchors} is: these are
 * the scope literals `keyFor` mints, and a table of them living in a React component would make
 * `<scope>:<rowId>` a contract between files instead of this module's private detail. Keeping both
 * naming tables beside the format they depend on also means a scope rename is one edit — the split
 * version silently degraded to rendering the raw scope string as a heading.
 *
 * Unnumbered on purpose: there is no row left to count, so any number would be invented.
 */
export const orphanHeading = (scope: string): string => {
  if (scope.startsWith('deck.')) return 'No longer in this presentation'
  return (
    {
      lesson: 'A lesson that is no longer in this plan',
      slo: 'A lesson that is no longer in this plan',
      prompt: 'A lesson that is no longer in this plan',
      framework: 'A teaching phase that is no longer in this plan',
      [FINAL_EXPLANATION_KEY]: 'Final explanation',
      section: 'A section that is no longer in this plan',
      summaryLesson: 'A summary table row that is no longer in this plan',
    }[scope] ?? 'No longer in this plan'
  )
}

/** What `applyCapture` did, so the caller can surface a partial restore rather than pretend. */
type ApplyReport = {
  /** Keys in the capture with no counterpart in the current source — dropped, never created. */
  droppedKeys: string[]
  /** Leaves actually overlaid. */
  applied: number
}

/**
 * Will a restore WRITE this leaf through?
 *
 * ⚑ ONE DEFINITION, because two of them cost a data-loss-shaped defect. `overlay` answers this
 * question when applying; the restore PREVIEW has to answer the identical question to decide what to
 * show. It used to answer it separately, by truthiness — so a captured `''` was "nothing to show"
 * to the preview and "clear the field" to the overlay, and the panel could report "nothing differs"
 * while Put the changes back deleted a paragraph.
 *
 * The first repair wrote the rule down a second time in the display module, which left the drift
 * intact and immediately produced a fresh, opposite-direction disagreement: the copy normalised any
 * non-string to `''` where this guards with `isProseValue`, so a malformed leaf would have shown as
 * "Emptied" in the panel while the overlay left the field untouched. Hence: one predicate, called by
 * both. Agreement is pinned by `tests/unit/captureDiffAgreement.spec.ts`.
 *
 * `in` rather than a truthiness or undefined check, so a stored `null` is applied as the cleared
 * value it represents instead of being read as "not present".
 */
const willApply = (leaves: Record<string, ProseValue> | undefined, k: string): boolean =>
  !!leaves && k in leaves && isProseValue(leaves[k])

/** One leaf a restore would change. `was` is what is stored now; `now` is what the capture writes. */
type CaptureChange = { was: string; now: string }
/** Changed leaves only, keyed as a `CaptureMap` is: `<scope>:<rowId>` → field → change. */
type CaptureDiff = Record<string, Record<string, CaptureChange>>

/**
 * The leaves a restore would actually CHANGE: written through by `willApply`, and different from
 * `saved` once `null` and `''` are both read as empty.
 *
 * ⚑ MAP-TO-MAP, deliberately — it does NOT consult the live document, so an ORPHAN key (a row the
 * plan no longer has, which `applyCapture` reports in `droppedKeys` and never writes) still appears.
 * The read-only copy-out path depends on that: a stale capture is shown so its prose can be read and
 * copied, and pruning here would silently delete it from the panel. The asymmetry with `applyCapture`
 * is intended, and is why this takes two `CaptureMap`s rather than `(base: Doc, capture: CaptureMap)`.
 *
 * ⚑ THIS IS A SUPERSET OF WHAT `applyCapture` WRITES, and the asymmetry is one-directional on
 * purpose. `applyCapture` additionally restricts each scope to its prose whitelist (`LESSON_PROSE`
 * and friends), while this reports every differing leaf in the capture — so a capture holding a
 * non-whitelisted key (`resourceLinks`, say) is predicted here and never written there.
 *
 * That direction is the safe one, and it is the direction the read-only path needs. MISSING a change
 * is what caused the 2026-08-23 defect: a field silently cleared with no warning. Over-reporting only
 * shows a row that turns out not to move. And filtering by the whitelist would hide exactly the prose
 * a schema-mismatched capture exists to let a teacher copy out — retired fields are the likeliest
 * thing in one. `projectCapture` uses the same whitelists, so a capture minted by this app cannot
 * contain such a key in the first place; the guarantee worth holding is "never misses", not "exactly".
 * Pinned in both directions by `tests/unit/captureDiffAgreement.spec.ts`.
 *
 * ⚑ "Differs" is literal: `'   '` against `''` is a change, because the restore really would write
 * three spaces. It is invisible to a reader and rare, and the alternative — normalising whitespace
 * before comparing — would hide a real edit that only adds or removes a paragraph break, which the
 * editor's grammar makes meaningful (`\n` is a paragraph, CLAUDE.md).
 */
export const captureDiff = (saved: CaptureMap, capture: CaptureMap): CaptureDiff => {
  const out: CaptureDiff = {}
  for (const [key, leaves] of Object.entries(capture ?? {})) {
    if (!leaves) continue
    const savedLeaves = saved?.[key]
    const changed: Record<string, CaptureChange> = {}
    for (const field of Object.keys(leaves)) {
      if (!willApply(leaves, field)) continue
      const now = proseText(leaves[field])
      const was = proseText(savedLeaves?.[field])
      if (was !== now) changed[field] = { was, now }
    }
    if (Object.keys(changed).length > 0) out[key] = changed
  }
  return out
}

/** Overlay `leaves` onto a copy of `base`, restricted to `keys`. Never introduces a key. */
const overlay = (
  base: Doc,
  leaves: Record<string, ProseValue> | undefined,
  keys: readonly string[],
  report: { applied: number },
): Doc => {
  const out: Doc = { ...base }
  if (!leaves) return out
  for (const k of keys) {
    if (willApply(leaves, k)) {
      out[k] = leaves[k]
      report.applied += 1
    }
  }
  return out
}

/**
 * Source document + capture → document with prose overlaid.
 *
 * Structure comes ENTIRELY from `base`: rows are walked from the source and looked up in the map, so
 * a key naming a row that no longer exists is simply never visited (and is reported as dropped),
 * and no map key can add a row. `id` is copied from the source row as part of the spread — it is
 * never read from the capture, which is what makes "no id is restored as a field value" structural
 * rather than a check that could be forgotten.
 */
export const applyCapture = (
  base: Doc,
  capture: CaptureMap | null | undefined,
  collection?: VersionSeries['versions'],
): { doc: Doc; report: ApplyReport } => {
  const report = { applied: 0 }
  const seen = new Set<string>()
  const map = capture ?? {}
  const take = (key: string | null): Record<string, ProseValue> | undefined => {
    if (!key) return undefined
    seen.add(key)
    return map[key]
  }

  if (collection === deckSeries.versions) {
    const doc = mapDeckGroups(base, (key, _heading, group, leaves) =>
      overlay(group, take(key), leaves, report),
    )
    return {
      doc,
      report: { ...report, droppedKeys: Object.keys(map).filter((key) => !seen.has(key)) },
    }
  }

  const out: Doc = { ...base }

  if (Array.isArray(base.lessons)) {
    out.lessons = (base.lessons as Row[]).map((lesson) => {
      const l = overlay(lesson, take(keyFor('lesson', lesson.id)), LESSON_PROSE, report)
      const slo = asDoc(lesson.slo)
      if (slo) l.slo = overlay(slo, take(keyFor('slo', lesson.id)), SLO_PROSE, report)
      const prompt = asDoc(lesson.summaryTablePrompt)
      if (prompt) {
        l.summaryTablePrompt = overlay(
          prompt,
          take(keyFor('prompt', lesson.id)),
          SUMMARY_PROMPT_PROSE,
          report,
        )
      }
      if (Array.isArray(lesson.framework)) {
        l.framework = (lesson.framework as Row[]).map((fw) =>
          overlay(fw, take(keyFor('framework', fw.id)), FRAMEWORK_PROSE, report),
        )
      }
      return l
    })
  }

  const fe = asDoc(base.finalExplanation)
  if (fe) {
    const f = overlay(fe, take(FINAL_EXPLANATION_KEY), FINAL_EXPLANATION_PROSE, report)
    if (Array.isArray(fe.sections)) {
      f.sections = (fe.sections as Row[]).map((s) =>
        overlay(s, take(keyFor('section', s.id)), SECTION_PROSE, report),
      )
    }
    out.finalExplanation = f
  }

  const st = asDoc(base.summaryTable)
  if (st && Array.isArray(st.lessons)) {
    out.summaryTable = {
      ...st,
      lessons: (st.lessons as Row[]).map((sl) =>
        overlay(sl, take(keyFor('summaryLesson', sl.id)), SUMMARY_LESSON_PROSE, report),
      ),
    }
  }

  return {
    doc: out,
    report: { ...report, droppedKeys: Object.keys(map).filter((k) => !seen.has(k)) },
  }
}

/** Locate a validated prose leaf in Payload's live form. Row identity and whitelists stay here. */
export function captureFieldPath(doc: Doc, key: string, field: string): string | null {
  const { scope, rowId } = parseKey(key)
  const allowed: Record<string, readonly string[]> = {
    lesson: LESSON_PROSE,
    slo: SLO_PROSE,
    prompt: SUMMARY_PROMPT_PROSE,
    framework: FRAMEWORK_PROSE,
    finalExplanation: FINAL_EXPLANATION_PROSE,
    section: SECTION_PROSE,
    summaryLesson: SUMMARY_LESSON_PROSE,
  }
  if (!Object.hasOwn(allowed, scope) || !allowed[scope].includes(field)) return null
  if (scope === FINAL_EXPLANATION_KEY) return `finalExplanation.${field}`
  for (const [i, lesson] of asRows(doc.lessons).entries()) {
    if (String(lesson.id) === rowId) {
      if (scope === 'lesson') return `lessons.${i}.${field}`
      if (scope === 'slo') return `lessons.${i}.slo.${field}`
      if (scope === 'prompt') return `lessons.${i}.summaryTablePrompt.${field}`
    }
    const j = asRows(lesson.framework).findIndex((row) => String(row.id) === rowId)
    if (scope === 'framework' && j >= 0) return `lessons.${i}.framework.${j}.${field}`
  }
  const sections = asRows(asDoc(doc.finalExplanation)?.sections)
  const summaries = asRows(asDoc(doc.summaryTable)?.lessons)
  const rows = scope === 'section' ? sections : scope === 'summaryLesson' ? summaries : []
  const index = rows.findIndex((row) => String(row.id) === rowId)
  if (index < 0) return null
  return scope === 'section'
    ? `finalExplanation.sections.${index}.${field}`
    : `summaryTable.lessons.${index}.${field}`
}
