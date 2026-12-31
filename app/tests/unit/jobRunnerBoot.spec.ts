import type { Payload } from 'payload'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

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
vi.mock('../../src/collections/SupportingFiles', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/collections/SupportingFiles')>()),
  setSupportingFileDirectory: vi.fn(),
}))

let instance: Payload | undefined
beforeEach(() => {
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  vi.stubEnv('NEXT_PHASE', undefined)
  vi.stubEnv('JOBS_AUTORUN_CRON', '*/3 * * * * *')
  vi.stubEnv('SENTRY_DSN', '')
  vi.stubEnv('SERVER_URL', '')
  vi.stubEnv('PUBLIC_LIBRARY_ENABLED', '')
  vi.stubEnv('ALLOW_FIRST_USER_BOOTSTRAP', '')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  await instance?.destroy()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function configForBoot() {
  const config = await (await import('../../src/payload.config')).default
  config.secret = 'job-runner-boot-test'
  config.telemetry = false
  return config
}

it.each([
  ['public startup with no users', 'https://public.example.test', ''],
  ['public discovery with no public address', '', '1'],
])('leaves the runner stopped after refusing %s', { timeout: 30_000 }, async (_, url, library) => {
  const config = await configForBoot()
  vi.stubEnv('SERVER_URL', url)
  vi.stubEnv('PUBLIC_LIBRARY_ENABLED', library)
  const count = vi.fn().mockResolvedValue({ totalDocs: 0 })
  const db = { count } as unknown as Payload['db']
  const init = vi.spyOn(config.db, 'init').mockReturnValue(db)

  vi.useFakeTimers()
  await register()
  await vi.advanceTimersByTimeAsync(0)
  expect(init).toHaveBeenCalledTimes(1)

  // Other processes can write to the database. A later user must not reopen a refused boot.
  count.mockResolvedValue({ totalDocs: 1 })
  await vi.advanceTimersByTimeAsync(15_000)
  expect(init).toHaveBeenCalledTimes(1)
})

it(
  'runs a waiting job without an API request after Postgres becomes ready',
  { timeout: 30_000 },
  async () => {
    const config = await configForBoot()
    const unavailable = new Error('Postgres is not ready')
    const connect = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(unavailable)
      .mockResolvedValue(undefined)
    const db = {
      connect,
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
    await vi.advanceTimersByTimeAsync(0)
    expect(connect).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(12_000)

    expect(connect).toHaveBeenCalledTimes(3)
    const results = await Promise.all(run.mock.results.map(({ value }) => value))
    expect(results.filter(({ jobStatus }) => jobStatus)).toEqual([completedJob])
  },
)
