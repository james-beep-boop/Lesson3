import { createHash } from 'node:crypto'
import type { PayloadRequest, Where } from 'payload'

import { deckDownloadArtifacts } from '../decks/downloadArtifacts'
import { readDeckAids, readDeckSpec } from '../decks/storage'
import { versionScope } from '../generator/exportArtifacts'
import { isObject } from '../ingest/resourceLinks'
import { CLASSROOM_KEYS_SLUG } from './classroomManager'
import { deckOnPlanVersion, lessonAttachmentSelect } from './derivedLessonEffects'
import { distinctIds, relId } from './relId'
import { compareVersionOrder } from './semver'
import { notReplaced } from './versionReadAccess'

const versionFields = { semver: true, round: true, releaseFingerprint: true } as const
const missingIds = new Set<string>()

function warnMissingId(req: PayloadRequest, planId: number, rowId?: string | number) {
  const key = JSON.stringify([planId, rowId])
  if (missingIds.has(key)) return
  missingIds.add(key)
  req.payload.logger.warn({ planId, rowId }, 'Classroom Manager skipped content without an ARES ID')
}

// Only called behind classroomRead. A school key has no native collection access, so it reads the
// same Official-only projection through the system. A person's collection access still applies.
const contentRead = (req: PayloadRequest) =>
  ({
    depth: 0,
    pagination: false,
    overrideAccess: req.user?.collection === CLASSROOM_KEYS_SLUG,
    req,
  }) as const

export async function readClassroomUnits(req: PayloadRequest, where?: Where) {
  const read = contentRead(req)
  const { docs: plans } = await req.payload.find({
    collection: 'lesson-plans',
    where: { and: [{ officialVersion: { exists: true } }, ...(where ? [where] : [])] },
    select: { aresUnitId: true, officialVersion: true, subjectGrade: true },
    sort: 'id',
    ...read,
  })
  const ids = distinctIds(plans.map((plan) => relId(plan.officialVersion)))
  if (!ids.length) return []
  const { docs: versions } = await req.payload.find({
    collection: 'lesson-bundle-versions',
    where: { and: [{ id: { in: ids } }, notReplaced] },
    select: {
      ...versionFields,
      ...lessonAttachmentSelect,
      lessonPlan: true,
      title: true,
      meta: { substrand_id: true, filePrefix: true },
    },
    ...read,
  })
  const byId = new Map(versions.map((version) => [version.id, version]))
  return plans.flatMap((plan) => {
    const version = byId.get(relId(plan.officialVersion) ?? 0)
    if (!version || relId(version.lessonPlan) !== plan.id) return []
    const unitId = plan.aresUnitId
    if (!unitId) {
      warnMissingId(req, plan.id)
      return []
    }
    const lessons = (version.lessons ?? []).flatMap((lesson, index) => {
      if (!lesson.lessonId) {
        warnMissingId(req, plan.id, lesson.id ?? index)
        return []
      }
      return [
        {
          lessonId: lesson.lessonId,
          title: lesson.title ?? '',
          number: lesson.number ?? index + 1,
        },
      ]
    })
    return [{ plan, version, lessons, unitId }]
  })
}

type Unit = Awaited<ReturnType<typeof readClassroomUnits>>[number]

export async function readClassroomDecks(req: PayloadRequest, units: Unit[], lessonId?: string) {
  if (!units.length) return []
  const read = contentRead(req)
  const byPlan = new Map(units.map((unit) => [unit.plan.id, unit]))
  const { docs: decks } = await req.payload.find({
    collection: 'decks',
    where: { lessonPlan: { in: [...byPlan.keys()] }, officialVersion: { exists: true } },
    select: {
      lessonPlan: true,
      lessonKey: true,
      lessonNumber: true,
      substrandId: true,
      officialVersion: true,
    },
    ...read,
  })
  const shown = decks.flatMap((deck) => {
    const unit = byPlan.get(relId(deck.lessonPlan) ?? 0)
    const attached = unit && deckOnPlanVersion(deck, unit.version)
    const lesson = attached && unit.lessons.find((row) => row.number === attached.lessonNumber)
    return unit && attached && lesson && (!lessonId || lessonId === lesson.lessonId)
      ? [{ deck: attached, unit, lessonId: lesson.lessonId }]
      : []
  })
  const ids = distinctIds(shown.map(({ deck }) => relId(deck.officialVersion)))
  if (!ids.length) return []
  // The accessible deck's Official pointer is the grant. Its spec and aids are system-only build
  // inputs. Keep this read bound to those pointers and check the parent before using the inputs.
  const { docs: versions } = await req.payload.find({
    collection: 'deck-versions',
    where: { and: [{ id: { in: ids } }, notReplaced] },
    select: { ...versionFields, deck: true, createdAt: true, spec: true, aids: true },
    ...read,
    overrideAccess: true,
    showHiddenFields: true,
  })
  const byId = new Map(versions.map((version) => [version.id, version]))
  return shown.flatMap((entry) => {
    const version = byId.get(relId(entry.deck.officialVersion) ?? 0)
    return version && relId(version.deck) === entry.deck.id ? [{ ...entry, version }] : []
  })
}

