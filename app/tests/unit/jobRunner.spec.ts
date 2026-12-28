// Runs the real config through Payload's own `autoRun` crons, with only the queue faked (issue 1367).
import { BasePayload, type Payload } from 'payload'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { stopJobsOnShutdown } from '../../src/jobs/runner'

const TICK_MS = 3_000

let payload: Awaited<ReturnType<typeof startRunner>>

/** A queue of `waiting` jobs that each take `jobMs`, behind the crons the real config asks for. */
async function startRunner(jobMs: number, beforeCrons?: (instance: Payload) => void) {
  const queue = { waiting: 0, claims: 0, running: 0, mostAtOnce: 0, finished: 0 }
  const copied = vi.fn().mockReturnValue(false)
  const run = vi.fn(async ({ limit }: { limit: number }) => {
    queue.claims++
    const claimed = Math.min(limit, queue.waiting)
    if (!claimed) return { noJobsRemaining: true, remainingJobsFromQueried: 0 }
    queue.waiting -= claimed
    queue.running += claimed
    queue.mostAtOnce = Math.max(queue.mostAtOnce, queue.running)
    await new Promise((resolve) => setTimeout(resolve, jobMs))
    queue.running -= claimed
    queue.finished += claimed
    return { jobStatus: { 1: { status: 'success' } }, remainingJobsFromQueried: 0 }
  })
  const instance = {
    config: await (await import('../../src/payload.config')).default,
    crons: [] as Payload['crons'],
    jobs: { run, handleSchedules: vi.fn() },
    logger: { error: vi.fn() },
    db: { drizzle: { execute: async () => ({ rows: [{ pending: copied() }] }) } },
  }
  beforeCrons?.(instance as unknown as Payload)
  await BasePayload.prototype._initializeCrons.call(instance as unknown as Payload)
  return { ...instance, queue, copied }
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-28T10:00:00.500Z') })
  vi.stubEnv('JOBS_AUTORUN_CRON', '')
  vi.stubEnv('JOBS_AUTORUN_LIMIT', '')
})

afterEach(() => {
  for (const cron of payload.crons) cron.stop()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it(
  'runs every waiting job after one tick, two at a time, then waits for the tick again',
  { timeout: 30_000 },
  async () => {
    payload = await startRunner(100)
    payload.queue.waiting = 10
    // The first tick is 2.5 s away. Ten jobs in two slots need 0.5 s, so no second tick is involved.
    await vi.advanceTimersByTimeAsync(TICK_MS + 100)
    expect(payload.queue).toMatchObject({ finished: 10, mostAtOnce: 2 })
    expect(payload.jobs.run).toHaveBeenCalledWith({ allQueues: true, limit: 1 })

    // An empty queue is asked once per slot per tick, not in a loop.
    const claims = payload.queue.claims
    await vi.advanceTimersByTimeAsync(2 * TICK_MS)
    expect(payload.queue.claims - claims).toBe(4)
  },
)

it('gives a free slot the next job while the other slot is still busy', async () => {
  payload = await startRunner(100)
  payload.jobs.run.mockImplementationOnce(() => new Promise(() => {})) // one job that never ends
  payload.queue.waiting = 5
  await vi.advanceTimersByTimeAsync(TICK_MS + 100)
  expect(payload.queue).toMatchObject({ finished: 5, mostAtOnce: 1 })
})

it.each([
  { jobs: 'short', jobMs: 100 },
  { jobs: 'long', jobMs: 4 * TICK_MS },
])(
  'with a backlog of $jobs jobs, every tick queues the nightly tasks and none starts a second drain',
  async ({ jobMs }) => {
    payload = await startRunner(jobMs)
    payload.queue.waiting = 10_000
    await vi.advanceTimersByTimeAsync(10 * TICK_MS)
    expect(payload.jobs.handleSchedules).toHaveBeenCalledTimes(10)
    expect(payload.queue).toMatchObject({ mostAtOnce: 2, running: 2 })
  },
)

it('waits for the next tick after a runner error', async () => {
  payload = await startRunner(100)
  payload.jobs.run.mockRejectedValue(new Error('database down'))
  await vi.advanceTimersByTimeAsync(TICK_MS)
  expect(payload.jobs.run).toHaveBeenCalledTimes(2) // once per slot
  expect(payload.logger.error).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(TICK_MS)
  expect(payload.jobs.run).toHaveBeenCalledTimes(4)
})

it('checks for a copied server before every job', async () => {
  payload = await startRunner(100)
  payload.queue.waiting = 10
  payload.copied.mockReturnValueOnce(false).mockReturnValueOnce(false).mockReturnValue(true)
  await vi.advanceTimersByTimeAsync(3 * TICK_MS)
  expect(payload.jobs.run).toHaveBeenCalledTimes(2)
  expect(payload.queue.waiting).toBe(8)
})

const catchSignals = () => {
  const listen = vi.spyOn(process, 'once').mockReturnValue(process)
  return (signal: string) =>
    (listen.mock.calls.find(([name]) => name === signal)![1] as () => void)()
}

it.each(['SIGTERM', 'SIGINT'])('takes no new job after %s', async (signal) => {
  const send = catchSignals()
  payload = await startRunner(1_000, stopJobsOnShutdown)
  payload.queue.waiting = 10
  await vi.advanceTimersByTimeAsync(TICK_MS)
  expect(payload.queue.running).toBe(2)

  send(signal)
  await vi.advanceTimersByTimeAsync(3 * TICK_MS)
  expect(payload.queue).toMatchObject({ finished: 2, waiting: 8 })
})

it.each(['SIGTERM', 'SIGINT'])(
  'takes no job when %s came before Payload started its crons',
  async (signal) => {
    const send = catchSignals()
    payload = await startRunner(100, (instance) => {
      stopJobsOnShutdown(instance)
      send(signal)
    })
    payload.queue.waiting = 10
    await vi.advanceTimersByTimeAsync(3 * TICK_MS)
    expect(payload.jobs.run).not.toHaveBeenCalled()
  },
)
