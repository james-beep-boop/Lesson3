/**
 * POST /api/v1/classroom/lessons/:lessonId/feedback-notes — a note for later from Classroom Navigator
 * (issue 1294; contract `docs/CLASSROOM-MANAGER-API.md` §6a). It goes into the signed-in teacher's own
 * notes through `createFeedbackNote`, so it follows the same rules as one made in Content Manager.
 *
 * ⚑ PAYLOAD GAP: Payload's create takes our row ids and answers with its own errors. The contract names a
 * lesson by its permanent ARES ID, resolves past versions, and fixes every answer.
 *
 * ⚑ A REPEAT IS ANSWERED FIRST. Everything about the lesson and version is looked up inside
 * `createFeedbackNote`, after it has looked for the `noteId` (`findAbout`).
 */
import { APIError, ValidationError, type Endpoint, type PayloadRequest } from 'payload'

import { staffUser } from '../access'
import { storedDeckInputs } from '../decks/renderVersion'
import { readDeckSpec } from '../decks/storage'
import { isObject } from '../ingest/resourceLinks'
import { CLASSROOM_FEEDBACK_NOTES_PATH } from '../lib/classroomManager'
import { readClassroomDecks, readClassroomUnits, readOfficialDecks } from '../lib/classroomContent'
import { deletedItemsCutoff, heldVersions } from '../lib/deletedItems'
import {
  deckOnPlanVersion,
  lessonAttachmentSelect,
  noAssessment,
} from '../lib/derivedLessonEffects'
import { FieldError } from '../lib/discussions'
import { MAX_NOTE_LENGTH } from '../lib/discussionText'
import { createFeedbackNote, NoteRefusal, type NoteAbout } from '../lib/feedbackNotes'
import { everOfficialIds, purgedOfficialVersion } from '../lib/officialHistory'
import { relId } from '../lib/relId'
import { lockRows, lockUserForReference } from '../lib/txDb'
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

function versionId(body: Body, field: string): number {
  const value = body[field]
  const id = typeof value === 'number' ? relId(value) : null
  if (id === null) throw invalid(field)
  return id
}

function slideNumber(body: Body, field: string): number {
  const value = body[field]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw invalid(field)
  return value
}

const readUnits = (req: PayloadRequest, lessonId: string) =>
  readClassroomUnits(req, { 'aresLessons.lessonId': { equals: lessonId } })
type Unit = Awaited<ReturnType<typeof readUnits>>[number]

/**
 * ⚑ LOCK, THEN LOOK. Moving an Official pointer, replacing a release and deleting a version all lock the
 * lesson plan or the presentation. Holding the same rows until the note is saved keeps what the checks
 * below read true: without this, a promotion that commits during the insert leaves a note on a version
 * its owner can no longer open.
 *
 * The person first, because account deletion takes that row and then the plan's; then the plan and its
 * presentations, as an upload does. All its presentations, so that nothing is decided before the lock.
 */
async function lockTarget(req: PayloadRequest, lessonId: string, slide: boolean): Promise<void> {
  await lockUserForReference(req, req.user!.id as number)
  const planIds = (await readUnits(req, lessonId)).map(({ plan }) => plan.id)
  await lockRows(req, 'lesson_plans', planIds)
  if (slide && planIds.length) {
    const { docs } = await req.payload.find({
      collection: 'decks',
      where: { lessonPlan: { in: planIds } },
      select: {},
      depth: 0,
      pagination: false,
      overrideAccess: true,
      req,
    })
    await lockRows(
      req,
      'decks',
      docs.map(({ id }) => id),
    )
  }
  // Waiting for a lock can outlive the sign-in or the editing access it was checked with.
  try {
    await refreshCaller(req)
  } catch (error) {
    if (!(error instanceof APIError)) throw error
    throw new NoteRefusal('Sign in again.', 401, 'not_signed_in')
  }
}

const isAfter = (a: string, b: string) => Date.parse(a) > Date.parse(b)

/**
 * Whether a version that was Official at `writtenAt` can have left Recently deleted by now, so that
 * nothing here remembers it. An Official version cannot be deleted, so it was deleted after `writtenAt`
 * and is held for the whole retention time from then.
 */
