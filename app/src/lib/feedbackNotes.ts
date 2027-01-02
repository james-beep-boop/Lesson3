/**
 * Creating and deleting notes for later (issue 1194, `collections/FeedbackNotes.ts`). Every way of
 * making a note calls `createFeedbackNote`, so all of them share one set of rules.
 */
import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Payload,
  type PayloadRequest,
  type Where,
} from 'payload'

import { requireReferenceNumbers, resolveReference } from '../hooks/discussions'
import type { FeedbackNote, User } from '../payload-types'
import { FieldError, requireSubmissionKey } from './discussions'
import { isForumEnabled } from './systemFlags'
import { takeAdvisoryLock } from './txDb'

/** How many notes one person can have waiting. */
const MAX_WAITING_NOTES = 200

/** Notes still waiting to be posted: neither posted nor deleted. */
export const waitingNotes: Where = {
  and: [{ postedAt: { exists: false } }, { deletedAt: { exists: false } }],
}

/**
 * How many of `ownerId`'s own notes are waiting. Runs as the system, so a caller passes only the
 * signed-in person's id. It does not read the forum switch: notes are off with it, so ask only while on.
 */
export async function countWaitingNotes(
  payload: Payload,
  ownerId: number,
  req?: PayloadRequest,
): Promise<number> {
  const { totalDocs } = await payload.count({
    collection: 'feedback-notes',
    where: { and: [{ owner: { equals: ownerId } }, waitingNotes] },
    overrideAccess: true,
    req,
  })
  return totalDocs
}

/** Why a note was refused, in the words of Classroom Navigator's contract (section 6a). */
type NoteRefusalCode =
  'notes_off' | 'too_many_notes' | 'version_gone' | 'not_found' | 'not_signed_in'

/** A refusal with its contract code. `/api/feedback-notes` answers with the message and status only. */
export class NoteRefusal extends APIError {
  constructor(
    message: string,
    status: number,
    readonly code: NoteRefusalCode,
  ) {
    super(message, status)
  }
}

/** What a note is about, once the server has found it: see {@link FromClassroom}. */
export interface NoteAbout {
  reference: { refVersion?: number; refDeckVersion?: number; refLesson?: number; refSlide?: number }
  original?: Pick<FeedbackNote, 'originalVersionLabel' | 'originalSlide'>
}

/** What Classroom Navigator's address adds to {@link createFeedbackNote}. */
interface FromClassroom {
  /** When the request arrived. Saving can wait for a lock, and a time in the future becomes this one. */
  receivedAt: number
  findAbout: (writtenAt: string) => Promise<NoteAbout>
}

const requireForumOn = async (req: PayloadRequest): Promise<void> => {
  if (!(await isForumEnabled(req))) {
    throw new NoteRefusal('Discussions are switched off.', 403, 'notes_off')
  }
}

/** When the note was written. A time in the future is a wrong clock, so the time received is used. */
function writtenTime(value: unknown, now = Date.now()): string {
  if (value == null) return new Date(now).toISOString()
  const written = typeof value === 'string' ? Date.parse(value) : NaN
  if (Number.isNaN(written)) {
    throw new FieldError('Send writtenAt as a date and time.', 'writtenAt')
  }
  return new Date(Math.min(written, now)).toISOString()
}

/**
 * Save a note for `user`. A repeat of one of their `clientNoteId`s returns the note already saved, even
 * when it has since been posted or deleted, and changes nothing (`created: false`).
 *
 * `input` is what the caller sent and is not trusted: only the fields named here are read from it.
 * `classroom.findAbout` finds what the note is about when the caller names it another way than by our
 * ids. It runs only for a new note, under the lock, with the checked `writtenAt`; `resolveReference` then
 * checks its answer as it checks ids a browser sent.
 *
 * ⚑ ONE SAVE AT A TIME PER OWNER. The look-up, the count and the insert run in one transaction under the
 * owner's lock, so two saves arriving together can neither pass the limit nor miss each other's key. An
 * advisory lock, not the user's row: inserting a note also locks the lesson plan's row (its foreign key),
 * and a version save locks the plan first and its author second.
 */
