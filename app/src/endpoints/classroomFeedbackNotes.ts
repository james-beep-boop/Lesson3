/**
 * POST /api/v1/classroom/lessons/:lessonId/feedback-notes — a note for later from Classroom Navigator
 * (issue 1294; contract `docs/CLASSROOM-MANAGER-API.md` §6a). It goes into the signed-in teacher's own
 * notes through `createFeedbackNote`, so it follows the same rules as one made in Content Manager.
 *
 * ⚑ PAYLOAD GAP: Payload's create takes our row ids and answers with its own errors. The contract names a
 * lesson by its permanent ID and a version by its number, and fixes every answer.
 *
 * ⚑ A REPEAT IS ANSWERED FIRST. Everything about the lesson and version is looked up inside
 * `createFeedbackNote`, after it has looked for the `noteId` (`findAbout`).
 */
import { APIError, ValidationError, type Endpoint, type PayloadRequest } from 'payload'

import { staffUser } from '../access'
import { storedDeckInputs } from '../decks/renderVersion'
import { CLASSROOM_FEEDBACK_NOTES_PATH } from '../lib/classroomManager'
import { readClassroomDecks, readClassroomUnits } from '../lib/classroomContent'
import { lessonAttachmentSelect } from '../lib/derivedLessonEffects'
import { FieldError } from '../lib/discussions'
import { createFeedbackNote, NoteRefusal, type NoteAbout } from '../lib/feedbackNotes'
import { deckSeries, planSeries, type VersionSeries } from '../lib/versionSeries'
import { classroomRead, classroomStaffRule, NO_STORE } from './classroomAccess'
import {
  hasJsonContentType,
  isSameOriginRequest,
  json,
  MAX_CONTROL_BODY_BYTES,
  readJsonBody,
  refreshCaller,
} from './respond'

type Body = Record<string, unknown>

const invalid = (field: string) => new FieldError(`Send a correct ${field}.`, field)
const notFound = () => new NoteRefusal('No such lesson or presentation.', 404, 'not_found')
const versionGone = () =>
  new NoteRefusal('That version is no longer available.', 409, 'version_gone')

function versionNumber(body: Body, field: string): string {
  const value = body[field]
  if (typeof value !== 'string' || !/^\d+\.\d+\.\d+$/.test(value)) throw invalid(field)
  return value
}

function slideNumber(body: Body, field: string): number {
  const value = body[field]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw invalid(field)
  return value
}

/**
 * The version the teacher saw: a number can come back in a newer round, so the newest one with it that
 * was there at `writtenAt`. It is chosen among all versions and only then checked, so that a version the
 * teacher cannot open is never swapped for an older one with the same number.
 */
async function versionShown(
  req: PayloadRequest,
  series: VersionSeries,
  parentId: number,
  semver: string,
  writtenAt: string,
): Promise<number> {
  const {
    docs: [version],
  } = await req.payload.find({
    collection: series.versions,
    where: {
      and: [
        { [series.parentKey]: { equals: parentId } },
        { semver: { equals: semver } },
        { createdAt: { less_than_equal: writtenAt } },
      ],
    },
    sort: ['-createdAt', '-id'],
    limit: 1,
    depth: 0,
    select: { replacedAt: true },
    overrideAccess: true,
    req,
  })
  // A replaced version is gone for everyone here, a Site Administrator included (contract §6a).
  if (!version || version.replacedAt) throw versionGone()
  const readable = await req.payload.findByID({
    collection: series.versions,
    id: version.id,
    depth: 0,
    select: { semver: true },
    overrideAccess: false,
    disableErrors: true,
    req,
  })
  if (!readable) throw versionGone()
  return version.id
}

type LessonResources = {
  resourceLinks?:
    | {
        video?: { direct_url?: string | null } | null
        reading?: { direct_url?: string | null } | null
      }[]
    | null
}

