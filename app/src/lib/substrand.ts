/**
 * Sub-strand ordering, grouping, and search for the Lesson Plans browse page (frontend).
 *
 * The curriculum is two levels deep: a sub-strand (`meta.substrand_id`, e.g. "1.4") is a child of
 * a strand (the first dotted segment, named by `unit.strand`). This module is the pure logic the
 * server component leans on — no Payload/React imports — so the ordering comparator can be unit
 * tested without a DB (see tests/unit/substrand.spec.ts).
 */

/** A bundle reduced to just what the list renders/orders/searches. */
import type { DeliverableTag } from '../generator/exportArtifacts'
import type { SupportingFileLink } from './supportingFiles'

/** The canonical "Subject · Grade N" scope label — shared by the browse grouping, the user-menu /
 *  Manage access-scope lines, and the request-editing email, so the format can't drift between them. */
export const subjectGradeLabel = (subjectName: string, grade: number): string =>
  `${subjectName} · Grade ${grade}`

/**
 * Grades the catalogue always offers, even with no plans yet (operator decision 2026-11-10: Grade 12
 * is coming soon and no other grades for a long while, so a hard-coded list beats a taxonomy setting).
 */
export const OFFERED_GRADES: readonly number[] = [10, 11, 12]

/**
 * The grade checkboxes: {@link OFFERED_GRADES} plus any grade the corpus actually holds, sorted. Taken
 * from the WHOLE catalogue, never the filtered rows, so a choice does not vanish as filters change, and
 * a plan uploaded at another grade can still be filtered to instead of only showing under All.
 */
export function gradeChoices(rows: readonly { grade: number | null }[]): number[] {
  const set = new Set(OFFERED_GRADES)
  for (const r of rows) if (r.grade != null) set.add(r.grade)
  return [...set].sort((a, b) => a - b)
}

/**
 * `?grade=10,12` → [10, 12], keeping only {@link gradeChoices}. The SAME list the checkboxes show,
 * so `grade=12` stays selected with zero plans (and says so) instead of silently becoming All.
 */
export function parseGradeParam(raw: string, choices: readonly number[]): number[] {
  return raw
    .split(',')
    .filter((g) => g.trim() !== '')
    .map(Number)
    .filter((g) => choices.includes(g))
}

/**
 * The empty state when the selected grades (and subject) hold no plans at all, as opposed to a search
 * or favorites view excluding plans that exist: "No Grade 12 Biology lesson plans are available yet."
 * No date is promised.
 */
export function unavailableMessage(grades: readonly number[], subject: string): string {
  const named = grades.map((g) => `Grade ${g}`)
  const which =
    named.length <= 1 ? (named[0] ?? '') : `${named.slice(0, -1).join(', ')} or ${named.at(-1)}`
  return `No ${[which, subject].filter(Boolean).join(' ')} lesson plans are available yet.`
}

/**
 * The five fields the grouping/ordering/search functions below actually READ. Stated as its own
 * interface so a caller with a different row shape can reuse that logic instead of reimplementing it
 * — the Manage delete panel groups PLANS by the same curriculum tree the catalogue groups lessons by,
 * and would otherwise have had to invent a `lessonCount` it never displays (2026-08-04).
 * `groupLessons`/`orderLessons`/`filterRows`/`matchesQuery` are generic over it and preserve the
 * caller's own row type, so neither caller loses fields the other doesn't have.
 */
export interface CurriculumRow {
  subjectName: string
  grade: number | null
  /** `meta.substrand_id`, e.g. "1.4". May be empty/invalid on bad data. */
  substrandId: string
  substrandName: string
  /** `unit.strand` (strand name); null when UNIT is empty. */
  strandName: string | null
  /** The lesson titles of the version the row shows; search matches them too (issue 1058). */
  lessonTitles?: readonly string[]
}

