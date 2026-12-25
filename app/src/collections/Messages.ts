import type {
  Access,
  CollectionAfterChangeHook,
  CollectionBeforeDeleteHook,
  CollectionBeforeValidateHook,
  CollectionConfig,
  Where,
} from 'payload'
import { APIError } from 'payload'

import { originInstallationField, worldwideIdField } from '../fields/identity'

import { consumeRateLimit } from '../lib/rateLimit'
import { enqueueDetached } from '../lib/enqueue'
import { validateContextLink } from '../hooks/messageReference'
export { validateContextLink } from '../hooks/messageReference'
import { relId } from '../lib/relId'
import { isStaffUser, staffUser } from '../access'
import { MAX_MESSAGE_LENGTH } from '../lib/messageText'
import { MESSAGE_PING_SLUG, type MessagePingInput } from '../jobs/messagePing'
import { markMessagesReadEndpoint } from '../endpoints/markMessagesRead'
import { messageSiteAdminsEndpoint } from '../endpoints/messageSiteAdmins'

/**
 * Internal messaging (SPEC §10) — any user may message any user. Flat, no threads: one row per
 * message, `readAt` null = unread. Deliberate shape decisions (DECISIONS 2026-07-02, PR ③ Q&A):
 *
 *  - Created from The App via Payload's default REST (POST /api/messages) — Payload-first, no
 *    custom endpoint. `sender` is STAMPED server-side from the session (same spoof-proofing as
 *    favorites); creation is rate-limited per sender (daily 'message' bucket) in beforeValidate.
 *  - PRIVATE correspondence: read = sender or recipient ONLY — deliberately NO Site Admin
 *    exception (unlike favorites). Ops visibility comes from the ping job rows + structured logs,
 *    not from reading bodies.
 *  - NO update or delete via the API at all. Mark-as-read is a system write (overrideAccess) by
 *    the inbox page when the recipient views their messages; there is no user delete path in this
 *    iteration (flat single-row model means delete-for-one would delete for both).
 *  - Notification = in-app unread badge + a CONTENT-FREE email ping (afterChange → Jobs Queue),
 *    sent only when the recipient had zero other unread messages (a burst of messages while they
 *    are away emails once, not N times) and bounded per recipient by 'messagePingRecipient'.
 *
 * Parent deletions: sender/recipient are required (NOT NULL cols with ON DELETE SET NULL FKs), so
 * user deletion must cascade-delete their messages first — same 23502 trap as favorites. The
 * optional lessonPlan/version/deckVersion links are nullable. The saved version label survives their
 * FK clearing.
 */

/** Sender or recipient only — messages are private (no Site Admin read; see header comment). */
const senderOrRecipient: Access = ({ req: { user } }) => {
  const u = staffUser(user)
  if (!u) return false
  const ownRows: Where = { or: [{ sender: { equals: u.id } }, { recipient: { equals: u.id } }] }
  return ownRows
}

/** Stamp `sender` from the session on authenticated creates (spoofed ids overridden) and spend the
 *  sender's daily message budget. System paths (overrideAccess, no `req.user` — fixtures, tests)
 *  supply `sender` explicitly and are not rate-limited. beforeValidate, so a REST POST that omits
 *  `sender` still passes the required-field check. */
const stampSenderAndRateLimit: CollectionBeforeValidateHook = async ({ data, operation, req }) => {
  if (operation !== 'create' || !req.user) return data
  if (typeof data?.body === 'string' && data.body.length > MAX_MESSAGE_LENGTH) {
    throw new APIError(`Message must be at most ${MAX_MESSAGE_LENGTH} characters.`, 400)
  }
  const { ok, retryAfterSec } = await consumeRateLimit(req, 'message', String(req.user.id))
  if (!ok) {
    throw new APIError(
      `Daily message limit reached — please wait ${retryAfterSec}s and try again.`,
      429,
    )
  }
  return { ...data, sender: req.user.id }
}

/** afterChange (create): enqueue the content-free email ping for the recipient — but only when
 *  this message is their ONLY unread one (zero-unread gate), and only within the per-recipient
 *  daily ping budget. Both gates SKIP the ping, never fail the message — and neither can the enqueue,
 *  which runs outside the create's transaction via `enqueueDetached` (L3-03; mechanism and the
 *  orphan trade are documented once in `lib/enqueue.ts`). */
