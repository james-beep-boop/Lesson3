/**
 * Manage → Replaced plans and presentations (issue 770). Site administrators only.
 *
 * | Route                                          | Does                                   |
 * |------------------------------------------------|----------------------------------------|
 * | GET  /api/replaced-items                        | the list                               |
 * | POST /api/replaced-items/delete                | Delete selected replaced versions      |
 * | POST /api/replaced-items/empty                 | Delete every replaced version          |
 *
 * | Case                                             | Status |
 * |--------------------------------------------------|--------|
 * | not signed in                                    | 401    |
 * | not a Site administrator                         | 403    |
 * | unknown id or a version that is not replaced     | 404    |
 * | missing password or invalid selection            | 400    |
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

import {
  deleteReplaced,
  listReplacedItems,
  replacedKinds,
  type ReplacedKind,
} from '../lib/replacedItems'
import { MAX_REPLACED_DELETE_ITEMS } from '../lib/replacedItemsLimits'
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
const notFound = () =>
  new APIError(
    'A selected replaced version is no longer here. Open this page again to refresh the list.',
    404,
  )
const MAX_PASSWORD_LENGTH = 1024
// Room for each kind and ID (under 60 bytes per entry), plus the password and JSON overhead.
const MAX_DELETE_BODY_BYTES = MAX_REPLACED_DELETE_ITEMS * 60 + 8 * 1024

/** Who may use the list: decided before any read. */
async function siteAdminOnly(req: PayloadRequest) {
  assertSiteAdmin(req)
  await reassertSiteAdmin(req)
}

async function confirmPassword(req: PayloadRequest, password: unknown) {
  if (typeof password !== 'string' || !password.trim() || password.length > MAX_PASSWORD_LENGTH)
    throw new APIError('Enter your current password to delete replaced versions.', 400)
  await reauthenticate(req, password)
}

function selectedIds(items: unknown) {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_REPLACED_DELETE_ITEMS)
    throw new APIError(
      `Choose between 1 and ${MAX_REPLACED_DELETE_ITEMS} replaced versions to delete.`,
      400,
    )
  const byKind = new Map<ReplacedKind, Set<number>>()
  for (const item of items as ({ kind?: unknown; id?: unknown } | null)[]) {
    const kind = replacedKinds.find((value) => value === item?.kind)
    const id = typeof item?.id === 'number' ? relId(item.id) : null
    if (!kind || id === null) throw new APIError('Select valid replaced versions to delete.', 400)
    const ids = byKind.get(kind) ?? new Set<number>()
    if (ids.has(id)) throw new APIError('Select each replaced version only once.', 400)
    ids.add(id)
    byKind.set(kind, ids)
  }
  return byKind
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
    path: '/replaced-items/delete',
    method: 'post',
    handler: async (req) => {
      await siteAdminOnly(req)
      // The native bulk delete has no password confirmation or mixed-collection selection.
      const body = await readJsonBody<{ password?: unknown; items?: unknown }>(
        req,
        MAX_DELETE_BODY_BYTES,
      )
      const byKind = selectedIds(body?.items)
      await confirmPassword(req, body?.password)
      const deleted = await inTransaction(req, async () => {
        let count = 0
        for (const kind of replacedKinds) {
          const ids = byKind.get(kind)
          if (!ids) continue
          const removed = await deleteReplaced(req, kind, { id: { in: [...ids] } })
          if (removed !== ids.size) throw notFound()
          count += removed
        }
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
      const body = await readJsonBody<{ password?: unknown }>(req, MAX_CONTROL_BODY_BYTES)
      await confirmPassword(req, body?.password)
      const deleted = await inTransaction(req, async () => {
        let count = 0
        for (const kind of replacedKinds) count += await deleteReplaced(req, kind)
        return count
      })
      return json({ ok: true, deleted }, 200, privateResponse)
    },
  },
]
