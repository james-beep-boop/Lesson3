import {
  APIError,
  type CollectionBeforeDeleteHook,
  type CollectionBeforeOperationHook,
  type CollectionConfig,
} from 'payload'
import { sql } from '@payloadcms/db-postgres'

import { staffUser } from '../access'
import { createNoteEndpoint, deleteNoteEndpoint } from '../endpoints/feedbackNotes'
import { ownNotes, referenceFields } from '../lib/discussions'
import { MAX_NOTE_LENGTH } from '../lib/discussionText'
import { CLASSROOM_APP_NAME, PRODUCT_NAME } from '../lib/productName'
import { txDb } from '../lib/txDb'

/**
 * Signed out → 401 on Payload's own routes too, as on the two endpoints. An access rule can only answer
 * no, which Payload sends as 403, and it cannot throw: Payload also asks it what to show on sign-in.
 */
const requireSignIn: CollectionBeforeOperationHook = ({ overrideAccess, req }) => {
  if (!overrideAccess && !staffUser(req.user)) throw new APIError('Unauthorized', 401)
}

/**
 * Notes for later (issue 1194): a teacher's private quick notes about a slide or a lesson, to finish and
 * post to Discussions when there is time. Private to the owner, never published by themselves and never
 * counted, neither in Most discussed nor in the usage counts.
 *
 * Every write goes through `lib/feedbackNotes.ts`, or `markNotePosted` (hooks/discussions.ts) when a
 * topic is posted from the note, so Payload's own create, update and delete are closed to everyone. The
 * two endpoints below answer REST's usual create and delete addresses instead.
 */
export const FeedbackNotes: CollectionConfig = {
  slug: 'feedback-notes',
  // No native editing locks: no Take over UI here, so a lock could only block App actions
  // (DECISIONS 2026-10-24 "Native document locks"; access/lockedDocuments.ts).
  lockDocuments: false,
  admin: { hidden: true },
  access: {
    read: ownNotes,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  hooks: { beforeOperation: [requireSignIn] },
  endpoints: [createNoteEndpoint, deleteNoteEndpoint],
  // One note per key, deleted notes included, so a late repeat never brings a deleted note back.
  indexes: [{ fields: ['owner', 'clientNoteId'], unique: true }],
  fields: [
    {
      name: 'owner',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      maxDepth: 0,
      index: true,
    },
    { name: 'clientNoteId', type: 'text', required: true },
    // The same fields and rules as a post: what the note is about, and its tags.
    ...referenceFields(),
    { name: 'text', type: 'textarea', maxLength: MAX_NOTE_LENGTH },
    { name: 'writtenAt', type: 'date', required: true },
    {
      name: 'source',
      type: 'select',
      required: true,
      options: [
        // The old names are kept on purpose: these values are stored in the database.
        { value: 'maandalio', label: PRODUCT_NAME },
        { value: 'classroom-manager', label: CLASSROOM_APP_NAME },
      ],
    },
    // `postedAt` is kept beside the topic because deleting the topic clears `postedTopic`, and the note
    // must not go back to waiting.
    { name: 'postedTopic', type: 'relationship', relationTo: 'discussion-topics', maxDepth: 0 },
    { name: 'postedAt', type: 'date' },
    // Where a note from Classroom Navigator was first written, when `refSlide` cannot say it: the
    // presentation version had gone, or the slide is one the builder adds. The slide is the PowerPoint
    // slide number. Set by endpoints/classroomFeedbackNotes.ts, and copied to the topic posted from the
    // note (hooks/discussions.ts `originalOfNote`).
    { name: 'originalVersionLabel', type: 'text' },
    { name: 'originalSlide', type: 'number' },
    { name: 'deletedAt', type: 'date' },
  ],
}

/**
 * beforeDelete on `users`: a note is personal, so it goes with the account. Plain SQL, like the thread
 * cascade (hooks/discussions.ts): notes have no delete hooks. `lockDeletingUser` keeps new ones out.
 */
export const cascadeDeleteUserNotes: CollectionBeforeDeleteHook = async ({ id, req }) => {
  const db = await txDb(req, { requireTransaction: true })
  await db.execute(sql`DELETE FROM "feedback_notes" WHERE "owner_id" = ${id}`)
}