const deletedVersionsForgotten = (writtenAt: string) =>
  Date.parse(writtenAt) <= deletedItemsCutoff().getTime()

/**
 * The version the teacher saw: a number can come back in a newer round, so the newest one with it that
 * was there at `writtenAt`. It is chosen among all versions, deleted ones too, and only then checked: a
 * version that is gone or that the teacher cannot open is never swapped for an older one with the same
 * number.
 */
async function versionShown(
  req: PayloadRequest,
  series: VersionSeries,
  parentId: number,
  unit: Unit,
  semver: string,
  writtenAt: string,
): Promise<{ id: number; createdAt: string }> {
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
    select: { replacedAt: true, createdAt: true, round: true },
    overrideAccess: true,
    req,
  })
  // A replaced version is gone for everyone here, a Site Administrator included (contract §6a).
  if (!version || version.replacedAt) throw versionGone()
  const held = await heldVersions(req, series, parentId, relId(unit.plan.subjectGrade)!)
  const newerDeleted = held.some(
    (other) =>
      other.semver === semver &&
      isAfter(other.createdAt, version.createdAt) &&
      !isAfter(other.createdAt, writtenAt),
  )
  if (newerDeleted) throw versionGone()
  // Within a round, a number held in Recently deleted is never given out again (lib/semver.ts), so a purged
  // version with this number can only be from a newer round. Nothing here can see it: once the note is older
  // than the retention, a version from an older round is refused rather than given the note.
  if (deletedVersionsForgotten(writtenAt)) {
    const parent = await req.payload.findByID({
      collection: series.parent,
      id: parentId,
      depth: 0,
      select: { round: true },
      overrideAccess: true,
      req,
    })
    if ((version.round ?? 1) < (parent.round ?? 1)) throw versionGone()
  }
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
  return version
}

type PlanLessons = {
  lessons?:
    | {
        lessonId?: string | null
        resourceLinks?:
          | {
              video?: { direct_url?: string | null } | null
              reading?: { direct_url?: string | null } | null
            }[]
          | null
      }[]
    | null
}

/** Whether a PowerPoint built with this lesson plan version has the ARES resources slide. */
export const hasResourcesSlide = (version: PlanLessons, lessonId: string): boolean | null => {
  const lesson = version.lessons?.find((each) => each.lessonId === lessonId)
  if (!lesson) return null
  return Boolean(
    lesson.resourceLinks?.some(({ video, reading }) => video?.direct_url || reading?.direct_url),
  )
}

/**
 * How many PowerPoint slides the builder writes before the presentation's own (`spec.slides`): the title,
 * two teacher slides, the ARES resources if the lesson has any, the unit map, the goals, and Safety if
 * there are rules (`build_deck.js`). `tests/unit/classroomFeedbackNotes.spec.ts` checks it against the
 * builder. After them comes one more, the summary.
 */
export function slidesBeforeOwn(spec: Record<string, unknown>, hasResources: boolean): number {
  const rules = (spec.safety as { rules?: unknown[] } | undefined)?.rules
  return 5 + (hasResources ? 1 : 0) + (rules?.length ? 1 : 0)
}

/**
 * Whether the PowerPoint the teacher saw had the resources slide, or `version_gone` if that is not certain.
 *
 * ⚑ THE FILE IS BUILT FROM TWO VERSIONS: the presentation's and the lesson plan that was Official when it
 * was built. A legacy note names only the presentation version. A new plan can add or remove resources
 * without a new presentation version, and every slide after them then has another number. So every plan
 * version the file can have been built with must agree: the Official one if it has not changed since the
 * presentation version was made, else each that was ever Official, deleted ones too. Today's alone is not
 * enough even for a note written after the change, because Classroom Navigator keeps its own copy.
 */
