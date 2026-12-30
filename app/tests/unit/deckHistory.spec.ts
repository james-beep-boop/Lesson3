/**
 * A presentation's Version history list (issue 1424): the presentation editor's More menu and the
 * lesson page's Presentation menu both read it through `findDeckHistory`. A fake Payload returns the
 * rows a real find would, newest first.
 */
import { describe, expect, it, vi } from 'vitest'
import type { Payload } from 'payload'

import { findDeckHistory } from '@/components/LessonControls/deckHistory'
import { deckSeries } from '@/lib/versionSeries'

type Find = Payload['find']
type Args = Parameters<Find>[0]
type FindUser = Args extends { user?: infer U } ? U : never

function fakePayload(docs: unknown[]) {
  const find = vi.fn(async () => ({ docs }) as never)
  return { payload: { find } as unknown as Payload, find }
}

const savedAt = '2026-12-10T08:00:00.000Z'
const version = (overrides: Record<string, unknown>) => ({
  id: 1,
  deck: { id: 5 },
  semver: '1.0.0',
  round: 1,
  replacedAt: null,
  createdAt: savedAt,
  author: { id: 3, name: 'Ada Mwangi' },
  changeTags: [],
  changeNote: null,
  curationApprovedAt: null,
  curationApprovedBy: null,
  ...overrides,
})

const user = { id: 3 } as unknown as FindUser

describe('findDeckHistory', () => {
  it('lists each presentation’s versions as the dialog shows them, with the round note', async () => {
    const { payload, find } = fakePayload([
      version({
        id: 12,
        semver: '1.0.1',
        round: 2,
        author: null,
        changeTags: ['mistake'],
        changeNote: 'Fixed slide 3',
      }),
      version({ id: 11, semver: '1.0.0', round: 1 }),
      version({ id: 21, deck: { id: 6 }, semver: '2.0.0', round: 1, replacedAt: savedAt }),
    ])

    const found = await findDeckHistory(payload, {
      decks: [
        { id: 5, round: 2 },
        { id: 6, round: 1 },
        { id: 7, round: 1 },
      ],
      user,
    })

    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: deckSeries.versions,
        user,
        overrideAccess: false,
        where: { deck: { in: [5, 6, 7] } },
      }),
    )
    expect(found.get(5)).toEqual([
      {
        id: 12,
        semver: '1.0.1',
        createdAt: savedAt,
        note: null,
        savedBy: null,
        reasons: ['Mistake'],
        reasonNote: 'Fixed slide 3',
        curationApprovedAt: null,
        curationApprover: null,
      },
      {
        id: 11,
        semver: '1.0.0',
        createdAt: savedAt,
        note: deckSeries.olderLabel,
        savedBy: 'Ada Mwangi',
        reasons: [],
        reasonNote: null,
        curationApprovedAt: null,
        curationApprover: null,
      },
    ])
    expect(found.get(6)?.[0]).toMatchObject({ id: 21, note: 'Replaced' })
    // A presentation with no readable version has no entry at all.
    expect(found.has(7)).toBe(false)
  })

  it('reads nothing when there is no presentation to read', async () => {
    const { payload, find } = fakePayload([])
    const found = await findDeckHistory(payload, { decks: [], user })
    expect(find).not.toHaveBeenCalled()
    expect(found.size).toBe(0)
  })
})
