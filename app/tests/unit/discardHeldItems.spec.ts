import { sql } from '@payloadcms/db-postgres'
import { expect, it, vi } from 'vitest'

import { discardHeldItems, discardHoldOf } from '@/lib/deletedItems'
import { renderSql } from '../helpers/renderSql'

const fakeDb = () => ({ execute: vi.fn(async (_query: unknown) => ({ rows: [{ count: '2' }] })) })

it('deletes holds and queues their files in one statement, so the cleanup job never sees half', async () => {
  const db = fakeDb()
  expect(await discardHeldItems(db, sql`subject_grade IN (${7})`)).toBe(2)
  expect(db.execute).toHaveBeenCalledTimes(1)
  const { text, params } = renderSql(db.execute.mock.calls[0][0])
  expect(text).toContain('DELETE FROM recently_deleted WHERE subject_grade IN (')
  expect(text).toContain('INSERT INTO recently_deleted_file_cleanup')
  expect(params).toEqual([7])
})

it('finds the hold of one record by its kind and ID, never by its grade', async () => {
  const drizzle = fakeDb()
  await discardHoldOf({ db: { drizzle } } as never, 'lesson-plans', 7)
  const { text } = renderSql(drizzle.execute.mock.calls[0][0])
  expect(text).toMatch(/DELETE FROM recently_deleted WHERE kind = .*->> 'id' = /)
  expect(text).not.toContain('subject_grade')
})
