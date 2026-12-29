import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleEndpoints } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { storeDeckSpec } from '../../src/decks/storage'
import { ingestItems } from '../../src/ingest'
import { TEACHING_MATERIALS_URL } from '../../src/ingest/schoolSetup/onlineRelease'
import type { DeckVersion } from '../../src/payload-types'
import config from '../../src/payload.config'
import { aresProperties, pdfDocument } from '../helpers/aresDocument'
import {
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { setupReleaseFixture, setupZipFixture } from '../helpers/setupZip'

const base = process.env.E2E_BASE_URL ?? 'http://app:3000'
const roles = ['siteAdmin', 'subjectAdmin', 'teacher'] as const
const tokens: Partial<Record<RoleKey, string>> = {}
let fx: RoleFixture

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const role of roles) {
    const response = await fetch(`${base}/api/users/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: fx.users[role].email, password: fx.password }),
    })
    expect(response.ok).toBe(true)
    tokens[role] = (await response.json()).token
  }
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

const request = (role?: RoleKey, body?: object) =>
  fetch(`${base}/api/setup`, {
    headers: {
      ...(role ? { Authorization: `JWT ${tokens[role]}` } : {}),
      'Content-Type': 'application/json',
    },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  })

it.each([undefined, 'teacher', 'subjectAdmin'] as const)(
  'checks the Site administrator role for setup requests from %s',
  async (role) => {
    const expected = role ? 403 : 401
    for (const body of [
      undefined,
      { action: 'preview' },
      { action: 'use' },
      { action: 'finish' },
      { action: 'skip' },
      { action: 'online-check' },
      { action: 'online-download' },
      { action: 'online-download-status' },
    ]) {
      expect((await request(role, body)).status).toBe(expected)
    }
  },
)

it('lists the sources for a Site administrator and refuses a path or unknown ID', async () => {
  const status = await request('siteAdmin')
  expect(status.status).toBe(200)
  const progress = await status.json()
  expect(Object.hasOwn(progress, 'materialsDate')).toBe(
    progress.state !== 'importing' && progress.state !== 'preparing',
  )
  const preview = await request('siteAdmin', { action: 'preview' })
  expect(preview.status).toBe(200)
  expect(await preview.json()).toMatchObject({
    sources: expect.arrayContaining([expect.objectContaining({ id: 'installed' })]),
    placed: { byId: expect.any(Number), byName: expect.any(Number) },
  })
  expect((await request('siteAdmin', { action: 'preview', path: '/etc/passwd' })).status).toBe(400)
  expect(
    (await request('siteAdmin', { action: 'preview', selected: ['../outside.zip'] })).status,
  ).toBe(400)
  expect(
    (await request('siteAdmin', { action: 'preview', selected: ['a'.repeat(64)] })).status,
  ).toBe(404)
  expect(
    (await request('siteAdmin', { action: 'use', selected: ['installed'], token: 'stale' })).status,
  ).toBe(409)
})

it('finishes tracking this setup’s jobs and counts items missing from the cache', async () => {
  const { payload } = fx
  const original = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
  const startedAt = new Date().toISOString()
  const waitUntil = new Date(Date.now() + 60 * 60_000).toISOString()
  const jobs: number[] = []
  let planId: number | undefined
  let versionId: number | undefined
  let deckId: number | undefined
  try {
    // The fixture version is shared by other specs and may already have DOCX/PDF cache entries.
    // A fresh version ID gives this test cache keys no other test can populate.
    const plan = await payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Setup readiness plan`, subjectGrade: fx.subjectGrade.id },
    })
    planId = plan.id
    const version = await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        lessonPlan: plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.0',
        title: `${MARK}Setup readiness plan v1.0.0`,
        ...minimalBundleContent(),
      } as never,
    })
    versionId = version.id
    await payload.update({
      collection: 'lesson-plans',
      id: plan.id,
      data: { officialVersion: version.id },
    })
    const deck = await payload.create({
      collection: 'decks',
      data: {
        title: `${MARK}Setup presentation`,
        lessonPlan: plan.id,
        subjectGrade: fx.subjectGrade.id,
        substrandId: version.meta!.substrand_id!,
        lessonNumber: 1,
        importFingerprint: `${MARK}Setup presentation`,
      },
    })
    deckId = deck.id
    const { id: deckVersionId } = await payload.create({
      collection: 'deck-versions',
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.0',
        spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
      },
    })
    await payload.update({
      collection: 'decks',
      id: deck.id,
      data: { officialVersion: deckVersionId },
    })
    const failed = await payload.create({
      collection: 'payload-jobs',
      data: {
        taskSlug: 'generateVersionArtifact',
        input: { versionId, kind: 'pdf' },
        waitUntil,
        hasError: true,
      },
    })
    jobs.push(failed.id)
    const pending = await payload.create({
      collection: 'payload-jobs',
      data: {
        taskSlug: 'prewarmDeckArtifacts',
        input: { deckVersionId },
        waitUntil,
        processing: true,
      },
    })
    jobs.push(pending.id)
    await payload.updateGlobal({
      slug: 'system-settings',
      data: {
        setupMaterialsSkipped: false,
        setupPreparation: {
          startedAt,
          plans: [versionId],
          decks: [deckVersionId],
          jobIds: [failed.id, pending.id],
        },
      },
    })
    const status = async () => {
      const response = await request('siteAdmin')
      expect(response.status).toBe(200)
      return response.json()
    }
    expect(await status()).toMatchObject({ state: 'preparing', done: 0, total: 2, failedCount: 1 })
    const laterExport = await payload.create({
      collection: 'payload-jobs',
      data: {
        taskSlug: 'generateVersionArtifact',
        input: { versionId, kind: 'docx' },
        waitUntil,
        processing: true,
      },
    })
    jobs.push(laterExport.id)
    await payload.update({
      collection: 'payload-jobs',
      id: pending.id,
      data: { completedAt: new Date().toISOString() },
    })
    const final = { state: 'partlyReady', done: 0, total: 2, failedCount: 1, notPreparedCount: 2 }
    expect(await status()).toMatchObject(final)
    expect(await payload.findGlobal({ slug: 'system-settings', depth: 0 })).toMatchObject({
      setupPreparation: {
        completion: { at: expect.any(String), failedCount: 1, notPreparedCount: 2 },
      },
    })
    await payload.delete({ collection: 'payload-jobs', id: failed.id })
    jobs.shift()
    expect(await status()).toMatchObject(final)
  } finally {
    await payload.updateGlobal({
      slug: 'system-settings',
      data: {
        setupPreparation: original.setupPreparation ?? null,
        setupMaterialsSkipped: original.setupMaterialsSkipped ?? false,
      },
    })
    for (const id of jobs) await payload.delete({ collection: 'payload-jobs', id })
    if (deckId !== undefined) await payload.delete({ collection: 'decks', id: deckId })
    if (planId !== undefined) {
      await payload.update({
        collection: 'lesson-plans',
        id: planId,
        data: { officialVersion: null },
      })
      if (versionId !== undefined)
        await payload.delete({ collection: 'lesson-bundle-versions', id: versionId })
      await payload.delete({ collection: 'lesson-plans', id: planId })
    }
  }
})

