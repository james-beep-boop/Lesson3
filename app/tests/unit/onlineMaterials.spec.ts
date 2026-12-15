import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, open, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'

import {
  checkOnline,
  downloadRelease,
  fetchLatest,
  onlineDownloadStatus,
  onlineIncoming,
  parseLatest,
  startOnlineDownload,
} from '../../src/ingest/schoolSetup/onlineMaterials'
import { TEACHING_MATERIALS_URL } from '../../src/ingest/schoolSetup/onlineRelease'
import {
  incomingSources,
  inspectSetupSource,
  readSetupZip,
} from '../../src/ingest/schoolSetup/sources'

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
  // A lost connection is normal, not an error (issue 897).
  const offline = { state: 'offline', message: "Couldn't reach the internet today." }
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
    message: "Last checked less than an hour ago. Couldn't reach the internet today.",
    release,
  })
})

it('says when the server last reached the internet (issue 897)', async () => {
  vi.stubEnv('ARTIFACT_CACHE_DIR', await workspace())
  const get = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(release))
  get.mockRejectedValueOnce(new TypeError('Offline'))
  vi.stubGlobal('fetch', get)
  await checkOnline()
  const threeDaysAgo = new Date(Date.now() - 3 * 24 * 3_600_000 - 60_000)
  await utimes(join(onlineIncoming(), 'latest.json'), threeDaysAgo, threeDaysAgo)
  expect(await checkOnline()).toMatchObject({
    state: 'offline',
    message: "Last checked 3 days ago. Couldn't reach the internet today.",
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

it('reports a server download separately from the request that starts it', async () => {
  vi.stubEnv('ARTIFACT_CACHE_DIR', await workspace())
  vi.stubGlobal('fetch', async () => new Response('example zip bytes'))
  const logError = vi.fn()
  expect(startOnlineDownload(release, logError)).toEqual({ state: 'downloading', percent: 0 })
  await vi.waitFor(() => expect(onlineDownloadStatus(release.sha256)).toEqual({ state: 'ready' }))
  expect(logError).not.toHaveBeenCalled()
  expect(await incomingSources('')).toHaveLength(1)
})

it('removes superseded downloads and keeps the previous ZIP until its replacement is verified', async () => {
  vi.stubEnv('ARTIFACT_CACHE_DIR', await workspace())
  const directory = onlineIncoming()
  await mkdir(directory, { recursive: true })
  const old = `ares-2026-12-01-${'a'.repeat(64)}.zip`
  const unfinished = `ares-2026-12-02-${'b'.repeat(64)}.zip.part`
  const keep = 'technician.zip'
  for (const name of [old, unfinished, keep]) await writeFile(join(directory, name), 'fixture')
  expect(
    await downloadRelease(
      release,
      directory,
      undefined,
      async () => new Response('x'.repeat(release.size)),
    ),
  ).toMatchObject({ ok: false })
  expect((await readdir(directory)).sort()).toEqual([old, keep].sort())
  expect(
    await downloadRelease(
      release,
      directory,
      undefined,
      async () => new Response('example zip bytes'),
    ),
  ).toEqual({ ok: true })
  const current = new URL(release.url).pathname.split('/').at(-1)!
  expect((await readdir(directory)).sort()).toEqual([current, keep].sort())
  expect(await incomingSources('')).toHaveLength(1)
})

it('reads a ZIP over 256 MB and keeps its picture and document bytes on disk for the writers', async () => {
  const picture = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'green' } })
    .png()
    .toBuffer()
  const document = Buffer.from('%PDF-1.7')
  const date = new Date('2026-12-01T00:00:00Z')
  const zip = await new JSZip()
    .file('cell.png', picture, { date })
    .file('Biology_Cell_Structure_L9_QuickCheck.pdf', document, { date })
    .generateAsync({ type: 'nodebuffer' })
  const end = zip.length - 22
  const central = zip.readUInt32LE(end + 16)
  // Put the central directory after a sparse gap to exercise the large ZIP path cheaply.
  const largeCentral = 257 * 1024 * 1024
  zip.writeUInt32LE(largeCentral, end + 16)
  const directory = await workspace()
  const path = join(directory, 'grade.zip')
  const handle = await open(path, 'w')
  try {
    await handle.write(zip.subarray(0, central))
    await handle.write(zip.subarray(central), 0, zip.length - central, largeCentral)
  } finally {
    await handle.close()
  }
  const { inputs } = await readSetupZip(path, 'grade.zip')
  expect(inputs.map(({ bytes, fileDate }) => [bytes.length, fileDate])).toEqual([
    [0, '2026-12-01'],
    [0, '2026-12-01'],
  ])
  const art = inputs[0].picture
  expect(art && 'read' in art && (await art.read())).toEqual(picture)
  expect(await inputs[1].document?.read()).toEqual(document)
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
