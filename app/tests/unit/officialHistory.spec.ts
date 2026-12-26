/** Which versions have been Official (issue 1143): every pointer move is recorded, for both series. */
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, it, vi } from 'vitest'

import { Decks } from '@/collections/Decks'
import { LessonPlans } from '@/collections/LessonPlans'

it.each([
  [LessonPlans, 'lesson-plans', 'lesson-bundle-versions'],
  [Decks, 'decks', 'deck-versions'],
] as const)(
  'records each new Official and the one it replaces: %#',
  async (collection, parent, versions) => {
    const execute = vi.fn(async (_query: SQL) => ({ rows: [] }))
    const doc = { id: 1 }
    // The first hook; the others read Payload.
    const run = (from: number | null, data: object) =>
      collection.hooks!.afterChange![0]({
        data,
        doc,
        previousDoc: { id: 1, officialVersion: from },
        req: { payload: { db: { drizzle: { execute } } } },
      } as never)
    const recorded = () =>
      execute.mock.calls.map(([query]) => new PgDialect().sqlToQuery(query).params)

    expect(await run(null, { officialVersion: 7 })).toBe(doc)
    await run(7, { officialVersion: 8 })
    // Nothing moved.
    await run(8, { title: 'New title' })
    await run(8, { officialVersion: 8 })
    await run(8, { officialVersion: null })
    // Each version is also recorded under its parent (issue 1299, R1).
    const under = (id: number) => `${parent}:1:${versions}:${id}`
    expect(recorded()).toEqual([
      [`${versions}:7`, under(7)],
      [`${versions}:8`, under(8), `${versions}:7`, under(7)],
    ])
  },
)
