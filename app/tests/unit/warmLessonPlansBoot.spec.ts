import type { Payload, SanitizedConfig } from 'payload'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }))
vi.mock('../../src/lib/errorTracking', () => ({ captureException }))
vi.mock('../../src/collections/SupportingFiles', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/collections/SupportingFiles')>()),
  setSupportingFileDirectory: vi.fn(),
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('SERVER_URL', '')
  vi.stubEnv('PUBLIC_LIBRARY_ENABLED', '')
})

afterEach(() => vi.unstubAllEnvs())

function bootPayload(config: SanitizedConfig) {
  return {
    config,
    count: vi.fn().mockResolvedValue({ totalDocs: 0 }),
    find: vi.fn().mockResolvedValue({ docs: [] }),
    jobs: { queue: vi.fn() },
    logger: { error: vi.fn() },
    db: {
      push: false,
      beginTransaction: vi.fn().mockResolvedValue('boot'),
      commitTransaction: vi.fn(),
      rollbackTransaction: vi.fn(),
      sessions: { boot: { db: { execute: vi.fn() } } },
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

    let releaseLookup!: (value: { docs: object[] }) => void
    const waitingForLookup = new Promise<{ docs: object[] }>((resolve) => {
      releaseLookup = resolve
    })
    payload.find.mockReturnValueOnce(waitingForLookup)
    await boot()
    expect(payload.jobs.queue).not.toHaveBeenCalled()
    releaseLookup({ docs: [] })
    await vi.waitFor(() => expect(payload.db.commitTransaction).toHaveBeenCalledTimes(1))

    for (const processing of [false, true]) {
      payload.find.mockResolvedValueOnce({ docs: [{ id: 1, processing }] })
      await boot()
    }
    await vi.waitFor(() => expect(payload.db.commitTransaction).toHaveBeenCalledTimes(3))

    expect(payload.find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'payload-jobs',
        where: {
          taskSlug: { equals: 'warmLessonPlans' },
          completedAt: { exists: false },
          hasError: { not_equals: true },
        },
      }),
    )
    expect(payload.jobs.queue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        task: 'warmLessonPlans',
        queue: 'default',
        input: {},
      }),
    )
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
