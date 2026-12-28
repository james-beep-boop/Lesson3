/**
 * The background job runner's own part: keep going while jobs wait (issue 1367).
 *
 * PAYLOAD GAP: `autoRun` runs ONE batch per cron tick, waits for the whole batch and skips the ticks
 * that come meanwhile (installed payload 3.97.0 `dist/index.js` `_initializeCrons`). `AutorunCronConfig`
 * has no "keep going while jobs remain", so preparing a full grade spent about 16 of 44 minutes waiting
 * for ticks. Payload awaits `shouldAutoRun` inside the tick, so the loop lives there. Its `protect`
 * (no second run while one is going), its error log and its scheduler all still apply.
 */
import type { Payload } from 'payload'

import { isCopiedServer } from '../lib/copiedServer'

/**
 * One cron per slot, each running one job at a time, so a slot takes a new job as soon as it is free.
 * Two slots cannot take the same job: Payload claims it with a single
 * `UPDATE … WHERE processing = false RETURNING id` (`@payloadcms/drizzle` `dist/updateJobs.js`), and
 * the slot that loses looks again. Only the first slot queues the nightly tasks, or each slot would.
 */
export const jobSlots = (cron: string, slots: number) =>
  Array.from({ length: slots }, (_, slot) => ({
    cron,
    allQueues: true,
    limit: 1,
    disableScheduling: slot > 0,
  }))

/**
 * The `shouldAutoRun` hook: run waiting jobs one after another until none can be claimed. A job waiting
 * for a retry cannot be claimed, and an error ends the loop, so both wait for the next tick. Always
 * false, because the jobs have been run here and Payload must not start one more.
 */
export async function runWaitingJobs(payload: Payload): Promise<boolean> {
  // `crons` is empty once the app is shutting down (`payload.destroy`, `stopJobsOnShutdown`).
  while (!(await isCopiedServer(payload)) && payload.crons.length > 0) {
    const { jobStatus } = await payload.jobs.run({ allQueues: true, limit: 1 })
    if (!jobStatus) break // nothing was claimed
  }
  return false
}

/**
 * Next finishes open requests before it exits, and nothing calls `payload.destroy`. Without this the
 * loop would go on taking jobs that the exit then cuts off (`jobs/interruptedJobs.ts` recovers those).
 */
export function stopJobsOnShutdown(payload: Payload): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      for (const cron of payload.crons.splice(0)) cron.stop()
    })
  }
}
