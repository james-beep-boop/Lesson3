import { promises as fs } from 'node:fs'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import type { Payload, PayloadRequest, Where } from 'payload'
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

import { findDeckArt } from '../../src/decks/art'
import { deckArtifactKeys } from '../../src/decks/renderVersion'
import { storeDeckSpec } from '../../src/decks/storage'
import { artifactKey, deleteArtifact, putArtifact } from '../../src/generator/artifactCache'
import { produceArtifacts, versionScope } from '../../src/generator/exportArtifacts'
import { newestMaterialsDate } from '../../src/ingest/schoolSetup/installed'
import type { SetupPreparation } from '../../src/ingest/schoolSetup/preparation'
import { prepareSetupFiles } from '../../src/ingest/schoolSetup/run'
import { setupStatus } from '../../src/ingest/schoolSetup/status'
import { prewarmDeckArtifactsTask } from '../../src/jobs/prewarmDeckArtifacts'
import { SETUP_RECHECK_MS } from '../../src/lib/setupProgress'
import type { SystemSetting } from '../../src/payload-types'
import { arts, holds, lessons, rows, type ArtFixtureRow } from '../helpers/artMatchFixtures'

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
    'supporting-files': [] as ArtFixtureRow[],
  }
  type Collection = keyof typeof records
  const dialect = new PgDialect()
  let locked = false
  const readJobs = vi.fn(() => jobs)
  const writeCompletion = vi.fn()
  const execute = vi.fn(async (query: SQL) => {
    const { sql, params } = dialect.sqlToQuery(query)
    if (sql.includes('FROM payload_jobs')) {
      const available = readJobs()
      return {
        rows: sql.includes('id IN') ? available.filter(({ id }) => params.includes(id)) : available,
      }
    }
    if (sql.includes('FROM "payload_jobs"')) return { rows: [] }
    if (sql.includes('SELECT setup_preparation')) {
      expect(sql).toContain('FOR UPDATE SKIP LOCKED')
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
      sort,
      limit,
    }: {
      collection: Collection
      where?: Where
      sort?: string
      limit?: number
    }) => {
      if (collection === 'supporting-files') {
        const docs = records[collection].filter((row) => !where || holds(where, row))
        if (sort === '-id') docs.sort((a, b) => b.id - a.id)
        return { docs: docs.slice(0, limit) }
      }
      const ids = where?.id && 'in' in where.id ? where.id.in : undefined
      const official = where?.officialVersion
      return {
        docs: records[collection].filter((row) => {
          if (Array.isArray(ids) && !ids.includes(row.id)) return false
          if (!official || !('officialVersion' in row)) return true
          if ('in' in official && Array.isArray(official.in))
            return official.in.includes(row.officialVersion)
          return row.officialVersion != null
        }),
      }
    },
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
    readJobs,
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

it('logs a job-list read failure separately and uses the cache result after queueing', async () => {
  const { payload, readJobs, req, setPrep, getPrep, poll, jobs, runDeck, insert } = setupFixture([
    2,
  ])
  await cachePlan()
  const save = vi.fn(async (prep: SetupPreparation | { installed: true }) => {
    if ('decks' in prep) setPrep(prep)
  })
  const err = new Error('job scan failed')
  readJobs.mockImplementationOnce(() => {
    throw err
  })
  const prep = await prepareSetupFiles(req, startedAt, [], { jobId: 1, save })
  expect(prep).toEqual({ startedAt, plans: [51], decks: [2] })
  expect(getPrep()).toMatchObject({ decks: [2], queueing: true })
  expect(save.mock.invocationCallOrder[0]).toBeLessThan(insert.mock.invocationCallOrder[0]!)
  expect(await poll()).toMatchObject({ state: 'importing' })
  await save(prep)
  await runDeck(jobs[0])
  readJobs.mockImplementationOnce(() => {
    throw err
  })
  expect(await poll()).toMatchObject({ state: 'ready', notPreparedCount: 0, done: 2 })
  expect(payload.logger.error).toHaveBeenCalledTimes(2)
  expect(payload.logger.error).toHaveBeenCalledWith(
    { err },
    'Could not read preparation jobs after school setup',
  )
})

it('retries a failed job-list read when files are missing and preparation may still be running', async () => {
  const { jobs, readJobs, setPrep, poll, writeCompletion, runDeck } = setupFixture([2])
  jobs.push({ id: 21, task: 'prewarmDeckArtifacts', input: { deckVersionId: 2 } })
  await cachePlan()
  setPrep({ plans: [51], decks: [2], startedAt, jobIds: [21] })
  readJobs.mockImplementationOnce(() => {
    throw new Error('job scan failed')
  })
  expect(await poll()).toMatchObject({
    state: 'preparing',
    progress: 'Checking prepared items.',
    done: undefined,
  })
  expect(writeCompletion).not.toHaveBeenCalled()
  expect(await poll()).toMatchObject({ state: 'preparing', done: 1, total: 2 })
  await runDeck(jobs[0])
  expect(await poll()).toMatchObject({ state: 'ready', done: 2, notPreparedCount: 0 })
})

it('warns when preparation cannot save its targets, then clears the warning as files appear', async () => {
  const { req, setPrep, poll, insert } = setupFixture([2])
  const save = vi.fn().mockRejectedValue(new Error('could not save preparation'))
  const prep = await prepareSetupFiles(req, startedAt, [], { jobId: 1, save })
  expect(insert).not.toHaveBeenCalled()
  setPrep(prep)
  expect(await poll()).toMatchObject({ state: 'preparationFailed', notPreparedCount: 2 })

  await cachePlan()
  expect(await poll()).toMatchObject({ state: 'preparationFailed', notPreparedCount: 2 })
  const checkedAt = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(checkedAt + SETUP_RECHECK_MS + 1000)
  expect(await poll()).toMatchObject({ state: 'preparationFailed', notPreparedCount: 1 })

  const { pptxKey, pdfKey } = deckArtifactKeys({
    versionId: 2,
    planVersionId: 51,
    lessonNumber: 1,
    pictures: [],
  })
  await putArtifact(pptxKey, Buffer.from('PowerPoint'))
  await putArtifact(pdfKey, Buffer.from('PDF'))
  vi.mocked(Date.now).mockReturnValue(checkedAt + 2 * SETUP_RECHECK_MS + 1000)
  expect(await poll()).toMatchObject({ state: 'ready', notPreparedCount: 0, done: 2 })
})

it('keeps a startup warning when target discovery failed', async () => {
  const { setPrep, poll } = setupFixture()
  setPrep({ plans: [], decks: [], startedAt, startupFailed: true })
  expect(await poll()).toMatchObject({ state: 'preparationFailed', notPreparedCount: 0 })
})

it('uses a verified ready result for an older record marked with a queue failure', async () => {
  const { setPrep, poll } = setupFixture()
  setPrep({
    plans: [51],
    decks: [],
    startedAt,
    queueFailed: true,
    completion: { at: startedAt, notPreparedCount: 0, failedCount: 0 },
  })
  expect(await poll()).toMatchObject({ state: 'ready', done: 1, notPreparedCount: 0 })
})

it('reports missing files when an import stopped after saving its queueing state', async () => {
  const { findImport, setPrep, poll } = setupFixture([2])
  findImport.mockResolvedValue(null)
  await cachePlan()
  setPrep({ plans: [51], decks: [2], startedAt, queueing: true })
  expect(await poll()).toMatchObject({ state: 'partlyReady', done: 1, notPreparedCount: 1 })
})

it('gives an empty preparation its own result', async () => {
  const { setPrep, poll } = setupFixture([])
  setPrep({ plans: [], decks: [], startedAt, jobIds: [] })
  expect(await poll()).toMatchObject({ state: 'nothingToPrepare', total: 0, notPreparedCount: 0 })
})

it('only queues presentations attached to the Official plan and excludes hidden saved targets', async () => {
  const { req, records, jobs, runDeck, setPrep, poll } = setupFixture([2, 3, 4, 5])
  const [visible, hiddenByNumber, hiddenByKey, hiddenBySubstrand] = records.decks
  visible.lessonNumber = 7
  visible.lessonKey = 'ares:lesson-1'
  hiddenByNumber.lessonNumber = 7
  hiddenByKey.lessonKey = 'ares:removed-lesson'
  hiddenBySubstrand.substrandId = '2.1'
  await cachePlan()
  const prep = await prepareSetupFiles(req, startedAt)
  expect(prep).toMatchObject({ plans: [51], decks: [2], jobIds: [21] })
  expect(jobs.map(({ input }) => input)).toEqual([{ deckVersionId: 2 }])
  await runDeck(jobs[0])
  setPrep(prep)
  expect(await poll()).toMatchObject({ state: 'ready', total: 2, done: 2, notPreparedCount: 0 })
  // The older target list included the decks the prewarm task would skip.
  setPrep({ ...prep, decks: [2, 3, 4, 5] })
  expect(await poll()).toMatchObject({ state: 'ready', total: 2, done: 2, notPreparedCount: 0 })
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
  const disk = vi.spyOn(fs, 'stat')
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
    total: 2,
  })
})

