import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq } from 'payload'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { setupStepsEndpoints } from '../../src/endpoints/setupSteps'
import { runSetupImport, type SetupImport } from '../../src/ingest/schoolSetup/run'
import { setupZip } from '../../src/ingest/schoolSetup/zipSnapshot'
import { recoverInterruptedJobs } from '../../src/jobs/interruptedJobs'
import { supportingFilePath } from '../../src/lib/deletedItems'
import { relId } from '../../src/lib/relId'
import { sqlIdList } from '../../src/lib/txDb'
import { drizzleOf } from '../helpers/db'
import {
  deckPrewarmsSince,
  enqueuedKindsFor,
  lastJobId,
  MARK,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { setupReleaseFixture, setupZipFixture } from '../helpers/setupZip'

let fx: RoleFixture

beforeEach(async () => {
  fx = await setupRoleFixture()
}, 60_000)

afterEach(async () => {
  await fx?.teardown()
})

const adminReq = (request: { headers?: Headers; body?: ReadableStream | null } = {}) =>
  createLocalReq({ user: { ...fx.users.siteAdmin, collection: 'users' }, req: request }, fx.payload)

/** POST /api/setup as the Site Administrator; a refusal comes back as its status. */
async function setup(body: object): Promise<{ status: number; data?: { token: string } }> {
  const post = setupStepsEndpoints.find(({ method }) => method === 'post')!
  const req = await adminReq({
    headers: new Headers({ 'Content-Type': 'application/json' }),
    body: new Response(JSON.stringify(body)).body,
  })
  try {
    const response = await post.handler(req)
    return { status: response.status, data: await response.json() }
  } catch (error) {
    const { status } = error as { status?: number }
    if (!status) throw error
    return { status }
  }
}

async function setupState() {
  const get = setupStepsEndpoints.find(({ method }) => method === 'get')!
  return (await (await get.handler(await adminReq())).json()).state
}

const settings = () => fx.payload.findGlobal({ slug: 'system-settings', depth: 0 })

/** What the runner's claim leaves in the row when the process dies during the job. */
const claim = (ids: (number | string)[]) =>
  fx.payload.db.updateJobs({
    data: { processing: true },
    returning: false,
    where: { id: { in: ids } },
  })

const filePath = (name: string) => supportingFilePath(fx.payload, name)
const storedNames = () =>
  readdir(dirname(filePath('any'))).catch((error: NodeJS.ErrnoException): string[] => {
    if (error.code === 'ENOENT') return []
    throw error
  })

/** Run `test` for a school with one ZIP to import: a plan, a presentation and a handout. */
async function withMaterials(
  test: (materials: {
    start: () => Promise<{ status: number; jobId: number }>
    selectionOf: (jobId: number) => Promise<SetupImport>
    imported: () => Promise<{ plans: number[]; decks: number[]; files: string[] }>
  }) => Promise<void>,
) {
  const { payload } = fx
  const original = await settings()
  const dir = await mkdtemp(join(tmpdir(), 'setup-interrupted-int-'))
  vi.stubEnv('SCHOOL_INCOMING_DIR', dir)
  vi.stubEnv('ARTIFACT_CACHE_DIR', dir)
  try {
    const release = setupReleaseFixture()
    release.plan.META.subject = fx.subject.name
    release.plan.META.grade = fx.subjectGrade.grade
    release.plan.META.titleDoc = `${MARK} interrupted setup`
    const handout = await readFile(
      new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url),
    )
    await writeFile(
      join(dir, 'materials.zip'),
      await setupZipFixture(
        [
          { path: 'plan.json', data: release.plan, kind: 'lesson-plan' },
          { path: 'L01.spec.json', data: release[1].spec, kind: 'lesson-deck' },
          {
            path: `${release.plan.META.filePrefix}_StudentMaterials.pdf`,
            data: handout,
            kind: 'supporting-file',
          },
        ],
        '2026-12-01',
      ),
    )
    const { sources } = (await setup({ action: 'preview' })).data as unknown as {
      sources: { id: string }[]
    }
    const selected = sources.map(({ id }) => id).filter((id) => id !== 'installed')
    expect(selected).toHaveLength(1)
    await test({
      /** Check the ZIPs, then use them: the setup screen's "Start again". */
      start: async () => {
        const token = (await setup({ action: 'preview', selected })).data!.token
        const { status } = await setup({ action: 'use', selected, token })
        return { status, jobId: (await settings()).setupMaterialsJobId! }
      },
      selectionOf: async (id) => {
        const { input } = await payload.findByID({ collection: 'payload-jobs', id })
        return (input as unknown as { selection: SetupImport }).selection
      },
      /** The versions and stored files this ZIP has given the school. */
      imported: async () => {
        const [plans, decks] = await Promise.all([
          payload.find({
            collection: 'lesson-bundle-versions',
            where: { 'meta.unitId': { equals: release.plan.META.unitId } },
            depth: 0,
          }),
          payload.find({
            collection: 'deck-versions',
            where: { 'spec.lessonId': { equals: release[1].ids.lessonId } },
            depth: 0,
          }),
        ])
        const files = await payload.find({
          collection: 'supporting-files',
          where: { lessonPlan: { equals: relId(plans.docs[0]?.lessonPlan) ?? 0 } },
          depth: 0,
        })
        return {
          plans: plans.docs.map(({ id }) => id),
          decks: decks.docs.map(({ id }) => id),
          files: files.docs.map(({ filename }) => filename!),
        }
      },
    })
  } finally {
    vi.unstubAllEnvs()
    await payload.updateGlobal({
      slug: 'system-settings',
      data: {
        setupMaterialsJobId: original.setupMaterialsJobId ?? null,
        setupMaterialsSkipped: original.setupMaterialsSkipped ?? false,
        setupPreparation: original.setupPreparation ?? null,
      },
    })
    await rm(dir, { recursive: true, force: true })
  }
}

