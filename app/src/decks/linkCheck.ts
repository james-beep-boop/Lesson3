import { isObject } from '../ingest/resourceLinks'
import { canonicalJson } from '../lib/canonicalJson'

type Row = Record<string, unknown>

const doc = (value: unknown): Row => (isObject(value) ? value : {})
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.map(doc) : [])
const values = (value: unknown) => rows(value).map((row) => row.value ?? null)
const blank = (value: unknown) => (value == null || value === '' ? null : value)
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b)
const sameOrder = (a: Row[], b: Row[]) => a.every((row, index) => row.id === b[index]!.id)

const BLOCK_KEYS: [key: string, label: string][] = [
  ['type', 'type'],
  ['template', 'template'],
  ['figure', 'figure'],
  ['art_id', 'picture'],
]

/**
 * What a save would change among the things that decide where links and pictures land, as plain
 * phrases ("slide 3's phase (explain → model)"); empty when none of them change. Both arguments
 * are a deck version's stored `spec` (native rows, with their row ids), the version edited from
 * first.
 *
 * Compared: the slide count and order and each slide's `phase` (upstream `lib/quizlinks.js` spreads
 * a phase's questions across that phase's slides), each slide's quiz links and `resources` keys,
 * each block's type, template, figure and picture, and the cover picture. The field split
 * (`deckFieldSplit`) already refuses every one of these changes; this is the backstop that proves
 * no saved version moves or loses a link.
 */
export function deckLinkChanges(before: unknown, after: unknown): string[] {
  const a = doc(before)
  const b = doc(after)
  const changes: string[] = []
  const slidesA = rows(a.slides)
  const slidesB = rows(b.slides)
  if (slidesA.length !== slidesB.length) {
    changes.push(`the number of slides (${slidesA.length} → ${slidesB.length})`)
  } else if (!sameOrder(slidesA, slidesB)) {
    changes.push('the order of the slides')
  }
  if (blank(doc(a.hero).art_id) !== blank(doc(b.hero).art_id)) changes.push('the cover picture')

  slidesA.forEach((slide, index) => {
    const other = slidesB[index]
    if (!other) return
    const name = `slide ${index + 1}`
    if (slide.phase !== other.phase) {
      changes.push(`${name}'s phase (${String(slide.phase)} → ${String(other.phase)})`)
    }
    if (!same(values(slide.quiz_links), values(other.quiz_links))) {
      changes.push(`${name}'s quiz links`)
    }
    if (!same(values(slide.resources), values(other.resources))) {
      changes.push(`${name}'s resources`)
    }
    const blocksA = rows(slide.blocks)
    const blocksB = rows(other.blocks)
    if (blocksA.length !== blocksB.length || !sameOrder(blocksA, blocksB)) {
      changes.push(`${name}'s blocks`)
      return
    }
    blocksA.forEach((block, blockIndex) => {
      for (const [key, label] of BLOCK_KEYS) {
        if (blank(block[key]) !== blank(blocksB[blockIndex]![key])) {
          changes.push(`${name}, block ${blockIndex + 1}'s ${label}`)
        }
      }
    })
  })
  return changes
}

/** The refusal for a save that {@link deckLinkChanges} found changes in. */
export const deckLinkChangeMessage = (changes: string[]): string =>
  `This save would change ${changes.join(', ')}. These decide where links and pictures appear, so only a new file from ARES can change them. Nothing was saved.`
