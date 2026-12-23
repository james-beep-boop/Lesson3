import type { CollectionBeforeDeleteHook, PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { SubjectGrade } from '@/collections/SubjectGrade'
import { deletedItemsRetentionDays } from '@/lib/deletedItemsRetention'
import { renderSql } from '../helpers/renderSql'

/**
 * Issue 1183: the guard asks Recently deleted before a subject-grade goes. The query itself runs
 * against Postgres in `tests/int/recentlyDeleted.int.spec.ts`; this pins the order and the message.
 */
const guard = SubjectGrade.hooks!.beforeDelete![0]

function deleteGrade(
  held: { count: string; latest: string | Date | null },
  counts: Record<string, number> = {},
) {
  const steps: string[] = []
  const execute = vi.fn(async (query: unknown) => {
    const { text, params } = renderSql(query)
    if (!text.includes('recently_deleted')) {
      steps.push('lock')
      return { rows: [] }
    }
    steps.push('held')
    expect(params).toContain(7)
    return { rows: [held] }
  })
  const req = {
    transactionID: 'tx',
    payload: {
      db: { sessions: { tx: { db: { execute } } } },
      count: async ({ collection }: { collection: string }) => {
        steps.push(collection)
        return { totalDocs: counts[collection] ?? 0 }
      },
      find: async () => {
        steps.push('assignments')
        return { docs: [], hasNextPage: false }
      },
    },
  } as unknown as PayloadRequest
  const args = { id: 7, req } as Parameters<CollectionBeforeDeleteHook>[0]
  return { steps, done: Promise.resolve(guard(args)) }
}

// The last day is `latest` plus the retention period, in Kenya: 22:30 UTC is already the next day there.
const latest = new Date(Date.UTC(2027, 0, 21 - deletedItemsRetentionDays, 22, 30))

describe('deleting a subject-grade that Recently deleted still holds items for', () => {
  it('refuses with 409 and the last day, after the other counts and inside the lock', async () => {
    const { steps, done } = deleteGrade({ count: '3', latest: latest.toISOString() })
    await expect(done).rejects.toMatchObject({
      status: 409,
      message:
        '3 deleted items for this subject and grade can still be restored from Manage → Recently deleted, until 22 Jan 2027. Restore them, or delete this subject and grade after that date.',
    })
    expect(steps).toEqual(['lock', 'lesson-plans', 'lesson-bundle-versions', 'held'])
  })

  it('says "it" for one item', async () => {
    await expect(deleteGrade({ count: '1', latest }).done).rejects.toMatchObject({
      status: 409,
      message:
        '1 deleted item for this subject and grade can still be restored from Manage → Recently deleted, until 22 Jan 2027. Restore it, or delete this subject and grade after that date.',
    })
  })

  it('still names the lesson plans first', async () => {
    const { steps, done } = deleteGrade({ count: '3', latest }, { 'lesson-plans': 2 })
    await expect(done).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('2 lesson plan(s) still use this subject grade'),
    })
    expect(steps).not.toContain('held')
  })

  it('goes on when nothing can be restored', async () => {
    const { steps, done } = deleteGrade({ count: '0', latest: null })
    await expect(done).resolves.toBeUndefined()
    expect(steps.at(-1)).toBe('assignments')
  })
})
