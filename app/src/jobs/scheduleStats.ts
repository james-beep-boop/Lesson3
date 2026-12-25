import { commitTransaction, initTransaction, killTransaction, type TaskConfig } from 'payload'

import { JOB_STATS_GLOBAL_SLUG } from '../access/generatedSurfaces'
import { takeAdvisoryLock } from '../lib/txDb'

type Schedule = NonNullable<TaskConfig['schedule']>[number]

export const scheduleStatsHooks: Schedule['hooks'] = {
  // Payload reads job statistics once per scheduling pass, then replaces the full JSON field for
  // each task. Refresh before its default write so all tasks retain their entries, including on
  // the first pass when the global has no schedule history.
  afterSchedule: async (args) => {
    const { req, defaultAfterSchedule, status, queueable } = args
    const ownsTransaction = req.transactionID == null
    try {
      const shouldCommit = await initTransaction(req)
      await takeAdvisoryLock(req, 'jobScheduleStats')
      const jobStats = await req.payload.db.findGlobal({ slug: JOB_STATS_GLOBAL_SLUG, req })
      await defaultAfterSchedule({ ...args, jobStats })
      if (shouldCommit) await commitTransaction(req)
    } catch (error) {
      if (ownsTransaction) {
        await killTransaction(req)
        delete req.transactionID
      }
      // Payload retries this hook with status 'error'. A second failure must leave the
      // scheduler free to process the other tasks.
      if (status !== 'error') throw error
      req.payload.logger.error(
        { err: error, task: queueable.taskConfig?.slug },
        'Could not record the job schedule',
      )
    }
  },
}
