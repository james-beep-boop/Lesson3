import { sql } from '@payloadcms/db-postgres'
import { pgTable, text } from 'drizzle-orm/pg-core'
import type { CollectionBeforeDeleteHook, PayloadRequest } from 'payload'

import { rowsOf, txDb } from './txDb'

// An internal table keeps exactly the two attribution fields and has no generated API.
export const deletedStaffTable = pgTable('deleted_staff', {
  uid: text('uid').primaryKey(),
  name: text('name').notNull(),
})

// Run after the Users delete hook locks the row. Read the stored name, independent of the
// caller's field selection or a bulk delete's earlier read of the account.
export const keepDeletedStaffName: CollectionBeforeDeleteHook = async ({ id, req }) => {
  const db = await txDb(req, { requireTransaction: true })
  await db.execute(sql`
    INSERT INTO deleted_staff (uid, name)
    SELECT uid, name FROM users WHERE id = ${id}
  `)
}

export async function findDeletedStaff(req: PayloadRequest, uid: string) {
  const db = await txDb(req)
  const [row] = rowsOf(await db.execute(sql`SELECT name FROM deleted_staff WHERE uid = ${uid}`))
  return row ? { id: uid, name: row.name, deleted: true } : null
}
