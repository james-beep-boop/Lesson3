import { sql } from '@payloadcms/db-postgres'
import type { LessonBundleVersion, LessonPlan } from '../payload-types'
import { canonicalJson } from '../lib/canonicalJson'
import { relId } from '../lib/relId'
import { txDb } from '../lib/txDb'
import { releaseFingerprint, releaseFingerprintInput } from '../lib/identity/releaseFingerprint'
import { ARES_DOCUMENT_KINDS } from './contract'
import { IngestError } from './errors'
import type { IngestReq } from './types'
import type { AresRelease } from './lessonManifest'
import type { IngestBundleData } from './toBundle'

type DocumentIds = Record<string, string>
export type AresPlanIdentity = {
  unitId: string
  lessonIds: string[]
  /** `META.documents` by kind (contract 1.3.0). Absent when the file has none. */
  documents?: DocumentIds
}
export type PlanBinding = Pick<LessonPlan, 'id' | 'aresUnitId' | 'aresLessons'>
const bindingSelect = { aresUnitId: true, aresLessons: true } as const

/** The document IDs in a file's or a saved version's META. Payload pads an absent ID with null. */
function documentIds(meta: unknown): DocumentIds | undefined {
  const { documents } = (meta ?? {}) as { documents?: Record<string, string | null> | null }
  const ids = Object.entries(documents ?? {}).filter((entry): entry is [string, string] =>
    Boolean(entry[1]),
  )
  return ids.length ? Object.fromEntries(ids) : undefined
}

/** Read IDs only after the file has passed its own contract. Legacy revisions have neither key. */
export function incomingIdentity(data: IngestBundleData): AresPlanIdentity | null {
  const { unitId } = data.meta as { unitId?: string }
  if (!unitId) return null
  const documents = documentIds(data.meta)
  return {
    unitId,
    lessonIds: (data.lessons as { lessonId: string }[]).map((row) => row.lessonId),
    ...(documents ? { documents } : {}),
  }
}

const conflict = (detail: string): never => {
  throw new IngestError(
    `ARES ID conflict. ${detail} Check the IDs in the upstream file before uploading again.`,
  )
}

/**
 * Resolve permanent identity globally before consulting legacy plans. A lesson ID belongs
 * to one unit for the life of the plan, even if a version holding that lesson has been deleted.
 */
export async function resolvePlanBinding(
  req: IngestReq,
  identity: AresPlanIdentity,
  subjectGrade: number | null,
): Promise<PlanBinding | null> {
  const { docs } = await req.payload.find({
    collection: 'lesson-plans',
    where: {
      or: [
        { aresUnitId: { equals: identity.unitId } },
        { 'aresLessons.lessonId': { in: identity.lessonIds } },
      ],
    },
    select: { ...bindingSelect, subjectGrade: true },
    depth: 0,
    pagination: false,
    req,
  })
  const known = docs.find((plan) => plan.aresUnitId === identity.unitId)
  const reused = docs.find((plan) => plan.id !== known?.id)
  if (reused) {
    const id = reused.aresLessons?.find((l) => identity.lessonIds.includes(l.lessonId))?.lessonId
    conflict(`${id ?? 'A lesson ID in this file'} already belongs to unit ${reused.aresUnitId}.`)
  }
  if (known) {
    if (relId(known.subjectGrade) !== subjectGrade)
      conflict(`Unit ${identity.unitId} is already saved under a different subject or grade.`)
  }
  return known ?? null
}

export async function legacyPlanBinding(req: IngestReq, legacyId: number | null) {
  if (legacyId === null) return null
  const plan = await req.payload.findByID({
    collection: 'lesson-plans',
    id: legacyId,
    select: bindingSelect,
    depth: 0,
    disableErrors: true,
    req,
  })
  if (plan?.aresUnitId) {
    conflict(
      `This sub-strand already has unit ID ${plan.aresUnitId}. Upload the 1.2.0 file with its unit and lesson IDs.`,
    )
  }
  return plan
}

/** Keep the plan rows as well as their current coordinates so the writer can lock them even
 * when there is no Official yet. Payload versions do not carry their parent's Official status. */
export async function currentUnboundPlans(req: IngestReq, subjectGrade: number) {
  const { docs: plans } = await req.payload.find({
    collection: 'lesson-plans',
    where: {
      subjectGrade: { equals: subjectGrade },
      or: [{ aresUnitId: { exists: false } }, { aresUnitId: { equals: '' } }],
    },
    select: { ...bindingSelect, officialVersion: true },
    sort: 'id',
    depth: 0,
    pagination: false,
    req,
  })
  const ids = plans.flatMap((plan) => {
    const id = relId(plan.officialVersion)
    return id == null ? [] : [id]
  })
  const { docs: versions } = ids.length
    ? await req.payload.find({
        collection: 'lesson-bundle-versions',
        where: { id: { in: ids } },
        select: { lessonPlan: true, meta: { substrand_id: true, substrand_name: true } },
        depth: 0,
        pagination: false,
        req,
      })
    : { docs: [] }
  const byId = new Map(versions.map((version) => [version.id, version]))
  return plans
    .filter((plan) => !plan.aresUnitId)
    .map((plan) => {
      const version = byId.get(relId(plan.officialVersion) ?? 0)
      const meta = relId(version?.lessonPlan) === plan.id ? version?.meta : undefined
      return {
        plan,
        name: meta?.substrand_name?.trim() ?? '',
        number: meta?.substrand_id?.trim() ?? '',
      }
    })
}

