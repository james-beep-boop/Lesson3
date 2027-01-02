/**
 * Upload/import orchestration (SPEC §7): read ARES data files (`.js` modules OR `.json` exports) →
 * create a LessonPlan plus its version 1.0.0 (Official) via the Local API. The dev CLI is atomic.
 * Upload ARES files and the supported import-lessons CLI use the valid subset. The read step
 * parses JSON or extracts data with a safe AST parse for the dev CLI's `.js` (see `extract.ts`).
 *
 * The writer uses the Local API as the system so it can set system-owned fields. The upload
 * checks the caller's permissions for each destination and file kind first.
 *
 * Lifecycle: valid uploads create version 1.0.0 and immediately mark that exact snapshot
 * Official via the parent LessonPlan. Later edits create additional non-official snapshots;
 * A confirmed new ARES release replaces an ARES Official under the locks. A teacher Official stays
 * unchanged for administrator review.
 *
 * SubjectGrade: resolved by EXACT (Subject.name, grade) match, and nothing is ever created silently.
 * The dev CLI requires existing taxonomy. Supported imports ask like the web upload, which
 * reports every missing item across the request and writes nothing until
 * the Site Administrator approves; the resubmitted upload then creates exactly the approved items the
 * files need, in the same transaction as the plans. Near-miss names: see `taxonomy.ts`.
 */
import { narrowMissing, prepareItems } from './prepare'
import { checkNumberClaims, planDocumentIdClaims, releasePreview } from './releasePreview'
import type { TaxonomyKey } from './taxonomy'
import type { CreatedTaxonomyRecord, IngestItem, IngestReq } from './types'

export { ingestItems, ingestPaths } from './devCli'
export { validatePlanContent } from './prepare'
export { newPlanDecisions } from './releasePreview'
export type { IngestItem, IngestReq } from './types'
export { lockSubjectGrades, writePrepared } from './write'

/** Trusted read-only plan pre-flight, usable on the combined upload's transaction. */
export async function checkPlanUpload(
  req: IngestReq,
  items: IngestItem[],
  approvals?: TaxonomyKey[],
  createdHere?: ReadonlyMap<string, CreatedTaxonomyRecord>,
) {
  const { payload } = req
  const preflight = await prepareItems(payload, items, true, approvals, req, createdHere)
  const { rejected } = preflight
  // A zip/directory is one set. A refused set never prevents unrelated sets' valid files.
  const {
    preview: official,
    refused,
    rejected: identityRejected,
  } = await releasePreview(payload, preflight.prepared, req)
  const refusedSets = new Set(refused.map((e) => e.setId))
  const eligible = preflight.prepared.filter((p) => !refusedSets.has(p.setId))
  const errors = new Map(identityRejected.map(({ item, error }) => [item, error]))
  for (const { item, error } of await planDocumentIdClaims(req, eligible)) errors.set(item, error)
  // A file that cannot be imported cannot free a number for another file in the batch.
  for (const { item, error } of checkNumberClaims(
    eligible.filter((p) => !errors.has(p)),
    official,
  )) {
    errors.set(item, error)
  }
  for (const [item, error] of errors) rejected.push({ file: item.name, error })
  const prepared = eligible.filter((p) => !errors.has(p))
  const missing = narrowMissing(preflight.missing, prepared)
  return {
    base: { rejected, missing },
    prepared,
    official,
    refused,
    subjectGradeOf: preflight.subjectGradeOf,
    planLocks: preflight.planLocks,
  }
}