/**
 * How many PowerPoint slides the builder writes before the presentation's own (`spec.slides`): the title,
 * two teacher slides, the ARES resources if the lesson has any, the unit map, the goals, and Safety if
 * there are rules (`build_deck.js`). `tests/unit/classroomFeedbackNotes.spec.ts` checks it against the
 * builder. After them comes one more, the summary.
 */
export function slidesBeforeOwn(spec: Record<string, unknown>, lesson: LessonResources): number {
  const rules = (spec.safety as { rules?: unknown[] } | undefined)?.rules
  const hasResources = lesson.resourceLinks?.some(
    ({ video, reading }) => video?.direct_url || reading?.direct_url,
  )
  return 5 + (hasResources ? 1 : 0) + (rules?.length ? 1 : 0)
}

/**
 * ⚑ TWO WAYS TO COUNT SLIDES. The contract's `slide` is the PowerPoint slide number. `refSlide`, like every
 * slide number in Content Manager, counts only the presentation's own slides (SPEC, "What a post is
 * about"). Saving the number as sent would put the note on another slide. A slide the builder adds, such
 * as the title or the goals, has no number here: the note is then about the presentation, and says which
 * slide with `original…`.
 */
async function aboutSlide(
  req: PayloadRequest,
  lessonId: string,
  semver: string,
  slide: number,
  writtenAt: string,
): Promise<NoteAbout> {
  const units = await readClassroomUnits(req, { 'aresLessons.lessonId': { equals: lessonId } })
  const [entry] = await readClassroomDecks(req, units, lessonId)
  if (!entry) throw notFound()
  const refDeckVersion = await versionShown(req, deckSeries, entry.deck.id, semver, writtenAt)

  const { spec } = await storedDeckInputs(req, refDeckVersion)
  // The resources come from the lesson plan. Classroom Navigator shows the Official one.
  const plan = await req.payload.findByID({
    collection: 'lesson-bundle-versions',
    id: entry.unit.version.id,
    depth: 0,
    select: { lessons: { number: true, resourceLinks: true } },
    overrideAccess: true,
    disableErrors: true,
    showHiddenFields: true,
    req,
  })
  const lesson = plan?.lessons?.find(({ number }) => number === entry.deck.lessonNumber)
  if (!lesson) throw versionGone()

  const own = Array.isArray(spec.slides) ? spec.slides.length : 0
  const refSlide = slide - slidesBeforeOwn(spec, lesson)
  if (refSlide > own + 1) throw invalid('slide')
  return refSlide >= 1 && refSlide <= own
    ? { reference: { refDeckVersion, refSlide } }
    : {
        reference: { refDeckVersion },
        original: { originalVersionLabel: semver, originalSlide: slide },
      }
}

/** A whole-lesson note: on the lesson plan version sent, or on today's Official one. */
async function aboutLesson(
  req: PayloadRequest,
  lessonId: string,
  semver: string | null,
  original: NoteAbout['original'],
  writtenAt: string,
): Promise<NoteAbout> {
  const units = await readClassroomUnits(req, { 'aresLessons.lessonId': { equals: lessonId } })
  const unit = units.find(({ lessons }) => lessons.some((each) => each.lessonId === lessonId))
  if (!unit) throw notFound()
  const refVersion =
    semver === null
      ? unit.version.id
      : await versionShown(req, planSeries, unit.plan.id, semver, writtenAt)
  // The same lesson can have another number in another version.
  const version = await req.payload.findByID({
    collection: 'lesson-bundle-versions',
    id: refVersion,
    depth: 0,
    select: lessonAttachmentSelect,
    overrideAccess: true,
    disableErrors: true,
    req,
  })
  const lesson = version?.lessons?.find((each) => each.lessonId === lessonId)
  if (lesson?.number == null) throw semver === null ? notFound() : versionGone()
  return { reference: { refVersion, refLesson: lesson.number }, original }
}