async function sawResourcesSlide(
  req: PayloadRequest,
  { plan, version }: Unit,
  lessonId: string,
  deckVersionMadeAt: string,
  writtenAt: string,
): Promise<boolean> {
  const { officialChangedAt } = await req.payload.findByID({
    collection: 'lesson-plans',
    id: plan.id,
    depth: 0,
    select: { officialChangedAt: true },
    overrideAccess: true,
    showHiddenFields: true,
    req,
  })
  let ids = [version.id]
  let deleted: PlanLessons[] = []
  if (!officialChangedAt || isAfter(officialChangedAt, deckVersionMadeAt)) {
    if (
      officialChangedAt &&
      isAfter(officialChangedAt, writtenAt) &&
      deletedVersionsForgotten(writtenAt)
    ) {
      throw versionGone()
    }
    // ⚑ A plan that was Official once and was purged can still have built the file, and nothing here can
    // read its layout any more, whenever the note was written. So the answer is not certain (issue 1299, R1).
    if (await purgedOfficialVersion(req, planSeries, plan.id)) throw versionGone()
    ids = await everOfficialIds(req, planSeries, plan.id, writtenAt)
    const held = await heldVersions(req, planSeries, plan.id, relId(plan.subjectGrade)!)
    deleted = held.filter((each) => each.wasOfficial && !isAfter(each.createdAt, writtenAt))
  }
  const { docs } = ids.length
    ? await req.payload.find({
        collection: 'lesson-bundle-versions',
        where: { id: { in: ids } },
        select: { lessons: { lessonId: true, resourceLinks: true } },
        depth: 0,
        pagination: false,
        overrideAccess: true,
        showHiddenFields: true,
        req,
      })
    : { docs: [] }
  // A plan version without this lesson never showed its presentation.
  const answers = new Set(
    [...docs, ...deleted]
      .map((each) => hasResourcesSlide(each, lessonId))
      .filter((each) => each !== null),
  )
  const [answer] = answers
  if (answers.size !== 1 || answer === undefined) throw versionGone()
  return answer
}

const exactRead = (req: PayloadRequest) =>
  ({ depth: 0, overrideAccess: false, disableErrors: true, req }) as const

async function readExactPlan(req: PayloadRequest, id: number, parentId: number, writtenAt: string) {
  const version = await req.payload.findByID({
    collection: 'lesson-bundle-versions',
    id,
    select: {
      ...lessonAttachmentSelect,
      ...noAssessment,
      lessons: { ...lessonAttachmentSelect.lessons, resourceLinks: true },
      meta: { substrand_id: true },
      lessonPlan: true,
      semver: true,
      replacedAt: true,
      createdAt: true,
    },
    ...exactRead(req),
  })
  if (
    !version ||
    version.replacedAt ||
    isAfter(version.createdAt, writtenAt) ||
    relId(version.lessonPlan) !== parentId
  )
    throw versionGone()
  return version
}

type SlideVersions = { presentation: number; plan: number }

async function exactSlideLayout(
  req: PayloadRequest,
  units: Unit[],
  lessonId: string,
  semver: string,
  writtenAt: string,
  versions: SlideVersions,
) {
  if (!units.some(({ lessons }) => lessons.some((lesson) => lesson.lessonId === lessonId))) {
    throw notFound()
  }
  const shown = await req.payload.findByID({
    collection: 'deck-versions',
    id: versions.presentation,
    select: {
      deck: true,
      semver: true,
      replacedAt: true,
      createdAt: true,
      spec: { safety: { rules: true }, slides: { title: true } },
      aids: {},
    },
    ...exactRead(req),
  })
  if (!shown || shown.replacedAt || isAfter(shown.createdAt, writtenAt)) throw versionGone()
  const entry = (await readOfficialDecks(req, units, lessonId)).find(
    ({ deck }) => deck.id === relId(shown.deck),
  )
  if (!entry) throw versionGone()
  if (shown.semver !== semver) throw invalid('presentationVersion')

  // The same presentation can be rendered with either plan. Use the lesson and resources from
  // the supplied plan, and check the deck's attachment there too (including legacy number keys).
  const layout = await readExactPlan(req, versions.plan, entry.unit.plan.id, writtenAt)
  const deckLesson = deckOnPlanVersion(entry.deck, layout)
  const lesson = layout.lessons?.find(({ number }) => number === deckLesson?.lessonNumber)
  const resources = hasResourcesSlide(layout, lessonId)
  const spec = readDeckSpec(shown.spec)
  if (
    !deckLesson ||
    lesson?.lessonId !== lessonId ||
    resources === null ||
    !isObject(spec) ||
    !Array.isArray(spec.slides) ||
    spec.slides.length === 0
  ) {
    throw versionGone()
  }
  return { refDeckVersion: shown.id, spec, resources }
}

