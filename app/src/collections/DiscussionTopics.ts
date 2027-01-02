import type { CollectionConfig } from 'payload'
import { originInstallationField, worldwideIdField } from '../fields/identity'

import {
  handledEndpoint,
  markReadEndpoint,
  pinEndpoint,
  redactTopicEndpoint,
} from '../endpoints/discussionActions'
import { editTopicEndpoint, withdrawTopicEndpoint } from '../endpoints/discussionAuthor'
import { navStateEndpoint } from '../endpoints/discussionNavState'
import { deleteThreadEndpoint } from '../endpoints/discussionThreadDelete'
import { mostDiscussedCsvEndpoint, mostEditedCsvEndpoint } from '../endpoints/countedCsv'
import {
  cascadeDeleteThread,
  countForumPost,
  joinTopicParticipants,
  markNotePosted,
  rejectContentEdits,
  requireNumberedReference,
  stampTopicCreate,
  TOPIC_CONTENT_FIELDS,
} from '../hooks/discussions'
import {
  createdText,
  forumPosting,
  forumReading,
  MAX_BODY_LENGTH,
  MAX_TITLE_LENGTH,
  postFields,
  serverWritten,
} from '../lib/discussions'

/**
 * Discussion topics — the opening post of each thread (`docs/archive/DESIGN-discussions-2026-10-09.md` §16.4).
 *
 * Created through Payload's ordinary REST create (`POST /api/discussion-topics`), exactly like Messages.
 * REST never updates a published topic. The only later writes are activity on each reply, pinning and the
 * Handled mark, which `rejectContentEdits` confines to system fields; and three SQL updates that never pass
 * through that guard: redaction (endpoints/discussionActions.ts), and the author's own edit and withdrawal
 * (endpoints/discussionAuthor.ts).
 * Whole-thread deletion and redaction are Site-Administrator ENDPOINTS, not REST writes, so their log
 * can mean "committed" (§16.5 contract, item 5; endpoints/moderate.ts).
 *
 * ⚑ ANY `payload.update` OF A TOPIC MUST HOLD THE TOPIC'S ROW LOCK FIRST. Payload reads the document and
 * writes it back whole, so an update that reads outside the lock overwrites a concurrent reply's `lastSeq`
 * or a redaction with the older values (review 2026-10-10, found on pinning). Today the only such writes are
 * pinning and the Handled mark, which run inside `moderate`; replies, redaction, edits and withdrawals are single SQL statements.
 */
export const DiscussionTopics: CollectionConfig = {
  slug: 'discussion-topics',
  // No native editing locks: no Take over UI here, so a lock could only block App actions
  // (DECISIONS 2026-10-24 "Native document locks"; access/lockedDocuments.ts).
  lockDocuments: false,
  admin: { hidden: true },
  access: {
    read: forumReading,
    create: forumPosting,
    update: () => false,
    delete: () => false,
  },
  hooks: {
    beforeOperation: [requireNumberedReference],
    beforeValidate: [stampTopicCreate],
    beforeChange: [rejectContentEdits(TOPIC_CONTENT_FIELDS)],
    afterChange: [joinTopicParticipants, markNotePosted, countForumPost],
    beforeDelete: [cascadeDeleteThread],
  },
  endpoints: [
    navStateEndpoint,
    mostDiscussedCsvEndpoint,
    mostEditedCsvEndpoint,
    deleteThreadEndpoint,
    markReadEndpoint,
    pinEndpoint,
    handledEndpoint,
    redactTopicEndpoint,
    editTopicEndpoint,
    withdrawTopicEndpoint,
  ],
  // One post per composer submission (contract item 1). NULL authors (deleted accounts) never collide.
  indexes: [{ fields: ['author', 'submissionKey'], unique: true }],
  fields: [
    // Worldwide identity (2026-10-29, `fields/identity.ts`): what a future cross-school sync names
    // this row by, and the installation that wrote it. Readable with the row; no caller sets either.
    worldwideIdField(),
    originInstallationField(),
    { name: 'title', type: 'text', validate: createdText('A title', MAX_TITLE_LENGTH) },
    {
      // Plain text: `\n` separates paragraphs; rendered as text, never as HTML.
      name: 'body',
      type: 'textarea',
      validate: createdText('The post', MAX_BODY_LENGTH),
    },
    ...postFields(),
    // The note for later this topic is posted from (issue 1194). Read by `markNotePosted`, never stored.
    { name: 'noteId', type: 'number', virtual: true },
    // The author pressed Remove on "Written for slide 8", so the next two are not copied. Never stored.
    { name: 'withoutOriginalSlide', type: 'checkbox', virtual: true },
    // Where that note was first written (collections/FeedbackNotes.ts), copied by `originalOfNote`. The
    // PowerPoint slide number: ⚑ never `refSlide`, which counts only the presentation's own slides.
    { name: 'originalVersionLabel', type: 'text', access: serverWritten },
    { name: 'originalSlide', type: 'number', access: serverWritten },
    { name: 'pinnedAt', type: 'date', index: true, access: serverWritten },
    // When a Site Administrator marked the topic as dealt with, and who did (issue 1193).
    { name: 'handledAt', type: 'date', access: serverWritten },
    {
      name: 'handledBy',
      type: 'relationship',
      relationTo: 'users',
      maxDepth: 0,
      access: serverWritten,
    },
    {
      name: 'lastActivityAt',
      type: 'date',
      index: true,
      access: serverWritten,
      // Creation is the first activity; each reply then advances it (hooks/discussions.ts `orderReply`).
      defaultValue: () => new Date().toISOString(),
    },
    {
      // The seq of the newest reply — and therefore the reply count, since replies are only ever
      // removed with their whole thread. A separate counter would be a second copy that could drift.
      name: 'lastSeq',
      type: 'number',
      defaultValue: 0,
      access: serverWritten,
    },
    { name: 'titleRedactedAt', type: 'date', access: serverWritten },
    {
      name: 'titleRedactedBy',
      type: 'relationship',
      relationTo: 'users',
      maxDepth: 0,
      access: serverWritten,
    },
  ],
}
