import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Payload, SanitizedConfig } from 'payload'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const { enqueueWarmLessonPlans } = vi.hoisted(() => ({ enqueueWarmLessonPlans: vi.fn() }))
vi.mock('../../src/jobs/warmLessonPlans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/jobs/warmLessonPlans')>()),
  enqueueWarmLessonPlans,
}))
vi.mock('../../src/jobs/interruptedJobs', () => ({ recoverInterruptedJobs: vi.fn() }))
vi.mock('../../src/jobs/runner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/jobs/runner')>()),
  stopJobsOnShutdown: vi.fn(),
}))
vi.mock('../../src/collections/SupportingFiles', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/collections/SupportingFiles')>()),
  setSupportingFileDirectory: vi.fn(),
}))

const officialVersions = [41, 42, 43]
let cacheDir: string
let renderStamp: string
let config: SanitizedConfig
const stamp = (name: string) => path.join(cacheDir, `${name}.stamp`)

beforeAll(async () => {
  cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lesson3-warm-decks-'))
  vi.stubEnv('ARTIFACT_CACHE_DIR', cacheDir)
  const { DECK_RENDER_VERSION } = await import('../../src/decks/renderVersion')
  const { GENERATOR_RENDER_VERSION } = await import('../../src/generator/renderVersion')
  renderStamp = `generator ${GENERATOR_RENDER_VERSION}, deck ${DECK_RENDER_VERSION}`
  config = await (await import('../../src/payload.config')).default
}, 30_000)

beforeEach(() => {
  enqueueWarmLessonPlans.mockClear()
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  vi.stubEnv('NEXT_PHASE', undefined)
  vi.stubEnv('SERVER_URL', '')
  vi.stubEnv('PUBLIC_LIBRARY_ENABLED', '')
})

afterEach(async () => {
  for (const name of await fs.readdir(cacheDir)) await fs.unlink(path.join(cacheDir, name))
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await fs.rm(cacheDir, { recursive: true, force: true })
})

function bootPayload(waiting: number[] = [], copied = false) {
  const queueDeck = vi.fn(async (id: number) => {
    waiting.push(id)
  })
  const execute = vi.fn(async (query: SQL) =>
    new PgDialect().sqlToQuery(query).params.includes('prewarmDeckArtifacts')
      ? { rows: waiting.map((id) => ({ id: String(id) })) }
      : { rows: [{ pending: copied }] },
  )
  const payload = {
    config,
    count: vi.fn().mockResolvedValue({ totalDocs: 0 }),
    find: vi.fn().mockResolvedValue({
      docs: officialVersions.map((officialVersion) => ({ officialVersion })),
    }),
    jobs: {
      queue: async ({ task, input }: { task: string; input: { deckVersionId: number } }) => {
        if (task === 'prewarmDeckArtifacts') await queueDeck(input.deckVersionId)
      },
    },
    logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
    db: { push: false, drizzle: { execute } },
  }
  return { payload, queueDeck, boot: () => config.onInit!(payload as unknown as Payload) }
}

it('queues every Official presentation once across a restart during queueing', async () => {
  const waiting: number[] = []
  const first = bootPayload(waiting)
  // The first insert committed. The process stops during the second, before it commits.
  first.queueDeck.mockImplementationOnce(async (id) => {
    waiting.push(id)
  })
  first.queueDeck.mockImplementationOnce(() => new Promise(() => {}))
  await first.boot()
  await vi.waitFor(() => expect(first.queueDeck).toHaveBeenCalledTimes(2))
  expect(waiting).toEqual([41])
  expect(await fs.readFile(stamp('render-versions'), 'utf8')).toBe(renderStamp)

  await bootPayload(waiting).boot()
  await vi.waitFor(() => expect(enqueueWarmLessonPlans).toHaveBeenCalledTimes(1))
  expect(waiting).toEqual(officialVersions)
})

it('leaves queueing incomplete when an insert fails and still queues the lesson scan', async () => {
  const server = bootPayload()
  const error = new Error('insert failed')
  server.queueDeck.mockRejectedValueOnce(error)
  await server.boot()
  await vi.waitFor(() => expect(enqueueWarmLessonPlans).toHaveBeenCalledTimes(1))
  expect(server.payload.logger.error).toHaveBeenCalledWith(
    expect.objectContaining({ err: error }),
    expect.stringContaining('enqueue failed'),
  )
  await expect(fs.readFile(stamp('deck-prewarm-queued'), 'utf8')).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

it.each([undefined, 'generator 0, deck 0'])(
  'queues with completion stamp %s even when the cache was already cleared, then skips a normal restart',
  async (previous) => {
    await fs.writeFile(stamp('render-versions'), renderStamp)
    if (previous) await fs.writeFile(stamp('deck-prewarm-queued'), previous)
    const waiting: number[] = []
    await bootPayload(waiting).boot()
    await vi.waitFor(() => expect(enqueueWarmLessonPlans).toHaveBeenCalledTimes(1))
    expect(waiting).toEqual(officialVersions)
    expect(await fs.readFile(stamp('deck-prewarm-queued'), 'utf8')).toBe(renderStamp)

    const next = bootPayload()
    await next.boot()
    await vi.waitFor(() => expect(enqueueWarmLessonPlans).toHaveBeenCalledTimes(2))
    expect(next.payload.find).not.toHaveBeenCalled()
    expect(next.queueDeck).not.toHaveBeenCalled()
  },
)

it('neither queues nor records completion on an unconfirmed copied server', async () => {
  const server = bootPayload([], true)
  await server.boot()
  expect(server.payload.find).not.toHaveBeenCalled()
  expect(server.queueDeck).not.toHaveBeenCalled()
  await expect(fs.readFile(stamp('deck-prewarm-queued'), 'utf8')).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

it('leaves the presentation pass to the app when a Payload script runs', async () => {
  vi.stubEnv('NEXT_RUNTIME', undefined)
  const server = bootPayload()
  await server.boot()
  await vi.waitFor(() => expect(enqueueWarmLessonPlans).toHaveBeenCalledTimes(1))
  expect(server.payload.find).not.toHaveBeenCalled()
  await expect(fs.readFile(stamp('deck-prewarm-queued'), 'utf8')).rejects.toMatchObject({
    code: 'ENOENT',
  })
})
