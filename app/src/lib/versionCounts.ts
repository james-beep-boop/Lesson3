import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { poolDb, rowsOf } from './txDb'

/**
 * Count versions per lesson plan in PostgreSQL instead of transferring one relationship stub per
 * version. Caller authentication is required: this raw aggregate intentionally mirrors
 * `lessonBundleVersionRead` for lists — every version a signed-in user may see, and replaced versions
 * (issue 770) only for a Site administrator (`includeReplaced`).
 */
export async function versionCountsByPlan(
  payload: Payload,
  { includeReplaced = false }: { includeReplaced?: boolean } = {},
): Promise<Map<number, number>> {
  const result = await poolDb(payload).execute(sql`
    SELECT "lesson_plan_id" AS "planId", COUNT(*)::integer AS "versionCount"
    FROM "lesson_bundle_versions"
    WHERE "lesson_plan_id" IS NOT NULL
      AND (${includeReplaced} OR "replaced_at" IS NULL)
    GROUP BY "lesson_plan_id"
  `)
  const counts = new Map<number, number>()
  for (const row of rowsOf(result)) {
    const planId = Number(row.planId)
    const versionCount = Number(row.versionCount)
    if (Number.isSafeInteger(planId) && Number.isSafeInteger(versionCount)) {
      counts.set(planId, versionCount)
    }
  }
  return counts
}
