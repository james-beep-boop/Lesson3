import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, expect, it, vi } from 'vitest'

import {
  checkOnline,
  downloadRelease,
  fetchLatest,
  onlineIncoming,
  parseLatest,
} from '../../src/ingest/schoolSetup/onlineMaterials'
import { TEACHING_MATERIALS_URL } from '../../src/ingest/schoolSetup/onlineRelease'
import { incomingSources, inspectSetupSource } from '../../src/ingest/schoolSetup/sources'

const manifest = {
  format: 1,
  release: { id: 'December grade 10', date: '2026-12-12' },
  schemaVersion: '1.2.0',
  minProgram: '1.0',
  files: {},
}

function releaseFor(bytes: Buffer) {
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  return {
    ...manifest.release,
    size: bytes.length,
    sha256,
    url: TEACHING_MATERIALS_URL + `ares-${manifest.release.date}-${sha256}.zip`,
  }
}

const release = releaseFor(Buffer.from('example zip bytes'))
const dirs: string[] = []

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'online-materials-'))
  dirs.push(root)
  return root
}

async function withServer<T>(serve: RequestListener, run: (get: typeof fetch) => Promise<T>) {
  const server = createServer(serve)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected an HTTP port')
    return await run((url, options) =>
      fetch(`http://127.0.0.1:${address.port}${new URL(String(url)).pathname}`, options),
    )
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await Promise.all(
    dirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

it('validates a published release date, size, digest and immutable Kenya Lessons address', async () => {
  expect(parseLatest(release)).toEqual(release)
  for (const value of [
    null,
    [],
    { ...release, id: '' },
    { ...release, date: '2026-02-31' },
    { ...release, size: 0 },
    { ...release, size: 1.5 },
    { ...release, size: '200' },
    { ...release, size: Number.MAX_SAFE_INTEGER + 1 },
    { ...release, sha256: 'g'.repeat(64) },
    { ...release, url: release.url.replace('https:', 'http:') },
    { ...release, url: release.url.replace('kenyalessons.org', 'kenyalessons.org.other.test') },
    { ...release, url: release.url + '?token=anything' },
    { ...release, url: TEACHING_MATERIALS_URL + '../other.zip' },
    { ...release, url: release.url.replace(release.sha256, 'a'.repeat(64)) },
  ]) {
    expect(parseLatest(value)).toBeUndefined()
  }
  const get = vi.fn(async () => Response.json(release))
  expect(await fetchLatest(get)).toEqual({ state: 'available', release })
  expect(get).toHaveBeenCalledWith(TEACHING_MATERIALS_URL + 'latest.json', {
    cache: 'no-store',
    redirect: 'error',
    signal: expect.any(AbortSignal),
  })
})

it.each(['{bad json', ' '.repeat(4097) + JSON.stringify(release)])(
  'reports unavailable release information',
  async (text) => {
    expect(await fetchLatest(async () => new Response(text))).toMatchObject({
      state: 'unavailable',
    })
  },
)

it('answers plainly when the school server is offline or times out', async () => {
  const offline = { state: 'offline', message: 'No internet right now.' }
  await expect(
    fetchLatest(async () => {
      throw new TypeError('No network')
    }),
  ).resolves.toEqual(offline)
  await expect(
    fetchLatest(
      async (_url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason))
        }),
      AbortSignal.timeout(10),
    ),
  ).resolves.toEqual(offline)
})

it('keeps the last release size and phone link across offline checks', async () => {
  vi.stubEnv('ARTIFACT_CACHE_DIR', await workspace())
  const get = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(release))
  get.mockRejectedValueOnce(new TypeError('Offline'))
  vi.stubGlobal('fetch', get)
  expect(await checkOnline()).toEqual({ state: 'available', release })
  expect(await checkOnline()).toEqual({
    state: 'offline',
    message: 'No internet right now.',
    release,
  })
})

it('deletes a damaged download and leaves no ZIP to choose', async () => {
  const directory = await workspace()
  const result = await downloadRelease(
    release,
    directory,
    undefined,
    async () => new Response('x'.repeat(release.size)),
  )
  expect(result).toEqual({ ok: false, message: 'The download is damaged. Try again.' })
  expect(await readdir(directory)).toEqual([])
})

it('resumes from the saved byte, checks the archive, and adds it as a normal setup source', async () => {
  const zip = await new JSZip()
    .file('LESSONS.json', JSON.stringify(manifest))
    .file('plans/plan.json', '{}')
    .generateAsync({ type: 'nodebuffer' })
  const release = releaseFor(zip)
  const offset = 13
  const ranges: Array<string | undefined> = []
  vi.stubEnv('ARTIFACT_CACHE_DIR', await workspace())
  const directory = onlineIncoming()
  await withServer(
    (request, response) => {
      const range = request.headers.range
      ranges.push(range)
      if (!range) {
        response.end(zip.subarray(0, offset))
      } else {
        response.writeHead(206, {
          'Content-Range': `bytes ${offset}-${zip.length - 1}/${zip.length}`,
        })
        response.end(zip.subarray(offset))
      }
    },
    async (get) => {
      expect(await downloadRelease(release, directory, undefined, get)).toMatchObject({ ok: false })
      expect(await incomingSources('')).toEqual([])
      expect(await downloadRelease(release, directory, undefined, get)).toEqual({ ok: true })
    },
  )
  expect(ranges).toEqual([undefined, `bytes=${offset}-`])
  const [archive] = await readdir(directory)
  expect(await readFile(join(directory, archive))).toEqual(zip)
  const sources = await incomingSources('')
  expect(sources).toHaveLength(1)
  expect(await inspectSetupSource(sources[0])).toMatchObject({
    source: { label: 'Online release · 2026-12-12' },
    dating: { date: '2026-12-12' },
  })
})

it.each([206, 200])(
  'keeps partial bytes on a wrong range and handles a subsequent %i',
  async (status) => {
    const directory = await workspace()
    const partial = join(directory, new URL(release.url).pathname.split('/').pop()! + '.part')
    await writeFile(partial, 'example')
    const get = async () =>
      new Response('bad', {
        status: 206,
        headers: { 'Content-Range': `bytes 8-${release.size - 1}/${release.size}` },
      })
    expect(await downloadRelease(release, directory, undefined, get)).toMatchObject({ ok: false })
    expect(await readFile(partial, 'utf8')).toBe('example')

    const retry = vi.fn(async () =>
      status === 206
        ? new Response(' zip bytes', {
            status,
            headers: { 'Content-Range': `bytes 7-${release.size - 1}/${release.size}` },
          })
        : new Response('example zip bytes'),
    )
    expect(await downloadRelease(release, directory, undefined, retry)).toEqual({ ok: true })
    expect(retry).toHaveBeenCalledWith(
      release.url,
      expect.objectContaining({ headers: expect.objectContaining({ Range: 'bytes=7-' }) }),
    )
    expect(await readFile(partial.slice(0, -5), 'utf8')).toBe('example zip bytes')
  },
)
