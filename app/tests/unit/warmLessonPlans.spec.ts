import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NotFound, type Payload } from 'payload'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GENERATOR_RENDER_VERSION } from '../../src/generator/renderVersion'
import type { TaskWarmLessonPlans } from '../../src/payload-types'

const {
  generateForVersion,
  generateFromVersionSnapshot,
  docxToSections,
  prewarmVersionArtifacts,
  captureException,
} = vi.hoisted(() => ({
  generateForVersion: vi.fn(),
  generateFromVersionSnapshot: vi.fn(),
  docxToSections: vi.fn(),
  prewarmVersionArtifacts: vi.fn(),
  captureException: vi.fn(),
}))

vi.mock('../../src/generator/generateForVersion', () => ({
  generateForVersion,
  generateFromVersionSnapshot,
}))
vi.mock('../../src/generator/previewBundle', () => ({ docxToSections }))
vi.mock('../../src/jobs/prewarmVersionArtifacts', () => ({ prewarmVersionArtifacts }))
vi.mock('../../src/lib/errorTracking', () => ({ captureException }))
vi.mock('payload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('payload')>()),
  createLocalReq: async (_options: unknown, payload: Payload) => ({ payload }),
}))

const generated = { lessonSequence: Buffer.from('Word file') }
const sections = [{ label: 'Lesson Sequence', html: '<p>Cells</p>' }]
let dir: string

beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  dir = await fs.mkdtemp(join(tmpdir(), 'lesson3-warm-pages-'))
  vi.stubEnv('ARTIFACT_CACHE_DIR', dir)
  generateForVersion.mockResolvedValue(generated)
  generateFromVersionSnapshot.mockResolvedValue(generated)
  docxToSections.mockResolvedValue(sections)
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await fs.rm(dir, { recursive: true, force: true })
})

function fakePayload(plans: { id: number; officialVersion?: number | null }[] = []) {
  return {
    find: vi.fn(
      async ({ limit, where }: { limit: number; where: { id: { greater_than: number } } }) => ({
        docs: plans
          .filter((plan) => plan.id > where.id.greater_than && plan.officialVersion != null)
          .slice(0, limit),
      }),
    ),
    findByID: vi.fn().mockResolvedValue({ id: 7, meta: { filePrefix: 'Biology' } }),
    db: {
      beginTransaction: vi.fn().mockResolvedValue('warm'),
      commitTransaction: vi.fn(),
      rollbackTransaction: vi.fn(),
      sessions: { warm: { db: { execute: vi.fn() } } },
    },
    jobs: { queue: vi.fn<(args: { input: TaskWarmLessonPlans['input'] }) => Promise<void>>() },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }
}

async function runWarmer(
  payload: ReturnType<typeof fakePayload>,
  input: TaskWarmLessonPlans['input'] = { renderVersion: GENERATOR_RENDER_VERSION },
) {
  const { warmLessonPlansTask } = await import('../../src/jobs/warmLessonPlans')
  const handler = warmLessonPlansTask.handler as (args: never) => Promise<unknown>
  return handler({ req: { payload }, input } as never)
}

async function runWordExport(payload: ReturnType<typeof fakePayload>) {
  const { generateVersionArtifactTask } = await import('../../src/jobs/generateVersionArtifact')
  const handler = generateVersionArtifactTask.handler as (args: never) => Promise<unknown>
  return handler({
    req: { payload },
    job: { queue: 'default' },
    input: { kind: 'docx', versionId: 7 },
  } as never)
}