export interface LessonRow extends CurriculumRow {
  id: number | string
  /** The catalogue matches the caller's saved teaching choices by subject-grade id. */
  subjectGradeId?: number | null
  lessonCount: number
  /** Official presentations for this plan (issue 652); the catalogue row adds "· N presentations". */
  presentationCount?: number
  status?: 'draft' | 'published'
  /** Official version's semver (e.g. "1.0.0"); only the admin Manage view sets/uses this. */
  semver?: string
  /** Official version's id — what the browse page's favorite star toggles (§10, per-version). */
  versionId?: number
  /** The Official version's deliverables (T2 document strip); from `versionDeliverables`. */
  deliverables?: DeliverableTag[]
  supportingFiles?: SupportingFileLink[]
  /** Total versions of this plan (PR ②) — drives the `[N versions ▾]` chip (only when 2+). */
  versionCount?: number
  /** The plan's current round (issue 770), for the versions panel's "Based on an older plan". */
  planRound?: number | null
  /** Whether the CALLER may edit this row's subject-grade (PR ②) — the chip is editing-access-and-above only. */
  canEdit?: boolean
  /** "My favorites" as a list of VERSIONS (PR ②): set on a row representing a PINNED non-Official
   *  favorite — display suffix + the ?version= link target. */
  pinnedSemver?: string
  /** "Based on an older plan" for a pinned version from before a replace (issue 770). */
  pinnedNote?: string
  /** Overrides the row's link target (used by pinned-favorite rows: /lessons/{id}?version=X). */
  href?: string
}

/**
 * The catalogue's presentation count (issue 652): the Official decks the lesson page's deck query
 * finds for a plan, i.e. those with the same plan and sub-strand. `decks` are the Official ones the
 * caller can read; `planId` is already resolved (`relId`).
 */
export function presentationCounter(
  decks: readonly { planId: number | null; substrandId?: string | null }[],
): (planId: number, substrandId: string | null | undefined) => number {
  const key = (planId: number, substrandId: string) => `${planId} ${substrandId}`
  const counts = new Map<string, number>()
  for (const { planId, substrandId } of decks) {
    const sub = substrandId?.trim()
    if (planId === null || !sub) continue
    counts.set(key(planId, sub), (counts.get(key(planId, sub)) ?? 0) + 1)
  }
  return (planId, substrandId) => {
    const sub = substrandId?.trim()
    return sub ? (counts.get(key(planId, sub)) ?? 0) : 0
  }
}

// Both group types state their row parameter EXPLICITLY at every use site. A default of `LessonRow`
// would have saved one word in one file, at the price of making a caller-agnostic container read as
// "of LessonRow, probably" — the wrong direction of dependency for the type whose whole point is that
// the grouping preserves whatever row the caller brought.
export interface StrandGroup<T extends CurriculumRow> {
  key: string
  label: string
  strandNumber: number | null
  rows: T[]
}

export interface SubjectGradeGroup<T extends CurriculumRow> {
  key: string
  label: string
  subjectName: string
  grade: number | null
  strands: StrandGroup<T>[]
}

/** Parse a dotted id into numeric segments, or null if any segment isn't a number (invalid id). */
function parseSegments(id: string): number[] | null {
  const normalized = id.trim()
  if (!/^\d+(?:\.\d+)*$/.test(normalized)) return null
  return normalized.split('.').map(Number)
}

/**
 * Order two sub-strand ids by curriculum sequence: dotted-NUMERIC, not lexicographic — so
 * "1.4" < "1.10" and "1.4" < "1.4.1". Invalid/empty ids sort LAST (after all valid ones).
 */
export function compareSubstrandId(a: string, b: string): number {
  const pa = parseSegments(a)
  const pb = parseSegments(b)
  // Invalid/empty ids sort last; two invalids fall back to a stable string compare. The
  // single-variable guards also narrow pa/pb to number[] for the loop (no casts needed).
  if (!pa && !pb) return (a ?? '').localeCompare(b ?? '')
  if (!pa) return 1
  if (!pb) return -1
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    // A missing segment (shorter id) sorts before a present one: "1.4" before "1.4.1".
    const x = pa[i] ?? -Infinity
    const y = pb[i] ?? -Infinity
    if (x !== y) return x - y
  }
  return 0
}

/** The strand number is the first dotted segment of the sub-strand id (null if invalid). */
export function strandNumberOf(substrandId: string): number | null {
  return parseSegments(substrandId)?.[0] ?? null
}

/** Strand numbers ascending; unknown (null) strands sort last. */
function compareStrandNumber(a: number | null, b: number | null): number {
  if (a == null && b == null) return 0
  if (a == null) return 1
  if (b == null) return -1
  return a - b
}

/**
 * The stored `unit.strand` already embeds its own ordinal, e.g. "Strand 2.0: Physiology of Plants".
 * Strip that leading "Strand N[.M]:" prefix so the descriptive name renders once, behind our own
 * (consistent, derived) strand number — avoiding "Strand 2 · Strand 2.0: …" doubling.
 */
