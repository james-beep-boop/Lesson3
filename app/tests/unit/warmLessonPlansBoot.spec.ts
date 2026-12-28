import type { Payload, SanitizedConfig } from 'payload'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GENERATOR_RENDER_VERSION } from '../../src/generator/renderVersion'
import { DECK_RENDER_VERSION } from '../../src/decks/renderVersion'

const { captureException, clearArtifactsForNewRender } = vi.hoisted(() => ({
  captureException: vi.fn(),
  clearArtifactsForNewRender: vi.fn(),
}))
const prewarmDeckArtifacts = vi.hoisted(() => vi.fn())
vi.mock('../../src/jobs/prewarmDeckArtifacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/jobs/prewarmDeckArtifacts')>()),
  prewarmDeckArtifacts,
}))
const recoverInterruptedJobs = vi.hoisted(() => vi.fn())
vi.mock('../../src/jobs/interruptedJobs', () => ({ recoverInterruptedJobs }))
vi.mock('../../src/lib/errorTracking', () => ({ captureException }))
// Boot must never empty a real cache folder from a unit test (issue 1054).
vi.mock('../../src/generator/artifactCache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/generator/artifactCache')>()),
  clearArtifactsForNewRender,
}))
vi.mock('../../src/collections/SupportingFiles', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/collections/SupportingFiles')>()),
  setSupportingFileDirectory: vi.fn(),
}))

beforeEach(() => {
  vi.clearAllMocks()
  clearArtifactsForNewRender.mockResolvedValue(false)
  vi.stubEnv('SERVER_URL', '')
  vi.stubEnv('PUBLIC_LIBRARY_ENABLED', '')
})

afterEach(() => vi.unstubAllEnvs())

function bootPayload(config: SanitizedConfig) {
  const takeLock = vi.fn().mockResolvedValue({ rows: [{ acquired: true }] })
  const findWaiting = vi.fn().mockResolvedValue({ rows: [] })
  const execute = vi.fn(async (query: SQL) => {
    const statement = new PgDialect().sqlToQuery(query)
    return statement.sql.includes('pg_try_advisory_xact_lock')
      ? takeLock(statement)
      : findWaiting(statement)
  })
  return {
    config,
    count: vi.fn().mockResolvedValue({ totalDocs: 0 }),
    findWaiting,
    find: vi.fn().mockResolvedValue({ docs: [{ officialVersion: 41 }, { officialVersion: 42 }] }),
    takeLock,
    jobs: { queue: vi.fn(), run: vi.fn().mockResolvedValue({ noJobsRemaining: true }) },
    logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
    db: {
      push: false,
      drizzle: { execute: vi.fn().mockResolvedValue({ rows: [{ pending: false }] }) },
      beginTransaction: vi.fn().mockResolvedValue('boot'),
      commitTransaction: vi.fn(),
      rollbackTransaction: vi.fn(),
      sessions: { boot: { db: { execute } } },
    },
  }
}

it(
  'boots while the lookup is pending and queues just one warmer across successive boots',
  { timeout: 30_000 },
  async () => {
    const config = await (await import('../../src/payload.config')).default
    expect(config.jobs.tasks).toContainEqual(
      expect.objectContaining({ slug: 'warmLessonPlans', retries: 0 }),
    )
    const payload = bootPayload(config)
    const boot = () => config.onInit!(payload as unknown as Payload)

    let releaseLookup!: (value: { rows: object[] }) => void
    const waitingForLookup = new Promise<{ rows: object[] }>((resolve) => {
      releaseLookup = resolve
    })
    payload.findWaiting.mockReturnValueOnce(waitingForLookup)
    await boot()
    expect(payload.jobs.queue).not.toHaveBeenCalled()
    releaseLookup({ rows: [] })
    await vi.waitFor(() => expect(payload.db.commitTransaction).toHaveBeenCalledTimes(1))

    payload.findWaiting.mockResolvedValueOnce({ rows: [{ id: 1 }] })
    await boot()
    await vi.waitFor(() => expect(payload.db.commitTransaction).toHaveBeenCalledTimes(2))

    // A live worker owns the lock, so boot does not need to look at job rows.
    payload.takeLock.mockResolvedValueOnce({ rows: [{ acquired: false }] })
    await boot()
    await vi.waitFor(() => expect(payload.db.commitTransaction).toHaveBeenCalledTimes(3))
    expect(payload.findWaiting).toHaveBeenCalledTimes(2)

    expect(payload.findWaiting).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining('"processing" IS FALSE'),
        params: ['warmLessonPlans', String(GENERATOR_RENDER_VERSION)],
      }),
    )
    expect(payload.jobs.queue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        task: 'warmLessonPlans',
        queue: 'default',
        input: { renderVersion: GENERATOR_RENDER_VERSION },
      }),
    )
  },
)

it.each([
  { processing: true, renderVersion: GENERATOR_RENDER_VERSION },
  { processing: false, renderVersion: GENERATOR_RENDER_VERSION - 1 },
])('starts a fresh scan with a leftover job %j', { timeout: 30_000 }, async (leftover) => {
  const config = await (await import('../../src/payload.config')).default
  const payload = bootPayload(config)
  payload.findWaiting.mockImplementation(({ sql, params }) => {
    const excludesProcessing = sql.includes('"processing" IS FALSE')
    const matchesRender =
      !sql.includes(`"input" ->> 'renderVersion' =`) ||
      params.includes(String(leftover.renderVersion))
    const matches = !(excludesProcessing && leftover.processing) && matchesRender
    return { rows: matches ? [leftover] : [] }
  })
  await config.onInit!(payload as unknown as Payload)
  await vi.waitFor(() => expect(payload.db.commitTransaction).toHaveBeenCalledTimes(1))
  expect(payload.jobs.queue).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      task: 'warmLessonPlans',
      input: { renderVersion: GENERATOR_RENDER_VERSION },
    }),
  )
})

