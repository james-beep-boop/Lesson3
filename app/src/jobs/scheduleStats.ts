import { commitTransaction, initTransaction, killTransaction, type TaskConfig } from 'payload'

import { JOB_STATS_GLOBAL_SLUG } from '../access/generatedSurfaces'
import { takeAdvisoryLock } from '../lib/txDb'

type Schedule = NonNullable<TaskConfig['schedule']>[number]

export const scheduleStatsHooks: Schedule['hooks'] = {
  // Payload reads job statistics once per scheduling pass, then replaces the full JSON field for
  // each task. Refresh before its default write so all tasks retain their entries, including on
  // the first pass when the global has no schedule history.
  afterSchedule: async (args) => {
    const { req, defaultAfterSchedule } = args
    const shouldCommit = await initTransaction(req)
    try {
      await takeAdvisoryLock(req, 'jobScheduleStats')
      const jobStats = await req.payload.db.findGlobal({ slug: JOB_STATS_GLOBAL_SLUG, req })
      await defaultAfterSchedule({ ...args, jobStats })
      if (shouldCommit) await commitTransaction(req)
    } catch (error) {
      if (shouldCommit) await killTransaction(req)
      throw error
    }
  },
}
