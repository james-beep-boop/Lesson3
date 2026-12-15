/**
 * The phone check's "what this server has" (issue 900) reads the same items as setup's inventory:
 * current lesson plan and presentation versions, plus supporting documents and pictures. Replaced
 * versions do not count.
 */
import type { Payload } from 'payload'
import { expect, it, vi } from 'vitest'

import { newestMaterialsDate } from '../../src/ingest/schoolSetup/installed'

type Query = { collection: string; where: Record<string, unknown>; sort: string }

/** A fake payload whose newest date per collection and field is given. */
function payloadWith(dates: Record<string, string | undefined>) {
  const find = vi.fn(async ({ collection, sort }: Query) => {
    const field = sort.slice(1)
    const date = dates[`${collection}.${field}`]
    return { docs: date ? [{ [field]: date }] : [] }
  })
  return { payload: { find } as unknown as Payload, find }
}

it('takes the newest date across plans, presentations, supporting documents and pictures', async () => {
  for (const [key, date] of [
    ['lesson-bundle-versions.aresReleaseDate', '2026-12-10'],
    ['lesson-bundle-versions.aresIdentityReleaseDate', '2026-12-11'],
    ['deck-versions.aresReleaseDate', '2026-12-12'],
    // A release with only updated supporting documents (or presentation pictures).
    ['supporting-files.aresReleaseDate', '2026-12-13'],
  ] as const) {
    const { payload } = payloadWith({
      'lesson-bundle-versions.aresReleaseDate': '2026-11-01',
      [key]: date,
    })
    expect(await newestMaterialsDate(payload)).toBe(date)
  }
})

it('skips replaced versions and gives null when nothing has a release date', async () => {
  const { payload, find } = payloadWith({})
  expect(await newestMaterialsDate(payload)).toBeNull()
  const queries = find.mock.calls.map(([query]) => query)
  expect(queries.map(({ collection }) => collection).sort()).toEqual([
    'deck-versions',
    'lesson-bundle-versions',
    'lesson-bundle-versions',
    'supporting-files',
  ])
  for (const { collection, where } of queries) {
    if (collection === 'supporting-files') expect(where.replacedAt).toBeUndefined()
    else expect(where.replacedAt).toEqual({ exists: false })
  }
})