it(
  'lets setup skip or start again after the server stopped during the import',
  () =>
    withMaterials(async ({ start, selectionOf, imported }) => {
      const { payload } = fx
      const before = await storedNames()
      const newFiles = async () => (await storedNames()).filter((name) => !before.includes(name))

      const first = await start()
      expect(first.status).toBe(202)
      const selection = await selectionOf(first.jobId)
      // The import gets as far as its last write before the commit, and the server stops. An error
      // rolls the database back in the same way, but it also tidies up the files; put them back.
      const abandoned: [string, Buffer][] = []
      await expect(
        runSetupImport(await adminReq(), selection, undefined, async () => {
          for (const name of await newFiles())
            abandoned.push([name, await readFile(filePath(name))])
          throw new Error('power cut')
        }),
      ).rejects.toThrow('power cut')
      expect(abandoned).toHaveLength(1)
      for (const [name, bytes] of abandoned) await writeFile(filePath(name), bytes)
      const phoneZip = setupZip(selection.ticket)
      await mkdir(dirname(phoneZip), { recursive: true })
      await writeFile(phoneZip, 'left by the dead process')
      await claim([first.jobId])
      expect(await imported()).toEqual({ plans: [], decks: [], files: [] })
      expect(await setupState()).toBe('importing')
      expect((await setup({ action: 'skip-materials' })).status).toBe(409)
      expect((await start()).status).toBe(409)

      await recoverInterruptedJobs(payload)

      expect(await setupState()).toBe('importFailed')
      expect(await payload.findByID({ collection: 'payload-jobs', id: first.jobId })).toMatchObject(
        {
          processing: false,
          hasError: true,
          error: { message: expect.stringContaining('Interrupted') },
        },
      )
      await expect(readFile(phoneZip)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await newFiles()).toEqual([])
      expect((await setup({ action: 'skip-materials' })).status).toBe(200)

      const again = await start()
      expect(again.status).toBe(202)
      expect(again.jobId).not.toBe(first.jobId)
      const run = await payload.jobs.run({ where: { id: { equals: again.jobId } } })
      expect(run.jobStatus?.[again.jobId]?.status).toBe('success')
      expect(await setupState()).toMatch(/^(preparing|ready|partlyReady)$/)
      const { plans, decks, files } = await imported()
      expect([plans.length, decks.length, files.length]).toEqual([1, 1, 1])
      expect(await newFiles()).toEqual(files)
      for (const [collection, version] of [
        ['lesson-plans', plans[0]],
        ['decks', decks[0]],
      ] as const) {
        const { totalDocs } = await payload.count({
          collection,
          where: { officialVersion: { equals: version } },
        })
        expect(totalDocs).toBe(1)
      }
    }),
  120_000,
)

