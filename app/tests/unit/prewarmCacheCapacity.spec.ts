import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const mb = 1024 * 1024
const maxBytes = 6 * mb + 1024 // Leave room for metadata alongside the slide bytes.
const manifest = JSON.stringify({
  docs: [{ tag: 'lessonSequence', name: 'Plan_CBE_LessonSequence' }],
})
const { buildDeckWithChecks, generateFromVersionSnapshot, pptxToPdf } = vi.hoisted(() => ({
  buildDeckWithChecks: vi.fn(),
  generateFromVersionSnapshot: vi.fn(),
  pptxToPdf: vi.fn(),
}))

vi.mock('../../src/decks', () => ({ buildDeckWithChecks }))
vi.mock('../../src/generator/generateForVersion', () => ({ generateFromVersionSnapshot }))
// These fixtures use synthetic DOCX bytes and exercise the export cache, not the HTML preview.
vi.mock('../../src/generator/htmlSectionsCache', () => ({
  cacheVersionSectionsFromDocx: async () => {},
}))
vi.mock('../../src/generator/docxToPdf', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/generator/docxToPdf')>()),
  docxToPdf: async (bytes: Buffer) => bytes,
  pptxToPdf,
}))
vi.mock('../../src/lib/rateLimit', () => ({ enforceUserRateLimit: async () => null }))

/**
 * Load every module the tests import once, up front. Each test resets the module registry, but
 * the compiled files stay cached, so only the first load is slow. Without this, that first load
 * (about 2.5 s alone) counted against the first test's 5 s limit and timed out when the whole
 * unit suite ran at once.
 */
beforeAll(async () => {
  await Promise.all([
    import('../../src/endpoints/downloadDeck'),
    import('../../src/generator/artifactCache'),
    import('../../src/generator/exportArtifacts'),
    import('../../src/jobs/generateVersionArtifact'),
    import('../../src/jobs/prewarmDeckArtifacts'),
    import('../../src/lib/systemFacts'),
  ])
}, 30_000)

let dir: string
beforeEach(async () => {
  vi.resetModules()
  dir = await fs.mkdtemp(join(tmpdir(), 'lesson3-prewarm-'))
  vi.stubEnv('ARTIFACT_CACHE_DIR', dir)
  vi.stubEnv('ARTIFACT_CACHE_MAX_BYTES', String(maxBytes))
  vi.stubGlobal('fetch', async () => new Response(null, { status: 200 }))
  buildDeckWithChecks.mockReset().mockResolvedValue({ pptx: Buffer.alloc(3 * mb), checks: [] })
  pptxToPdf.mockReset().mockResolvedValue(Buffer.alloc(2 * mb))
  generateFromVersionSnapshot.mockReset().mockResolvedValue({
    lessonSequence: Buffer.alloc(mb - Buffer.byteLength(manifest)),
  })
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await fs.rm(dir, { recursive: true, force: true })
})

function request(deckVersionId: number) {
  const records = {
    'deck-versions': {
      id: deckVersionId,
      deck: 3,
      createdAt: '2026-12-07T00:00:00.000Z',
      spec: { hero: { art_id: '' }, slides: [] },
    },
    decks: {
      id: 3,
      officialVersion: deckVersionId,
      lessonPlan: 5,
      substrandId: '1.1',
      lessonNumber: 1,
    },
    'lesson-plans': { id: 5, officialVersion: 11 },
    'lesson-bundle-versions': {
      id: 11,
      lessonPlan: 5,
      meta: { substrand_id: '1.1', filePrefix: 'Plan' },
      lessons: [{ number: 1 }],
    },
  }
  return {
    routeParams: { id: '3' },
    user: { id: 1, collection: 'users' },
    payload: {
      findByID: async ({ collection }: { collection: keyof typeof records }) => records[collection],
      logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
    },
  }
}