it('replaces stored materials by their document ID when a Site administrator uses a ZIP', async () => {
  const seed = setupReleaseFixture()
  const lessonPlan = {
    ...seed.plan,
    META: {
      ...seed.plan.META,
      subject: fx.subject.name,
      grade: fx.subjectGrade.grade,
      titleDoc: `${MARK}Setup by document ID`,
      filePrefix: `${MARK}Setup`,
    },
  }
  const [{ id: planId }] = await ingestItems(fx.payload, [
    { name: 'plan.json', extract: () => lessonPlan },
  ])
  const send = (path: string, method: string, role?: RoleKey, body?: FormData) =>
    fetch(`${base}/api/${path}`, {
      method,
      headers: role ? { Authorization: `JWT ${tokens[role]}` } : {},
      body,
    })
  // Two ARES copies from before ARES wrote IDs, and a file that a person added.
  const old = [`${MARK}Setup_StudentMaterials.pdf`, `${MARK}Setup_old_StudentMaterials.pdf`]
  const own = `${MARK}My own handout.pdf`
  for (const title of [...old, own]) {
    const data = await pdfDocument({}, title)
    // Only an import can add these files, so no request can.
    await fx.payload.create({
      collection: 'supporting-files',
      context: { importingSupportingFiles: true },
      data: { lessonPlan: planId, kind: 'student-materials', title },
      file: { name: 'materials.pdf', mimetype: 'application/pdf', data, size: data.length },
    })
  }
  const stored = async () => {
    const { docs } = await fx.payload.find({
      collection: 'supporting-files',
      where: { lessonPlan: { equals: planId } },
      sort: 'id',
      depth: 0,
    })
    return docs.map(({ title }) => title)
  }

  const zip = await setupZipFixture(
    [
      {
        path: 'renamed.pdf',
        data: await pdfDocument(
          aresProperties({
            documentId: 'ARES-D-HT121511',
            kind: 'StudentMaterials',
            unitId: lessonPlan.META.unitId,
          }),
        ),
        kind: 'supporting-file',
      },
    ],
    '2026-12-20',
  )
  const form = new FormData()
  form.set('action', 'check')
  form.set('files', new File([new Uint8Array(zip)], 'setup.zip'))
  const sent = await send('ares-upload', 'POST', 'siteAdmin', form)
  expect(sent.status).toBe(200)
  const { uploadId: phone } = await sent.json()
  const choice = { phone, selected: ['installed', phone] }
  const { setupMaterialsJobId, setupMaterialsSkipped, setupPreparation } =
    await fx.payload.findGlobal({ slug: 'system-settings', depth: 0 })
  try {
    const preview = await request('siteAdmin', { action: 'preview', ...choice })
    expect(preview.status).toBe(200)
    const review = await preview.json()
    expect(review).toMatchObject({
      requiresPassword: true,
      placed: { byId: 1, byName: 0 },
      // The review names every copy that will move, before the password.
      replaced: [{ sentence: expect.stringContaining('Student Materials for'), titles: old }],
    })

    const useThese = (role?: RoleKey, password?: string, token = review.token) =>
      request(role, { action: 'use', ...choice, token, password })
    expect((await useThese(undefined, fx.password)).status).toBe(401)
    expect((await useThese('teacher', fx.password)).status).toBe(403)
    expect((await useThese('subjectAdmin', fx.password)).status).toBe(403)
    expect((await useThese('siteAdmin', fx.password, 'stale')).status).toBe(409)
    expect((await useThese('siteAdmin')).status).toBe(400)
    expect((await useThese('siteAdmin', 'not the password')).status).toBe(401)
    expect(await stored()).toEqual([...old, own])

    const used = await useThese('siteAdmin', fx.password)
    expect(used.status, await used.text()).toBe(202)
    expect((await useThese('siteAdmin', fx.password)).status).toBe(409)
    // The app's own worker imports the files.
    await vi.waitFor(
      async () => {
        const { state } = await (await request('siteAdmin')).json()
        expect(state).toMatch(/^(preparing|ready|partlyReady)$/)
      },
      { timeout: 90_000, interval: 1000 },
    )
    expect(await stored()).toEqual([own, 'renamed.pdf'])
    const { items } = await (await send('recently-deleted', 'GET', 'siteAdmin')).json()
    expect(items.map(({ title }: { title: string }) => title)).toEqual(expect.arrayContaining(old))
  } finally {
    await fx.payload.updateGlobal({
      slug: 'system-settings',
      data: {
        setupMaterialsJobId: setupMaterialsJobId ?? null,
        setupMaterialsSkipped: setupMaterialsSkipped ?? false,
        setupPreparation: setupPreparation ?? null,
      },
    })
  }
}, 150_000)

