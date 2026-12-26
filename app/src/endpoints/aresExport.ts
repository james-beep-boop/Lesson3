/**
 * ARES-format JSON export endpoint.
 *
 * Mounted on lesson-bundle-versions: GET /api/lesson-bundle-versions/:id/ares-export
 *
 * Returns the version in the ARES interchange format, ready for Manage → Upload ARES files
 * or scripts/ingest.ts at another school. The conversion is the same `bundleToAresData` the DOCX
 * generator uses — it is already proven to round-trip correctly.
 *
 * Access gate: caller must have READ access to the version (same rule as the DOCX export).
 * Files carrying system-only document IDs require administration access for the subject-grade.
 */
import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { findReadableVersion, readStoredAresDocuments } from '../lib/readBundle'
import { bundleToAresData, hasContent } from '../generator/adapter'
import { safePrefix } from '../generator/exportArtifacts'
import {
  hasCompleteAresIdentity,
  LEGACY_EXPORT_SCHEMA_VERSION,
  R2_SCHEMA_VERSION,
  R3_SCHEMA_VERSION,
} from '../ingest/contract'
import type { LessonBundleVersion, User } from '../payload-types'
import { isStaffUser, isSubjectAdminFor, toId } from '../access'

/**
 * All export revisions require `belowExpectations`. A plan
 * imported under 1.0.0 has no fourth level: it exports as an empty string — exactly what it prints (a blank
 * column) and what its release fingerprint already ignores — so re-importing the file changes nothing.
 */
function withFourRubricLevels(fe: unknown): unknown {
  if (!fe || typeof fe !== 'object' || !Array.isArray((fe as { rubric?: unknown }).rubric))
    return fe
  const group = fe as { rubric: Record<string, unknown>[] }
  return {
    ...group,
    rubric: group.rubric.map((row) => ({
      ...row,
      belowExpectations: typeof row.belowExpectations === 'string' ? row.belowExpectations : '',
    })),
  }
}

/** Read the hidden group only after the caller's version access has been checked. */
async function readExportDocuments(req: PayloadRequest, version: LessonBundleVersion, user: User) {
  const ids = await readStoredAresDocuments(req, version.id)
  if (!ids?.LessonSequence) return undefined
  if (!isSubjectAdminFor(user, toId(version.subjectGrade)))
    throw new APIError(
      'Only an administrator for this subject and grade can export this file.',
      403,
    )
  return Object.fromEntries(
    Object.entries(ids).flatMap(([kind, value]) =>
      typeof value === 'string' ? [[kind, value]] : [],
    ),
  )
}

async function bundleToAresJson(req: PayloadRequest, version: LessonBundleVersion, user: User) {
  const raw = bundleToAresData(version)
  const unitId = version.meta?.unitId
  const lessonIds = (version.lessons ?? []).map((lesson) => lesson.lessonId)
  const verified = hasCompleteAresIdentity(unitId, lessonIds)
  const documents = verified ? await readExportDocuments(req, version, user) : undefined
  return {
    schemaVersion: documents
      ? R3_SCHEMA_VERSION
      : verified
        ? R2_SCHEMA_VERSION
        : LEGACY_EXPORT_SCHEMA_VERSION,
    META: verified
      ? { ...(raw.META as object), unitId, ...(documents ? { documents } : {}) }
      : raw.META,
    UNIT: hasContent(raw.UNIT) ? raw.UNIT : null,
    LESSONS: verified
      ? (raw.LESSONS as Record<string, unknown>[]).map((lesson, index) => ({
          ...lesson,
          lessonId: lessonIds[index],
        }))
      : // An incomplete set of IDs is left out: the older contract has no lesson IDs.
        (raw.LESSONS as Record<string, unknown>[]).map(({ lessonId: _id, ...lesson }) => lesson),
    FINAL_EXPLANATION: withFourRubricLevels(raw.FINAL_EXPLANATION) ?? null,
    SUMMARY_TABLE: raw.SUMMARY_TABLE ?? null,
  }
}

export const aresExportEndpoint: Endpoint = {
  path: '/:id/ares-export',
  method: 'get',
  handler: async (req: PayloadRequest): Promise<Response> => {
    if (!isStaffUser(req.user)) throw new APIError('Unauthorized', 401)

    const id = req.routeParams?.id as string | undefined
    if (!id) throw new APIError('Missing version id', 400)

    const user = req.user
    const version = await findReadableVersion(req.payload, { id, user, req })
    if (!version) throw new APIError('Version not found', 404)

    // bundleToAresData coerces absent groups for the DOCX generator: clean() converts every
    // null/undefined leaf to '' so the generator never sees null, and absent FE/ST become
    // undefined (dropped by JSON.stringify). For interchange we need every required key present
    // and absent optional groups as explicit null so the ingest parser's key-presence check
    // (`k in result`) passes. We use hasContent() — the same leaf-string check the adapter uses
    // for FE/ST — rather than a nullish check on version.unit, because Payload can pad a
    // technically-present unit record with all-null fields that clean() collapses to all-empty
    // strings, producing UNIT: {} that fails contract validation on import.
    const body = JSON.stringify(await bundleToAresJson(req, version, user), null, 2)
    const prefix = safePrefix(version.meta?.filePrefix)
    const filename = `${prefix}.json`

    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    })
  },
}