export async function classroomDeckArtifacts(
  req: PayloadRequest,
  { deck, unit, version }: Awaited<ReturnType<typeof readClassroomDecks>>[number],
) {
  const spec = readDeckSpec(version.spec)
  if (!isObject(spec)) throw new Error(`Could not read presentation version ${version.id}`)
  const aids = readDeckAids(version.aids)
  const artifacts = await deckDownloadArtifacts(req, {
    planId: unit.plan.id,
    planVersion: unit.version,
    lessonNumber: deck.lessonNumber,
    versionId: version.id,
    createdAt: version.createdAt,
    spec,
    aids: Array.isArray(aids.aids) && aids.aids.length ? aids : undefined,
  })
  return {
    ...artifacts,
    tag: changeTag('pr', artifacts.pptxKey, artifacts.pdfKey, artifacts.aidsKey),
  }
}

// Tags are quoted entity-tags so the list value can be used verbatim as the ETag.
function changeTag(prefix: string, ...keys: (string | null)[]) {
  return `"${prefix}-${createHash('sha256').update(JSON.stringify(keys)).digest('hex')}"`
}

/**
 * Each version's tag: it changes when the version's Word and PDF files change. A version's content
 * never does, but an upload can give it its document IDs (issue 1177), which its files carry, so they
 * are part of the tag. A version without them keeps the tag it has always had. A trusted read: the
 * IDs are hidden from every caller, and only a hash leaves here.
 */
export async function classroomPlanTags(
  req: PayloadRequest,
  versionIds: number[],
): Promise<Map<number, string>> {
  if (!versionIds.length) return new Map()
  const { docs } = await req.payload.find({
    collection: 'lesson-bundle-versions',
    where: { id: { in: versionIds } },
    select: { meta: { documents: true } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
    showHiddenFields: true,
    req,
  })
  const idOf = new Map(docs.map(({ id, meta }) => [id, meta?.documents?.LessonSequence]))
  return new Map(
    versionIds.map((id) => {
      const documentId = idOf.get(id)
      return [id, changeTag('lp', versionScope(id), ...(documentId ? [documentId] : []))]
    }),
  )
}

type VersionOrder = {
  id: number
  semver: string
  round?: number | null
  releaseFingerprint?: string | null
}
type Official = { parentId: number; version: VersionOrder }

export async function matchingAresReleases(
  req: PayloadRequest,
  collection: 'lesson-bundle-versions' | 'deck-versions',
  officials: Official[],
): Promise<Set<number>> {
  const imported = officials.filter(({ version }) => version.releaseFingerprint)
  if (!imported.length) return new Set()
  const parentKey = collection === 'lesson-bundle-versions' ? 'lessonPlan' : 'deck'
  // The newer release may be private. Read only provenance metadata, and expose just a boolean.
  const { docs } = await req.payload.find({
    collection,
    where: {
      and: [
        { [parentKey]: { in: imported.map(({ parentId }) => parentId) } },
        { releaseFingerprint: { exists: true } },
        notReplaced,
      ],
    },
    select: { ...versionFields, [parentKey]: true },
    depth: 0,
    pagination: false,
    overrideAccess: true,
    req,
  })
  const newest = new Map<number, VersionOrder>()
  for (const row of docs) {
    const parent = relId('lessonPlan' in row ? row.lessonPlan : 'deck' in row ? row.deck : null)
    if (parent == null) continue
    const previous = newest.get(parent)
    if (!previous || compareVersionOrder(row, previous) > 0) newest.set(parent, row)
  }
  return new Set(
    imported
      .filter(({ parentId, version }) => newest.get(parentId)?.id === version.id)
      .map(({ version }) => version.id),
  )
}