it('rejects a caller-supplied download address', async () => {
  expect(
    (
      await request('siteAdmin', {
        action: 'online-download',
        sha256: 'a'.repeat(64),
        url: 'https://example.test/materials.zip',
      })
    ).status,
  ).toBe(400)
})

it('lets a Site administrator check online and finish a download after closing the request', async () => {
  // Dispatch through the same authenticated Payload REST handler as the running Next.js route.
  // Keeping this success case in-process lets it use an isolated inbox and a stub Kenya Lessons.
  const directory = await mkdtemp(join(tmpdir(), 'setup-steps-http-'))
  const bytes = 'fixture download'
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const release = {
    id: 'December fixtures',
    date: '2026-12-12',
    size: bytes.length,
    sha256,
    url: TEACHING_MATERIALS_URL + `ares-2026-12-12-${sha256}.zip`,
  }
  const disconnect = new AbortController()
  let finishDownload!: (value: Response) => void
  const pending = new Promise<Response>((resolve) => {
    finishDownload = resolve
  })
  const outbound = vi.fn<typeof fetch>((url) => {
    if (url === TEACHING_MATERIALS_URL + 'latest.json')
      return Promise.resolve(Response.json(release))
    if (url === release.url) return pending
    throw new Error(`Unexpected URL: ${String(url)}`)
  })
  const dispatch = (body: object, signal?: AbortSignal) =>
    handleEndpoints({
      config,
      request: new Request(`${base}/api/setup`, {
        method: 'POST',
        headers: {
          Authorization: `JWT ${tokens.siteAdmin}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal,
      }),
    })
  vi.stubEnv('ARTIFACT_CACHE_DIR', directory)
  vi.stubGlobal('fetch', outbound)
  try {
    const checked = await dispatch({ action: 'online-check' })
    expect(checked.status).toBe(200)
    expect(checked.headers.get('cache-control')).toBe('no-store')
    expect(await checked.json()).toEqual({ state: 'available', release })

    const started = await dispatch({ action: 'online-download', sha256 }, disconnect.signal)
    expect(started.status).toBe(202)
    expect(await started.json()).toEqual({ state: 'downloading', percent: 0 })
    disconnect.abort()
    expect((await dispatch({ action: 'online-download', sha256 })).status).toBe(202)
    finishDownload(new Response(bytes))
    await vi.waitFor(
      async () => {
        const status = await dispatch({ action: 'online-download-status', sha256 })
        expect(status.status).toBe(200)
        expect(await status.json()).toEqual({ state: 'ready' })
      },
      { timeout: 5000 },
    )
    expect(outbound.mock.calls.filter(([url]) => url === release.url)).toHaveLength(1)
  } finally {
    finishDownload(new Response(bytes))
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await rm(directory, { recursive: true, force: true })
  }
})

it('answers a download started after the internet went away with the check, not an error (issue 897)', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'setup-steps-http-'))
  const sha256 = 'c'.repeat(64)
  const release = {
    id: 'December fixtures',
    date: '2026-12-12',
    size: 1_000,
    sha256,
    url: TEACHING_MATERIALS_URL + `ares-2026-12-12-${sha256}.zip`,
  }
  let internet = true
  const outbound = vi.fn<typeof fetch>(async (url) => {
    if (!internet) throw new TypeError('fetch failed')
    if (url === TEACHING_MATERIALS_URL + 'latest.json') return Response.json(release)
    throw new Error(`Unexpected URL: ${String(url)}`)
  })
  const dispatch = (body: object) =>
    handleEndpoints({
      config,
      request: new Request(`${base}/api/setup`, {
        method: 'POST',
        headers: {
          Authorization: `JWT ${tokens.siteAdmin}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
    })
  vi.stubEnv('ARTIFACT_CACHE_DIR', directory)
  vi.stubGlobal('fetch', outbound)
  try {
    expect(await (await dispatch({ action: 'online-check' })).json()).toEqual({
      state: 'available',
      release,
    })
    internet = false
    const started = await dispatch({ action: 'online-download', sha256 })
    expect(started.status).toBe(200)
    expect(await started.json()).toEqual({
      state: 'offline',
      message: "Last checked less than an hour ago. Couldn't reach the internet today.",
      release,
    })
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await rm(directory, { recursive: true, force: true })
  }
})
