import { after } from 'next/server'
import type { Endpoint, PayloadRequest } from 'payload'

import { isEditorFor, staffUser } from '../access'
import {
  deckDownloadFilename,
  deckDownloadMime,
  type DeckDownloadKind,
} from '../decks/downloadArtifacts'
import { deckVersionRenderer, preparedDeckChecks } from '../decks/renderVersion'
import { bestEffortArtifact, deleteArtifact, getArtifact } from '../generator/artifactCache'
import { DELIVERABLE_TAGS } from '../generator/deliverables'
import { loadCachedDeliverable, mimeFor, type ArtifactSpec } from '../generator/exportArtifacts'
import { latestExportFailureAt } from '../jobs/generateVersionArtifact'
import { readCatalogueDeliverables } from '../lib/catalogueDeliverables'
import {
  classroomDeckArtifacts,
  classroomListMark,
  classroomVersionProvenance,
  classroomPlanScopes,
  classroomPlanTag,
  matchingAresReleases,
  readClassroomDecks,
  readClassroomPresentations,
  readClassroomUnits,
  readOfficialDecks,
} from '../lib/classroomContent'
import {
  CLASSROOM_AIDS_PATH,
  CLASSROOM_CURRENT_PATH,
  CLASSROOM_DOCUMENT_PATH,
  CLASSROOM_KEYS_SLUG,
  CLASSROOM_MY_NOTES_PATH,
  CLASSROOM_PRESENTATION_PATH,
} from '../lib/classroomManager'
import { notesBesideOfficial, readBuiltSlides } from '../lib/classroomNotes'
import { runWithConversionSlot } from '../lib/conversionLimit'
import { findPersonalPresentationFavorites } from '../lib/personalFavorites'
import { CLASSROOM_APP_NAME } from '../lib/productName'
import { consumeRateLimit } from '../lib/rateLimit'
import { findReadableVersion } from '../lib/readBundle'
import { distinctIds, relId } from '../lib/relId'
import { classroomRead, classroomStaffRule, NO_STORE } from './classroomAccess'
import { prepareVersionExport } from './exportVersion'
import { json } from './respond'

const RETRY_SECONDS = 20
const FAILURE_COOLDOWN_MS = 60_000
const notFound = () => json({ error: 'not_found' }, 404, NO_STORE)
const badRequest = () => json({ error: 'bad_request' }, 400, NO_STORE)
const busy = (seconds = RETRY_SECONDS) =>
  json({ error: 'busy' }, 503, { ...NO_STORE, 'Retry-After': String(seconds) })
const preparationFailed = (seconds: number) =>
  json({ error: 'preparation_failed' }, 503, { ...NO_STORE, 'Retry-After': String(seconds) })

function recentFailure(failedAt: number | null | undefined) {
  if (failedAt == null) return null
  const seconds = Math.ceil((failedAt + FAILURE_COOLDOWN_MS - Date.now()) / 1000)
  return seconds > 0 ? preparationFailed(seconds) : null
}

const preparing = () =>
  json({ state: 'preparing', retryAfterSeconds: RETRY_SECONDS }, 202, {
    ...NO_STORE,
    'Retry-After': String(RETRY_SECONDS),
  })

function format(req: PayloadRequest) {
  const formats = new URL(req.url ?? '', 'http://localhost').searchParams.getAll('format')
  return formats.length === 1 ? formats[0] : undefined
}

function attachment(bytes: Buffer, mime: string, filename: string, tag: string) {
  return new Response(new Uint8Array(bytes), {
    headers: {
      ...NO_STORE,
      'Content-Type': mime,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(bytes.length),
      ETag: tag,
    },
  })
}

async function rateLimit(req: PayloadRequest) {
  const caller = staffUser(req.user)
  // The key has its own shared export budget, even when a Site Administrator rotates it.
  const { ok, retryAfterSec } = await consumeRateLimit(
    req,
    'export',
    caller ? String(caller.id) : 'classroom',
  )
  return ok ? null : busy(retryAfterSec)
}

// One list is worked out at a time, and callers who may read the same plans and presentations share
// it until something it is made from changes (issue 1326). Only the REST route loads this module.
let lastTurn: Promise<unknown> = Promise.resolve()
let keptList: { mark: string; units: Awaited<ReturnType<typeof listUnits>> } | undefined

