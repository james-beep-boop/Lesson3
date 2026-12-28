import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { poolDb, rowsOf, sqlIdList } from '../../lib/txDb'
import type { CleanupWarning } from '../aresUpload/types'
import { isObject } from '../resourceLinks'

export type SetupPreparation = {
  startedAt: string
  plans: number[]
  decks: number[]
  cleanupWarnings?: CleanupWarning[]
  jobIds?: number[]
  completion?: { at: string; failedCount: number }
}

export function hasPreparation(prep: unknown): prep is SetupPreparation {
  return (
    isObject(prep) &&
    Array.isArray(prep.plans) &&
    Array.isArray(prep.decks) &&
    typeof prep.startedAt === 'string'
  )
}

/** Find the work setup can wait for, including prewarms already in flight when setup started. */
export async function preparationJobs(payload: Payload, prep: SetupPreparation) {
  if (prep.jobIds?.length === 0 || (!prep.plans.length && !prep.decks.length)) return []
  const rows = rowsOf(
    await poolDb(payload).execute(sql`
      SELECT id, task_slug AS task, input, has_error
      FROM payload_jobs
      WHERE task_slug IN ('generateVersionArtifact', 'prewarmDeckArtifacts')
        AND completed_at IS NULL
        AND ${
          prep.jobIds
            ? sql`id IN (${sqlIdList(prep.jobIds)})`
            : sql`(has_error IS NOT TRUE OR updated_at >= ${prep.startedAt}::timestamptz)`
        }
    `),
  )
  const plans = new Set(prep.plans)
  const decks = new Set(prep.decks)
  return rows.flatMap(({ id, task, input, has_error }) => {
    if (typeof id !== 'number' || !isObject(input)) return []
    const plan = task === 'generateVersionArtifact'
    const version = plan ? input.versionId : input.deckVersionId
    if (typeof version !== 'number' || !(plan ? plans : decks).has(version)) return []
    return [{ id, file: `${task}:${version}`, failed: has_error === true }]
  })
}
