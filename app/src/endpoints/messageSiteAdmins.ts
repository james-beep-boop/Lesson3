/**
 * POST /api/messages/to-site-administrators   body: { body: string }
 *
 * **Message the Site Administrator** on What do you teach? (#856): a teacher whose subject or grade
 * is not on the list writes a short note, and it goes as one Message to every Site Administrator.
 *
 * Payload gap: the default `POST /api/messages` sends to one recipient the caller names, and a teacher
 * does not know who the Site Administrators are. So the server chooses the recipients, and never takes
 * a list from the caller (any `recipient` field in the body is ignored).
 *
 * Each Message is still created through the collection with the caller's `req`, as the lesson page's
 * Request editing access does: the collection hook stamps the sender from the session, applies the
 * length rule and spends the caller's daily `message` budget, one unit per Message. All Messages are
 * sent in one transaction, so a limit reached part-way sends none.
 */
import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'

import { staffUser } from '../access'
import { json, readJsonBody } from './respond'

/** A 5000-character note is at most ~20 KB of UTF-8; the rest is JSON framing. */
const MAX_BODY_BYTES = 32 * 1024

export const messageSiteAdminsEndpoint: Endpoint = {
  path: '/to-site-administrators',
  method: 'post',
  handler: async (req: PayloadRequest): Promise<Response> => {
    const user = staffUser(req.user)
    if (!user) throw new APIError('Unauthorized', 401)
    const input = await readJsonBody<{ body?: unknown }>(req, MAX_BODY_BYTES)
    const body = typeof input?.body === 'string' ? input.body.trim() : ''
    if (!body) throw new APIError('Write a message first.', 400)

    const shouldCommit = await initTransaction(req)
    try {
      const { docs: siteAdmins } = await req.payload.find({
        collection: 'users',
        where: { and: [{ roles: { contains: 'siteAdmin' } }, { id: { not_equals: user.id } }] },
        // Every Site Administrator, however many: a page limit would report success after silently
        // leaving some out. Each one costs a unit of the daily budget, which bounds the sends anyway.
        pagination: false,
        depth: 0,
        overrideAccess: true,
        req,
      })
      if (!siteAdmins.length) {
        throw new APIError('No Site Administrator is available to receive the message.', 503)
      }
      for (const admin of siteAdmins) {
        await req.payload.create({
          collection: 'messages',
          data: { recipient: admin.id, body } as never,
          depth: 0,
          overrideAccess: false,
          req,
        })
      }
      if (shouldCommit) await commitTransaction(req)
      return json({ sent: siteAdmins.length })
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  },
}
