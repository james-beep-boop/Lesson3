import { isObject } from '../ingest/resourceLinks'
import { canonicalJson } from '../lib/canonicalJson'
import { stripIds } from '../lib/stripIds'

type Row = Record<string, unknown>

const doc = (value: unknown): Row => (isObject(value) ? value : {})
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.map(doc) : [])
const values = (value: unknown) => rows(value).map((row) => row.value ?? null)
const blank = (value: unknown) => (value == null || value === '' ? null : value)
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b)

const BLOCK_KEYS: [key: string, label: string][] = [
  ['type', 'type'],
  ['template', 'template'],
  ['figure', 'figure'],
  ['art_id', 'picture'],
]

/** Everything on one slide that decides where its links and pictures land. */
const slideLinks = (slide: Row) => ({
  phase: blank(slide.phase),
  check: slide.check_for_understanding === true,
  quiz: values(slide.quiz_links),
  resources: values(slide.resources),
  blocks: rows(slide.blocks).map((block) => BLOCK_KEYS.map(([key]) => blank(block[key]))),
})

const yesNo = (value: boolean) => (value ? 'yes' : 'no')

/**
 * A value as the link check compares it: row ids, empty text, empty lists and empty groups left
 * out, so a stored group with no values and a missing one are the same.
 */
function significant(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(significant)
    return items.length ? items : null
  }
  if (isObject(value)) {
    const entries = Object.entries(value)
      .filter(([key]) => key !== 'id')
      .map(([key, child]) => [key, significant(child)] as const)
      .filter(([, child]) => child !== null)
    return entries.length ? Object.fromEntries(entries) : null
  }
  return blank(value)
}

/** Whether two stored values differ, by {@link significant}. */
export const storedValueChanged = (a: unknown, b: unknown) => !same(significant(a), significant(b))

/**
 * The fields that come only from ARES with the lesson's IDs and its checks for understanding (issue
 * 712): P1 owns a CFU slide's question and options. Each is fixed for every role, and hidden in the
 * editor apart from the question, options and answer, shown locked (issue 718); a save that changes
 * one is refused, not quietly put back. `place` is the field's place in the spec (`slides.6.cfu`).
 * Every field inside `slides.cfu` is its slide's check. Undefined for any other field.
 */
export function aresOwnedField(path: string, place = path): string | undefined {
  if (path.startsWith('slides.cfu.')) path = 'slides.cfu'
  const slide = /^slides\.(\d+)\./.exec(place)?.[1]
  const slideName = `slide ${Number(slide) + 1}'s check for understanding`
  return {
    unitId: 'the unit ID',
    lessonId: 'the lesson ID',
    cfu_expected: 'the checks for understanding the lesson expects',
    cfu_held: 'the checks for understanding held back',
    exit_ticket: 'the exit ticket',
    'slides.cfu_id': slideName,
    'slides.cfu': slideName,
  }[path]
}

const ARES_OWNED_TOP = ['unitId', 'lessonId', 'cfu_expected', 'cfu_held', 'exit_ticket'] as const

/**
 * Whether rows have moved. When both lists carry the same full set of row ids (a save from its
 * source keeps them), by id. Two saved versions have their own ids, so there by content: a row
 * that is unchanged but now stands where another row was, while that row's old place holds
 * something else. A row edited to match another, or two identical rows swapped, is not a move.
 */
function moved(before: Row[], after: Row[]): boolean {
  const ids = (list: Row[]) => list.map((row) => (typeof row.id === 'string' ? row.id : ''))
  const a = ids(before)
  const b = ids(after)
  if (!a.includes('') && !b.includes('') && same([...a].sort(), [...b].sort())) return !same(a, b)
  const content = (list: Row[]) => list.map((row) => canonicalJson(stripIds(row)))
  const was = content(before)
  const now = content(after)
  return now.some(
    (row, i) => row !== was[i] && was.some((old, j) => j !== i && old === row && now[j] !== was[j]),
  )
}

/** The teacher-only resources slide: each resource's match setting decides whether it is a link. */
const resourceNotes = (spec: Row) =>
  rows(doc(spec.glance).resource_notes).map((note) => [blank(note.key), blank(note.match)])

