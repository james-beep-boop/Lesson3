/**
 * `usageCounts` task — the nightly unique-users numbers (SPEC "Usage counts", issue 877).
 *
 * Writes "unique users so far" for every week of every running period and closes every period that
 * has ended: its final numbers are written and its seen list deleted (`closeUsagePeriods`). The seen
 * list keeps each user's first active week, so a run on any day writes exact numbers for every
 * earlier week. Payload's scheduler queues the next run from the last one it recorded, so after the
 * server was off it runs once soon after the start, and that run closes every period missed meanwhile.
 *
 * No task input: nothing about the pass is the caller's to choose.
 *
 * TRUST: a system path with no user. Each period closes in its own transaction, so one failure
 * leaves the others closed; the failed one stays in the seen list and closes on the next run.
 */
import type { TaskConfig } from 'payload'

import { captureException } from '../lib/errorTracking'
import { closeUsagePeriods, type UsagePeriodReport } from '../lib/usageCounts'
import { scheduleStatsHooks } from './scheduleStats'

export const USAGE_COUNTS_SLUG = 'usageCounts' as const

/**
 * Daily at 20:50 server time (UTC in the container: 23:50 in Nairobi). The time only decides how
 * fresh the running numbers are; Monday's run rewrites the week just ended with everyone in it.
 */
export const USAGE_COUNTS_CRON = '0 50 20 * * *'

export const usageCountsTask: TaskConfig<{
  input: Record<string, never>
  output: UsagePeriodReport
}> = {
  slug: USAGE_COUNTS_SLUG,
  schedule: [{ cron: USAGE_COUNTS_CRON, queue: 'default', hooks: scheduleStatsHooks }],
  handler: async ({ req: { payload } }) => {
    try {
      return { output: await closeUsagePeriods(payload) }
    } catch (err) {
      captureException(err, { task: USAGE_COUNTS_SLUG })
      throw err
    }
  },
}
