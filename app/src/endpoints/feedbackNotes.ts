/**
 * Notes for later (issue 1194, `collections/FeedbackNotes.ts`), for any staff user:
 *
 *   POST   /api/feedback-notes       201 the new note; 200 the saved note when `clientNoteId` repeats
 *   DELETE /api/feedback-notes/:id   200; 404 for anyone else's note, a Site Administrator included
 *
 * ⚑ PAYLOAD GAP: these answer the addresses of Payload's own create and delete (a collection's own
 * endpoints match first). Payload's create cannot answer a repeat with the saved row, and its delete
 * removes the row that has to stay.
 */
import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { staffUser } from '../access'
import { createFeedbackNote, deleteFeedbackNote } from '../lib/feedbackNotes'
import type { User } from '../payload-types'
import { routeId } from './moderate'
import {
  hasJsonContentType,
  isSameOriginRequest,
  json,
  MAX_CONTROL_BODY_BYTES,
  readJsonBody,
} from './respond'

/**
 * The staff user, or 401; 403 for a browser on another site. A school server's CSRF list is empty by
 * default, and a page on another port of the same host still sends the sign-in cookie.
 */
function writer(req: PayloadRequest): User {
  const user = staffUser(req.user)
  if (!user) throw new APIError('Unauthorized', 401)
  if (!isSameOriginRequest(req)) {
    throw new APIError('Notes can only be changed from this website.', 403)
  }
  return user
}

export const createNoteEndpoint: Endpoint = {
  path: '/',
  method: 'post',
  handler: async (req) => {
    const user = writer(req)
    if (!hasJsonContentType(req.headers)) throw new APIError('Expected a JSON request.', 400)
    const body = await readJsonBody<Record<string, unknown>>(req, MAX_CONTROL_BODY_BYTES)
    // 'maandalio' is a stored value; the old word is kept on purpose.
    const { note, created } = await createFeedbackNote(req, user, body ?? {}, 'maandalio')
    return json({ doc: note }, created ? 201 : 200)
  },
}

export const deleteNoteEndpoint: Endpoint = {
  path: '/:id',
  method: 'delete',
  handler: async (req) => {
    const user = writer(req)
    await deleteFeedbackNote(req, user, routeId(req))
    return json({ ok: true })
  },
}
