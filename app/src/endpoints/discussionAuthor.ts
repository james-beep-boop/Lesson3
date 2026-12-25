/**
 * An author's own forum post (issue 1235, SPEC "Discussions"): fix it for 15 minutes, or withdraw it at
 * any time.
 *
 *   POST /api/discussion-topics/:id/edit        { title, body, expectedEditedAt }   the author, forum ON
 *   POST /api/discussion-replies/:id/edit       { body, expectedEditedAt }          the author, forum ON
 *   POST /api/discussion-topics/:id/withdraw    {}                                  the author, forum ON
 *   POST /api/discussion-replies/:id/withdraw   {}                                  the author, forum ON
 *
 * A Site Administrator has no exception: on other people's posts they redact (discussionActions.ts).
 *
 * ⚑ ENDPOINTS, NOT PAYLOAD'S UPDATE (the Payload-first rule's named gap). Update access would open every
 * unguarded field of the post to its author, and `payload.update` writes the whole document back over a
 * concurrent reply's `lastSeq`. Like redaction, each write is one SQL update that sets only its own
 * columns, so REST updates stay closed and `rejectContentEdits` needs no exception. The post is locked
 * before it is read, so an edit cannot put back text that was removed while it waited.
 *
 * `expectedEditedAt` is the post's `editedAt` when the author opened it (null: never edited). An edit
 * writes the whole text, so one opened before another edit was saved would undo that edit: it is refused.
 * `updatedAt` cannot do this, because every reply moves its topic's.
 */
import { sql } from '@payloadcms/db-postgres'
import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { isStaffUser } from '../access'
import { MAX_BODY_LENGTH, MAX_TITLE_LENGTH, postTextProblem } from '../lib/discussions'
import { editMsLeft } from '../lib/discussionText'
import { relId } from '../lib/relId'
import { rowsOf, type DrizzleHandle } from '../lib/txDb'
import { uncountPost } from '../lib/usageCounts'
import { requireForumOn } from './discussionActions'
import { routeId, writeAsAuthor, type ModerationTarget } from './moderate'
import { hasJsonContentType, isSameOriginRequest, json, readJsonBody } from './respond'

type PostTable = ModerationTarget['table']

/** The longest title and post, with every character written as a six-byte JSON escape. */
const MAX_EDIT_BODY_BYTES = 6 * (MAX_TITLE_LENGTH + MAX_BODY_LENGTH) + 1024

interface OwnPost {
  createdMs: number
  /** The administrator removed some of it, and all of it. A topic's title and text are two parts. */
  redacted: boolean
  fullyRedacted: boolean
  withdrawn: boolean
  /** When it was last edited, in milliseconds. */
  editedMs: number | null
  /** The usage count row it was added to; null when it was not counted. */
  usageKey: string | null
}

/** The locked post, or 404 when it is gone and 403 when the caller did not write it. */
async function readOwnPost(
  db: DrizzleHandle,
  { table, id }: ModerationTarget,
  callerId: number,
): Promise<OwnPost> {
  const isTopic = table === 'discussion_topics'
  const [row] = rowsOf(
    await db.execute(sql`
      SELECT p."author_id", extract(epoch FROM p."created_at") * 1000 AS "created_ms",
             p."redacted_at" IS NOT NULL AS "body_redacted",
             ${isTopic ? sql`p."title_redacted_at" IS NOT NULL` : sql`p."redacted_at" IS NOT NULL`}
               AS "title_redacted",
             p."withdrawn_at" IS NOT NULL AS "withdrawn",
             extract(epoch FROM p."edited_at") * 1000 AS "edited_ms", p."usage_key"
        FROM ${sql.raw(`"${table}"`)} p
       WHERE p."id" = ${id}`),
  )
  if (!row) throw new APIError('This post no longer exists.', 404)
  if (relId(row.author_id) !== callerId) {
    throw new APIError('Only the author can change this post.', 403)
  }
  return {
    createdMs: Number(row.created_ms),
    redacted: row.body_redacted === true || row.title_redacted === true,
    fullyRedacted: row.body_redacted === true && row.title_redacted === true,
    withdrawn: row.withdrawn === true,
    editedMs: row.edited_ms == null ? null : Number(row.edited_ms),
    usageKey: row.usage_key == null ? null : String(row.usage_key),
  }
}

