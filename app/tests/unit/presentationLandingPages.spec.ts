/**
 * `planVersionWithPresentation` reads a plan's versions newest first, a page at a time (issue 963).
 * Each page must continue after the last row read, not at an offset: when a version above the match
 * is deleted (or one is added) between pages, an offset page would skip the match and the lesson page
 * would say the presentation is unavailable.
 *
 * Fully faked `payload` (no DB, no Payload boot), so it runs in `test:unit`. The fake applies the
 * `where`, sort, limit and page the way the database does, for the operators this lookup uses. The
 * same lookup against a real database is in `tests/int/narrowVersionReads.int.spec.ts`.
 */
import { describe, expect, it } from 'vitest'

import { presentationFavoriteRow } from '../../src/lib/personalFavorites.js'
import {
  findPresentationLesson,
  planVersionWithPresentation,
} from '../../src/lib/presentationLanding.js'

type Row = {
  id: number
  createdAt: string
  semver: string
  meta: { substrand_id: string }
  lessons: { id: string; number: number }[]
}
type Where = Record<string, unknown>

const PLAN = 7
const DECK = { id: 70, lessonPlan: PLAN, substrandId: '1.1', lessonNumber: 3, lessonKey: null }

/** `count` versions, oldest first; only `matchAt` (0 = newest) has lesson 3. Ids rise with age. */
function versions(count: number, matchAt: number, sameTime = false): Row[] {
  return Array.from({ length: count }, (_, i) => {
    const age = count - 1 - i // position from the newest
    return {
      id: 100 + i,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, sameTime ? 0 : i)).toISOString(),
      semver: `1.0.${i}`,
      meta: { substrand_id: '1.1' },
      lessons: Array.from({ length: age === matchAt ? 3 : 1 }, (_, n) => ({
        id: `l${n}`,
        number: n + 1,
      })),
    }
  })
}

function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'and') return (cond as Where[]).every((w) => matches(row, w))
    if (key === 'or') return (cond as Where[]).some((w) => matches(row, w))
    const value = key === 'lessonPlan' ? PLAN : row[key as 'id' | 'createdAt']
    const ops = cond as { equals?: unknown; less_than?: string | number }
    if ('equals' in ops) return value === ops.equals
    if ('less_than' in ops) return value < ops.less_than!
    throw new Error(`fake find: unknown condition ${JSON.stringify(cond)}`)
  })
}

/** A payload whose `find` serves `rows`, calling `between(call)` after each page is returned. */
function fakePayload(rows: Row[], between: (call: number) => void) {
  let calls = 0
  return {
    findByID: async () => DECK,
    find: async (args: { where: Where; limit: number; page?: number; sort: string[] }) => {
      expect(args.sort).toEqual(['-createdAt', '-id'])
      const sorted = rows
        .filter((row) => matches(row, args.where))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
      const start = ((args.page ?? 1) - 1) * args.limit
      const docs = sorted.slice(start, start + args.limit)
      between(++calls)
      return { docs, hasNextPage: start + args.limit < sorted.length }
    },
  } as never
}

const find = (payload: never) =>
  planVersionWithPresentation(payload, { user: { id: 1 } as never, planId: PLAN, deckId: DECK.id })

/** Remove the versions at these positions from the newest, as they stood before the lookup. */
const deleting = (rows: Row[], positions: number[]) => {
  const newestFirst = [...rows].reverse()
  const ids = new Set(positions.map((p) => newestFirst[p].id))
  return () => {
    for (let i = rows.length - 1; i >= 0; i--) if (ids.has(rows[i].id)) rows.splice(i, 1)
  }
}

describe('reading a plan’s versions a page at a time', () => {
  it('links a favourite to the retained lesson when the Official plan lacks it', async () => {
    const rows = versions(2, 1)
    const match = await findPresentationLesson(
      fakePayload(rows, () => {}),
      { id: 1 } as never,
      PLAN,
      DECK,
    )
    expect(match?.version.id).toBe(rows[0].id)
    const row = presentationFavoriteRow(
      {
        id: PLAN,
        subjectName: 'Biology',
        grade: 10,
        substrandId: DECK.substrandId,
        substrandName: 'Cells',
        strandName: 'Science',
        lessonCount: 3,
      },
      { title: 'Microscopes', lessonNumber: match!.lessonNumber, officialVersion: 11 },
      { id: 8, versionId: 11, semver: '1.0.4' },
      match!.version.id,
    )
    expect(row.href).toBe('/lessons/7?version=100&presentation=11#lesson-3')
    expect(row.pinnedSemver).toBeUndefined()
  })

  it.each([
    ['one version above it', 20, [0]],
    ['one version just above it', 20, [19]],
    ['several versions above it', 25, [0, 5, 10]],
    ['a whole page above it', 45, Array.from({ length: 20 }, (_, i) => i)],
  ])('finds the match when %s is deleted after the first page', async (_label, matchAt, gone) => {
    const rows = versions(60, matchAt)
    const match = [...rows].reverse()[matchAt]
    const remove = deleting(rows, gone)
    const payload = fakePayload(rows, (call) => call === 1 && remove())
    expect(await find(payload)).toEqual({
      versionId: match.id,
      semver: match.semver,
      lessonNumber: 3,
    })
  })

  it('finds the match when a newer version is added after the first page', async () => {
    const rows = versions(30, 20)
    const match = [...rows].reverse()[20]
    const payload = fakePayload(rows, (call) => {
      if (call === 1) rows.push({ ...rows[0], id: 999, createdAt: '2026-06-01T00:00:00.000Z' })
    })
    expect(await find(payload)).toMatchObject({ versionId: match.id })
  })

  it('splits versions saved at the same moment by id, without skipping one', async () => {
    const rows = versions(30, 20, true)
    const match = [...rows].reverse()[20]
    const remove = deleting(rows, [3])
    expect(await find(fakePayload(rows, (call) => call === 1 && remove()))).toMatchObject({
      versionId: match.id,
    })
  })

  it('reads every page, and only those, when no version has the lesson', async () => {
    let calls = 0
    const payload = fakePayload(versions(45, -1), (call) => (calls = call))
    expect(await find(payload)).toBeNull()
    expect(calls).toBe(3)
  })
})
