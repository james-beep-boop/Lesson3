import { sql } from '@payloadcms/db-postgres'
import type { PayloadRequest } from 'payload'

import { isSiteAdmin } from '../access'
import type { User } from '../payload-types'
import { rowsOf, txDb, type TxSource } from './txDb'

export type PendingAccount = Pick<User, 'id' | 'name' | 'email' | 'createdAt'>

/**
 * The Site Administrator's queue includes both false and NULL, as does the Users search filter.
 */
export async function listAwaitingApproval(req: PayloadRequest): Promise<PendingAccount[]> {
  if (!isSiteAdmin(req.user as User | null)) return []
  const { docs } = await req.payload.find({
    collection: 'users',
    where: { or: [{ _verified: { equals: false } }, { _verified: { exists: false } }] },
    select: { name: true, email: true, createdAt: true },
    sort: ['createdAt', 'id'],
    pagination: false,
    depth: 0,
    overrideAccess: false,
    req,
  })
  return docs
}

/** A count without identities, for the Site Administrator's Manage badge. */
export async function countAwaitingApproval(req: TxSource): Promise<number> {
  const db = await txDb(req)
  const count = Number(
    rowsOf(
      await db.execute(sql`SELECT COUNT(*)::int AS count FROM users WHERE _verified IS NOT TRUE`),
    )[0]?.count ?? 0,
  )
  return Number.isSafeInteger(count) && count > 0 ? count : 0
}
