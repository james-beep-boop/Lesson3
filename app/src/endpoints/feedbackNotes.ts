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
import { APIError, type Endpoint } from 'payload'

import { staffUser } from '../access'
import { createFeedbackNote, deleteFeedbackNote } from '../lib/feedbackNotes'
import { routeId } from './moderate'
import { json, MAX_CONTROL_BODY_BYTES, readJsonBody } from './respond'

export const createNoteEndpoint: Endpoint = {
  path: '/',
  method: 'post',
  handler: async (req) => {
    const user = staffUser(req.user)
    if (!user) throw new APIError('Unauthorized', 401)
    const body = await readJsonBody<Record<string, unknown>>(req, MAX_CONTROL_BODY_BYTES)
    const { note, created } = await createFeedbackNote(req, user, body ?? {}, 'maandalio')
    return json({ doc: note }, created ? 201 : 200)
  },
}

export const deleteNoteEndpoint: Endpoint = {
  path: '/:id',
  method: 'delete',
  handler: async (req) => {
    const user = staffUser(req.user)
    if (!user) throw new APIError('Unauthorized', 401)
    await deleteFeedbackNote(req, user, routeId(req))
    return json({ ok: true })
  },
}
