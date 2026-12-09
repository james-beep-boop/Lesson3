import { sql } from '@payloadcms/db-postgres'
import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
} from 'payload'

import { canUseRecentlyDeleted, listDeletedItems } from '../lib/deletedItems'
import { restoreDeletedItem } from '../lib/restoreDeletedItem'
import { poolDb, rowsOf } from '../lib/txDb'
import { json, refreshCaller } from './respond'

const privateResponse = { 'Cache-Control': 'private, no-store' }

export const recentlyDeletedEndpoints: Endpoint[] = [
  {
    path: '/recently-deleted',
    method: 'get',
    handler: async (req) => {
      const user = await refreshCaller(req)
      if (!canUseRecentlyDeleted(user))
        throw new APIError('You do not have access to Recently deleted.', 403)
      return json({ items: await listDeletedItems(req) }, 200, privateResponse)
    },
  },
  {
    path: '/recently-deleted/:id/restore',
    method: 'post',
    handler: async (req) => {
      const user = await refreshCaller(req)
      if (!canUseRecentlyDeleted(user))
        throw new APIError('You do not have access to Recently deleted.', 403)
      const id = req.routeParams?.id
      if (typeof id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id))
        throw new APIError('This deleted item is no longer available.', 404)

      const shouldCommit = await initTransaction(req)
      try {
        await restoreDeletedItem(req, id)
        if (shouldCommit) {
          await commitTransaction(req)
          // The Payload adapter can resolve a failed COMMIT. A hold still present proves the
          // transaction did not complete, so the client must keep it available for retry.
          const db = poolDb(req.payload)
          const stillHeld = rowsOf(
            await db.execute(sql`SELECT id FROM recently_deleted WHERE id = ${id}`),
          )
          if (stillHeld.length)
            throw new APIError('The restore did not finish. Try again.', 503, null, true)
        }
        return json({ ok: true }, 200, privateResponse)
      } catch (error) {
        await killTransaction(req)
        throw error
      }
    },
  },
]
