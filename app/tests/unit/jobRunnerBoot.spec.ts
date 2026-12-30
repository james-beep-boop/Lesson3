import type { Payload } from 'payload'
import { afterEach, expect, it, vi } from 'vitest'

import { register } from '../../src/instrumentation'

vi.mock('../../src/lib/serverOnlyPort', () => ({ startServerOnlyPort: vi.fn() }))
vi.mock('../../scripts/login-client.mjs', () => ({ installLoginClientTracking: vi.fn() }))
vi.mock('../../src/ingest/aresUpload/uploadTempDirectory', () => ({
  sweepExpiredAresUploads: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../../src/lib/searchEngineIndexing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/searchEngineIndexing')>()),
  installNoindexHeader: vi.fn(),
}))

let instance: Payload | undefined
afterEach(async () => {
  await instance?.destroy()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it(
  'runs a waiting job after server start without an API request',
  { timeout: 30_000 },
  async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs')
    vi.stubEnv('NEXT_PHASE', undefined)
    vi.stubEnv('JOBS_AUTORUN_CRON', '*/3 * * * * *')
    vi.stubEnv('SENTRY_DSN', '')
    const config = await (await import('../../src/payload.config')).default
    config.secret = 'job-runner-boot-test'
    config.telemetry = false
    const db = {
      drizzle: { execute: async () => ({ rows: [{ pending: false }] }) },
    } as unknown as Payload['db']
    vi.spyOn(config.db, 'init').mockReturnValue(db)
    const completedJob = {
      jobStatus: { 1: { status: 'success' as const } },
      remainingJobsFromQueried: 0,
    }
    const run = vi
      .fn<Payload['jobs']['run']>()
      .mockResolvedValueOnce(completedJob)
      .mockResolvedValue({ remainingJobsFromQueried: 0 })
    vi.spyOn(config, 'onInit').mockImplementation(async (payload) => {
      instance = payload
      payload.jobs.handleSchedules = async () => ({ errored: [], queued: [], skipped: [] })
      payload.jobs.run = run
    })
    vi.useFakeTimers({ now: new Date('2026-12-30T10:00:00.500Z') })
    await register()
    await vi.advanceTimersByTimeAsync(3_000)

    const results = await Promise.all(run.mock.results.map(({ value }) => value))
    expect(results.filter(({ jobStatus }) => jobStatus)).toEqual([completedJob])
  },
)