it.each([
  ['before any file preparation was queued', ['generateVersionArtifact', 'prewarmDeckArtifacts']],
  ['before the presentation preparation was queued', ['prewarmDeckArtifacts']],
])(
  'finishes an import that was committed when the server stopped %s',
  (_, notQueued) =>
    withMaterials(async ({ start, selectionOf, imported }) => {
      const { payload } = fx
      const { jobId } = await start()
      // As the job does it, but the process stops before the preparation is queued and saved.
      await runSetupImport(
        await adminReq(),
        await selectionOf(jobId),
        undefined,
        async (setupPreparation, req) => {
          if (!('installed' in setupPreparation)) return
          await payload.updateGlobal({ slug: 'system-settings', data: { setupPreparation }, req })
        },
      )
      await payload.db.deleteMany({
        collection: 'payload-jobs',
        where: { and: [{ id: { greater_than: jobId } }, { taskSlug: { in: notQueued } }] },
      })
      const installed = await imported()
      expect([installed.plans.length, installed.decks.length]).toEqual([1, 1])
      await claim([jobId])
      const recoveredAt = await lastJobId(payload)

      await recoverInterruptedJobs(payload)

      expect(await setupState()).toBe('importing')
      const run = await payload.jobs.run({ where: { id: { equals: jobId } } })
      expect(run.jobStatus?.[jobId]?.status).toBe('success')
      expect(await setupState()).toBe('preparing')
      expect(await deckPrewarmsSince(payload, recoveredAt)).toContain(installed.decks[0])
      expect(await enqueuedKindsFor(payload, installed.plans[0])).toEqual(new Set(['docx', 'pdf']))
      expect(await imported()).toEqual(installed)
    }),
  120_000,
)

it('removes only the files a stopped import left without a record', async () => {
  const { payload } = fx
  const { id: jobId } = await payload.jobs.queue({
    task: 'aresUpload',
    input: { uploadId: 'gone', signature: 'none' },
  })
  const data = await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url))
  const create = (title: string) =>
    payload.create({
      collection: 'supporting-files',
      user: fx.users.siteAdmin,
      data: { lessonPlan: fx.plan.id, title: `${MARK}${title}`, kind: 'quick-check' },
      file: { name: 'worksheet.pdf', mimetype: 'application/pdf', data, size: data.length },
    })
  const live = await create('Live')
  const held = await create('In Recently deleted')
  await payload.delete({ collection: 'supporting-files', id: held.id, req: await adminReq() })
  const pdf = `${randomUUID()}.pdf`
  const picture = `${randomUUID()}.png`
  const older = `${randomUUID()}.pdf`
  const other = `${MARK}not-an-import.pdf`
  try {
    for (const name of [pdf, picture, older, other]) await writeFile(filePath(name), data)
    const lastYear = new Date('2025-12-01')
    await utimes(filePath(older), lastYear, lastYear)
    await claim([jobId])

    await recoverInterruptedJobs(payload)

    const names = await storedNames()
    expect(names).toEqual(expect.arrayContaining([live.filename, held.filename, older, other]))
    expect(names).not.toContain(pdf)
    expect(names).not.toContain(picture)
  } finally {
    for (const name of [pdf, picture, older, other]) await rm(filePath(name), { force: true })
    await payload.db.deleteMany({
      collection: 'payload-jobs',
      where: { id: { equals: jobId } },
    })
  }
}, 60_000)

