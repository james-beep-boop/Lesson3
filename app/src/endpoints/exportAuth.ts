/**
 * Shared authorization + spec resolution for the version export endpoints (SPEC §9).
 *
 * The export download (`/export`), its prepare (POST), and its status poll (`/export/status`) must
 * apply the SAME gate — caller READ access — and derive the SAME `ArtifactSpec`, or the three can
 * drift (a job enqueued under one gate but status-checked under another). Centralising it here makes
 * that impossible: every handler calls `authorizeVersionExportRequest` and gets back the readable
 * version plus its artifact spec, or it throws the right APIError.
 */
import { APIError, type PayloadRequest, type TransformCollectionWithSelect } from 'payload'

import { versionScope, type ArtifactSpec } from '../generator/exportArtifacts'
import { parseExportKind } from './parseFormat'
import { findReadableVersion, readStoredAresDocuments } from '../lib/readBundle'
import type { User } from '../payload-types'

/** The fields the export callers use (download name, usage count, job input). A version carries the
 *  whole lesson bundle, and the status poll runs every 1.5 s during an export, so read only these. */
const exportVersionSelect = { lessonPlan: true, meta: { filePrefix: true } } as const

/** The version as {@link authorizeVersionExportRequest} reads it: only the selected fields. */
export type ExportVersion = TransformCollectionWithSelect<
  'lesson-bundle-versions',
  typeof exportVersionSelect
>

/**
 * Authorize + resolve the export spec for a `lesson-bundle-version` (SPEC §9, Official-version model).
 * Enforces the caller's READ access (not-visible → 404). There is NO published/exportable gate —
 * a retained version is immutable and already passed `enforceBundleVersionGeneratable` at create,
 * so it is inherently exportable. The cache scope is the immutable version id and its document IDs,
 * which are hidden from the caller, so they come from a trusted read after the caller's own.
 */
export async function authorizeVersionExportRequest(
  req: PayloadRequest,
): Promise<{ version: ExportVersion; spec: ArtifactSpec }> {
  const id = req.routeParams?.id as string | undefined
  if (!id) throw new APIError('Missing version id', 400)

  const kind = parseExportKind(req)

  const version = await findReadableVersion(req.payload, {
    id,
    user: req.user as User,
    req,
    select: exportVersionSelect,
  })
  if (!version) throw new APIError('Version not found', 404)

  const documents = await readStoredAresDocuments(req, Number(version.id))
  return { version, spec: { scope: versionScope(version.id, documents), kind } }
}
