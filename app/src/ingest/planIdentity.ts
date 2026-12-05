import { sql } from '@payloadcms/db-postgres'
import type { LessonBundleVersion, LessonPlan } from '../payload-types'
import { relId } from '../lib/relId'
import { txDb } from '../lib/txDb'
import { releaseFingerprint, releaseFingerprintInput } from '../lib/identity/releaseFingerprint'
import { IngestError } from './errors'
import type { IngestReq } from './index'
import type { AresRelease } from './lessonManifest'
import type { IngestBundleData } from './toBundle'

export type AresPlanIdentity = { unitId: string; lessonIds: string[] }
export type PlanBinding = Pick<LessonPlan, 'id' | 'aresUnitId' | 'aresLessons'>

/** Read IDs only after the file has passed its own contract. Legacy revisions have neither key. */
export function incomingIdentity(data: IngestBundleData): AresPlanIdentity | null {
  const { unitId } = data.meta as { unitId?: string }
  return unitId
    ? { unitId, lessonIds: (data.lessons as { lessonId: string }[]).map((row) => row.lessonId) }
    : null
}

const conflict = (detail: string): never => {
  throw new IngestError(
    `ARES ID conflict. ${detail} Check the IDs in the upstream file before uploading again.`,
  )
}

/**
 * Resolve permanent identity globally before consulting legacy coordinates. A lesson ID belongs
 * to one unit for the life of the plan, even if a version holding that lesson has been deleted.
 */
export async function resolvePlanBinding(
  req: IngestReq,
  identity: AresPlanIdentity | null,
  subjectGrade: number | null,
  findLegacy: () => Promise<number | null>,
): Promise<PlanBinding | null> {
  const select = { aresUnitId: true, aresLessons: true } as const
  if (identity) {
    const { docs } = await req.payload.find({
      collection: 'lesson-plans',
      where: {
        or: [
          { aresUnitId: { equals: identity.unitId } },
          { 'aresLessons.lessonId': { in: identity.lessonIds } },
        ],
      },
      select: { ...select, subjectGrade: true },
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
      return known
    }
  }
  const legacyId = await findLegacy()
  if (legacyId == null) return null
  const plan = await req.payload.findByID({
    collection: 'lesson-plans',
    id: legacyId,
    select,
    depth: 0,
    disableErrors: true,
    req,
  })
  if (plan?.aresUnitId) {
    conflict(
      identity
        ? `This sub-strand already has unit ID ${plan.aresUnitId}, but the file gives ${identity.unitId}.`
        : `This sub-strand already has unit ID ${plan.aresUnitId}. Upload the 1.2.0 file with its unit and lesson IDs.`,
    )
  }
  return plan
}

export const missingLessonId = (plan: PlanBinding | null, identity: AresPlanIdentity) =>
  plan?.aresLessons?.find((row) => !identity.lessonIds.includes(row.lessonId))?.lessonId

export const sameLessonIds = (
  version: Pick<LessonBundleVersion, 'meta' | 'lessons'>,
  identity: AresPlanIdentity,
) =>
  version.meta?.unitId === identity.unitId &&
  version.lessons?.length === identity.lessonIds.length &&
  version.lessons.every((row, index) => row.lessonId === identity.lessonIds[index])

export function refuseMissingLesson(id: string): never {
  return conflict(
    `This file is missing saved lesson ID ${id}. Keep the ID when you renumber a lesson.`,
  )
}

/** Extend the list only for a release that is actually being written or adopted. */
export function newLessonBindings(plan: PlanBinding | null, identity: AresPlanIdentity) {
  const known = plan?.aresLessons ?? []
  const additions = identity.lessonIds.filter((id) => !known.some((row) => row.lessonId === id))
  return additions.length ? [...known, ...additions.map((lessonId) => ({ lessonId }))] : null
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