async function warmDeck(req: ReturnType<typeof request>, deckVersionId: number) {
  const { prewarmDeckArtifactsTask } = await import('../../src/jobs/prewarmDeckArtifacts')
  const run = prewarmDeckArtifactsTask.handler as (args: never) => Promise<unknown>
  await run({ input: { deckVersionId }, req } as never)
}

async function runPlan(versionId: number, kind: 'docx' | 'pdf', queue = 'default') {
  const { generateVersionArtifactTask } = await import('../../src/jobs/generateVersionArtifact')
  const req = request(7)
  const run = generateVersionArtifactTask.handler as (args: never) => Promise<unknown>
  await run({ input: { versionId, kind }, job: { queue }, req } as never)
  return req.payload.logger
}

it('stores checks with the PowerPoint and reports them only while both files are cached', async () => {
  const { deckArtifactKeys, preparedDeckChecks } = await import('../../src/decks/renderVersion')
  const { deleteArtifact, getArtifactMetadata } = await import('../../src/generator/artifactCache')
  const { downloadDeckEndpoint } = await import('../../src/endpoints/downloadDeck')
  const req = request(7)
  const keys = deckArtifactKeys({ versionId: 7, planVersionId: 11, lessonNumber: 1, pictures: [] })
  const pptx = Buffer.from('PowerPoint bytes')
  const checks = [
    { cfuId: 'C1', slide: 13, pdfPage: 10 },
    { cfuId: 'C1', slide: 14, pdfPage: 11 },
  ]
  buildDeckWithChecks.mockResolvedValue({ pptx, checks })

  expect(await preparedDeckChecks(req as never, keys)).toBeNull()
  await warmDeck(req, 7)
  expect(await preparedDeckChecks(req as never, keys)).toEqual(checks)
  expect(pptxToPdf).toHaveBeenCalledWith(pptx)
  const response = await downloadDeckEndpoint.handler(req as never)
  expect(response.headers.get('X-Artifact-Cache')).toBe('HIT')
  expect(Buffer.from(await response.arrayBuffer())).toEqual(pptx)

  await deleteArtifact(keys.pdfKey)
  expect(await preparedDeckChecks(req as never, keys)).toBeNull()
  await deleteArtifact(keys.pptxKey)
  expect(await getArtifactMetadata(keys.pptxKey)).toBeNull()
})

it('fills the cache with lesson and presentation files and skips later background renders', async () => {
  const { artifactCacheUsage } = await import('../../src/generator/artifactCache')
  const { isExportReady, versionScope } = await import('../../src/generator/exportArtifacts')
  const { collectSystemFacts } = await import('../../src/lib/systemFacts')
  const cacheFact = async () =>
    (await collectSystemFacts()).find((fact) => fact.key === 'artifactCache')

  await runPlan(11, 'docx')
  const deck = request(7)
  await warmDeck(deck, 7)
  await fs.writeFile(join(dir, 'in-progress.tmp'), 'bytes outside the ceiling')
  await fs.mkdir(join(dir, 'supporting-files'))
  const cached = (await fs.readdir(dir)).sort()
  const usage = await artifactCacheUsage()
  expect(usage).toMatchObject({ maxBytes })
  expect(usage.usedBytes).toBeGreaterThan(6 * mb)
  expect(usage.usedBytes).toBeLessThanOrEqual(maxBytes)
  expect((await cacheFact())?.detail).toBeUndefined()

  const nextDeck = request(8)
  await warmDeck(nextDeck, 8)
  const planLogger = await runPlan(11, 'pdf')

  expect(buildDeckWithChecks).toHaveBeenCalledTimes(1)
  expect(pptxToPdf).toHaveBeenCalledTimes(1)
  expect(generateFromVersionSnapshot).toHaveBeenCalledTimes(1)
  expect(nextDeck.payload.logger.info).toHaveBeenCalledWith(
    { deckVersionId: 8 },
    'prewarmDeckArtifacts skipped: cache full',
  )
  expect(planLogger.info).toHaveBeenCalledWith(
    { versionId: 11, kind: 'pdf' },
    'generateVersionArtifact skipped: cache full',
  )
  expect((await fs.readdir(dir)).sort()).toEqual(cached)
  expect(await isExportReady({ scope: versionScope(11), kind: 'docx' })).toBe(true)
  vi.resetModules()
  const { hasPrewarmSkippedForCapacity } = await import('../../src/generator/artifactCache')
  expect(hasPrewarmSkippedForCapacity()).toBe(true)
  expect(await cacheFact()).toMatchObject({
    value: '6 MB used of 6 MB',
    status: 'attention',
    detail:
      'Some files were not prepared ahead because the cache is full. Raise ARTIFACT_CACHE_MAX_BYTES.',
  })
})