export async function createFeedbackNote(
  req: PayloadRequest,
  user: User,
  input: Record<string, unknown>,
  source: FeedbackNote['source'],
  classroom?: FromClassroom,
): Promise<{ note: FeedbackNote; created: boolean }> {
  await requireForumOn(req)
  const clientNoteId = requireSubmissionKey(input.clientNoteId, 'clientNoteId')
  const ownsTransaction = await initTransaction(req)
  try {
    await takeAdvisoryLock(req, 'feedbackNotes', user.id)
    const result = await findOrSave(req, user, clientNoteId, input, source, classroom)
    if (ownsTransaction) await commitTransaction(req)
    return result
  } catch (error) {
    if (ownsTransaction) await killTransaction(req)
    throw error
  }
}

async function findOrSave(
  req: PayloadRequest,
  user: User,
  clientNoteId: string,
  input: Record<string, unknown>,
  source: FeedbackNote['source'],
  classroom?: FromClassroom,
): Promise<{ note: FeedbackNote; created: boolean }> {
  const { payload } = req
  const {
    docs: [saved],
  } = await payload.find({
    collection: 'feedback-notes',
    where: { and: [{ owner: { equals: user.id } }, { clientNoteId: { equals: clientNoteId } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
    req,
  })
  if (saved) return { note: saved, created: false }

  requireReferenceNumbers(input)
  if (input.text != null && typeof input.text !== 'string') {
    throw new FieldError('Send the note as text.', 'text')
  }
  const text = input.text?.trim() || null
  const tags = input.tags as FeedbackNote['tags']
  if (!text && !tags?.length) throw new FieldError('Write a note or choose a tag.', 'text')
  const writtenAt = writtenTime(input.writtenAt, classroom?.receivedAt)
  const about = await classroom?.findAbout(writtenAt)
  const reference = await resolveReference(req, about ? { ...about.reference } : input, user)
  if (reference.refVersion == null && reference.refDeckVersion == null) {
    throw new APIError('A note needs a lesson plan or a presentation.', 400)
  }
  if ((await countWaitingNotes(payload, user.id, req)) >= MAX_WAITING_NOTES) {
    throw new NoteRefusal(
      'You have 200 notes waiting. Post or delete some first.',
      400,
      'too_many_notes',
    )
  }
  const note = await payload.create({
    collection: 'feedback-notes',
    data: {
      owner: user.id,
      clientNoteId,
      ...reference,
      ...about?.original,
      tags,
      text,
      writtenAt,
      source,
    },
    depth: 0,
    overrideAccess: true,
    req,
  })
  return { note, created: true }
}

/**
 * Delete one of the user's notes. The row stays with its owner and `clientNoteId`, emptied of what was
 * written and what it was about, so a late repeat of that key finds it instead of bringing it back.
 */
export async function deleteFeedbackNote(
  req: PayloadRequest,
  user: User,
  id: number,
): Promise<void> {
  await requireForumOn(req)
  const { docs, errors } = await req.payload.update({
    collection: 'feedback-notes',
    where: {
      and: [
        { id: { equals: id } },
        { owner: { equals: user.id } },
        { deletedAt: { exists: false } },
      ],
    },
    data: {
      deletedAt: new Date().toISOString(),
      text: null,
      tags: [],
      refVersion: null,
      refDeckVersion: null,
      refPlan: null,
      refDeck: null,
      refLesson: null,
      refSlide: null,
      refLessonKey: null,
      refLabel: null,
      originalVersionLabel: null,
      originalSlide: null,
    },
    depth: 0,
    overrideAccess: true,
    req,
  })
  if (errors.length) throw new Error(`Deleting note ${id} failed: ${errors[0]!.message}`)
  if (!docs.length) throw new APIError('This note no longer exists.', 404)
}
