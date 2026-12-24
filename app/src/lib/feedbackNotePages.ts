/**
 * What the pages show of the viewer's notes for later (issue 1194). Every read runs AS THE VIEWER, so the
 * collection's own rule (`ownNotes`) hides other people's notes, deleted ones, and all of them while the
 * forum is off. A page asks only while it is on.
 */
import type { Payload } from 'payload'

import type { FeedbackNote, User } from '../payload-types'
import { attachedLessonNumber } from './derivedLessonEffects'
import { aboutLine, type ReferenceView } from './discussionPages'
import { waitingNotes } from './feedbackNotes'
import { nullOnNotVisible } from './readBundle'
import { relId } from './relId'
import { resolveVersionReferences } from './resolveLessonReferences'

export interface NoteView {
  id: number
  text: string | null
  writtenAt: string
  reference: ReferenceView | null
  /** "Lesson 3 · Slide 5 · Mistake", as on a post. */
  about: string | null
  /** "Written for slide 5 of version 1.0.4", when it was written against another version. */
  original: string | null
  posted: boolean
  /** The topic it was posted as; null for a waiting note, or when the topic has been deleted. */
  topicId: number | null
}

const originalLine = ({ originalSlide, originalVersionLabel }: FeedbackNote): string | null => {
  const parts = [
    originalSlide != null ? `slide ${originalSlide}` : null,
    originalVersionLabel ? `version ${originalVersionLabel}` : null,
  ].filter(Boolean)
  return parts.length ? `Written for ${parts.join(' of ')}` : null
}

/** The viewer's notes, newest first: waiting ones, then posted ones. */
export async function listNotes(
  payload: Payload,
  user: User,
): Promise<{ waiting: NoteView[]; posted: NoteView[] }> {
  const { docs } = await payload.find({
    collection: 'feedback-notes',
    sort: ['-writtenAt', '-id'],
    pagination: false,
    depth: 0,
    overrideAccess: false,
    user,
  })
  const references = await resolveVersionReferences(payload, user, docs)
  const notes = docs.map((note, i): NoteView => ({
    id: note.id,
    text: note.text ?? null,
    writtenAt: note.writtenAt,
    reference: references[i],
    about: aboutLine(note),
    original: originalLine(note),
    posted: note.postedAt != null,
    topicId: relId(note.postedTopic),
  }))
  return { waiting: notes.filter((n) => !n.posted), posted: notes.filter((n) => n.posted) }
}

/** One of the viewer's notes, to post; null when it is deleted or not theirs. */
export const findNote = (payload: Payload, user: User, id: number): Promise<FeedbackNote | null> =>
  payload
    .findByID({ collection: 'feedback-notes', id, depth: 0, overrideAccess: false, user })
    .catch(nullOnNotVisible)

/** The viewer's waiting notes on a lesson plan and its presentations: the lesson each is about. */
export async function waitingNotesOnPlan(payload: Payload, user: User, planId: number) {
  const { docs } = await payload.find({
    collection: 'feedback-notes',
    where: { and: [{ refPlan: { equals: planId } }, waitingNotes] },
    select: { refLesson: true, refLessonKey: true },
    pagination: false,
    depth: 0,
    overrideAccess: false,
    user,
  })
  return docs
}

/**
 * The ids of `notes` on each lesson of the version being shown. A note stays with its lesson when another
 * version numbers it differently, as a presentation does (`attachedLessonNumber`).
 */
export function noteIdsByLesson(
  notes: Pick<FeedbackNote, 'id' | 'refLesson' | 'refLessonKey'>[],
  version: Parameters<typeof attachedLessonNumber>[1],
): Map<number, number[]> {
  const byLesson = new Map<number, number[]>()
  for (const { id, refLesson, refLessonKey } of notes) {
    const lesson = attachedLessonNumber(
      { lessonNumber: refLesson, lessonKey: refLessonKey },
      version,
    )
    if (lesson != null) byLesson.set(lesson, [...(byLesson.get(lesson) ?? []), id])
  }
  return byLesson
}
