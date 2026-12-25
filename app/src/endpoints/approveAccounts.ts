import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'

import { lockRows, takeAdvisoryLock } from '../lib/txDb'
import {
  assertSiteAdmin,
  json,
  MAX_CONTROL_BODY_BYTES,
  readJsonBody,
  reassertSiteAdmin,
} from './respond'

export const approveAccountsEndpoint: Endpoint = {
  path: '/approve-accounts',
  method: 'post',
  handler: async (req) => {
    assertSiteAdmin(req)
    const body = await readJsonBody<{ ids?: unknown }>(
      req,
      MAX_CONTROL_BODY_BYTES,
      'Too many accounts to approve together. Select fewer accounts and try again.',
    )
    const ids = body?.ids
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      !ids.every((id) => Number.isInteger(id) && id > 0 && id <= 2147483647)
    ) {
      throw new APIError('Choose the accounts to approve.', 400)
    }
    const uniqueIds: number[] = [...new Set<number>(ids)]

    const shouldCommit = await initTransaction(req)
    try {
      await takeAdvisoryLock(req, 'adminCount')
      await lockRows(req, 'users', uniqueIds)
      await reassertSiteAdmin(req)
      await approveLockedAccounts(req, uniqueIds)
      if (shouldCommit) await commitTransaction(req)
      return json({ ok: true })
    } catch (err) {
      await killTransaction(req)
      throw err
    }
  },
}

/** The caller is a fresh Site Administrator and holds locks on the accounts. */
export async function approveLockedAccounts(req: PayloadRequest, ids: number[]) {
  if (!ids.length) return
  const { docs } = await req.payload.find({
    collection: 'users',
    where: { id: { in: ids } },
    select: { _verified: true },
    pagination: false,
    depth: 0,
    overrideAccess: false,
    req,
  })
  if (docs.length !== ids.length) {
    throw new APIError('An account could not be found. Review the list and try again.', 404)
  }

  // Use the same access checks and verification update as Approve in the Accounts directory.
  // A teacher who confirmed by email while the list was open already has the intended status.
  for (const user of docs) {
    if (user._verified) continue
    await req.payload.update({
      collection: 'users',
      id: user.id,
      data: { _verified: true },
      depth: 0,
      overrideAccess: false,
      req,
    })
  }
}
