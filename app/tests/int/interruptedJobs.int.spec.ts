import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { setupStepsEndpoints } from '../../src/endpoints/setupSteps'
import { runSetupImport, setupZip, type SetupImport } from '../../src/ingest/schoolSetup/run'
import { recoverInterruptedJobs } from '../../src/jobs/interruptedJobs'
import { sqlIdList } from '../../src/lib/txDb'
import { drizzleOf } from '../helpers/db'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { setupReleaseFixture, setupZipFixture } from '../helpers/setupZip'

let fx: RoleFixture

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 60_000)

afterAll(async () => {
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

it('lets setup skip or start again after the server stopped during the import', async () => {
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
    await writeFile(
      join(dir, 'materials.zip'),
      await setupZipFixture(
        [
          { path: 'plan.json', data: release.plan, kind: 'lesson-plan' },
          { path: 'L01.spec.json', data: release[1].spec, kind: 'lesson-deck' },
        ],
        '2026-12-01',
      ),
    )
    const versions = async () => {
      const [plans, decks] = await Promise.all([
        payload.find({
          collection: 'lesson-bundle-versions',
          where: { 'meta.unitId': { equals: release.plan.META.unitId } },
        }),
        payload.find({
          collection: 'deck-versions',
          where: { 'spec.lessonId': { equals: release[1].ids.lessonId } },
        }),
      ])
      return { plans: plans.docs, decks: decks.docs }
    }
    const { sources } = (await setup({ action: 'preview' })).data as unknown as {
      sources: { id: string }[]
    }
    const selected = sources.map(({ id }) => id).filter((id) => id !== 'installed')
    expect(selected).toHaveLength(1)
    /** Check the ZIPs, then use them: the setup screen's "Start again". Returns the import job. */
    const start = async () => {
      const token = (await setup({ action: 'preview', selected })).data!.token
      const { status } = await setup({ action: 'use', selected, token })
      return { status, token, jobId: (await settings()).setupMaterialsJobId! }
    }

    const first = await start()
    expect(first.status).toBe(202)
    // The import gets as far as its last write before the commit, and the server stops.
    const { input } = await payload.findByID({ collection: 'payload-jobs', id: first.jobId })
    const { selection } = input as unknown as { selection: SetupImport }
    await expect(
      runSetupImport(await adminReq(), selection, undefined, async () => {
        throw new Error('power cut')
      }),
    ).rejects.toThrow('power cut')
    expect(await versions()).toEqual({ plans: [], decks: [] })
    const phoneZip = setupZip(selection.ticket)
    await mkdir(dirname(phoneZip), { recursive: true })
    await writeFile(phoneZip, 'left by the dead process')
    await claim([first.jobId])
    expect(await setupState()).toBe('importing')
    expect((await setup({ action: 'skip-materials' })).status).toBe(409)
    expect((await start()).status).toBe(409)

    await recoverInterruptedJobs(payload)

    expect(await setupState()).toBe('importFailed')
    expect(await payload.findByID({ collection: 'payload-jobs', id: first.jobId })).toMatchObject({
      processing: false,
      hasError: true,
      error: { message: expect.stringContaining('Interrupted') },
    })
    await expect(readFile(phoneZip)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await setup({ action: 'skip-materials' })).status).toBe(200)

    const again = await start()
    expect(again.status).toBe(202)
    expect(again.jobId).not.toBe(first.jobId)
    const run = await payload.jobs.run({ where: { id: { equals: again.jobId } } })
    expect(run.jobStatus?.[again.jobId]?.status).toBe('success')
    expect(await setupState()).toMatch(/^(preparing|ready)$/)
    const { plans, decks } = await versions()
    expect(plans).toMatchObject([{ semver: '1.0.0' }])
    expect(decks).toMatchObject([{ semver: '1.0.0' }])
    for (const [collection, version] of [
      ['lesson-plans', plans[0].id],
      ['decks', decks[0].id],
    ] as const) {
      const { totalDocs } = await payload.count({
        collection,
        where: { officialVersion: { equals: version } },
      })
      expect(totalDocs).toBe(1)
    }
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
}, 120_000)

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