it('allows only one poll to check the cache when two polls see completion together', async () => {
  const { setPrep, find, poll, writeCompletion } = setupFixture()
  setPrep({ plans: [], decks: [2, 3], startedAt, jobIds: [] })
  const disk = vi.spyOn(fs, 'stat')
  const [a, b] = await Promise.all([poll(), poll()])
  expect([a.state, b.state].sort()).toEqual(['partlyReady', 'preparing'])
  expect([a, b].find(({ state }) => state === 'preparing')).toMatchObject({
    done: undefined,
    progress: 'Checking prepared items.',
  })
  expect(find.mock.calls.filter(([args]) => args.collection === 'deck-versions')).toHaveLength(1)
  expect(disk).toHaveBeenCalledTimes(4)
  expect(await poll()).toMatchObject({ state: 'partlyReady', notPreparedCount: 2 })
  expect(writeCompletion).toHaveBeenCalledTimes(1)
  expect(disk).toHaveBeenCalledTimes(4)
})

it('counts five removed files across five visible items and refreshes the warning once they return', async () => {
  const deckIds = [2, 3, 4, 5, 6]
  const { records, setPrep, poll, writeCompletion } = setupFixture(deckIds)
  records.decks.at(-1)!.lessonKey = 'ares:removed-lesson'
  const scope = versionScope(51, { unitId: 'unit-51' })
  const missingKeys = [artifactKey({ scope, kind: 'pdf', doc: 'lessonSequence' })]
  await cachePlan()
  for (const versionId of deckIds.slice(0, -1)) {
    const { pptxKey, pdfKey } = deckArtifactKeys({
      versionId,
      planVersionId: 51,
      lessonNumber: 1,
      pictures: [],
    })
    await putArtifact(pptxKey, Buffer.from('PowerPoint'))
    await putArtifact(pdfKey, Buffer.from('PDF'))
    missingKeys.push(pdfKey)
  }
  for (const key of missingKeys) await deleteArtifact(key)
  setPrep({ plans: [51], decks: deckIds, startedAt, jobIds: [] })
  const warning = { state: 'partlyReady', total: 5, notPreparedCount: 5, done: 0 }
  expect(await poll()).toMatchObject(warning)

  for (const key of missingKeys) await putArtifact(key, Buffer.from('PDF'))
  expect(await poll()).toMatchObject(warning)
  expect(writeCompletion).toHaveBeenCalledTimes(1)
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + SETUP_RECHECK_MS + 1000)
  const disk = vi.spyOn(fs, 'stat')
  const checks = await Promise.all([poll(), poll()])
  const ready = { state: 'ready', total: 5, notPreparedCount: 0, done: 5 }
  expect(checks).toEqual(
    expect.arrayContaining([expect.objectContaining(ready), expect.objectContaining(warning)]),
  )
  expect(writeCompletion).toHaveBeenCalledTimes(2)
  expect(disk).toHaveBeenCalledTimes(10)
  expect(await poll()).toMatchObject(ready)
  expect(disk).toHaveBeenCalledTimes(10)
})