export function cleanStrandName(raw: string | null): string {
  if (!raw) return ''
  return raw.replace(/^\s*strand\s+\d+(\.\d+)*\s*:?\s*/i, '').trim()
}

/**
 * "Subject · Grade N · Strand name" — where a row appears in the curriculum, for the views that show
 * rows OUTSIDE their headings (both surfaces' search results, which are flat by design).
 *
 * One home for the format, for the same reason `subjectGradeLabel` has one: the library catalogue and
 * Manage's delete panel had each composed it by hand, so the two could drift apart silently.
 *
 * ⚑ The strand is the RAW stored `unit.strand`, deliberately NOT `cleanStrandName`'d — so this reads
 * "… · Strand 2.0: Physiology", keeping the stored ordinal even though the GROUPED headings strip it
 * and render their own derived "Strand 2:". An earlier pass cleaned it here for internal consistency;
 * the operator's call (2026-08-04) is that the library's search results stay exactly as they were, and
 * Manage follows the library rather than the reverse — which is the whole premise of the delete panel's
 * redesign anyway. Change both surfaces or neither; that is what this function is for.
 */
export function curriculumContextLabel(row: CurriculumRow): string {
  const scope = row.grade != null ? subjectGradeLabel(row.subjectName, row.grade) : row.subjectName
  return [scope, row.strandName].filter(Boolean).join(' · ')
}

// Leading "SUBJECT GRADE N:" prefix on a stored ARES title (compiled once, not per row). The lead is
// constrained to a subject-shaped token (letters, spaces, & / -) and `grade` must be whitespace-
// delimited, so an unrelated title like "Upgrade 10: Final Review" is NOT stripped.
const SUBJECT_GRADE_PREFIX = /^[A-Za-z][A-Za-z &/-]*\s+grade\s+\d+\s*:\s*/i

/** Drop a leading "SUBJECT GRADE N:" prefix (non-greedy up to the first "GRADE <n>:"). */
export function stripSubjectGradePrefix(title: string | null | undefined): string {
  return (title ?? '').replace(SUBJECT_GRADE_PREFIX, '').trim()
}

/**
 * Human display name for a lesson snapshot. Prefer the clean structured `meta.substrand_name`
 * (e.g. "Pressure"); otherwise de-shout the stored title by stripping its "SUBJECT GRADE N:" prefix
 * ("PHYSICS GRADE 10: PRESSURE" → "PRESSURE"); finally the raw title, then "Untitled". One home for
 * the "clean the shouty title" rule the browse catalogue, the admin catalogue, and the version-list
 * cell all share.
 */
export function lessonDisplayName(
  substrandName: string | null | undefined,
  storedTitle: string | null | undefined,
): string {
  const clean = substrandName?.trim()
  if (clean) return clean
  const raw = (storedTitle ?? '').trim()
  return stripSubjectGradePrefix(raw) || raw || 'Untitled'
}

/** "Strand N: Name", degrading to "Strand N", then the bare name, then "Other". */
function strandLabel(strandNumber: number | null, name: string): string {
  if (strandNumber != null)
    return name ? `Strand ${strandNumber}: ${name}` : `Strand ${strandNumber}`
  return name || 'Other'
}

/**
 * Group rows into subject-grade → strand → sub-strands, each level ordered: subject-grades by
 * subject then grade; strands by number; sub-strands by curriculum sequence. Strand label is
 * "Strand N · Name" (falls back to "Strand N", then the name alone, then "Other").
 */
export function groupLessons<T extends CurriculumRow>(rows: readonly T[]): SubjectGradeGroup<T>[] {
  const groups = new Map<string, SubjectGradeGroup<T>>()
  const strandsBySubjectGrade = new Map<string, Map<string, StrandGroup<T>>>()
  for (const r of rows) {
    const sgKey = `${r.subjectName}::${r.grade ?? ''}`
    let sg = groups.get(sgKey)
    if (!sg) {
      sg = {
        key: sgKey,
        subjectName: r.subjectName,
        grade: r.grade,
        label: r.grade != null ? subjectGradeLabel(r.subjectName, r.grade) : r.subjectName,
        strands: [],
      }
      groups.set(sgKey, sg)
      strandsBySubjectGrade.set(sgKey, new Map())
    }
    const n = strandNumberOf(r.substrandId)
    const stKey = n != null ? `n${n}` : r.strandName ? `s${r.strandName}` : 'other'
    const strandIndex = strandsBySubjectGrade.get(sgKey)!
    let st = strandIndex.get(stKey)
    if (!st) {
      st = {
        key: stKey,
        label: strandLabel(n, cleanStrandName(r.strandName)),
        strandNumber: n,
        rows: [],
      }
      sg.strands.push(st)
      strandIndex.set(stKey, st)
    }
    st.rows.push(r)
  }

  const ordered = [...groups.values()]
  ordered.sort(
    (a, b) => a.subjectName.localeCompare(b.subjectName) || (a.grade ?? 0) - (b.grade ?? 0),
  )
  for (const sg of ordered) {
    sg.strands.sort(
      (a, b) =>
        compareStrandNumber(a.strandNumber, b.strandNumber) || a.label.localeCompare(b.label),
    )
    for (const st of sg.strands)
      st.rows.sort((a, b) => compareSubstrandId(a.substrandId, b.substrandId))
  }
  return ordered
}

