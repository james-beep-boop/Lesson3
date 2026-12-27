/**
 * The phone check's "what this server has" (issue 900) reads the same items as setup's inventory:
 * current lesson plan and presentation versions, plus supporting documents and pictures that still
 * belong to the Official plan. Replaced versions do not count.
 */
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { storeDeckSpec } from '../../src/decks/storage'
import { installedMaterials, newestMaterialsDate } from '../../src/ingest/schoolSetup/installed'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

type Doc = Record<string, unknown>
type Collections = Record<string, Doc[]>

/** Answer the inventory and date reads from the same fixtures. */
function payloadWith(collections: Collections) {
  const find = vi.fn(
    async ({ collection, where, select }: { collection: string; where?: Doc; select?: Doc }) => {
      const docs = collections[collection] ?? []
      const ids = (where?.id as { in: number[] } | undefined)?.in
      return {
        docs: docs
          .filter(
            (doc) =>
              (!where?.replacedAt || !doc.replacedAt) &&
              (!where?.officialVersion || doc.officialVersion != null) &&
              (!ids || ids.includes(Number(doc.id))),
          )
          .map((doc) =>
            select
              ? Object.fromEntries(
                  Object.entries(doc).filter(([key]) => key === 'id' || select[key]),
                )
              : doc,
          ),
      }
    },
  )
  const execute = vi.fn(async (query: SQL) => {
    const statement = new PgDialect().sqlToQuery(query).sql
    const table = statement.match(/FROM (lesson_bundle_versions|deck_versions)\b/)?.[1]
    if (!table) throw new Error(`Unexpected date query: ${statement}`)
    const fields =
      table === 'deck_versions'
        ? ['id', 'deck', 'author', 'aresReleaseDate', 'setupFileDate']
        : ['lessonPlan', 'aresReleaseDate', 'aresIdentityReleaseDate', 'setupFileDate']
    return {
      rows: collections[table.replaceAll('_', '-')]
        .filter((doc) => !doc.replacedAt)
        .map((doc) => Object.fromEntries(fields.map((field) => [field, doc[field]]))),
    }
  })
  return { payload: { find, db: { drizzle: { execute } } } as unknown as Payload, find, execute }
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

it('agrees with the setup inventory across several plans, presentations and files', async () => {
  const collections = inventory()
  collections['lesson-plans'].push({ id: 2, officialVersion: 20 }, { id: 3, officialVersion: null })
  collections['lesson-bundle-versions'].push(
    {
      id: 20,
      lessonPlan: 2,
      meta: { substrand_id: 'S2' },
      lessons: [{ number: 1, lessonId: 'kept' }],
      aresReleaseDate: '2026-12-21',
    },
    { id: 21, lessonPlan: 2, setupFileDate: '2026-12-22' },
    { id: 30, lessonPlan: 3, aresReleaseDate: '2026-12-25' },
  )
  collections.decks.push(
    { id: 6, lessonPlan: 2, lessonNumber: 3, lessonKey: 'ares:kept', officialVersion: 60 },
    { id: 7, lessonPlan: 2, lessonNumber: 2, substrandId: 'S2', officialVersion: 70 },
    { id: 8, lessonPlan: 2, lessonNumber: 1, substrandId: 'S2', officialVersion: 80 },
  )
  collections['deck-versions'].push(
    { id: 60, deck: 6, author: 1, aresReleaseDate: '2026-12-20' },
    { id: 61, deck: 6, aresReleaseDate: '2026-12-11' },
    { id: 70, deck: 7, aresReleaseDate: '2026-12-20' },
    { id: 80, deck: 8, author: 1, aresReleaseDate: '2026-12-15' },
  )
  collections['supporting-files'].push(
    { id: 8, lessonPlan: 2, lessonNumber: 2, title: 'Retired', aresReleaseDate: '2026-12-24' },
    { id: 9, lessonPlan: 2, title: 'Unit handout', aresReleaseDate: '2026-12-12' },
  )
  const { payload } = payloadWith(collections)
  const { materials } = await installedMaterials({ payload })
  const inventoryDate = materials
    .filter(({ guessed }) => !guessed)
    .map(({ date }) => date ?? '')
    .sort()
    .at(-1)
  expect(inventoryDate).toBe('2026-12-15')
  expect(await newestMaterialsDate(payload)).toBe(inventoryDate)
})

it('reads the presentations’ specs a few at a time, and only the Official ones (issue 1326)', async () => {
  const collections = inventory()
  const lessons = Array.from({ length: 20 }, (_, index) => index + 1)
  collections['lesson-bundle-versions'][0].lessons = lessons.map((number) => ({ number }))
  collections.decks = lessons.map((number) => ({
    id: number,
    lessonPlan: 1,
    substrandId: 'S1',
    lessonNumber: number,
    officialVersion: 100 + number,
  }))
  const pilot = pilotDeckSpec()
  collections['deck-versions'] = lessons.flatMap((number) => {
    const spec = storeDeckSpec({ ...pilot, hero: { ...pilot.hero, art_id: `hero-${number}` } })
    return [
      { id: 100 + number, deck: number, author: number === 2 ? 7 : null, spec },
      { id: 200 + number, deck: number, spec },
    ]
  })
  const { payload, find } = payloadWith(collections)
  const { arts } = await installedMaterials({ payload })
  expect(arts.map(({ lesson, waiting }) => [lesson, waiting])).toEqual(
    lessons.map((number) => [number, number === 2]),
  )
  arts.forEach(({ artIds, lesson }) => expect([...artIds][0]).toBe(`hero-${lesson}`))
  const reads = find.mock.calls
    .filter(([{ collection }]) => collection === 'deck-versions')
    .map(([{ where }]) => (where!.id as { in: number[] }).in)
  expect(Math.max(...reads.map((ids) => ids.length))).toBeLessThanOrEqual(8)
  expect(reads.flat()).toEqual(lessons.map((number) => 100 + number))
})

it('reads only version dates and attachment fields for the phone check', async () => {
  const { payload, find, execute } = payloadWith(inventory())
  expect(await newestMaterialsDate(payload)).toBe('2026-11-01')
  expect(find.mock.calls.map(([{ collection }]) => collection).sort()).toEqual([
    'decks',
    'lesson-bundle-versions',
    'lesson-plans',
    'supporting-files',
  ])
  expect(find).toHaveBeenCalledWith(
    expect.objectContaining({
      collection: 'decks',
      select: {
        lessonPlan: true,
        lessonNumber: true,
        lessonKey: true,
        substrandId: true,
        officialVersion: true,
      },
    }),
  )
  expect(find).toHaveBeenCalledWith(
    expect.objectContaining({
      collection: 'supporting-files',
      select: {
        lessonPlan: true,
        lessonNumber: true,
        lessonKey: true,
        aresReleaseDate: true,
        setupFileDate: true,
      },
    }),
  )
  expect(execute).toHaveBeenCalledTimes(2)
  const statements = execute.mock.calls.map(([query]) => new PgDialect().sqlToQuery(query).sql)
  for (const statement of statements) expect(statement).not.toMatch(/\bspec\b|spec_|\bjoin\b|\*/i)
})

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