/**
 * What a save would change among the things that decide where links and pictures land, as plain
 * phrases ("slide 3's phase (explain → model)"); empty when none of them change. Both arguments
 * are a deck version's stored `spec`, the version edited from first.
 *
 * Compared: whether there is a Safety slide, the slide count and order and each slide's `phase` (upstream `lib/quizlinks.js` spreads
 * a phase's questions across that phase's slides), whether a slide is a check for understanding
 * (the builder draws those without resource or quiz links), each slide's quiz links and
 * `resources` keys, each block's type, template, figure and picture, the cover picture, and each
 * resource's match setting (the builder drops the hyperlinks of a `do_not_use` resource on the
 * teacher-only resources slide), and the fields only ARES may change ({@link aresOwnedField}: the
 * unit and lesson IDs and the checks for understanding). Order is judged by row id when both
 * snapshots carry the same ids (a save compared with its source); each saved version has its own
 * row ids, so otherwise an unchanged slide or block now in another's place has moved, as have
 * slides whose compared values are the same set in another order. The field split (`deckFieldSplit`)
 * already refuses every one of these changes; this is the backstop that proves no saved or
 * Official version moves or loses a link.
 */
export function deckLinkChanges(before: unknown, after: unknown): string[] {
  const a = doc(before)
  const b = doc(after)
  const changes: string[] = []
  for (const key of ARES_OWNED_TOP) {
    if (storedValueChanged(a[key], b[key])) changes.push(aresOwnedField(key)!)
  }
  if (blank(doc(a.hero).art_id) !== blank(doc(b.hero).art_id)) changes.push('the cover picture')

  // The builder adds a Safety slide before the phase slides when there are safety rules, so every
  // later slide moves along by one.
  const safety = (spec: Row) => rows(doc(spec.safety).rules).length > 0
  if (safety(a) !== safety(b)) {
    changes.push(`whether there is a Safety slide (${yesNo(safety(a))} → ${yesNo(safety(b))})`)
  }

  if (!same(resourceNotes(a), resourceNotes(b))) {
    changes.push("the resources' match settings (which resources are links)")
  }

  const rowsA = rows(a.slides)
  const rowsB = rows(b.slides)
  const slidesA = rowsA.map(slideLinks)
  const slidesB = rowsB.map(slideLinks)
  if (slidesA.length !== slidesB.length) {
    changes.push(`the number of slides (${slidesA.length} → ${slidesB.length})`)
    return changes
  }
  const sorted = (slides: typeof slidesA) => slides.map((slide) => canonicalJson(slide)).sort()
  if (moved(rowsA, rowsB) || (!same(slidesA, slidesB) && same(sorted(slidesA), sorted(slidesB)))) {
    changes.push('the order of the slides')
    return changes
  }

  slidesA.forEach((slide, index) => {
    const other = slidesB[index]!
    const name = `slide ${index + 1}`
    if (slide.phase !== other.phase) {
      changes.push(`${name}'s phase (${String(slide.phase)} → ${String(other.phase)})`)
    }
    if (slide.check !== other.check) {
      changes.push(
        `whether ${name} is a check for understanding (${yesNo(slide.check)} → ${yesNo(other.check)})`,
      )
    }
    const rowA = rowsA[index]!
    const rowB = rowsB[index]!
    if (storedValueChanged(rowA.cfu_id, rowB.cfu_id) || storedValueChanged(rowA.cfu, rowB.cfu)) {
      changes.push(aresOwnedField('slides.cfu', `slides.${index}.cfu`)!)
    }
    if (!same(slide.quiz, other.quiz)) changes.push(`${name}'s quiz links`)
    if (!same(slide.resources, other.resources)) changes.push(`${name}'s resources`)
    if (slide.blocks.length !== other.blocks.length) {
      changes.push(`${name}'s blocks`)
      return
    }
    if (moved(rows(rowsA[index]!.blocks), rows(rowsB[index]!.blocks))) {
      changes.push(`the order of ${name}'s blocks`)
      return
    }
    slide.blocks.forEach((block, blockIndex) => {
      BLOCK_KEYS.forEach(([, label], key) => {
        if (block[key] !== other.blocks[blockIndex]![key]) {
          changes.push(`${name}, block ${blockIndex + 1}'s ${label}`)
        }
      })
    })
  })
  return changes
}

/** Whether a change {@link deckLinkChanges} found is to a field only ARES may change. */
const aresOwnedChange = (change: string) =>
  ARES_OWNED_TOP.some((key) => aresOwnedField(key) === change) ||
  /^slide \d+'s check for understanding$/.test(change)

/** The refusal for a save that {@link deckLinkChanges} found changes in. */
export function deckLinkChangeMessage(changes: string[]): string {
  const owned = changes.filter(aresOwnedChange).length
  const reason =
    owned === 0
      ? 'These decide where links and pictures appear'
      : owned === changes.length
        ? 'These come from ARES with the lesson'
        : 'These decide where links and pictures appear or come from ARES with the lesson'
  return `This would change ${changes.join(', ')}. ${reason}, so only a new file from ARES can change them. Nothing was changed.`
}
