import type { Payload } from 'payload'
import { checkPlanUpload, newPlanDecisions, writePrepared, type IngestItem } from '../../src/ingest'
import { previewToken, type PlanUpdate } from '../../src/ingest/releaseDecision'
import type { TaxonomyKey } from '../../src/ingest/taxonomy'

type CheckedPlans = Awaited<ReturnType<typeof checkPlanUpload>>

export const planCheckToken = ({ official, prepared }: CheckedPlans, mode?: PlanUpdate) =>
  previewToken(official, mode, newPlanDecisions(prepared))

/** Exercise the shared plan checker and writer with in-memory fixtures. */
export async function writePlanFixture(
  payload: Payload,
  files: IngestItem[],
  taxonomy?: TaxonomyKey[],
) {
  const checked = await checkPlanUpload({ payload }, files, taxonomy)
  const written = checked.prepared.length
    ? await writePrepared(payload, checked.prepared, {})
    : { bundles: [], created: [] }
  return { ...checked, ...written }
}
