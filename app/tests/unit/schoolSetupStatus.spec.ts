import { promises as fs } from 'node:fs'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import type { Payload, PayloadRequest } from 'payload'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'

const { dir, buildDeckWithChecks } = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'lesson3-setup-status-'))
  vi.stubEnv('ARTIFACT_CACHE_DIR', dir)
  vi.stubEnv('ARTIFACT_CACHE_MAX_BYTES', String(6 * 1024 * 1024))
  return {
    dir,
    buildDeckWithChecks: vi.fn(async () => ({ pptx: Buffer.from('slides'), checks: [] })),
  }
})

vi.mock('../../src/ingest/schoolSetup/installed', () => ({
  newestMaterialsDate: vi.fn(async () => '2026-12-10'),
}))
vi.mock('../../src/decks', () => ({ buildDeckWithChecks }))
vi.mock('../../src/generator/docxToPdf', async (original) => ({
  ...(await original<typeof import('../../src/generator/docxToPdf')>()),
  pptxToPdf: async () => Buffer.from('PDF'),
}))

import { deckArtifactKeys } from '../../src/decks/renderVersion'
import { storeDeckSpec } from '../../src/decks/storage'
import { artifactKey, deleteArtifact, putArtifact } from '../../src/generator/artifactCache'
import { produceArtifacts, versionScope } from '../../src/generator/exportArtifacts'
import { newestMaterialsDate } from '../../src/ingest/schoolSetup/installed'
import type { SetupPreparation } from '../../src/ingest/schoolSetup/preparation'
import { prepareSetupFiles } from '../../src/ingest/schoolSetup/run'
import { setupStatus } from '../../src/ingest/schoolSetup/status'
import { prewarmDeckArtifactsTask } from '../../src/jobs/prewarmDeckArtifacts'
import type { SystemSetting } from '../../src/payload-types'

beforeEach(() => vi.mocked(newestMaterialsDate).mockClear())
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(dir, { recursive: true, force: true })
})
afterAll(() => vi.unstubAllEnvs())

const startedAt = '2026-12-01T00:00:00Z'
const deckSpec = storeDeckSpec({ hero: { omit_art: true }, slides: [] })

type Job = {
  id: number
  task: string
  input: { deckVersionId: number } | { versionId: number; kind: string }
  has_error?: boolean
  meta?: { setupMaterialsJobId?: number }
}

