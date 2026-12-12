import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NotFound, type Payload } from 'payload'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { generateForVersion, generateFromVersionSnapshot, docxToSections, prewarmVersionArtifacts } =
  vi.hoisted(() => ({
    generateForVersion: vi.fn(),
    generateFromVersionSnapshot: vi.fn(),
    docxToSections: vi.fn(),
    prewarmVersionArtifacts: vi.fn(),
  }))

vi.mock('../../src/generator/generateForVersion', () => ({
  generateForVersion,
  generateFromVersionSnapshot,
}))
vi.mock('../../src/generator/previewBundle', () => ({ docxToSections }))
vi.mock('../../src/jobs/prewarmVersionArtifacts', () => ({ prewarmVersionArtifacts }))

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

function fakePayload(plans: { officialVersion?: number | null }[] = []) {
  return {
    find: vi.fn().mockResolvedValue({ docs: plans }),
    findByID: vi.fn().mockResolvedValue({ id: 7, meta: { filePrefix: 'Biology' } }),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }
}

async function runWarmer(payload: ReturnType<typeof fakePayload>) {
  const { warmLessonPlansTask } = await import('../../src/jobs/warmLessonPlans')
  const handler = warmLessonPlansTask.handler as (args: never) => Promise<unknown>
  return handler({ req: { payload } } as never)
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

it('builds missing Official pages in sequence and leaves a cache hit for the first open', async () => {
  const { renderVersionSectionsCached } = await import('../../src/generator/htmlSectionsCache')
  const payload = fakePayload([
    { officialVersion: 7 },
    { officialVersion: 8 },
    { officialVersion: 9 },
    { officialVersion: 10 },
    { officialVersion: null },
  ])
  const systemPayload = payload as unknown as Payload
  await renderVersionSectionsCached(systemPayload, 7)
  generateForVersion.mockClear()
  generateForVersion.mockImplementation(async (_payload, versionId) => {
    if (versionId === 9) throw new NotFound()
    return generated
  })

  await runWarmer(payload)

  expect(payload.find).toHaveBeenCalledWith(
    expect.objectContaining({
      collection: 'lesson-plans',
      select: { officialVersion: true },
      pagination: false,
    }),
  )
  expect(generateForVersion.mock.calls.map(([, id]) => id)).toEqual([8, 9, 10])
  expect(prewarmVersionArtifacts.mock.calls.map(([, id]) => id)).toEqual([7, 8, 10])
  expect(prewarmVersionArtifacts.mock.invocationCallOrder[1]).toBeLessThan(
    generateForVersion.mock.invocationCallOrder[1]!,
  )
  expect(payload.logger.info).toHaveBeenCalledWith(
    { versionId: 9 },
    'warmLessonPlans skipped — version no longer exists',
  )
  expect(payload.logger.info).toHaveBeenLastCalledWith(
    { built: 2, cached: 1, durationMs: expect.any(Number) },
    'warmLessonPlans finished',
  )

  generateForVersion.mockClear()
  for (const id of [7, 8, 10]) {
    expect(await renderVersionSectionsCached(systemPayload, id)).toEqual(sections)
  }
  expect(generateForVersion).not.toHaveBeenCalled()
})

it('finishes without generating or queuing exports when there are no plans', async () => {
  const payload = fakePayload()
  await expect(runWarmer(payload)).resolves.toEqual({ output: {} })
  expect(generateForVersion).not.toHaveBeenCalled()
  expect(prewarmVersionArtifacts).not.toHaveBeenCalled()
  expect(payload.logger.info).toHaveBeenCalledExactlyOnceWith(
    { built: 0, cached: 0, durationMs: expect.any(Number) },
    'warmLessonPlans finished',
  )
})

it('warms the page from the same Word buffers the export job built', async () => {
  const { renderVersionSectionsCached } = await import('../../src/generator/htmlSectionsCache')
  const payload = fakePayload()
  await expect(runWordExport(payload)).resolves.toEqual({ output: {} })

  expect(await renderVersionSectionsCached(payload as unknown as Payload, 7)).toEqual(sections)
  expect(generateFromVersionSnapshot).toHaveBeenCalledTimes(1)
  expect(docxToSections).toHaveBeenCalledExactlyOnceWith(generated)
  expect(generateForVersion).not.toHaveBeenCalled()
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
