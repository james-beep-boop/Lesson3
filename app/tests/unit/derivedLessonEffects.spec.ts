import { describe, expect, it } from 'vitest'

import {
  attachedLessonNumber,
  attachmentNeedsRepair,
  derivedLessonEffects,
  localLessonKey,
  type DerivedDocument,
  type LessonForDocuments,
} from '../../src/lib/derivedLessonEffects'

const lesson = (number: number, title: string): LessonForDocuments => ({
  id: `row-${number}`,
  number,
  title,
  duration: '40 minutes',
  slo: { keyInquiry: 'How does it work?' },
  resourceLinks: [{ id: 'original', url: 'https://example.test/one' }],
})
const a = lesson(1, 'Cells')
const b = lesson(2, 'Tissues')
const c = lesson(3, 'Organs')
const deck = (id: number, lessonNumber: number): DerivedDocument => ({
  id,
  title: `Slides ${id}`,
  collection: 'decks',
  lessonNumber,
})
const file: DerivedDocument = {
  id: 3,
  collection: 'supporting-files',
  title: 'Cells Quick Check',
  lessonNumber: 1,
}
const decks = [deck(1, 1), deck(2, 2)]
const index = [...decks, file]
const before = { lessons: [a, b, c] }
const effects = (lessons: LessonForDocuments[], docs = index) =>
  derivedLessonEffects(before, { lessons }, docs)

describe('changes to documents derived from a lesson plan', () => {
  it('names the removed lesson’s documents and the remaining presentations whose unit map changes', () => {
    const listed = effects([b, c])
    expect(listed.find(({ reason }) => reason.includes('Cells was removed'))?.documents).toEqual([
      decks[0],
      file,
    ])
    expect(listed.find(({ reason }) => reason.includes('unit map'))?.documents).toEqual([decks[1]])
  })

  it('names every presentation with an updated unit map when a lesson is added', () => {
    expect(effects([a, b, c, lesson(4, 'Systems')])).toEqual([
      { reason: expect.stringContaining('Lesson 4 was added'), documents: decks },
    ])
  })

  it('lists the files and presentations affected by a move', () => {
    const listed = effects([c, a, b])
    expect(
      listed.find(({ reason }) => reason.includes('Cells will move to Lesson 2'))?.documents,
    ).toEqual([decks[0], file])
    expect(
      listed.find(({ reason }) => reason.includes('Tissues will move to Lesson 3'))?.documents,
    ).toEqual([decks[1]])
  })

  it('warns all presentations about a title change, even when that lesson has no presentation', () => {
    expect(effects([a, b, { ...c, title: 'Organ systems' }])).toEqual([
      { reason: expect.stringContaining('new title'), documents: decks },
    ])
  })

  it.each([
    ['duration', { duration: '80 minutes' }],
    ['driving question', { slo: { keyInquiry: 'Why are cells small?' } }],
    ['resource links', { resourceLinks: [{ id: 'original', url: 'https://example.test/two' }] }],
  ] as const)('warns only the affected presentation when its %s changes', (reason, change) => {
    expect(effects([{ ...a, ...change }, b, c])).toEqual([
      { reason: expect.stringContaining(reason), documents: [decks[0]] },
    ])
  })

  it('warns all presentations when the unit’s driving question changes', () => {
    expect(
      derivedLessonEffects(
        { ...before, unit: { drivingQuestion: 'Old question' } },
        { ...before, unit: { drivingQuestion: 'New question' } },
        index,
      ),
    ).toEqual([{ reason: expect.stringContaining('driving question'), documents: decks }])
  })

  it('has no warning for an edit without derived documents or resource row ID changes alone', () => {
    expect(effects([b, { ...c, duration: '80 minutes' }], [])).toEqual([])
    expect(
      effects([{ ...a, resourceLinks: [{ id: 'fresh', url: 'https://example.test/one' }] }, b, c]),
    ).toEqual([])
    expect(effects([{ ...a, title: 'Living cells' }, b, c], [file])).toEqual([])
  })

  it('matches by lessonId across a move and rename, even when a title is reused', () => {
    const old = {
      lessons: [
        { ...a, lessonId: 'ARES-L-A' },
        { ...b, lessonId: 'ARES-L-B' },
      ],
    }
    const next = {
      lessons: [
        { ...b, id: 'new-b', number: 1, lessonId: 'ARES-L-B', title: 'Cells' },
        { ...a, id: 'new-a', number: 2, lessonId: 'ARES-L-A', title: 'Living cells' },
      ],
    }
    const listed = derivedLessonEffects(old, next, index)
    expect(listed.find(({ reason }) => reason.includes('Cells will move'))?.documents).toEqual([
      decks[0],
      file,
    ])
    expect(listed.every(({ reason }) => !reason.includes('was removed'))).toBe(true)
    expect(attachedLessonNumber({ lessonKey: 'ares:ARES-L-A', lessonNumber: 1 }, next)).toBe(2)
  })

  it('matches legacy titles in snapshots without row IDs, and keeps same-title replacements with new row IDs separate', () => {
    const old = { lessons: [{ title: 'Cells' }, { title: 'Tissues' }] }
    const next = { lessons: [...old.lessons].reverse() }
    expect(derivedLessonEffects(old, next, [file])).toEqual([
      { reason: expect.stringContaining('Cells will move'), documents: [file] },
    ])
    expect(effects([{ ...a, id: 'replacement' }, b, c], [file])).toEqual([
      { reason: expect.stringContaining('Cells was removed'), documents: [file] },
    ])
  })

  it('uses a retained version’s own positions, with no number fallback for a tracked lesson', () => {
    const attached = { lessonKey: localLessonKey(before, 0), lessonNumber: 2 }
    expect(attachedLessonNumber(attached, before)).toBe(1)
    const independent = { lessons: [{ ...a, id: 'different-row' }, b, c] }
    expect(attachedLessonNumber(attached, independent)).toBe(1)
    expect(attachedLessonNumber(attached, { lessons: [b, c] })).toBeNull()
    expect(attachedLessonNumber({ ...attached, lessonNumber: null }, before)).toBeNull()
  })

  it('offers repair for a tracked attachment that a legacy revision can no longer match', () => {
    const attached = { lessonKey: localLessonKey(before, 0), lessonNumber: 1 }
    const renamed = { lessons: [{ ...a, title: 'Living cells' }, b, c] }
    expect(attachmentNeedsRepair(attached, before)).toBe(false)
    expect(attachmentNeedsRepair(attached, renamed)).toBe(true)
    expect(attachmentNeedsRepair({ ...attached, lessonNumber: null }, before)).toBe(true)
    expect(attachmentNeedsRepair({ lessonNumber: 1 }, renamed)).toBe(false)
    expect(
      attachmentNeedsRepair(
        { lessonKey: 'ares:ARES-L-A', lessonNumber: 1 },
        { lessons: [b, { ...a, number: 2, lessonId: 'ARES-L-A', title: 'Living cells' }] },
      ),
    ).toBe(false)
  })
})