it('finishes each job after one Official page and leaves a cache hit for the first open', async () => {
  const { renderVersionSectionsCached } = await import('../../src/generator/htmlSectionsCache')
  const payload = fakePayload([
    { id: 2, officialVersion: 7 },
    { id: 4, officialVersion: 8 },
    { id: 5, officialVersion: 9 },
    { id: 8, officialVersion: 10 },
    { id: 9, officialVersion: null },
  ])
  const systemPayload = payload as unknown as Payload
  await renderVersionSectionsCached(systemPayload, 7)
  generateForVersion.mockClear()
  generateForVersion.mockImplementation(async (_payload, versionId) => {
    if (versionId === 9) throw new NotFound()
    return generated
  })

  await runWarmer(payload)
  expect(generateForVersion).not.toHaveBeenCalled()
  expect(prewarmVersionArtifacts.mock.calls.map(([, id]) => id)).toEqual([7])
  expect(payload.jobs.queue).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      task: 'warmLessonPlans',
      queue: 'default',
      input: expect.objectContaining({
        afterPlanId: 2,
        built: 0,
        cached: 1,
        renderVersion: GENERATOR_RENDER_VERSION,
      }),
    }),
  )

  await runWarmer(payload, payload.jobs.queue.mock.calls[0]![0].input)
  expect(generateForVersion.mock.calls.map(([, id]) => id)).toEqual([8])
  expect(prewarmVersionArtifacts.mock.calls.map(([, id]) => id)).toEqual([7, 8])
  expect(payload.jobs.queue).toHaveBeenCalledTimes(2)

  await runWarmer(payload, payload.jobs.queue.mock.calls[1]![0].input)
  expect(generateForVersion.mock.calls.map(([, id]) => id)).toEqual([8, 9])
  expect(payload.jobs.queue).toHaveBeenCalledTimes(3)

  await runWarmer(payload, payload.jobs.queue.mock.calls[2]![0].input)
  expect(payload.jobs.queue).toHaveBeenCalledTimes(3)
  expect(payload.db.commitTransaction).toHaveBeenCalledTimes(4)

  expect(payload.find).toHaveBeenCalledWith(
    expect.objectContaining({
      collection: 'lesson-plans',
      select: { officialVersion: true },
      where: { id: { greater_than: 5 }, officialVersion: { exists: true } },
      sort: 'id',
      limit: 2,
      pagination: false,
    }),
  )
  expect(generateForVersion.mock.calls.map(([, id]) => id)).toEqual([8, 9, 10])
  expect(prewarmVersionArtifacts.mock.calls.map(([, id]) => id)).toEqual([7, 8, 10])
  expect(payload.logger.info).toHaveBeenCalledWith(
    { versionId: 9 },
    'warmLessonPlans skipped — version no longer exists',
  )
  expect(payload.logger.info).toHaveBeenLastCalledWith(
    { built: 2, cached: 1, durationMs: expect.any(Number) },
    'warmLessonPlans finished',
  )
  expect(payload.logger.info).toHaveBeenCalledTimes(2)

  generateForVersion.mockClear()
  for (const id of [7, 8, 10]) {
    expect(await renderVersionSectionsCached(systemPayload, id)).toEqual(sections)
  }
  expect(generateForVersion).not.toHaveBeenCalled()
})

it.each(['generation', 'HTML conversion'] as const)(
  'reports a %s failure, still prewarms downloads, and continues to the next plan',
  async (stage) => {
    const { renderVersionSectionsCached } = await import('../../src/generator/htmlSectionsCache')
    const payload = fakePayload([
      { id: 2, officialVersion: 7 },
      { id: 4, officialVersion: 8 },
    ])
    const err = new Error(`${stage} failed`)
    const failingStep = stage === 'generation' ? generateForVersion : docxToSections
    failingStep.mockRejectedValueOnce(err)

    await expect(runWarmer(payload)).resolves.toEqual({ output: {} })
    expect(payload.logger.error).toHaveBeenCalledExactlyOnceWith(
      { err, versionId: 7 },
      'warmLessonPlans could not render page',
    )
    expect(captureException).toHaveBeenCalledExactlyOnceWith(err, {
      job: 'warmLessonPlans',
      versionId: 7,
    })
    expect(payload.jobs.queue).toHaveBeenCalledTimes(1)

    await runWarmer(payload, payload.jobs.queue.mock.calls[0]![0].input)

    expect(prewarmVersionArtifacts.mock.calls.map(([, id]) => id)).toEqual([7, 8])
    expect(payload.logger.info).toHaveBeenCalledExactlyOnceWith(
      { built: 1, cached: 0, durationMs: expect.any(Number) },
      'warmLessonPlans finished',
    )
    generateForVersion.mockClear()
    expect(await renderVersionSectionsCached(payload as unknown as Payload, 8)).toEqual(sections)
    expect(generateForVersion).not.toHaveBeenCalled()
  },
)