/** Check what the note says it is about, then find it. Runs only for a note not saved before. */
async function findAbout(req: PayloadRequest, body: Body, writtenAt: string): Promise<NoteAbout> {
  const lessonId = String(req.routeParams?.lessonId)
  const optional = <T>(read: (body: Body, field: string) => T, field: string): T | null =>
    body[field] == null ? null : read(body, field)
  let find: () => Promise<NoteAbout>
  if (body.about === 'slide') {
    const semver = versionNumber(body, 'presentationVersion')
    const slide = slideNumber(body, 'slide')
    find = () => aboutSlide(req, lessonId, semver, slide, writtenAt)
  } else if (body.about === 'lesson') {
    const semver = optional(versionNumber, 'lessonPlanVersion')
    const original = {
      originalVersionLabel: optional(versionNumber, 'originalPresentationVersion'),
      originalSlide: optional(slideNumber, 'originalSlide'),
    }
    find = () => aboutLesson(req, lessonId, semver, original, writtenAt)
  } else throw invalid('about')

  // Waiting for the owner's lock can outlive the sign-in or the editing access it was checked with.
  try {
    await refreshCaller(req)
  } catch (error) {
    if (!(error instanceof APIError)) throw error
    throw new NoteRefusal('Sign in again.', 401, 'not_signed_in')
  }
  return find()
}

const REFUSAL_STATUS: Record<NoteRefusal['code'], number> = {
  notes_off: 403,
  too_many_notes: 409,
  version_gone: 409,
  not_found: 404,
  not_signed_in: 401,
}

const invalidAnswer = (field: string, headers?: Record<string, string>) =>
  json({ error: 'invalid', field }, 400, { ...NO_STORE, ...headers })

/** The contract's answer to a refusal; null for a fault, which stays a 500 so the note is sent again. */
function refusalAnswer(error: unknown): Response | null {
  const refused = (code: NoteRefusal['code']) =>
    json({ error: code }, REFUSAL_STATUS[code], NO_STORE)
  if (error instanceof NoteRefusal) return refused(error.code)
  if (error instanceof FieldError) {
    // The version closed to this teacher between our check and the shared one.
    if (error.field === 'refVersion' || error.field === 'refDeckVersion') {
      return refused('version_gone')
    }
    return invalidAnswer(error.field === 'clientNoteId' ? 'noteId' : error.field)
  }
  // The text's length and the tags are checked by the collection's own fields.
  if (error instanceof ValidationError) {
    return invalidAnswer(error.data.errors[0]?.path ?? 'text')
  }
  return null
}

async function saveNote(req: PayloadRequest): Promise<Response> {
  const user = staffUser(req.user)
  if (!user) return json({ error: 'teacher_only' }, 403, NO_STORE)
  // The sign-in cookie is shared by every port on this host name.
  if (!isSameOriginRequest(req)) return json({ error: 'forbidden' }, 403, NO_STORE)
  if (!hasJsonContentType(req.headers)) return invalidAnswer('Content-Type')
  let body: Body
  try {
    body = (await readJsonBody<Body>(req, MAX_CONTROL_BODY_BYTES)) ?? {}
  } catch (error) {
    if (!(error instanceof APIError) || error.status !== 413) throw error
    // Only the text can be this long. The rest of the body is unread, so the connection must close, as
    // after a 413 (lib/restBodyLimit.ts).
    return invalidAnswer('text', { Connection: 'close' })
  }
  try {
    const { note, created } = await createFeedbackNote(
      req,
      user,
      {
        clientNoteId: body.noteId,
        text: body.text,
        tags: body.tags,
        // Required here: the shared rule takes a missing time as now, and refuses an empty one.
        writtenAt: body.writtenAt ?? '',
      },
      'classroom-manager',
      (writtenAt) => findAbout(req, body, writtenAt),
    )
    const answer = { noteId: note.clientNoteId, savedAt: note.createdAt }
    return json(answer, created ? 201 : 200, NO_STORE)
  } catch (error) {
    const answer = refusalAnswer(error)
    if (!answer) throw error
    return answer
  }
}

export const classroomFeedbackNotesEndpoint: Endpoint = {
  path: CLASSROOM_FEEDBACK_NOTES_PATH,
  method: 'post',
  handler: classroomRead(classroomStaffRule, saveNote),
}