function setupFixture(deckIds: number[] = [2, 3]) {
  const settings = { setupMaterialsJobId: 1 } as SystemSetting
  const getPrep = () => settings.setupPreparation as SetupPreparation
  const setPrep = (prep: SetupPreparation) => {
    settings.setupPreparation = prep
  }
  const jobs: Job[] = []
  const records = {
    'lesson-plans': [{ id: 50, officialVersion: 51 }],
    'lesson-bundle-versions': [
      {
        id: 51,
        meta: { substrand_id: '1.1', unitId: 'unit-51' },
        lessons: [{ number: 1, lessonId: 'lesson-1' }],
      },
    ],
    decks: deckIds.map((id) => ({
      id: id + 100,
      officialVersion: id,
      lessonPlan: 50,
      substrandId: '1.1',
      lessonNumber: 1,
      lessonKey: null as string | null,
    })),
    'deck-versions': deckIds.map((id) => ({
      id,
      deck: id + 100,
      createdAt: startedAt,
      spec: deckSpec,
    })),
    'supporting-files': [] as Array<{
      id: number
      lessonPlan: number
      lessonKey?: string
      lessonNumber: number
      title: string
    }>,
  }
  type Collection = keyof typeof records
  const dialect = new PgDialect()
  let locked = false
  const writeCompletion = vi.fn()
  const execute = vi.fn(async (query: SQL) => {
    const { sql, params } = dialect.sqlToQuery(query)
    if (sql.includes('FROM payload_jobs')) {
      return { rows: sql.includes('id IN') ? jobs.filter(({ id }) => params.includes(id)) : jobs }
    }
    if (sql.includes('FROM "payload_jobs"')) return { rows: [] }
    if (sql.includes('SELECT setup_preparation')) {
      return {
        rows:
          params[0] === settings.setupMaterialsJobId && params[1] === getPrep().startedAt
            ? [{ setup_preparation: getPrep() }]
            : [],
      }
    }
    if (sql.includes('SET setup_preparation = setup_preparation ||')) {
      if (params[0] === settings.setupMaterialsJobId)
        setPrep({ ...getPrep(), capacitySkipped: true })
      return { rows: [] }
    }
    if (sql.includes('UPDATE system_settings')) {
      expect(params.slice(1)).toEqual([settings.setupMaterialsJobId, JSON.stringify(getPrep())])
      const saved = JSON.parse(params[0] as string) as SetupPreparation
      if (saved.completion) writeCompletion(saved.completion)
      setPrep(saved)
      return { rows: [] }
    }
    throw new Error(`Unexpected statement: ${sql}`)
  })
  const transaction = async (work: (db: { execute: typeof execute }) => Promise<unknown>) => {
    // Model another poll skipping the row lock while this transaction owns it.
    if (locked) return work({ execute: vi.fn().mockResolvedValue({ rows: [] }) })
    locked = true
    try {
      return await work({ execute })
    } finally {
      locked = false
    }
  }
  const findImport = vi.fn(async (): Promise<{ hasError: boolean; completedAt: null } | null> => ({
    hasError: false,
    completedAt: null,
  }))
  const findSettings = vi.fn(async () => settings)
  const find = vi.fn(
    async ({
      collection,
      where,
    }: {
      collection: Collection
      where?: { id?: { in: number[] } }
    }) => ({
      docs: records[collection].filter(({ id }) => !where?.id || where.id.in.includes(id)),
    }),
  )
  const insert = vi.fn(async ({ task, input, meta }: Omit<Job, 'id'>) => {
    const job = { id: jobs.length + 21, task, input, meta }
    jobs.push(job)
    return job
  })
  const payload = {
    count: vi.fn(async () => ({ totalDocs: 1 })),
    findByID: async ({
      collection,
      id,
    }: {
      collection: Collection | 'payload-jobs'
      id: number
    }) =>
      collection === 'payload-jobs'
        ? findImport()
        : records[collection].find((row) => row.id === id),
    find,
    findGlobal: findSettings,
    jobs: { queue: insert },
    db: { drizzle: { execute, transaction } },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as unknown as Payload

  const req = { payload } as PayloadRequest
  const poll = () => setupStatus(payload, { ...settings })
  const runDeck = async (job: Job) => {
    const handler = prewarmDeckArtifactsTask.handler as (args: never) => Promise<unknown>
    await expect(handler({ input: job.input, job, req } as never)).resolves.toEqual({ output: {} })
    jobs.splice(jobs.indexOf(job), 1) // Payload prunes a successful job.
  }
  return {
    execute,
    findImport,
    findSettings,
    find,
    payload,
    req,
    settings,
    jobs,
    records,
    insert,
    getPrep,
    setPrep,
    poll,
    runDeck,
    writeCompletion,
  }
}

it('omits the materials date and binds legacy records to the observed jobs while preparing', async () => {
  const { getPrep, jobs, setPrep, poll } = setupFixture()
  expect(await poll()).toMatchObject({ state: 'importing' })
  expect(await poll()).not.toHaveProperty('materialsDate')
  jobs.push({ id: 21, task: 'prewarmDeckArtifacts', input: { deckVersionId: 2 } })
  setPrep({ plans: [], decks: [2], startedAt })
  expect(await poll()).toMatchObject({ state: 'preparing', done: 0 })
  expect(await poll()).not.toHaveProperty('materialsDate')
  expect(newestMaterialsDate).not.toHaveBeenCalled()
  expect(getPrep()).toMatchObject({ jobIds: [21] })
})

it('counts two unprepared presentation items when both job rows are missing', async () => {
  const { setPrep, poll, getPrep } = setupFixture()
  setPrep({ plans: [], decks: [2, 3], startedAt, jobIds: [] })
  expect(await poll()).toMatchObject({
    state: 'partlyReady',
    notPreparedCount: 2,
    done: 0,
    total: 2,
    failedCount: 0,
    materialsDate: '2026-12-10',
  })
  expect(getPrep().completion).toMatchObject({ notPreparedCount: 2 })
})

it.each([true, false])(
  'counts a real capacity skip, and only shows the advice for its own prewarm job (%s)',
  async (ownJob) => {
    const { jobs, runDeck, setPrep, getPrep, poll, payload } = setupFixture()
    const normal = { id: 21, task: 'prewarmDeckArtifacts', input: { deckVersionId: 2 } }
    const skipped = {
      id: 22,
      task: 'prewarmDeckArtifacts',
      input: { deckVersionId: 3 },
      meta: { setupMaterialsJobId: ownJob ? 1 : 999 },
    }
    jobs.push(normal, skipped)
    setPrep({ plans: [], decks: [2, 3], startedAt, jobIds: [21, 22] })
    await runDeck(normal)
    await putArtifact(
      artifactKey({ scope: 'fixture', kind: 'pdf', doc: 'filler' }),
      Buffer.alloc(2 * 1024 * 1024),
    )
    await runDeck(skipped)
    expect(payload.logger.info).toHaveBeenCalledWith(
      { deckVersionId: 3 },
      'prewarmDeckArtifacts skipped: cache full',
    )
    expect(await poll()).toMatchObject({
      state: 'partlyReady',
      notPreparedCount: 1,
      done: 1,
      total: 2,
      failedCount: 0,
      capacitySkipped: ownJob,
    })
    expect(getPrep().capacitySkipped).toBe(ownJob ? true : undefined)
  },
)

it('keeps the intended items when Payload rejects an insert made by enqueueDetached', async () => {
  const { req, insert, jobs, setPrep, poll, runDeck, getPrep } = setupFixture([2, 3, 4])
  await cachePlan()
  insert
    .mockImplementationOnce(insert.getMockImplementation()!)
    .mockRejectedValueOnce(new Error('insert failed'))
  const prep = await prepareSetupFiles(req, startedAt)
  expect(insert).toHaveBeenNthCalledWith(2, {
    task: 'prewarmDeckArtifacts',
    input: { deckVersionId: 3 },
  })
  expect(jobs).toHaveLength(1)
  expect(prep).toMatchObject({ plans: [51], decks: [2, 3, 4], jobIds: [21] })
  expect(prep.queueFailed).toBeUndefined()
  setPrep(prep)
  expect(await poll()).toMatchObject({ state: 'preparing', total: 4 })
  await runDeck(jobs[0])
  expect(await poll()).toMatchObject({
    state: 'partlyReady',
    notPreparedCount: 2,
    done: 2,
    failedCount: 0,
  })
  expect(getPrep().completion?.notPreparedCount).toBe(2)
})

it('saves the targets before queueing and never reports ready when preparation itself threw', async () => {
  const { execute, req, records, setPrep, getPrep, poll, jobs, runDeck, insert } = setupFixture([2])
  records['lesson-plans'].length = 0
  const save = vi.fn(async (prep: SetupPreparation | { installed: true }) => {
    if ('decks' in prep) setPrep(prep)
  })
  execute.mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(new Error('job scan failed'))
  const prep = await prepareSetupFiles(req, startedAt, [], { jobId: 1, save })
  expect(prep).toMatchObject({ decks: [2], queueFailed: true })
  expect(getPrep()).toMatchObject({ decks: [2], queueing: true })
  expect(save.mock.invocationCallOrder[0]).toBeLessThan(insert.mock.invocationCallOrder[0]!)
  expect(await poll()).toMatchObject({ state: 'importing' })
  records['lesson-plans'].push({ id: 50, officialVersion: 51 })
  await runDeck(jobs[0])
  await save(prep)
  expect(await poll()).toMatchObject({ state: 'preparationFailed', notPreparedCount: 0, done: 1 })
})

it('gives an empty preparation its own result', async () => {
  const { setPrep, poll } = setupFixture([])
  setPrep({ plans: [], decks: [], startedAt, jobIds: [] })
  expect(await poll()).toMatchObject({ state: 'nothingToPrepare', total: 0, notPreparedCount: 0 })
})

it('counts a failed job separately from an item missing one of its formats', async () => {
  const { jobs, setPrep, poll } = setupFixture()
  jobs.push(
    {
      id: 21,
      task: 'generateVersionArtifact',
      input: { versionId: 51, kind: 'pdf' },
      has_error: true,
    },
    { id: 22, task: 'prewarmDeckArtifacts', input: { deckVersionId: 2 } },
  )
  setPrep({ plans: [51], decks: [2], startedAt, jobIds: [21, 22] })
  expect(await poll()).toMatchObject({ state: 'preparing', failedCount: 1, done: 0, total: 2 })
  jobs.pop()
  const { pptxKey } = deckArtifactKeys({
    versionId: 2,
    planVersionId: 51,
    lessonNumber: 1,
    pictures: [],
  })
  await putArtifact(pptxKey, Buffer.from('PowerPoint'))
  expect(await poll()).toMatchObject({
    state: 'partlyReady',
    failedCount: 1,
    notPreparedCount: 2,
    done: 0,
    total: 2,
  })
})

async function cachePlan() {
  const generated = { lessonSequence: Buffer.from('plan') } as Parameters<
    typeof produceArtifacts
  >[1]
  for (const kind of ['docx', 'pdf'] as const) {
    await produceArtifacts(
      { scope: versionScope(51, { unitId: 'unit-51' }), kind },
      generated,
      'Plan',
      async (bytes) => bytes,
    )
  }
}

it('reports ready for both plan formats and both presentation formats and never checks the files again', async () => {
  const { jobs, runDeck, setPrep, poll, writeCompletion } = setupFixture([2])
  setPrep({ plans: [51], decks: [2], startedAt, jobIds: [21] })
  const deck = { id: 21, task: 'prewarmDeckArtifacts', input: { deckVersionId: 2 } }
  jobs.push(deck)
  await runDeck(deck)
  await cachePlan()
  const disk = vi.spyOn(fs, 'access')
  const final = {
    state: 'ready',
    progress: 'Teaching materials ready',
    notPreparedCount: 0,
    done: 2,
    total: 2,
    failedCount: 0,
    materialsDate: '2026-12-10',
  }
  expect(await poll()).toMatchObject(final)
  expect(disk).toHaveBeenCalledTimes(4)
  const { pdfKey } = deckArtifactKeys({
    versionId: 2,
    planVersionId: 51,
    lessonNumber: 1,
    pictures: [],
  })
  await deleteArtifact(pdfKey)
  expect(await poll()).toMatchObject(final)
  expect(disk).toHaveBeenCalledTimes(4)
  expect(writeCompletion).toHaveBeenCalledExactlyOnceWith({
    at: expect.any(String),
    failedCount: 0,
    notPreparedCount: 0,
  })
})

it('allows only one poll to check the cache when two polls see completion together', async () => {
  const { setPrep, find, poll, writeCompletion } = setupFixture()
  setPrep({ plans: [], decks: [2, 3], startedAt, jobIds: [] })
  const disk = vi.spyOn(fs, 'access')
  const [a, b] = await Promise.all([poll(), poll()])
  expect([a.state, b.state].sort()).toEqual(['partlyReady', 'preparing'])
  expect(find.mock.calls.filter(([args]) => args.collection === 'deck-versions')).toHaveLength(1)
  expect(disk).toHaveBeenCalledTimes(4)
  expect(await poll()).toMatchObject({ state: 'partlyReady', notPreparedCount: 2 })
  expect(writeCompletion).toHaveBeenCalledTimes(1)
  expect(disk).toHaveBeenCalledTimes(4)
})

it.each([false, true])(
  'uses the newest matching picture for a tracked lesson (%s)',
  async (tracked) => {
    const { records, setPrep, poll } = setupFixture([2])
    const [deck] = records.decks
    const [version] = records['deck-versions']
    version.spec = storeDeckSpec({ hero: { art_id: 'plant' }, slides: [] })
    if (tracked) {
      deck.lessonNumber = 4
      deck.lessonKey = 'ares:lesson-1'
    }
    records['supporting-files'].push(
      { id: 5, lessonPlan: 50, lessonNumber: 1, lessonKey: 'ares:other-lesson', title: 'plant' },
      { id: 4, lessonPlan: 50, lessonNumber: 4, lessonKey: 'ares:lesson-1', title: 'plant' },
      { id: 3, lessonPlan: 50, lessonNumber: 1, title: 'plant' },
      { id: 2, lessonPlan: 50, lessonNumber: 1, title: 'plant' },
    )
    const { pptxKey, pdfKey } = deckArtifactKeys({
      versionId: version.id,
      planVersionId: 51,
      lessonNumber: 1,
      pictures: [{ file: { id: 4 } }],
    })
    await putArtifact(pptxKey, Buffer.from('PowerPoint'))
    await putArtifact(pdfKey, Buffer.from('PDF'))
    setPrep({ plans: [], decks: [2], startedAt, jobIds: [] })
    // Both the tracked and legacy deck resolve against the plan's current lesson keys.
    expect(await poll()).toMatchObject({ state: 'ready', notPreparedCount: 0 })
  },
)

it.each([
  { plans: [51], decks: [], failedCount: 0, state: 'completionUnknown' },
  { plans: [], decks: [2, 3], failedCount: 1, state: 'partlyReady' },
  { plans: [], decks: [], failedCount: 0, state: 'completionUnknown' },
])(
  'keeps a legacy completion with $failedCount failures and targets $plans / $decks',
  async ({ plans, decks, failedCount, state }) => {
    const { setPrep, getPrep, poll, execute, find } = setupFixture()
    const completion = { at: startedAt, failedCount }
    setPrep({ plans, decks, startedAt, completion })
    const disk = vi.spyOn(fs, 'access')
    for (let pollNumber = 0; pollNumber < 2; pollNumber++) {
      expect(await poll()).toMatchObject({ state, failedCount, notPreparedCount: undefined })
    }
    expect(getPrep().completion).toEqual(completion)
    expect(execute).not.toHaveBeenCalled()
    expect(find).not.toHaveBeenCalled()
    expect(disk).not.toHaveBeenCalled()
  },
)

it('keeps the installed date for empty setup, an import failure, and an import that only saved installation', async () => {
  const { findImport, payload, settings, poll } = setupFixture()
  expect(await setupStatus(payload, { ...settings, setupMaterialsJobId: null })).toMatchObject({
    state: 'empty',
    materialsDate: '2026-12-10',
  })
  findImport.mockResolvedValue({ hasError: true, completedAt: null })
  expect(await poll()).toMatchObject({ state: 'importFailed', materialsDate: '2026-12-10' })
  settings.setupPreparation = { installed: true }
  expect(await poll()).toMatchObject({ state: 'preparationFailed', materialsDate: '2026-12-10' })
})

it('finds preparation if the import finishes between reading settings and reading the job', async () => {
  const { findImport, findSettings, jobs, settings, poll } = setupFixture()
  findImport.mockResolvedValueOnce(null)
  jobs.push({ id: 21, task: 'prewarmDeckArtifacts', input: { deckVersionId: 2 } })
  findSettings.mockResolvedValueOnce({
    ...settings,
    setupPreparation: { plans: [51], decks: [2], startedAt, jobIds: [21] },
  })
  expect(await poll()).toMatchObject({ state: 'preparing', done: 1, total: 2 })
})
