/**
 * The phone check's "what this server has" (issue 900) reads the same items as setup's inventory:
 * current lesson plan and presentation versions, plus supporting documents and pictures that still
 * belong to the Official plan. Replaced versions do not count.
 */
import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { newestMaterialsDate } from '../../src/ingest/schoolSetup/installed'

type Doc = Record<string, unknown>
type Collections = Record<string, Doc[]>

/** A fake payload that answers each collection's find from the given documents. */
function payloadWith(collections: Collections) {
  const find = vi.fn(async ({ collection, where }: { collection: string; where?: Doc }) => {
    const docs = collections[collection] ?? []
    return { docs: where?.replacedAt ? docs.filter((doc) => !doc.replacedAt) : docs }
  })
  return { payload: { find } as unknown as Payload, find }
}

// One Official plan (lesson 1 only) with an older release, a presentation and a document on lesson 1.
function inventory(): Collections {
  return {
    'lesson-plans': [{ id: 1, officialVersion: 10, subjectGrade: 3, title: 'Numbers' }],
    'lesson-bundle-versions': [
      {
        id: 10,
        lessonPlan: 1,
        aresReleaseDate: '2026-11-01',
        meta: { subject: 'Maths', grade: 1, substrand_id: 'S1', substrand_name: 'Numbers' },
        lessons: [{ id: 101, number: 1, title: 'One', lessonId: 'L1' }],
      },
    ],
    decks: [{ id: 5, lessonPlan: 1, substrandId: 'S1', lessonNumber: 1, officialVersion: 50 }],
    'deck-versions': [{ id: 50, deck: 5, spec: {}, aresReleaseDate: '2026-11-01' }],
    'supporting-files': [
      {
        id: 7,
        lessonPlan: 1,
        lessonNumber: 1,
        kind: 'document',
        mimeType: 'application/pdf',
        title: 'Handout',
        aresReleaseDate: '2026-11-01',
      },
    ],
  }
}

it('takes the newest date across plans, presentations, supporting documents and pictures', async () => {
  const cases: [string, (c: Collections) => void, string][] = [
    [
      'lesson plan',
      (c) => (c['lesson-bundle-versions'][0].aresIdentityReleaseDate = '2026-12-11'),
      '2026-12-11',
    ],
    ['presentation', (c) => (c['deck-versions'][0].aresReleaseDate = '2026-12-12'), '2026-12-12'],
    [
      'supporting document',
      (c) => (c['supporting-files'][0].aresReleaseDate = '2026-12-13'),
      '2026-12-13',
    ],
    [
      'presentation picture',
      (c) => {
        c['supporting-files'][0].kind = 'deck-art'
        c['supporting-files'][0].aresReleaseDate = '2026-12-14'
      },
      '2026-12-14',
    ],
  ]
  for (const [, change, expected] of cases) {
    const collections = inventory()
    change(collections)
    const { payload } = payloadWith(collections)
    expect(await newestMaterialsDate(payload)).toBe(expected)
  }
})

it('ignores a presentation or document whose lesson is no longer on the Official plan', async () => {
  // Setup's inventory leaves these out, so the phone check must not report them either.
  const collections = inventory()
  collections.decks.push({
    id: 6,
    lessonPlan: 1,
    substrandId: 'S1',
    lessonNumber: 2,
    officialVersion: 60,
  })
  collections['deck-versions'].push({
    id: 60,
    deck: 6,
    spec: {},
    aresReleaseDate: '2026-12-10',
  })
  collections['supporting-files'].push({
    id: 8,
    lessonPlan: 1,
    lessonNumber: 2,
    kind: 'document',
    mimeType: 'application/pdf',
    title: 'Old handout',
    aresReleaseDate: '2026-12-10',
  })
  const { payload } = payloadWith(collections)
  expect(await newestMaterialsDate(payload)).toBe('2026-11-01')
})

it('ignores a presentation or document for a plan that is not on the Official list', async () => {
  const collections = inventory()
  collections.decks.push({
    id: 6,
    lessonPlan: 2,
    substrandId: 'S2',
    lessonNumber: 1,
    officialVersion: 60,
  })
  collections['deck-versions'].push({ id: 60, deck: 6, spec: {}, aresReleaseDate: '2026-12-10' })
  collections['supporting-files'].push({
    id: 8,
    lessonPlan: 2,
    lessonNumber: 1,
    kind: 'document',
    mimeType: 'application/pdf',
    title: 'Other plan',
    aresReleaseDate: '2026-12-10',
  })
  const { payload } = payloadWith(collections)
  expect(await newestMaterialsDate(payload)).toBe('2026-11-01')
})

it('ignores dates guessed from a file date, since they are not ARES release dates', async () => {
  const collections = inventory()
  delete collections['supporting-files'][0].aresReleaseDate
  collections['supporting-files'][0].setupFileDate = '2026-12-14'
  const { payload } = payloadWith(collections)
  expect(await newestMaterialsDate(payload)).toBe('2026-11-01')
})

it('skips replaced lesson plan and presentation versions', async () => {
  const collections = inventory()
  collections['lesson-bundle-versions'].push({
    id: 11,
    lessonPlan: 1,
    replacedAt: '2026-12-01',
    aresReleaseDate: '2026-12-09',
    meta: { subject: 'Maths', grade: 1, substrand_id: 'S1' },
    lessons: [{ id: 111, number: 1, title: 'One', lessonId: 'L1' }],
  })
  collections['deck-versions'].push({
    id: 51,
    deck: 5,
    replacedAt: '2026-12-01',
    aresReleaseDate: '2026-12-09',
    spec: {},
  })
  const { payload } = payloadWith(collections)
  expect(await newestMaterialsDate(payload)).toBe('2026-11-01')
})

describe('when nothing has a release date', () => {
  it('gives null', async () => {
    const collections = inventory()
    delete collections['lesson-bundle-versions'][0].aresReleaseDate
    delete collections['deck-versions'][0].aresReleaseDate
    delete collections['supporting-files'][0].aresReleaseDate
    const { payload } = payloadWith(collections)
    expect(await newestMaterialsDate(payload)).toBeNull()
  })
})