it.each(['replaced', 'deleted'] as const)(
  'clears a warning when its saved plan version and presentations have been %s',
  async (change) => {
    const { records, setPrep, poll } = setupFixture([2, 3])
    setPrep({ plans: [51], decks: [2, 3], startedAt, jobIds: [] })
    expect(await poll()).toMatchObject({ state: 'partlyReady', total: 3, notPreparedCount: 3 })

    if (change === 'replaced') {
      records['lesson-plans'][0].officialVersion = 60
      records['lesson-bundle-versions'].push({ ...records['lesson-bundle-versions'][0], id: 60 })
      records.decks[0].officialVersion = 20
      records['deck-versions'].push({ ...records['deck-versions'][0], id: 20 })
      const { pptxKey, pdfKey } = deckArtifactKeys({
        versionId: 3,
        planVersionId: 60,
        lessonNumber: 1,
        pictures: [],
      })
      await putArtifact(pptxKey, Buffer.from('PowerPoint'))
      await putArtifact(pdfKey, Buffer.from('PDF'))
    } else {
      // The saved plan and one presentation are gone. The other presentation has no parent plan.
      records['lesson-plans'].pop()
      records['lesson-bundle-versions'].pop()
      records.decks.shift()
      records['deck-versions'].shift()
    }
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + SETUP_RECHECK_MS + 1000)
    const remaining = change === 'replaced' ? 1 : 0
    expect(await poll()).toMatchObject({
      state: 'ready',
      total: remaining,
      notPreparedCount: 0,
      done: remaining,
    })
  },
)

it.each(lessons)('%s: setup checks the same pictures as findDeckArt', async (_name, lesson) => {
  const { req, records, setPrep, poll } = setupFixture([2])
  const [deck] = records.decks
  const [version] = records['deck-versions']
  const { lessonNumber, lessonKeys } = lesson
  deck.lessonNumber = lessonNumber
  records['lesson-bundle-versions'][0].lessons = [
    { number: lessonNumber, lessonId: lessonKeys?.[0]?.replace('ares:', '') ?? '' },
  ]
  records['supporting-files'].push(
    ...rows.map((row) => ({ ...row, lessonPlan: row.lessonPlan === 3 ? 50 : row.lessonPlan })),
  )
  version.spec = storeDeckSpec({
    hero: { art_id: arts[0] },
    slides: [{ blocks: arts.slice(1).map((id) => ({ type: 'illustration', items: [id] })) }],
  })
  const pictures = await Promise.all(
    arts.map(async (id) => ({ file: await findDeckArt(req, 50, lessonNumber, id, lessonKeys) })),
  )
  const { pptxKey, pdfKey } = deckArtifactKeys({
    versionId: version.id,
    planVersionId: 51,
    lessonNumber,
    pictures,
  })
  await putArtifact(pptxKey, Buffer.from('PowerPoint'))
  await putArtifact(pdfKey, Buffer.from('PDF'))
  setPrep({ plans: [], decks: [2], startedAt, jobIds: [] })
  expect(await poll()).toMatchObject({ state: 'ready', notPreparedCount: 0 })
})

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
    const disk = vi.spyOn(fs, 'stat')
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
