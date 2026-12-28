/**
 * Artifact pre-warming (teacher-first track T1, DECISIONS 2026-07-08) — enqueue
 * `generateVersionArtifact` for BOTH kinds the moment a version becomes Official, so teachers
 * hit a warm cache instead of the cold 202/poll path. Two callers: the lesson-plans
 * `afterChange` hook (`prewarmOfficialArtifacts` — every AUTHENTICATED pointer move: make-official,
 * the admin repair form, any future path) and first-ingest (a trusted system path with no
 * `req.user`, so it opts in explicitly).
 *
 * TRUST: called from already-authorized admin/system paths. Deliberately NOT rate-limited — it is
 * not a caller-driven surface.
 *
 * ENQUEUES OUTSIDE THE CALLER'S TRANSACTION via `enqueueDetached` (L3-03) — warming is side work and
 * must never be able to undo the pointer move or ingest it follows. Mechanism and the orphan trade
 * live in `lib/enqueue.ts`; the local consequence is noted at the call below.
 */

import { enqueueDetached } from '../lib/enqueue'
import { deleteExportArtifacts, isExportReady, versionScope } from '../generator/exportArtifacts'
import {
  GENERATE_VERSION_ARTIFACT_SLUG,
  findPendingExportJob,
  isPendingExportJobConflict,
  type GenerateVersionArtifactInput,
} from './generateVersionArtifact'
import { captureException } from '../lib/errorTracking'
import { readCacheKeyIds } from '../lib/readBundle'
import type { IngestReq } from '../ingest/index'

const KINDS = ['docx', 'pdf'] as const

/**
 * Enqueue docx+pdf generation for `versionId` unless each is already cached or in flight.
 * NEVER throws — a pre-warm failure must not fail the promotion/ingest it rides on (the
 * messagePing enqueue precedent): teachers just fall back to the cold 202/poll path.
 * Accepts ingest's partial req (type-only import — no runtime dependency on the ingest module).
 */
export async function prewarmVersionArtifacts(
  req: IngestReq,
  versionId: number,
  setupMaterialsJobId?: number,
): Promise<void> {
  try {
    // The files' cache scope includes the ARES IDs. Read outside the caller's transaction, like
    // the rest: a version it has not committed yet is not found, and has no cached files either.
    const scope = versionScope(versionId, await readCacheKeyIds(req.payload, versionId))
    // The fs readiness checks and exact pending-job reads are independent — overlap them.
    const [ready, pending] = await Promise.all([
      Promise.all(KINDS.map((kind) => isExportReady({ scope, kind }))),
      Promise.all(KINDS.map((kind) => findPendingExportJob(req.payload, { versionId, kind }))),
    ])
    // ORPHAN CASE (the primary write rolls back after we enqueue) is tolerable here: a missing
    // pre-warm just means the teacher takes the normal cold 202/poll path. The artifact job
    // findByID's the version and, since 2026-07-21, treats "gone" as a logged NO-OP rather than a
    // failure — no error-tracker capture, no failed job row for a benign outcome (same call
    // `messagePing` makes when its message vanished).
    //
    // Concurrent, not sequential: before L3-03 these inserts shared the caller's transaction
    // connection and HAD to serialise. `enqueueDetached` gives each its own, so the round trips
    // overlap — two per version, and this runs once per file across a 42-file ingest.
    const wanted = KINDS.map((kind) => ({
      kind,
      input: { versionId, kind } as GenerateVersionArtifactInput,
    }))
      .filter(({ kind }) => !ready[KINDS.indexOf(kind)])
      .filter(({ kind }) => !pending[KINDS.indexOf(kind)])
    await Promise.all(
      wanted.map(async ({ input }) => {
        try {
          await enqueueDetached(req.payload, {
            task: GENERATE_VERSION_ARTIFACT_SLUG,
            input,
            meta: setupMaterialsJobId ? { setupMaterialsJobId } : undefined,
          })
        } catch (error) {
          // Another promotion/request won the exact same pending-job insert. The database invariant
          // has already achieved the desired state, so this is a successful coalesce, not an alert.
          if (!isPendingExportJobConflict(error)) throw error
        }
      }),
    )
  } catch (err) {
    req.payload.logger.error({ err, versionId }, 'prewarmVersionArtifacts enqueue failed')
    captureException(err, { job: 'prewarmVersionArtifacts', versionId })
  }
}

/**
 * Drop the Word and PDF files made before an upload gave a saved version its lesson or document IDs
 * (issues 1177 and 1284), then prepare the new ones if it is Official. Call it after the commit.
 * Correctness does not wait for this: from the commit on, readers look under the version's new scope
 * (`versionScope`), so the old files are only taking up room, and failing to delete them is logged,
 * never thrown. No other cache holds these files: the export ZIP is built from them on each download.
 * The lesson page and the compare page have new keys too (`versionContentId`), and their old entries
 * age out.
 */
export async function replaceVersionArtifacts(
  req: IngestReq,
  versionId: number,
  official: boolean,
): Promise<void> {
  try {
    const ids = await readCacheKeyIds(req.payload, versionId)
    // Document IDs can come later than the unit and lesson IDs, so there may be files of each step.
    const old = [versionScope(versionId)]
    if (ids?.documents?.LessonSequence) old.push(versionScope(versionId, { unitId: ids.unitId }))
    await Promise.all(
      old.flatMap((scope) => KINDS.map((kind) => deleteExportArtifacts({ scope, kind }))),
    )
  } catch (err) {
    req.payload.logger.error({ err, versionId }, 'Could not delete the old files of a lesson plan')
  }
  if (official) await prewarmVersionArtifacts(req, versionId)
}
