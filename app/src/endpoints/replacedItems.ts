/**
 * Manage → Replaced plans and presentations (issue 770). Site administrators only.
 *
 * | Route                                          | Does                                   |
 * |------------------------------------------------|----------------------------------------|
 * | GET  /api/replaced-items                        | the list                               |
 * | POST /api/replaced-items/:kind/:id/delete       | Delete now: one replaced version       |
 * | POST /api/replaced-items/empty                  | Empty: every replaced version          |
 *
 * | Case                                             | Status |
 * |--------------------------------------------------|--------|
 * | not signed in                                    | 401    |
 * | not a Site administrator                         | 403    |
 * | unknown kind or id, or that version not replaced | 404    |
 * | no password                                      | 400    |
 * | wrong password                                   | 401    |
 *
 * Both deletes ask the Site administrator to retype their password (`reauthenticate`, the same check
 * uploads use) before any lock, then delete through the normal delete (`lib/replacedItems.ts`), so
 * each version also sits in Recently deleted. Authorization is re-read inside the transaction.
 */
import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'

import { deleteReplaced, listReplacedItems, replacedKinds } from '../lib/replacedItems'
import { relId } from '../lib/relId'
import { reauthenticate } from './reauthenticate'
import {
  assertSiteAdmin,
  json,
  MAX_CONTROL_BODY_BYTES,
  readJsonBody,
  reassertSiteAdmin,
} from './respond'

const privateResponse = { 'Cache-Control': 'private, no-store' }
const notFound = () => new APIError('This replaced version is no longer here.', 404)
const MAX_PASSWORD_LENGTH = 1024

/** Who may use the list: decided before any read. */
async function siteAdminOnly(req: PayloadRequest) {
  assertSiteAdmin(req)
  await reassertSiteAdmin(req)
}

async function confirmPassword(req: PayloadRequest) {
  const body = await readJsonBody<{ password?: unknown }>(req, MAX_CONTROL_BODY_BYTES)
  const password = body?.password
  if (typeof password !== 'string' || !password.trim() || password.length > MAX_PASSWORD_LENGTH)
    throw new APIError('Enter your current password to delete replaced versions.', 400)
  await reauthenticate(req, password)
}

/** Run a delete in its own transaction, re-checking the caller after any wait. */
async function inTransaction<T>(req: PayloadRequest, run: () => Promise<T>): Promise<T> {
  const shouldCommit = await initTransaction(req)
  try {
    const result = await run()
    await reassertSiteAdmin(req)
    if (shouldCommit) await commitTransaction(req)
    return result
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}

export const replacedItemsEndpoints: Endpoint[] = [
  {
    path: '/replaced-items',
    method: 'get',
    handler: async (req) => {
      await siteAdminOnly(req)
      return json({ items: await listReplacedItems(req) }, 200, privateResponse)
    },
  },
  {
    path: '/replaced-items/:kind/:id/delete',
    method: 'post',
    handler: async (req) => {
      await siteAdminOnly(req)
      const kind = replacedKinds.find((k) => k === req.routeParams?.kind)
      const id = relId(req.routeParams?.id)
      if (!kind || id === null) throw notFound()
      await confirmPassword(req)
      const deleted = await inTransaction(req, async () => {
        const count = await deleteReplaced(req, kind, { id: { equals: id } })
        if (count === 0) throw notFound()
        return count
      })
      return json({ ok: true, deleted }, 200, privateResponse)
    },
  },
  {
    path: '/replaced-items/empty',
    method: 'post',
    handler: async (req) => {
      await siteAdminOnly(req)
      await confirmPassword(req)
      const deleted = await inTransaction(req, async () => {
        let count = 0
        for (const kind of replacedKinds) count += await deleteReplaced(req, kind)
        return count
      })
      return json({ ok: true, deleted }, 200, privateResponse)
    },
  },
]
