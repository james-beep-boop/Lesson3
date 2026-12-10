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
 * A pass starting with empty statistics must record both nightly tasks. A second pass must keep
 * those entries and leave one pending job per task.
 */
import { describe, it, expect } from 'vitest'
import { createLocalReq, getPayload, initTransaction, killTransaction } from 'payload'

import config from '../../src/payload.config.js'
import { JOB_STATS_GLOBAL_SLUG } from '../../src/access/generatedSurfaces.js'
import { EXPIRE_EDIT_RECOVERY_SLUG } from '../../src/jobs/expireEditRecovery.js'
import { PURGE_DELETED_ITEMS_SLUG } from '../../src/jobs/purgeDeletedItems.js'

const nightlyTasks = [EXPIRE_EDIT_RECOVERY_SLUG, PURGE_DELETED_ITEMS_SLUG]

type Stats = {
  stats?: {
    scheduledRuns?: {
      queues?: Record<string, { tasks?: Record<string, { lastScheduledRun?: string }> }>
    }
  }
}

describe('job-statistics global stays writable by the scheduler', () => {
  it('records both nightly tasks on the first pass and keeps one pending job per task', async () => {
    const payload = await getPayload({ config, cron: false })
    const req = await createLocalReq({}, payload)
    expect(await initTransaction(req)).toBe(true)
    try {
      // Reproduce a first pass deterministically and roll back the test's changes to the shared DB.
      await payload.db.updateGlobal({ slug: JOB_STATS_GLOBAL_SLUG, data: { stats: {} }, req })
      for (let pass = 0; pass < 2; pass += 1) {
        const before = Date.now()
        const result = await payload.jobs.handleSchedules({ queue: 'default', req })
        expect(result.errored).toEqual([])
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
        where: { taskSlug: { in: nightlyTasks } },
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