function current(req: PayloadRequest): Promise<Response> {
  const turn = lastTurn.then(async () => {
    // ⚑ The mark first, the reads after: a change in between is then kept under the old mark, and the
    // next caller works the list out again.
    const content = await classroomListMark(req)
    // The caller's own access-checked reads. Their IDs are part of the mark, so nobody is given a list
    // of what someone else may read.
    const units = await readClassroomUnits(req)
    const shown = await readOfficialDecks(req, units)
    const mark = JSON.stringify([
      content,
      units.map(({ plan, version }) => [plan.id, version.id]),
      shown.map(({ deck }) => deck.id),
    ])
    if (keptList?.mark !== mark) {
      keptList = { mark, units: await listUnits(req, units, shown) }
    }
    return json({ generatedAt: new Date().toISOString(), units: keptList.units }, 200, NO_STORE)
  })
  lastTurn = turn.catch(() => {})
  return turn
}

async function listUnits(
  req: PayloadRequest,
  units: Awaited<ReturnType<typeof readClassroomUnits>>,
  shown: Awaited<ReturnType<typeof readOfficialDecks>>,
) {
  const decks = await readClassroomPresentations(req, shown)
  const gradeIds = distinctIds(units.map(({ plan }) => relId(plan.subjectGrade)))
  const [planScopes, documents, planReleases, deckReleases, { docs: grades }] = await Promise.all([
    classroomPlanScopes(
      req,
      units.map(({ version }) => version.id),
    ),
    readCatalogueDeliverables(
      req.payload,
      units.map(({ version }) => version.id),
    ),
    matchingAresReleases(
      req,
      'lesson-bundle-versions',
      units.map(({ plan, version }) => ({ parentId: plan.id, version })),
    ),
    matchingAresReleases(
      req,
      'deck-versions',
      decks.map(({ deck, version }) => ({ parentId: deck.id, version })),
    ),
    gradeIds.length
      ? req.payload.find({
          collection: 'subject-grades',
          depth: 1,
          pagination: false,
          where: { id: { in: gradeIds } },
          req,
        })
      : { docs: [] },
  ])
  const gradesById = new Map(grades.map((grade) => [grade.id, grade]))
  const presentationEntry = async (entry: (typeof decks)[number]) => {
    const checks = await preparedDeckChecks(req, entry.files)
    return [
      entry.lessonId,
      {
        version: entry.version.semver,
        versionId: entry.version.id,
        tag: entry.files.tag,
        matchesAresRelease: deckReleases.has(entry.version.id),
        ...classroomVersionProvenance(entry.version),
        ready: checks !== null,
        // Every presentation has teacher notes (issue 1315). The field stays: it is in the contract.
        hasAids: true,
        checks,
      },
    ] as const
  }
  const presentations = new Map<string, Awaited<ReturnType<typeof presentationEntry>>[1]>()
  // Bound the file reads when the school has hundreds of presentations.
  const batchSize = 8
  for (let start = 0; start < decks.length; start += batchSize) {
    const batch = await Promise.all(decks.slice(start, start + batchSize).map(presentationEntry))
    for (const [lessonId, presentation] of batch) presentations.set(lessonId, presentation)
  }
  return units.map(({ plan, version, unitId, lessons }) => {
    const grade = gradesById.get(relId(plan.subjectGrade) ?? 0)
    if (!grade || typeof grade.subject !== 'object') {
      throw new Error(`Lesson plan ${plan.id} has no subject-grade`)
    }
    return {
      unitId,
      subject: grade.subject.name,
      grade: grade.grade,
      substrand: version.meta?.substrand_id ?? '',
      title: version.title,
      lessonPlan: {
        version: version.semver,
        versionId: version.id,
        tag: classroomPlanTag(planScopes.get(version.id)!),
        matchesAresRelease: planReleases.has(version.id),
        ...classroomVersionProvenance(version),
        documents: documents.get(version.id) ?? [],
      },
      lessons: lessons.map((lesson) => ({
        ...lesson,
        presentation: presentations.get(lesson.lessonId) ?? null,
      })),
    }
  })
}

async function stillOfficial(
  req: PayloadRequest,
  collection: 'lesson-plans' | 'decks',
  id: number,
  versionId: number,
) {
  const parent = await req.payload.findByID({
    collection,
    id,
    depth: 0,
    select: { officialVersion: true },
    disableErrors: true,
    overrideAccess: req.user?.collection === CLASSROOM_KEYS_SLUG,
    req,
  })
  return relId(parent?.officialVersion) === versionId
}