async function legacySlideLayout(
  req: PayloadRequest,
  units: Unit[],
  lessonId: string,
  semver: string,
  writtenAt: string,
) {
  const [entry] = await readClassroomDecks(req, units, lessonId)
  if (!entry) throw notFound()
  const { deck, unit } = entry
  const shown = await versionShown(req, deckSeries, deck.id, unit, semver, writtenAt)
  const { spec } = await storedDeckInputs(req, shown.id)
  const resources = await sawResourcesSlide(req, unit, lessonId, shown.createdAt, writtenAt)
  return { refDeckVersion: shown.id, spec, resources }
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
  versions: SlideVersions | null,
): Promise<NoteAbout> {
  const units = await readUnits(req, lessonId)
  const { refDeckVersion, spec, resources } = versions
    ? await exactSlideLayout(req, units, lessonId, semver, writtenAt, versions)
    : await legacySlideLayout(req, units, lessonId, semver, writtenAt)
  const own = Array.isArray(spec.slides) ? spec.slides.length : 0
  const refSlide = slide - slidesBeforeOwn(spec, resources)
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
  versionId: number | null,
): Promise<NoteAbout> {
  const units = await readUnits(req, lessonId)
  const unit = units.find(({ lessons }) => lessons.some((each) => each.lessonId === lessonId))
  if (!unit) throw notFound()
  if (versionId !== null) {
    const version = await readExactPlan(req, versionId, unit.plan.id, writtenAt)
    if (semver !== null && version.semver !== semver) throw invalid('lessonPlanVersion')
    const lesson = version.lessons?.find((each) => each.lessonId === lessonId)
    if (lesson?.number == null) throw versionGone()
    return { reference: { refVersion: version.id, refLesson: lesson.number }, original }
  }

  const { id: refVersion } =
    semver === null
      ? unit.version
      : await versionShown(req, planSeries, unit.plan.id, unit, semver, writtenAt)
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
  // The contract limits the text as sent; the shared rule limits what is left after trimming it.
  if (typeof body.text === 'string' && body.text.length > MAX_NOTE_LENGTH) throw invalid('text')
  const optional = <T>(read: (body: Body, field: string) => T, field: string): T | null =>
    body[field] == null ? null : read(body, field)
  let find: () => Promise<NoteAbout>
  if (body.about === 'slide') {
    const semver = versionNumber(body, 'presentationVersion')
    const slide = slideNumber(body, 'slide')
    const versions =
      body.presentationVersionId !== undefined || body.lessonPlanVersionId !== undefined
        ? {
            presentation: versionId(body, 'presentationVersionId'),
            plan: versionId(body, 'lessonPlanVersionId'),
          }
        : null
    find = () => aboutSlide(req, lessonId, semver, slide, writtenAt, versions)
  } else if (body.about === 'lesson') {
    const semver = optional(versionNumber, 'lessonPlanVersion')
    const id =
      body.lessonPlanVersionId === undefined ? null : versionId(body, 'lessonPlanVersionId')
    const original = {
      originalVersionLabel: optional(versionNumber, 'originalPresentationVersion'),
      originalSlide: optional(slideNumber, 'originalSlide'),
    }
    find = () => aboutLesson(req, lessonId, semver, original, writtenAt, id)
  } else throw invalid('about')

  await lockTarget(req, lessonId, body.about === 'slide')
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
  // The tags are checked by the collection's own field.
  if (error instanceof ValidationError) {
    return invalidAnswer(error.data.errors[0]?.path ?? 'text')
  }
  return null
}

async function saveNote(req: PayloadRequest): Promise<Response> {
  const receivedAt = Date.now()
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
      { receivedAt, findAbout: (writtenAt) => findAbout(req, body, writtenAt) },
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
