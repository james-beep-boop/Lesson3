/**
 * The background job runner's own part: keep going while jobs wait (issue 1367).
 *
 * PAYLOAD GAP: `autoRun` runs ONE batch per cron tick, waits for the whole batch and skips the ticks
 * that come meanwhile (installed payload 3.97.0 `dist/index.js` `_initializeCrons`). `AutorunCronConfig`
 * has no "keep going while jobs remain", so preparing a full grade spent about 16 of 44 minutes waiting
 * for ticks. Payload asks `shouldAutoRun` on every tick, so that hook starts the work in the free slots.
 */
import type { Payload } from 'payload'

import { isCopiedServer } from '../lib/copiedServer'

const busySlots = new WeakMap<Payload, number>()
const stopping = new WeakSet<Payload>()

/**
 * The `shouldAutoRun` hook: each tick puts every free slot to work, at most `slots` at once. It does not
 * wait for them, so Payload's own part of the tick (queueing the nightly tasks) still runs on time while
 * a long backlog is worked through. Always false: Payload must not start a batch besides the slots.
 */
export const fillJobSlots =
  (slots: number) =>
  (payload: Payload): boolean => {
    for (let free = slots - (busySlots.get(payload) ?? 0); free > 0; free--) void runSlot(payload)
    return false
  }

async function runSlot(payload: Payload): Promise<void> {
  busySlots.set(payload, (busySlots.get(payload) ?? 0) + 1)
  try {
    await runWaitingJobs(payload)
  } catch (err) {
    payload.logger.error({ err, msg: 'Error in the job runner' })
  } finally {
    busySlots.set(payload, busySlots.get(payload)! - 1)
  }
}

/**
 * Run waiting jobs one after another until none can be claimed. A job waiting for a retry cannot be
 * claimed, and an error ends the loop, so both wait for the next tick. Two slots cannot take the same
 * job: Payload claims it with a single `UPDATE … WHERE processing = false RETURNING id`
 * (`@payloadcms/drizzle` `dist/updateJobs.js`), and the slot that loses looks again.
 */
export async function runWaitingJobs(payload: Payload): Promise<void> {
  while (!(await isCopiedServer(payload)) && !stopping.has(payload)) {
    const { jobStatus } = await payload.jobs.run({ allQueues: true, limit: 1 })
    if (!jobStatus) return // nothing was claimed
  }
}

/**
 * Next finishes open requests before it exits. Without this the slots would go on taking jobs that the
 * exit then cuts off (`jobs/interruptedJobs.ts` recovers those). The signal is remembered, because it
 * can come before Payload has started its crons.
 */
export function stopJobsOnShutdown(payload: Payload): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => stopping.add(payload))
  }
}
