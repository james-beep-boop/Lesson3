/**
 * Which stored picture goes with a slide. The editor's preview (`artRowMatches` + `pickNewestArt`)
 * and the download (`artWhere`, sorted newest first, first row) must pick the same row from the same
 * rows. The download's query is evaluated here on the rows, with the operators `artWhere` uses.
 */
import { describe, expect, it } from 'vitest'

import {
  artRowMatches,
  artWhere,
  pickNewestArt,
  type ArtRow,
  type DeckArtKey,
} from '@/decks/artMatch'

type Row = ArtRow & { lessonPlan: number; kind: string }

/** The database's answer for a Where on one row, for the operators `artWhere` uses. */
function holds(where: unknown, row: Row): boolean {
  const clause = where as Record<string, unknown>
  if (Array.isArray(clause.and)) return clause.and.every((part) => holds(part, row))
  if (Array.isArray(clause.or)) return clause.or.some((part) => holds(part, row))
  return Object.entries(clause).every(([field, condition]) => {
    const value = row[field as keyof Row]
    return Object.entries(condition as Record<string, unknown>).every(([operator, argument]) => {
      if (operator === 'equals') return value === argument
      if (operator === 'in') return (argument as unknown[]).includes(value)
      if (operator === 'exists') return (value != null) === argument
      throw new Error(`artWhere does not use ${operator}`)
    })
  })
}

const row = (
  id: number,
  title: string,
  filename: string | null,
  fields: Partial<Row> = {},
): Row => ({
  id,
  title,
  filename,
  lessonNumber: null,
  lessonKey: null,
  lessonPlan: 3,
  kind: 'deck-art',
  ...fields,
})

/** Rows of plan 3 and one other plan. Art ids a to i. */
const rows: Row[] = [
  row(1, 'a', 'a-one.png', { lessonNumber: 1 }),
  row(2, 'a', 'a-two.png', { lessonNumber: 2 }),
  // A key and a number: the key follows the lesson when its number changes.
  row(3, 'b', 'b-key.png', { lessonNumber: 3, lessonKey: 'ares:cells' }),
  // A key and no number: a retired or parked row. The download has always left it out.
  row(4, 'c', 'c-keyed.png', { lessonKey: 'ares:cells' }),
  // The newest row has no file. It is still the picture, so the older one is not used.
  row(5, 'd', 'd-old.png', { lessonNumber: 1 }),
  row(6, 'd', null, { lessonNumber: 1 }),
  // Two rows with one art id and one key: the newest with a file wins.
  row(7, 'e', 'e-old.png', { lessonNumber: 1, lessonKey: 'ares:osmosis' }),
  row(8, 'e', 'e-new.png', { lessonNumber: 1, lessonKey: 'ares:osmosis' }),
  // A key of this lesson with another number: it shows, as in a download.
  row(9, 'f', 'f-renumbered.png', { lessonNumber: 9, lessonKey: 'ares:osmosis' }),
  // Another lesson's key and number.
  row(10, 'g', 'g-other.png', { lessonNumber: 1, lessonKey: 'ares:other' }),
  // Another plan's picture, and another kind of file with the same art id.
  row(11, 'a', 'a-other-plan.png', { lessonNumber: 1, lessonPlan: 4 }),
  row(12, 'a', 'a-document.pdf', { lessonNumber: 1, kind: 'lesson-document' }),
  // A key and a number, the key not in this lesson: with the number 1 it must not show.
  row(13, 'h', 'h-other-key.png', { lessonNumber: 1, lessonKey: 'ares:other' }),
]

const arts = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']

/** The download: the query's rows, newest first, then the first. */
const downloadPick = (key: DeckArtKey) =>
  rows
    .filter((candidate) => holds(artWhere(key), candidate))
    .sort((left, right) => right.id - left.id)[0]

/** The preview: the rows its request asks for, the matching ones of the art id, then the newest. */
const previewPick = (key: DeckArtKey) =>
  pickNewestArt(
    rows.filter(
      (candidate) =>
        candidate.lessonPlan === key.lessonPlan &&
        candidate.kind === 'deck-art' &&
        candidate.title === key.artId &&
        artRowMatches(candidate, key),
    ),
  )

const lessons: [string, Omit<DeckArtKey, 'lessonPlan' | 'artId'>][] = [
  ['lesson 1 with its key', { lessonNumber: 1, lessonKeys: ['ares:osmosis'] }],
  ['lesson 1 with no keys', { lessonNumber: 1 }],
  ['lesson 3 with the cells key', { lessonNumber: 3, lessonKeys: ['ares:cells'] }],
  ['lesson 2 with an empty key list', { lessonNumber: 2, lessonKeys: [] }],
]

describe('the picture a slide gets', () => {
  it.each(lessons)('%s: the preview and the download pick the same row', (_name, lesson) => {
    for (const artId of arts) {
      const key = { lessonPlan: 3, artId, ...lesson }
      expect(previewPick(key)?.id, artId).toBe(downloadPick(key)?.id)
    }
  })

  it('a row with a key and no number is nobody’s picture, in either', () => {
    const key = { lessonPlan: 3, artId: 'c', lessonNumber: 1, lessonKeys: ['ares:cells'] }
    expect(downloadPick(key)).toBeUndefined()
    expect(previewPick(key)).toBeUndefined()
  })

  it('the newest row is the picture even with no file, in both', () => {
    const key = { lessonPlan: 3, artId: 'd', lessonNumber: 1 }
    expect(downloadPick(key)?.id).toBe(6)
    expect(previewPick(key)?.id).toBe(6)
  })

  it('the newest of two rows with one art id and key is the picture, in both', () => {
    const key = { lessonPlan: 3, artId: 'e', lessonNumber: 1, lessonKeys: ['ares:osmosis'] }
    expect(downloadPick(key)?.filename).toBe('e-new.png')
    expect(previewPick(key)?.filename).toBe('e-new.png')
  })

  it('a key of this lesson shows with any number, and another key does not', () => {
    const key = { lessonPlan: 3, artId: 'f', lessonNumber: 1, lessonKeys: ['ares:osmosis'] }
    expect(previewPick(key)?.filename).toBe('f-renumbered.png')
    expect(downloadPick(key)?.filename).toBe('f-renumbered.png')
    const other = { lessonPlan: 3, artId: 'h', lessonNumber: 1, lessonKeys: ['ares:osmosis'] }
    expect(previewPick(other)).toBeUndefined()
    expect(downloadPick(other)).toBeUndefined()
  })
})