it('publishes neither presentation file if a download takes the space during conversion', async () => {
  const { artifactCacheUsage, getArtifact, putArtifact } =
    await import('../../src/generator/artifactCache')
  let start!: () => void
  let finish!: (pdf: Buffer) => void
  const started = new Promise<void>((resolve) => (start = resolve))
  const converted = new Promise<Buffer>((resolve) => (finish = resolve))
  pptxToPdf.mockImplementationOnce(() => {
    start()
    return converted
  })

  const deck = request(7)
  const preparing = warmDeck(deck, 7)
  const downloaded = Buffer.alloc(2 * mb)
  try {
    await Promise.race([
      started,
      preparing.then(() => {
        throw new Error('Prewarm finished before starting PDF conversion')
      }),
    ])
    await putArtifact('teacher-download', downloaded)
  } finally {
    finish(Buffer.alloc(2 * mb))
    await preparing
  }

  expect(await getArtifact('teacher-download')).toHaveLength(downloaded.length)
  expect(await artifactCacheUsage()).toEqual({ usedBytes: 2 * mb, maxBytes })
  expect(deck.payload.logger.info).toHaveBeenCalledWith(
    { deckVersionId: 7 },
    'prewarmDeckArtifacts skipped: cache full',
  )

  const nextDeck = request(8)
  await warmDeck(nextDeck, 8)
  expect(buildDeckWithChecks).toHaveBeenCalledTimes(1)
  expect(nextDeck.payload.logger.info).toHaveBeenCalledWith(
    { deckVersionId: 8 },
    'prewarmDeckArtifacts skipped: cache full',
  )
})

it.each(['presentation', 'lesson plan'])(
  'renders and caches an on-demand %s at the ceiling',
  async (subject) => {
    const { hasArtifact, putArtifact } = await import('../../src/generator/artifactCache')
    await putArtifact('older-download', Buffer.alloc(maxBytes))
    const [entry] = await fs.readdir(dir)
    await fs.utimes(join(dir, entry!), new Date(0), new Date(0))

    if (subject === 'presentation') {
      const { downloadDeckEndpoint } = await import('../../src/endpoints/downloadDeck')
      const response = await downloadDeckEndpoint.handler(request(7) as never)
      expect(response.status).toBe(200)
      expect(response.headers.get('X-Artifact-Cache')).toBe('MISS')
      const cached = await downloadDeckEndpoint.handler(request(7) as never)
      expect(cached.headers.get('X-Artifact-Cache')).toBe('HIT')
      expect(buildDeckWithChecks).toHaveBeenCalledTimes(1)
    } else {
      const { isExportReady, versionScope } = await import('../../src/generator/exportArtifacts')
      await runPlan(11, 'docx', 'interactive')
      expect(await isExportReady({ scope: versionScope(11), kind: 'docx' })).toBe(true)
      expect(generateFromVersionSnapshot).toHaveBeenCalledTimes(1)
    }
    expect(await hasArtifact('older-download')).toBe(false)
  },
)