it.each([
  ['the app server', 'nodejs', 1],
  ['a script, which can run beside the app', undefined, 0],
])(
  'recovers interrupted jobs at the start of %s',
  { timeout: 30_000 },
  async (_, runtime, calls) => {
    vi.stubEnv('NEXT_RUNTIME', runtime)
    const config = await (await import('../../src/payload.config')).default
    const payload = bootPayload(config)
    await config.onInit!(payload as unknown as Payload)
    expect(recoverInterruptedJobs).toHaveBeenCalledTimes(calls)
    await vi.waitFor(() => expect(payload.db.commitTransaction).toHaveBeenCalledTimes(1))
  },
)

it('skips the warmer when the users table does not exist', { timeout: 30_000 }, async () => {
  const config = await (await import('../../src/payload.config')).default
  const payload = bootPayload(config)
  payload.count.mockRejectedValue({ code: '42P01' })
  await config.onInit!(payload as unknown as Payload)
  expect(payload.db.beginTransaction).not.toHaveBeenCalled()
  expect(payload.jobs.queue).not.toHaveBeenCalled()
})

it('holds the warmer and the job runner while a copied school awaits a decision', async () => {
  const config = await (await import('../../src/payload.config')).default
  const payload = bootPayload(config)
  const instance = payload as unknown as Payload
  payload.db.drizzle.execute.mockResolvedValue({ rows: [{ pending: true }] })
  await config.onInit!(instance)
  expect(payload.db.beginTransaction).not.toHaveBeenCalled()
  expect(payload.jobs.queue).not.toHaveBeenCalled()
  // The hook starts the jobs without waiting for them.
  const settled = () => new Promise((resolve) => setImmediate(resolve))
  await config.jobs.shouldAutoRun!(instance)
  await settled()
  expect(payload.jobs.run).not.toHaveBeenCalled()

  payload.db.drizzle.execute.mockResolvedValue({ rows: [{ pending: false }] })
  await config.jobs.shouldAutoRun!(instance)
  await settled()
  expect(payload.jobs.run).toHaveBeenCalledTimes(2) // once per slot
})

it('logs and captures an enqueue failure without rejecting boot', { timeout: 30_000 }, async () => {
  const config = await (await import('../../src/payload.config')).default
  const payload = bootPayload(config)
  const err = new Error('Job insert failed')
  payload.jobs.queue.mockRejectedValue(err)

  await expect(config.onInit!(payload as unknown as Payload)).resolves.toBeUndefined()
  await vi.waitFor(() =>
    expect(captureException).toHaveBeenCalledWith(err, { job: 'warmLessonPlans' }),
  )
  expect(payload.db.rollbackTransaction).toHaveBeenCalledWith('boot')
  expect(payload.logger.error).toHaveBeenCalledWith({ err }, 'warmLessonPlans enqueue failed')
})

it.each([
  ['emptied the cache', () => clearArtifactsForNewRender.mockResolvedValue(true)],
  ['failed to empty it', () => clearArtifactsForNewRender.mockRejectedValue(new Error('EACCES'))],
])(
  'restarts the scan from the first plan after boot %s, despite a waiting resumed scan',
  { timeout: 30_000 },
  async (_label, clear) => {
    clear()
    const config = await (await import('../../src/payload.config')).default
    const payload = bootPayload(config)
    // A scan that already visited plans 1 to 40 is waiting with the current render version.
    payload.findWaiting.mockResolvedValue({ rows: [{ id: 7 }] })

    await expect(config.onInit!(payload as unknown as Payload)).resolves.toBeUndefined()
    await vi.waitFor(() => expect(payload.db.commitTransaction).toHaveBeenCalledTimes(1))

    expect(clearArtifactsForNewRender).toHaveBeenCalledExactlyOnceWith(
      `generator ${GENERATOR_RENDER_VERSION}, deck ${DECK_RENDER_VERSION}`,
    )
    expect(payload.jobs.queue).toHaveBeenCalledExactlyOnceWith({
      task: 'warmLessonPlans',
      queue: 'default',
      input: { renderVersion: GENERATOR_RENDER_VERSION },
    })
    expect(prewarmDeckArtifacts).toHaveBeenCalledExactlyOnceWith(payload, { versions: [41, 42] })
  },
)

it('keeps a waiting scan when boot left the cache alone', { timeout: 30_000 }, async () => {
  const config = await (await import('../../src/payload.config')).default
  const payload = bootPayload(config)
  payload.findWaiting.mockResolvedValue({ rows: [{ id: 7 }] })

  await config.onInit!(payload as unknown as Payload)
  await vi.waitFor(() => expect(payload.db.commitTransaction).toHaveBeenCalledTimes(1))
  expect(payload.jobs.queue).not.toHaveBeenCalled()
  expect(prewarmDeckArtifacts).not.toHaveBeenCalled()
})

it('warns and still boots when emptying the cache fails', { timeout: 30_000 }, async () => {
  const err = new Error('EACCES')
  clearArtifactsForNewRender.mockRejectedValue(err)
  const config = await (await import('../../src/payload.config')).default
  const payload = bootPayload(config)

  await expect(config.onInit!(payload as unknown as Payload)).resolves.toBeUndefined()
  expect(payload.logger.warn).toHaveBeenCalledWith(
    { err },
    'Could not empty prepared documents from an older render',
  )
})