export const sameLessonIds = (
  version: Pick<LessonBundleVersion, 'meta' | 'lessons'>,
  identity: AresPlanIdentity,
) =>
  version.meta?.unitId === identity.unitId &&
  version.lessons?.length === identity.lessonIds.length &&
  version.lessons.every((row, index) => row.lessonId === identity.lessonIds[index])

/** Whether both have exactly the same document IDs, or neither has any. `version` must have been read
 * with `showHiddenFields`, or its own IDs are missing. */
export const sameDocumentIds = (
  version: Pick<LessonBundleVersion, 'meta'>,
  { documents }: AresPlanIdentity,
) => canonicalJson(documentIds(version.meta) ?? {}) === canonicalJson(documents ?? {})

/**
 * Whether a file with this saved version's content, unit and lesson IDs brings document IDs the
 * version does not have yet. A file without any (1.2.0) changes nothing. Read `version` as for
 * `sameDocumentIds`, or a conflict goes unseen.
 */
export function bringsDocumentIds(
  version: Pick<LessonBundleVersion, 'meta'>,
  identity: AresPlanIdentity,
): boolean {
  if (!identity.documents || sameDocumentIds(version, identity)) return false
  if (documentIds(version.meta))
    throw new IngestError(
      'The document IDs do not match this saved release. Check the document IDs in the upstream file.',
    )
  return true
}

export function refuseRetiredLesson(id: string): never {
  return conflict(`${id} was retired in this unit.`)
}

/** Keep the ownership rows even after a lesson is retired. */
export function newLessonBindings(
  plan: PlanBinding | null,
  identity: AresPlanIdentity,
  retiring: readonly string[] = [],
) {
  const known = plan?.aresLessons ?? []
  const additions = identity.lessonIds.filter((id) => !known.some((row) => row.lessonId === id))
  if (!additions.length && !retiring.length) return null
  return [
    ...known.map((row) => (retiring.includes(row.lessonId) ? { ...row, retired: true } : row)),
    ...additions.map((lessonId) => ({ lessonId })),
  ]
}

/** Prove the complete content match and a unique mapping to this version's own lesson rows. */
async function adoptionRows(req: IngestReq, versionId: number, fingerprint: string) {
  const version = await req.payload.findByID({
    collection: 'lesson-bundle-versions',
    id: versionId,
    depth: 0,
    req,
  })
  const lessons = version.lessons ?? []
  const content = lessons.map((row) => releaseFingerprintInput({ lessons: [row] }))
  if (
    releaseFingerprint({ ...version }) !== fingerprint ||
    version.meta?.unitId ||
    lessons.some((row) => !row.id || row.lessonId) ||
    new Set(content).size !== content.length
  ) {
    conflict(
      `Saved version ${version.semver} does not have a unique content match for each lesson.`,
    )
  }
  return lessons.map((row) => row.id!)
}

export async function checkIdentityAdoption(
  req: IngestReq,
  versionId: number,
  fingerprint: string,
) {
  await adoptionRows(req, versionId, fingerprint)
}

/** The plan lock also protects its saved rows from concurrent saves/deletion. Leave content, semver,
 * Official, timestamps and cached artifacts alone by writing only the two nullable ID columns. */
export async function adoptVersionIdentity(
  req: IngestReq,
  versionId: number,
  fingerprint: string,
  identity: AresPlanIdentity,
  release?: AresRelease,
) {
  const rows = await adoptionRows(req, versionId, fingerprint)
  const db = await txDb(req, { requireTransaction: true })
  await db.execute(sql`
    UPDATE "lesson_bundle_versions" SET "meta_unit_id" = ${identity.unitId},
      "ares_identity_release_id" = ${release?.id ?? null},
      "ares_identity_release_date" = ${release?.date ?? null}
    WHERE "id" = ${versionId}
  `)
  await db.execute(sql`
    UPDATE "lesson_bundle_versions_lessons" AS lesson SET "lesson_id" = ids.lesson_id
    FROM (VALUES ${sql.join(
      rows.map((id, i) => sql`(${id}, ${identity.lessonIds[i]})`),
      sql`, `,
    )})
      AS ids(row_id, lesson_id)
    WHERE lesson."id" = ids.row_id AND lesson."_parent_id" = ${versionId}
  `)
}

const documentIdColumn = (kind: string) =>
  `meta_documents${kind.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}`

/** Like `adoptVersionIdentity`, under the same plan lock: only the six nullable ID columns. The
 * version's Word and PDF files carry these IDs, so the caller replaces its cached files after commit. */
export async function addVersionDocumentIds(
  req: IngestReq,
  versionId: number,
  documents: DocumentIds,
) {
  const db = await txDb(req, { requireTransaction: true })
  const columns = ARES_DOCUMENT_KINDS.map(
    (kind) => sql`${sql.identifier(documentIdColumn(kind))} = ${documents[kind] ?? null}`,
  )
  await db.execute(sql`
    UPDATE "lesson_bundle_versions" SET ${sql.join(columns, sql`, `)} WHERE "id" = ${versionId}
  `)
}