/**
 * 401 signed out or not staff; 403 for a browser on another site, or while the forum is off; 400 for a
 * bad id or a request that is not JSON. A school server's CSRF list is empty by default, and a page on
 * another port of the same host still sends the sign-in cookie.
 */
async function openTarget(req: PayloadRequest, table: PostTable): Promise<ModerationTarget> {
  if (!isStaffUser(req.user)) throw new APIError('Unauthorized', 401)
  if (!isSameOriginRequest(req)) {
    throw new APIError('Posts can only be changed from this website.', 403)
  }
  await requireForumOn(req)
  if (!hasJsonContentType(req.headers)) throw new APIError('Expected a JSON request.', 400)
  return { table, id: routeId(req) }
}

/** `expectedEditedAt` in milliseconds, or null for a post never edited. 400 when it was not sent. */
function expectedEditedMs(value: unknown): number | null {
  if (value === null) return null
  const ms = typeof value === 'string' ? Date.parse(value) : NaN
  if (Number.isNaN(ms)) throw new APIError('Reload this page before you edit.', 400)
  return ms
}

const editEndpoint = (table: PostTable): Endpoint => ({
  path: '/:id/edit',
  method: 'post',
  handler: async (req: PayloadRequest): Promise<Response> => {
    const target = await openTarget(req, table)
    const isTopic = table === 'discussion_topics'
    const { title, body, expectedEditedAt } =
      (await readJsonBody<Record<string, unknown>>(req, MAX_EDIT_BODY_BYTES)) ?? {}
    const problem =
      (isTopic ? postTextProblem(title, 'A title', MAX_TITLE_LENGTH) : null) ??
      postTextProblem(body, isTopic ? 'The post' : 'The reply', MAX_BODY_LENGTH)
    if (problem) throw new APIError(problem, 400)
    const expected = expectedEditedMs(expectedEditedAt)

    await writeAsAuthor(req, 'discussion_edited', target, async (db, authorId) => {
      const post = await readOwnPost(db, target, authorId)
      if (post.withdrawn) throw new APIError('You withdrew this post.', 409)
      if (post.redacted) throw new APIError('The administrator removed text from this post.', 409)
      if (editMsLeft(post.createdMs) === 0) {
        throw new APIError('You can edit a post only in the first 15 minutes after posting.', 403)
      }
      if (post.editedMs !== expected) {
        throw new APIError(
          'This was changed after you opened it. Copy your text, close this box, then choose Edit again.',
          409,
        )
      }
      await db.execute(sql`
        UPDATE ${sql.raw(`"${table}"`)}
           SET ${isTopic ? sql`"title" = ${title},` : sql``} "body" = ${body},
               "edited_at" = clock_timestamp(), "updated_at" = clock_timestamp()
         WHERE "id" = ${target.id}`)
      return { ...target }
    })
    return json({ ok: true })
  },
})

const withdrawEndpoint = (table: PostTable): Endpoint => ({
  path: '/:id/withdraw',
  method: 'post',
  handler: async (req: PayloadRequest): Promise<Response> => {
    const target = await openTarget(req, table)
    let post!: OwnPost
    await writeAsAuthor(req, 'discussion_withdrawn', target, async (db, authorId) => {
      post = await readOwnPost(db, target, authorId)
      if (post.withdrawn) throw new APIError('You already withdrew this post.', 409)
      if (post.fullyRedacted) throw new APIError('Already removed by the administrator.', 409)
      await db.execute(sql`
        UPDATE ${sql.raw(`"${table}"`)}
           SET ${table === 'discussion_topics' ? sql`"title" = '',` : sql``} "body" = '',
               "withdrawn_at" = clock_timestamp(), "updated_at" = clock_timestamp()
         WHERE "id" = ${target.id}`)
      return { ...target }
    })
    if (post.usageKey) await uncountPost(req.payload, post.usageKey)
    return json({ ok: true })
  },
})

export const editTopicEndpoint = editEndpoint('discussion_topics')
export const editReplyEndpoint = editEndpoint('discussion_replies')
export const withdrawTopicEndpoint = withdrawEndpoint('discussion_topics')
export const withdrawReplyEndpoint = withdrawEndpoint('discussion_replies')