async function document(req: PayloadRequest) {
  const kind = format(req)
  const tag = DELIVERABLE_TAGS.find((candidate) => candidate === req.routeParams?.document)
  if (!tag || (kind !== 'docx' && kind !== 'pdf')) return badRequest()
  const unitId = req.routeParams?.unitId
  if (typeof unitId !== 'string') return notFound()

  const [unit] = await readClassroomUnits(req, { aresUnitId: { equals: unitId } })
  if (!unit) return notFound()
  const { plan, version } = unit
  const scope = (await classroomPlanScopes(req, [version.id])).get(version.id)!
  const spec: ArtifactSpec = { scope, kind }
  const doc = await bestEffortArtifact(
    req.payload.logger,
    'read',
    () => loadCachedDeliverable(spec, tag),
    null,
  )
  if (!doc) return preparationFailed(FAILURE_COOLDOWN_MS / 1000)
  if (doc.state === 'absent') return notFound()
  if (doc.state === 'ready') {
    if (!(await stillOfficial(req, 'lesson-plans', plan.id, version.id))) return notFound()
    return attachment(doc.bytes, mimeFor(kind), doc.filename, classroomPlanTag(scope))
  }

  const available = await readCatalogueDeliverables(req.payload, [version.id])
  if (!available.get(version.id)?.includes(tag)) return notFound()
  const failure = recentFailure(
    await latestExportFailureAt(req.payload, { versionId: version.id, kind }),
  )
  if (failure) return failure
  const limited = await rateLimit(req)
  if (limited) return limited
  if (!(await stillOfficial(req, 'lesson-plans', plan.id, version.id))) return notFound()
  await prepareVersionExport(req, version.id, kind)
  return preparing()
}

// The synchronous deck path already shares the cache and conversion slots. A cold Classroom
// Navigator request reserves a slot and lets Next finish the same render after returning 202.
const preparingDecks = new Set<string>()
const failedDecks = new Map<string, number>()

function rememberDeckFailure(key: string) {
  const failedAt = Date.now()
  failedDecks.set(key, failedAt)
  setTimeout(() => {
    if (failedDecks.get(key) === failedAt) failedDecks.delete(key)
  }, FAILURE_COOLDOWN_MS).unref()
}

async function downloadPresentation(req: PayloadRequest, kind: DeckDownloadKind) {
  const lessonId = req.routeParams?.lessonId
  if (typeof lessonId !== 'string') return notFound()
  const units = await readClassroomUnits(req, { 'aresLessons.lessonId': { equals: lessonId } })
  const [entry] = await readClassroomDecks(req, units, lessonId)
  if (!entry) return notFound()

  const { unit, deck, version } = entry
  const artifacts = await classroomDeckArtifacts(req, entry)
  const key =
    kind === 'aids' ? artifacts.aidsKey : kind === 'pdf' ? artifacts.pdfKey : artifacts.pptxKey
  const getCached = () =>
    bestEffortArtifact(req.payload.logger, 'read', () => getArtifact(key, kind === 'pptx'), null)
  const cached = await getCached()
  const [planOfficial, deckOfficial] = await Promise.all([
    stillOfficial(req, 'lesson-plans', unit.plan.id, unit.version.id),
    stillOfficial(req, 'decks', deck.id, version.id),
  ])
  if (!planOfficial || !deckOfficial) return notFound()
  const serve = (bytes: Buffer) =>
    attachment(
      bytes,
      deckDownloadMime(kind),
      deckDownloadFilename(unit.version, deck.lessonNumber, kind),
      artifacts.tag,
    )
  if (cached) return serve(cached)
  if (preparingDecks.has(key)) return preparing()
  const failure = recentFailure(failedDecks.get(key))
  if (failure) return failure
  const limited = await rateLimit(req)
  if (limited) return limited
  if (preparingDecks.has(key)) return preparing()
  const failedWhileWaiting = recentFailure(failedDecks.get(key))
  if (failedWhileWaiting) return failedWhileWaiting

  let acquired = false
  const work = runWithConversionSlot(async () => {
    acquired = true
    preparingDecks.add(key)
    try {
      if (await getCached()) return
      const planVersion = await req.payload.findByID({
        collection: 'lesson-bundle-versions',
        id: unit.version.id,
        depth: 0,
        disableErrors: true,
        overrideAccess: req.user?.collection === CLASSROOM_KEYS_SLUG,
        req,
      })
      if (!planVersion || planVersion.replacedAt) return
      await artifacts.render(planVersion, kind)
      // The teacher path can return bytes directly, even if figures are missing or the write
      // failed. Classroom Navigator needs a complete file it can read on the next request.
      if (!(await getArtifact(key, kind === 'pptx'))) {
        throw new Error('The prepared presentation file is missing from the cache.')
      }
    } catch (err) {
      rememberDeckFailure(key)
      req.payload.logger.error(
        { err, versionId: version.id, kind },
        `${CLASSROOM_APP_NAME} preparation failed`,
      )
    } finally {
      preparingDecks.delete(key)
    }
  })
  if (!acquired) return busy()
  after(work)
  return preparing()
}

