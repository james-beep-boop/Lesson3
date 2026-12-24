import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleEndpoints } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { TEACHING_MATERIALS_URL } from '../../src/ingest/schoolSetup/onlineRelease'
import config from '../../src/payload.config'
import { setupRoleFixture, type RoleFixture, type RoleKey } from '../helpers/fixtures'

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
