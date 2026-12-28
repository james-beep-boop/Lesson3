/**
 * Which stored picture goes with a slide. The editor's preview (`artRowMatches` + `pickNewestArt`)
 * and the download (`artWhere`, sorted newest first, first row) must pick the same row from the same
 * rows. The download's query is evaluated here on the rows, with the operators `artWhere` uses.
 */
import { describe, expect, it } from 'vitest'

import { artRowMatches, artWhere, pickNewestArt, type DeckArtKey } from '@/decks/artMatch'

import { arts, holds, lessons, rows } from '../helpers/artMatchFixtures'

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