it('runs safe interrupted jobs again, fails the others, and leaves the rest alone', async () => {
  const { payload } = fx
  const queue = async (task: string, input: object = {}) =>
    Number((await payload.jobs.queue({ task, input } as never)).id)
  // No such versions, messages or users: nothing here reaches a real record if it is ever run.
  const releasedIds = [
    await queue('generateVersionArtifact', { versionId: 2_000_000_001, kind: 'pdf' }),
    await queue('prewarmDeckArtifacts', { deckVersionId: 2_000_000_001 }),
    await queue('passwordResetEmail', { userId: 2_000_000_001 }),
    await queue('accountConfirmationEmail', { userId: 2_000_000_001 }),
    await queue('expireEditRecovery'),
    await queue('purgeDeletedItems'),
    await queue('usageCounts'),
  ]
  const failedIds = [
    await queue('emailVersionArtifact', {
      versionId: 2_000_000_001,
      kind: 'pdf',
      to: 'nobody@example.test',
      requestedByUserId: 2_000_000_001,
      requestedByName: 'Nobody',
    }),
    await queue('messagePing', {
      messageId: 2_000_000_001,
      recipientUserId: 2_000_000_001,
      senderUserId: 2_000_000_001,
    }),
    await queue('warmLessonPlans', { renderVersion: 0 }),
    await queue('aresUpload', { uploadId: 'gone', signature: 'none' }),
  ]
  // Stopped the server twice already, so a third start must not run it again.
  const repeatId = await queue('prewarmDeckArtifacts', { deckVersionId: 2_000_000_002 })
  const waitingId = await queue('prewarmDeckArtifacts', { deckVersionId: 2_000_000_003 })
  const ids = [...releasedIds, ...failedIds, repeatId, waitingId]
  try {
    await claim([...releasedIds, ...failedIds, repeatId])
    await drizzleOf(payload).execute(
      sql`UPDATE "payload_jobs" SET "total_tried" = 2 WHERE "id" = ${repeatId}`,
    )

    await recoverInterruptedJobs(payload)

    const { docs } = await payload.find({
      collection: 'payload-jobs',
      where: { id: { in: ids } },
      pagination: false,
      depth: 0,
    })
    const jobs = new Map(docs.map((job) => [job.id, job]))
    const outcome = (id: number) => {
      const { taskSlug, processing, hasError, totalTried } = jobs.get(id)!
      return { taskSlug, processing, hasError: Boolean(hasError), totalTried }
    }
    for (const id of releasedIds)
      expect(outcome(id)).toMatchObject({ processing: false, hasError: false, totalTried: 1 })
    for (const id of failedIds)
      expect(outcome(id)).toMatchObject({ processing: false, hasError: true, totalTried: 1 })
    expect(outcome(repeatId)).toMatchObject({ processing: false, hasError: true, totalTried: 3 })
    expect(outcome(waitingId)).toMatchObject({ processing: false, hasError: false, totalTried: 0 })

    // The runner claims a released job again: this one finds no such version and completes.
    const run = await payload.jobs.run({ where: { id: { equals: releasedIds[0] } } })
    expect(run.jobStatus?.[releasedIds[0]]?.status).toBe('success')
  } finally {
    await drizzleOf(payload).execute(
      sql`DELETE FROM "payload_jobs" WHERE "id" IN (${sqlIdList(ids)})`,
    )
  }
}, 60_000)

it('keeps the ZIP of a waiting setup job at start-up and removes those whose job is gone', async () => {
  const { payload } = fx
  const dir = await mkdtemp(join(tmpdir(), 'setup-kept-zips-int-'))
  vi.stubEnv('ARTIFACT_CACHE_DIR', dir)
  const jobs: number[] = []
  const keep = async (queued: boolean) => {
    const ticket = randomUUID()
    if (queued) {
      const job = await payload.jobs.queue({
        task: 'setupTeachingMaterials',
        input: { selection: { ticket }, signature: 'none' },
      })
      jobs.push(Number(job.id))
    }
    await mkdir(dirname(setupZip(ticket)), { recursive: true })
    await writeFile(setupZip(ticket), 'zip')
    return ticket
  }
  try {
    const waiting = await keep(true)
    await keep(true)
    await payload.db.updateJobs({
      data: { hasError: true },
      returning: false,
      where: { id: { equals: jobs[1] } },
    })
    await keep(false)

    await recoverInterruptedJobs(payload)

    expect(await readdir(dirname(setupZip(waiting)))).toEqual([waiting])
  } finally {
    vi.unstubAllEnvs()
    await payload.db.deleteMany({ collection: 'payload-jobs', where: { id: { in: jobs } } })
    await rm(dir, { recursive: true, force: true })
  }
}, 60_000)