it('records an on-demand plan export as failed when only part of its batch fits', async () => {
  generateFromVersionSnapshot.mockResolvedValue({
    lessonSequence: Buffer.alloc(4 * mb),
    summaryTable: Buffer.alloc(4 * mb),
  })
  await expect(runPlan(11, 'docx', 'interactive')).rejects.toThrow(
    'The export cache could not retain the prepared documents.',
  )
})

const unitId = 'ARES-U-00001177'
const documentIds = { LessonSequence: 'ARES-D-00001177' }
it.each(
  ['default', 'interactive'].flatMap((queue) => [
    { queue, what: 'document', before: {}, ids: { documents: documentIds } },
    { queue, what: 'unit and lesson', before: {}, ids: { unitId } },
    { queue, what: 'last', before: { unitId }, ids: { unitId, documents: documentIds } },
  ]),
)(
  'renders again on the $queue queue when the $what IDs arrive while it renders',
  async ({ queue, before, ids }) => {
    const { deleteExportArtifacts, isExportReady, loadCachedDeliverable, versionScope } =
      await import('../../src/generator/exportArtifacts')
    const { replaceVersionArtifacts } = await import('../../src/jobs/prewarmVersionArtifacts')
    const { generateVersionArtifactTask } = await import('../../src/jobs/generateVersionArtifact')
    const req = request(7)
    let saved: object = before
    const findByID = vi.fn(async () => ({ id: 11, meta: { filePrefix: 'Plan', ...saved } }))
    const payload = { ...req.payload, findByID }
    const run = generateVersionArtifactTask.handler as (args: never) => Promise<unknown>
    const job = {
      input: { versionId: 11, kind: 'docx' },
      job: { queue },
      req: { ...req, payload },
    } as never
    const spec = { scope: versionScope(11, ids), kind: 'docx' } as const

    // The upload commits and drops the cached files between this job's read and its own files.
    generateFromVersionSnapshot.mockImplementation(async (version: { meta: object }) => {
      if (saved !== ids) {
        saved = ids
        await replaceVersionArtifacts({ payload } as never, 11, false)
      }
      return { lessonSequence: Buffer.from(JSON.stringify(version.meta)) }
    })
    await run(job)
    const file = await loadCachedDeliverable(spec, 'lessonSequence')
    expect(file.state === 'ready' && JSON.parse(file.bytes.toString())).toMatchObject(ids)
    expect(generateFromVersionSnapshot).toHaveBeenCalledTimes(2)
    expect(await isExportReady({ scope: versionScope(11, before), kind: 'docx' })).toBe(false)

    // A version that already has its IDs is rendered once.
    await deleteExportArtifacts(spec)
    await run(job)
    expect(await isExportReady(spec)).toBe(true)
    expect(generateFromVersionSnapshot).toHaveBeenCalledTimes(3)
  },
)

it('prepares the new files even when the old ones cannot be deleted', async () => {
  const { replaceVersionArtifacts } = await import('../../src/jobs/prewarmVersionArtifacts')
  await runPlan(11, 'docx')
  const execute = vi.fn(async () => ({ rows: [] }))
  const queue = vi.fn(async () => ({ id: 1 }))
  const { payload } = request(7)
  const findByID = async () => ({ meta: { documents: { LessonSequence: 'ARES-D-00001177' } } })
  const req = { payload: { ...payload, findByID, db: { drizzle: { execute } }, jobs: { queue } } }
  const unlink = vi
    .spyOn(fs, 'unlink')
    .mockRejectedValue(Object.assign(new Error('Permission denied'), { code: 'EACCES' }))
  try {
    await replaceVersionArtifacts(req as never, 11, true)
  } finally {
    unlink.mockRestore()
  }
  expect(payload.logger.error).toHaveBeenCalledOnce()
  expect(queue.mock.calls).toMatchObject([
    [{ input: { versionId: 11, kind: 'docx' } }],
    [{ input: { versionId: 11, kind: 'pdf' } }],
  ])
})