/**
 * A flat list of rows in the SAME curriculum order as the grouped catalogue (subject-grade →
 * strand → sub-strand). Search renders a flat list but must not fall back to Payload's default
 * order — it reuses `groupLessons` so the two views can never drift on ordering.
 */
export function orderLessons<T extends CurriculumRow>(rows: readonly T[]): T[] {
  return groupLessons(rows).flatMap((sg) => sg.strands.flatMap((st) => st.rows))
}

/** The fields search looks at — deliberately modest (lesson titles, but no lesson-body text). */
function bundleSearchText(r: CurriculumRow): string {
  return [
    r.substrandId,
    r.substrandName,
    r.strandName ?? '',
    r.subjectName,
    // "grade 10" already contains "10" as a substring, so a bare-number query still matches.
    r.grade != null ? `grade ${r.grade}` : '',
    ...(r.lessonTitles ?? []),
  ]
    .join(' ')
    .toLowerCase()
}

/**
 * Split a query into the lowercase tokens every match must contain.
 *
 * Exported because this is THE search rule for the whole product, not just the catalogue's: Manage
 * runs two search boxes on one page (Delete lesson plans and Candidate versions), and two boxes that
 * disagree about what a query means is worse than either rule on its own. A later refinement —
 * quoted phrases, punctuation or diacritic folding, prefix-only matching — has to land in one place.
 */
export const tokenise = (query: string): string[] =>
  query.trim().toLowerCase().split(/\s+/).filter(Boolean)

/**
 * The token-AND rule over an arbitrary haystack string, for callers whose rows are not
 * `CurriculumRow`s.
 *
 * ⚑ Takes ALREADY-tokenised terms, and that is the point rather than an optimisation detail: the
 * shape that takes a raw query invites being called from inside a `rows.filter(…)`, which re-splits
 * the query once per row. See `filterRows` below, whose comment records that exact regression being
 * found and fixed.
 */
export function matchesTokenAnd(text: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true
  const haystack = text.toLowerCase()
  return tokens.every((t) => haystack.includes(t))
}

/** Match against ALREADY-tokenised terms — so a filter over N rows tokenises once, not N times. */
const matchesTokens = (r: CurriculumRow, tokens: readonly string[]): boolean =>
  matchesTokenAnd(bundleSearchText(r), tokens)

/** Whitespace-tokenised AND match over the modest search fields (every token must appear). */
export function matchesQuery(r: CurriculumRow, query: string): boolean {
  return matchesTokens(r, tokenise(query))
}

/**
 * The library's combined display filter: subject/grades AND the search
 * query applied in one pure pass — the client browser filters IN MEMORY (the whole catalogue is
 * already loaded), so filtering and typing are instant instead of a server round-trip per click.
 */
export function filterRows<T extends CurriculumRow>(
  rows: readonly T[],
  criteria: { q?: string; subject?: string; grade?: number | readonly number[] | null },
): T[] {
  const subject = criteria.subject ?? ''
  const grades = (Array.isArray(criteria.grade) ? criteria.grade : [criteria.grade]).filter(
    (g): g is number => typeof g === 'number' && Number.isFinite(g),
  )
  // Tokenised ONCE for the whole pass. Per-row `matchesQuery` re-split the query for every row, so a
  // keystroke cost N tokenisations — on the catalogue, which filters the whole corpus on every
  // keystroke and every filter change, that was the bulk of the work here.
  const tokens = tokenise(criteria.q ?? '')
  return rows.filter(
    (r) =>
      (!subject || r.subjectName === subject) &&
      (grades.length === 0 || (r.grade != null && grades.includes(r.grade))) &&
      matchesTokens(r, tokens),
  )
}
