/**
 * The scheduler still writes its statistics after the API is closed (access/generatedSurfaces.ts).
 *
 * The job-statistics global now refuses every API write (audit F-C22-001, 2026-10-24). That is safe
 * only because Payload's scheduler reads and writes it through `payload.db.*`, which never consults
 * access — verified in installed Payload 3.91.0 (`handleSchedules/index.js`,
 * `defaultAfterSchedule.js`). This pins that invariant: if a future Payload routes the write through
 * access checks, scheduling would silently stop and 30-day draft expiry with it. Nothing else would
 * notice.
 *
 * A pass starting with empty statistics must record every nightly task (draft expiry, purging
 * deleted items and, since issue 877, the usage counts). A second pass must keep those entries and
 * leave one pending job per task.
 */
import { beforeAll, describe, it, expect } from 'vitest'
import { createLocalReq, getPayload, initTransaction, killTransaction, type Payload } from 'payload'

import config from '../../src/payload.config.js'
import { JOB_STATS_GLOBAL_SLUG } from '../../src/access/generatedSurfaces.js'
import { EXPIRE_EDIT_RECOVERY_SLUG } from '../../src/jobs/expireEditRecovery.js'
import { PURGE_DELETED_ITEMS_SLUG } from '../../src/jobs/purgeDeletedItems.js'
import { USAGE_COUNTS_SLUG } from '../../src/jobs/usageCounts.js'

const nightlyTasks = [EXPIRE_EDIT_RECOVERY_SLUG, PURGE_DELETED_ITEMS_SLUG, USAGE_COUNTS_SLUG]

type Stats = {
  stats?: {
    scheduledRuns?: {
      queues?: Record<string, { tasks?: Record<string, { lastScheduledRun?: string }> }>
    }
  }
}

describe('job-statistics global stays writable by the scheduler', () => {
  let payload: Payload

  // Schema introspection runs on every Payload boot in CI. Give it the same setup budget
  // as the restore integration fixtures and keep the scheduler itself under the test timeout.
  beforeAll(async () => {
    payload = await getPayload({ config, cron: false })
  }, 60_000)

  it('records every nightly task on the first pass and keeps one pending job per task', async () => {
    const req = await createLocalReq({}, payload)
    expect(await initTransaction(req)).toBe(true)
    try {
      // Start with no schedule history or jobs for these tasks. The rollback restores both.
      await payload.db.deleteMany({
        collection: 'payload-jobs',
        where: { taskSlug: { in: nightlyTasks }, 'meta.scheduled': { equals: true } },
        req,
      })
      await payload.db.updateGlobal({ slug: JOB_STATS_GLOBAL_SLUG, data: { stats: {} }, req })
      for (let pass = 0; pass < 2; pass += 1) {
        const before = Date.now()
        const result = await payload.jobs.handleSchedules({ queue: 'default', req })
        expect(result.errored).toEqual([])
        const scheduled = pass === 0 ? result.queued : result.skipped
        expect(scheduled.map(({ taskConfig }) => taskConfig?.slug).sort()).toEqual(
          [...nightlyTasks].sort(),
        )
        const stats = (await payload.findGlobal({
          slug: JOB_STATS_GLOBAL_SLUG,
          overrideAccess: true,
          req,
        })) as Stats
        for (const task of nightlyTasks) {
          const recorded =
            stats.stats?.scheduledRuns?.queues?.default?.tasks?.[task]?.lastScheduledRun
          expect(recorded, `the scheduler must still write statistics for ${task}`).toBeDefined()
          // Allow for the database round-trip truncating milliseconds.
          expect(new Date(recorded as string).getTime()).toBeGreaterThanOrEqual(before - 1000)
        }
      }

      const { docs } = await payload.find({
        collection: 'payload-jobs',
        where: { taskSlug: { in: nightlyTasks }, 'meta.scheduled': { equals: true } },
        limit: 100,
        depth: 0,
        overrideAccess: true,
        req,
      })
      const pending = docs.filter(
        (job) =>
          !job.completedAt && !job.hasError && (job.meta as { scheduled?: boolean })?.scheduled,
      )
      expect(pending.map(({ taskSlug }) => taskSlug).sort()).toEqual([...nightlyTasks].sort())
    } finally {
      await killTransaction(req)
    }
  })
})
