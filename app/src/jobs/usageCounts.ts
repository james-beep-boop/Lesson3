/**
 * `usageCounts` task — the nightly unique-users numbers (SPEC "Usage counts", issue 877).
 *
 * Writes "unique users so far" for every running period and closes every period that has ended:
 * its final number is written and its seen list deleted (`closeUsagePeriods`). Payload's scheduler
 * queues the next run from the last one it recorded, so after the server was off it runs once soon
 * after the start, and that run closes every period missed meanwhile.
 *
 * No task input: nothing about the pass is the caller's to choose.
 *
 * TRUST: a system path with no user. Each period closes in its own transaction, so one failure
 * leaves the others closed; the failed one stays in the seen list and closes on the next run.
 */
import {
  commitTransaction,
  createLocalReq,
  initTransaction,
  killTransaction,
  type Payload,
  type TaskConfig,
} from 'payload'

import { captureException } from '../lib/errorTracking'
import { txDb, type DrizzleHandle } from '../lib/txDb'
import { closeUsagePeriods, type UsagePeriodReport } from '../lib/usageCounts'
import { scheduleStatsHooks } from './scheduleStats'

export const USAGE_COUNTS_SLUG = 'usageCounts' as const

/**
 * Daily at 20:50 server time. The container runs in UTC, so this is 23:50 in Nairobi: the last run
 * of each week falls on Sunday night, and its "so far" number covers almost the whole week.
 */
export const USAGE_COUNTS_CRON = '0 50 20 * * *'

/** Run `work` inside one database transaction of its own. */
export function inOwnTransaction(payload: Payload) {
  return async (work: (db: DrizzleHandle) => Promise<void>) => {
    const req = await createLocalReq({}, payload)
    await initTransaction(req)
    try {
      await work(await txDb(req, { requireTransaction: true }))
      await commitTransaction(req)
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  }
}

export const usageCountsTask: TaskConfig<{
  input: Record<string, never>
  output: UsagePeriodReport
}> = {
  slug: USAGE_COUNTS_SLUG,
  schedule: [{ cron: USAGE_COUNTS_CRON, queue: 'default', hooks: scheduleStatsHooks }],
  handler: async ({ req: { payload } }) => {
    try {
      return { output: await closeUsagePeriods(payload, inOwnTransaction(payload)) }
    } catch (err) {
      captureException(err, { task: USAGE_COUNTS_SLUG })
      throw err
    }
  },
}
