import { sql } from '@payloadcms/db-postgres'
import type { Payload, PayloadRequest } from 'payload'

import { isSiteAdmin, staffUser } from '../access'
import type { User } from '../payload-types'
import { pendingRequestsWhere } from './editingAccessRequests'
import { rowsOf, txDb, type TxSource } from './txDb'

export type PendingAccount = Pick<User, 'id' | 'name' | 'email' | 'createdAt'>

/**
 * The Site Administrator's queue includes both false and NULL, as does the Users search filter.
 */
export async function listAwaitingApproval(req: PayloadRequest): Promise<PendingAccount[]> {
  if (!isSiteAdmin(staffUser(req.user))) return []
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

/** A count of new accounts without identities. Site Administrators only: the caller checks. */
export async function countAwaitingApproval(req: TxSource): Promise<number> {
  const db = await txDb(req)
  const count = Number(
    rowsOf(
      await db.execute(sql`SELECT COUNT(*)::int AS count FROM users WHERE _verified IS NOT TRUE`),
    )[0]?.count ?? 0,
  )
  return Number.isSafeInteger(count) && count > 0 ? count : 0
}

/**
 * Everything waiting for this administrator, for the Manage badge: new accounts (Site Administrators
 * only) plus the pending editing access requests they may decide (`pendingRequestsWhere`, the same
 * scope as the Pending approvals queue). 0 for anyone who is not an administrator.
 */
export async function countWaitingForApproval(payload: Payload, user: User): Promise<number> {
  const where = pendingRequestsWhere(user)
  if (!where) return 0
  const [accounts, { totalDocs: requests }] = await Promise.all([
    isSiteAdmin(user) ? countAwaitingApproval({ payload }) : 0,
    payload.count({ collection: 'editing-access-requests', where, overrideAccess: true }),
  ])
  return accounts + requests
}