/**
 * The caller's own notes: the speaker notes of their favorite version, at the Official deck's slide
 * positions (contract §6). Both PowerPoints come from the download's render path and cache, so the
 * notes are cached with them, per version and render version.
 */
async function myNotes(req: PayloadRequest) {
  const { payload } = req
  const user = staffUser(req.user)
  if (!user) return json({ error: 'teacher_only' }, 403, NO_STORE)
  const lessonId = req.routeParams?.lessonId
  if (typeof lessonId !== 'string') return notFound()
  const units = await readClassroomUnits(req, { 'aresLessons.lessonId': { equals: lessonId } })
  const [entry] = await readClassroomDecks(req, units, lessonId)
  if (!entry) return notFound()

  const { unit, deck, version: officialVersion } = entry
  const noNotes = () => json({ lessonId, favoriteVersion: null }, 200, NO_STORE)
  // Without editing access a star follows the Official version, so it holds no notes of their own.
  if (!isEditorFor(user, relId(unit.plan.subjectGrade) ?? undefined)) return noNotes()
  const favorites = await findPersonalPresentationFavorites(payload, user, [deck.id])
  const favoriteId = favorites.get(deck.id)?.versionId
  if (favoriteId == null) return noNotes()
  const [favoriteVersion, planVersion] = await Promise.all([
    payload.findByID({
      collection: 'deck-versions',
      id: favoriteId,
      depth: 0,
      select: { semver: true, round: true, createdAt: true },
      overrideAccess: false,
      disableErrors: true,
      req,
    }),
    findReadableVersion(payload, { id: unit.version.id, user, req }),
  ])
  if (!favoriteVersion) return noNotes()
  if (!planVersion) return notFound()

  const versions = [officialVersion, favoriteVersion]
  try {
    const renderers = await Promise.all(
      versions.map((version) =>
        deckVersionRenderer(req, {
          planId: unit.plan.id,
          lessonNumber: deck.lessonNumber,
          version,
          planVersion,
        }),
      ),
    )
    let files = await Promise.all(
      renderers.map(({ pptxKey }) =>
        bestEffortArtifact(payload.logger, 'read', () => getArtifact(pptxKey, true), null),
      ),
    )
    if (files.includes(null)) {
      const limited = await rateLimit(req)
      if (limited) return limited
      const built = await runWithConversionSlot(async () => {
        const made: Buffer[] = []
        for (const { file } of renderers) made.push(await file('pptx'))
        return made
      })
      if (!built) return busy()
      files = built
    }
    const [official, favorite] = await Promise.all(
      files.map(async (file, index) => {
        try {
          return { version: versions[index]!, slides: await readBuiltSlides(file!) }
        } catch (err) {
          // Every retry would read the same damaged file, so let the next one build it again.
          await deleteArtifact(renderers[index]!.pptxKey)
          throw err
        }
      }),
    )
    // As for a download: the Official version may have changed while the files were prepared. The
    // next request answers for the new one.
    const [planOfficial, deckOfficial] = await Promise.all([
      stillOfficial(req, 'lesson-plans', unit.plan.id, unit.version.id),
      stillOfficial(req, 'decks', deck.id, officialVersion.id),
    ])
    if (!planOfficial || !deckOfficial) return busy()
    return json({ lessonId, ...notesBesideOfficial(official!, favorite!) }, 200, NO_STORE)
  } catch (err) {
    payload.logger.error({ err, deckId: deck.id, favoriteId }, 'Could not prepare teacher notes')
    return preparationFailed(FAILURE_COOLDOWN_MS / 1000)
  }
}

// Payload's native endpoints use local IDs and expose version history. These reads resolve the
// contract's permanent IDs and format files from the Official pointers only.
export const classroomContentEndpoints: Endpoint[] = [
  {
    method: 'get',
    path: CLASSROOM_CURRENT_PATH,
    handler: classroomRead(classroomStaffRule, current),
  },
  {
    method: 'get',
    path: CLASSROOM_DOCUMENT_PATH,
    handler: classroomRead(classroomStaffRule, document),
  },
  {
    method: 'get',
    path: CLASSROOM_PRESENTATION_PATH,
    handler: classroomRead(classroomStaffRule, async (req) => {
      const kind = format(req)
      return kind === 'pptx' || kind === 'pdf' ? downloadPresentation(req, kind) : badRequest()
    }),
  },
  {
    method: 'get',
    path: CLASSROOM_AIDS_PATH,
    handler: classroomRead(classroomStaffRule, (req) => downloadPresentation(req, 'aids')),
  },
  {
    method: 'get',
    path: CLASSROOM_MY_NOTES_PATH,
    handler: classroomRead(classroomStaffRule, myNotes),
  },
]