it('finishes without generating or queuing exports when there are no plans', async () => {
  const payload = fakePayload()
  await expect(runWarmer(payload)).resolves.toEqual({ output: {} })
  expect(generateForVersion).not.toHaveBeenCalled()
  expect(prewarmVersionArtifacts).not.toHaveBeenCalled()
  expect(payload.jobs.queue).not.toHaveBeenCalled()
  expect(payload.logger.info).toHaveBeenCalledExactlyOnceWith(
    { built: 0, cached: 0, durationMs: expect.any(Number) },
    'warmLessonPlans finished',
  )
})

it('discards a continuation for the previous render version before it can skip new pages', async () => {
  const payload = fakePayload([{ id: 7, officialVersion: 10 }])
  await runWarmer(payload, { renderVersion: GENERATOR_RENDER_VERSION - 1, afterPlanId: 6 })
  expect(payload.find).not.toHaveBeenCalled()
  expect(generateForVersion).not.toHaveBeenCalled()
  expect(payload.jobs.queue).not.toHaveBeenCalled()
})

it('warms the page from the same Word buffers the export job built', async () => {
  const { renderVersionSectionsCached } = await import('../../src/generator/htmlSectionsCache')
  const payload = fakePayload()
  await expect(runWordExport(payload)).resolves.toEqual({ output: {} })
  // Without this the stored document IDs are missing from every exported file (issue 1165).
  expect(payload.findByID).toHaveBeenCalledWith(expect.objectContaining({ showHiddenFields: true }))

  expect(await renderVersionSectionsCached(payload as unknown as Payload, 7)).toEqual(sections)
  expect(generateFromVersionSnapshot).toHaveBeenCalledTimes(1)
  expect(docxToSections).toHaveBeenCalledExactlyOnceWith(generated)
  expect(generateForVersion).not.toHaveBeenCalled()
})

it('does not keep a page made before the lesson IDs arrived as the page with them', async () => {
  const { produceArtifacts, versionScope } = await import('../../src/generator/exportArtifacts')
  const { readCachedVersionSections } = await import('../../src/generator/htmlSectionsCache')
  const ids = { unitId: 'ARES-U-00001284' }
  const spec = { scope: versionScope(7, ids), kind: 'docx' } as const
  const payload = fakePayload()
  // While the job renders, the IDs arrive and another render publishes the new files first.
  generateFromVersionSnapshot.mockImplementation(async () => {
    payload.findByID.mockResolvedValue({ id: 7, meta: { filePrefix: 'Biology', ...ids } })
    await produceArtifacts(spec, generated as never, 'Biology', async (docx) => docx)
    return generated
  })
  await runWordExport(payload)
  expect(generateFromVersionSnapshot).toHaveBeenCalledTimes(1)
  expect(await readCachedVersionSections(payload as unknown as Payload, 7)).toBeNull()
})

it('keeps the Word export ready when publishing the HTML cache file fails', async () => {
  const { HTML_RENDER_CACHE_VERSION, readCachedVersionSections } =
    await import('../../src/generator/htmlSectionsCache')
  const { isExportReady, versionScope } = await import('../../src/generator/exportArtifacts')
  const digest = createHash('sha256')
    .update(`html-sections::v${HTML_RENDER_CACHE_VERSION}::version:7`)
    .digest('hex')
  const rename = fs.rename
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === join(dir, `${digest}.bin`)) throw new Error('HTML cache write refused')
    await rename(from, to)
  })
  const payload = fakePayload()

  await expect(runWordExport(payload)).resolves.toEqual({ output: {} })

  expect(await isExportReady({ scope: versionScope(7), kind: 'docx' })).toBe(true)
  expect(await readCachedVersionSections(payload as unknown as Payload, 7)).toBeNull()
  expect(payload.logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({ operation: 'write' }),
    expect.any(String),
  )
  expect(payload.logger.error).not.toHaveBeenCalled()
})