const notifyRecipient: CollectionAfterChangeHook = async ({ doc, operation, req }) => {
  if (operation !== 'create') return
  const recipientId = relId(doc.recipient)
  const senderId = relId(doc.sender)
  if (recipientId == null) return

  const otherUnread = await req.payload.count({
    collection: 'messages',
    where: {
      and: [
        { recipient: { equals: recipientId } },
        { readAt: { exists: false } },
        { id: { not_equals: doc.id } },
      ],
    },
    overrideAccess: true,
    req,
  })
  if (otherUnread.totalDocs > 0) return

  const { ok } = await consumeRateLimit(req, 'messagePingRecipient', String(recipientId))
  if (!ok) {
    req.payload.logger.info(
      { messageId: doc.id, recipientUserId: recipientId, senderUserId: senderId },
      'messagePing skipped: recipient daily ping limit reached',
    )
    return
  }

  const input: MessagePingInput = {
    messageId: Number(doc.id),
    recipientUserId: recipientId,
    // Egress attribution (the email-hardening rule): the sender id lives on the retained
    // payload-jobs row and in the task's logs, even though the email itself names nobody.
    senderUserId: senderId ?? 0,
  }
  // Best-effort by contract: the reliable delivery path is the in-app message row, so a failure to
  // ENQUEUE the ping must never fail the create. `enqueueDetached` is what makes that TRUE rather
  // than merely intended — it keeps the job insert off this create's transaction, so a failed insert
  // cannot abort the transaction and have the catch below quietly turn the commit into a rollback.
  // Full mechanism, and the orphan trade it buys, in `lib/enqueue.ts` (L3-03, 2026-07-21).
  try {
    await enqueueDetached(req.payload, { task: MESSAGE_PING_SLUG, input })
  } catch (err) {
    req.payload.logger.error(
      { err, messageId: doc.id, recipientUserId: recipientId, senderUserId: senderId },
      'messagePing enqueue failed (message delivered; ping skipped)',
    )
  }
}

/** beforeDelete on `users`: a user's messages (sent AND received) go with them — required rels
 *  mean NOT NULL columns, so leaving rows behind 23502s (see collections/Favorites). */
export const cascadeDeleteUserMessages: CollectionBeforeDeleteHook = async ({ id, req }) => {
  await req.payload.delete({
    collection: 'messages',
    where: { or: [{ sender: { equals: id } }, { recipient: { equals: id } }] },
    overrideAccess: true,
    req,
  })
}

export const Messages: CollectionConfig = {
  slug: 'messages',
  // No native editing locks: no Take over UI here, so a lock could only block App actions
  // (DECISIONS 2026-10-24 "Native document locks"; access/lockedDocuments.ts).
  lockDocuments: false,
  admin: {
    hidden: true,
  },
  access: {
    read: senderOrRecipient,
    create: ({ req: { user } }) => isStaffUser(user),
    update: () => false,
    delete: () => false,
  },
  hooks: {
    beforeValidate: [stampSenderAndRateLimit, validateContextLink],
    afterChange: [notifyRecipient],
  },
  endpoints: [
    // POST /:? — mark-read is a state-changing POST (not the former GET-render write), CSRF-safe by
    // the SameSite=Lax cookie; scoped server-side to the caller's own messages. See markMessagesRead.
    markMessagesReadEndpoint,
    // What do you teach?'s Message the Site Administrator: the server picks the recipients (#856).
    messageSiteAdminsEndpoint,
  ],
  fields: [
    // Worldwide identity (2026-10-29, `fields/identity.ts`): what a future cross-school sync names
    // this row by, and the installation that wrote it. Readable with the row; no caller sets either.
    worldwideIdField(),
    originInstallationField(),
    {
      name: 'sender',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
    {
      name: 'recipient',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
    {
      // Plain text, same grammar as everywhere else (no inline markup); rendered as text, never
      // HTML. The cap bounds storage and the inbox render, not expression — it's a note, not a doc.
      name: 'body',
      type: 'textarea',
      required: true,
      // One limit for every message, the upload summary included (operator decision 2026-10-27):
      // the summary lists what fits and ends "…and N more" (`ingest/releaseMessages.ts`).
      maxLength: MAX_MESSAGE_LENGTH,
    },
    {
      // Optional context links ("about this lesson"). Nullable FKs: deleting the plan/version
      // clears the link (SET NULL), the message itself survives.
      name: 'lessonPlan',
      type: 'relationship',
      relationTo: 'lesson-plans',
    },
    {
      name: 'version',
      type: 'relationship',
      relationTo: 'lesson-bundle-versions',
      maxDepth: 0,
    },
    {
      // Or a presentation version instead (issue 654): a message references at most one of the two.
      // Its `lessonPlan` and `versionLabel` are set from it on the server (hooks/messageReference.ts).
      name: 'deckVersion',
      type: 'relationship',
      relationTo: 'deck-versions',
      maxDepth: 0,
    },
    {
      // Present only for a specific version, and survives that version's nullable FK being cleared.
      name: 'versionLabel',
      type: 'text',
      access: { create: () => false, update: () => false },
    },
    {
      // Request input only: the server verifies the caller is this message's recipient.
      name: 'replyTo',
      type: 'number',
      virtual: true,
    },
    {
      // null = unread. Client creates must not spoof a read receipt; only system writes may set it.
      name: 'readAt',
      type: 'date',
      access: { create: () => false, update: () => false },
    },
  ],
}
