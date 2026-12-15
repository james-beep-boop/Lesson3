import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'

import { ago } from '../../lib/backupStatus'
import { formatCalendarDay } from '../../lib/formatDate'
import { isObject } from '../resourceLinks'
import {
  TEACHING_MATERIALS_URL,
  type OnlineCheck,
  type OnlineDownload,
  type OnlineRelease,
} from './onlineRelease'

const latestUrl = new URL('latest.json', TEACHING_MATERIALS_URL).href
/** A lost connection is normal at a school, not a fault (issue 897). */
export const NO_INTERNET_TODAY = "Couldn't reach the internet today."
const unavailable = 'Could not find the release online. Try again.'
const maxMetadataBytes = 4096
const damaged = 'The download is damaged. Try again.'
const paused = 'The download paused. Choose Download and add as a source to continue.'

const zipName = ({ date, sha256 }: Pick<OnlineRelease, 'date' | 'sha256'>) =>
  `ares-${date}-${sha256}.zip`
export const onlineZipName = /^ares-(\d{4}-\d{2}-\d{2})-[a-f0-9]{64}\.zip$/

/** The technician's incoming folder is read-only. This inbox lives on the writable data volume. */
export const onlineIncoming = () =>
  join(process.env.ARTIFACT_CACHE_DIR ?? '/var/cache/lesson3', 'school-setup', 'incoming')

export function parseLatest(value: unknown): OnlineRelease | undefined {
  if (!isObject(value)) return
  const { id, date, size, sha256, url } = value
  if (
    typeof id !== 'string' ||
    !id.trim() ||
    id.length > 100 ||
    /[\x00-\x1f\x7f]/.test(id) ||
    typeof date !== 'string' ||
    !formatCalendarDay(date) ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    typeof sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    url !== TEACHING_MATERIALS_URL + zipName({ date, sha256 })
  )
    return
  return { id, date, size, sha256, url }
}

function parseMetadata(text: string) {
  try {
    return parseLatest(JSON.parse(text))
  } catch {
    return undefined
  }
}

export async function fetchLatest(
  get: typeof fetch = fetch,
  signal = AbortSignal.timeout(4000),
): Promise<OnlineCheck> {
  try {
    const response = await get(latestUrl, { signal, redirect: 'error', cache: 'no-store' })
    if (response.ok && response.body) {
      const chunks: Buffer[] = []
      let bytes = 0
      for await (const chunk of Readable.fromWeb(response.body as ReadableStream<Uint8Array>)) {
        bytes += chunk.length
        if (bytes > maxMetadataBytes) break
        chunks.push(chunk)
      }
      const release = bytes <= maxMetadataBytes && parseMetadata(Buffer.concat(chunks).toString())
      if (release) return { state: 'available', release }
    } else await response.body?.cancel()
    return { state: 'unavailable', message: unavailable }
  } catch {
    return { state: 'offline', message: NO_INTERNET_TODAY }
  }
}

export async function checkOnline() {
  const result = await fetchLatest()
  const directory = onlineIncoming()
  const latest = join(directory, 'latest.json')
  if (result.state !== 'available') {
    const saved = await readFile(latest, 'utf8').catch(() => '')
    const release = parseMetadata(saved)
    // The saved answer is rewritten by each check that reached the internet, so its time is when
    // the server last did: "Last checked 3 days ago. Couldn't reach the internet today."
    const checkedAt = release ? (await stat(latest).catch(() => undefined))?.mtime : undefined
    const message =
      result.state === 'offline' && checkedAt
        ? `Last checked ${ago(checkedAt.toISOString(), new Date())}. ${result.message}`
        : result.message
    return { ...result, message, release }
  }
  // The last size and phone link are useful even if the next check is offline.
  const tmp = join(directory, `.${randomUUID()}.json`)
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(tmp, JSON.stringify(result.release), { mode: 0o600 })
    await rename(tmp, latest)
  } catch {
    await rm(tmp, { force: true }).catch(() => {})
  }
  return result
}

class DamagedDownload extends Error {}

async function fileSize(path: string) {
  return (
    await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
  )?.size
}

async function matchesDigest(path: string, expected: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex') === expected
}

async function removeSuperseded(directory: string, keep: string, partialSuffix = '') {
  for (const name of await readdir(directory)) {
    if (!name.endsWith(partialSuffix)) continue
    const archive = name.slice(0, name.length - partialSuffix.length)
    if (archive !== keep && onlineZipName.test(archive))
      await rm(join(directory, name), { force: true })
  }
}

/** A partial file is private to the app and named for the expected digest. Only a verified ZIP is listed. */
export async function downloadRelease(
  release: OnlineRelease,
  directory: string,
  progress?: (received: number) => void,
  get: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const name = zipName(release)
  const destination = join(directory, name)
  const partial = `${destination}.part`
  const stop = new AbortController()
  const { signal } = stop
  const timer = setTimeout(() => stop.abort(), 20_000)
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await removeSuperseded(directory, name, '.part')
    const completedSize = await fileSize(destination)
    if (completedSize !== undefined) {
      if (completedSize === release.size && (await matchesDigest(destination, release.sha256))) {
        await removeSuperseded(directory, name)
        return { ok: true }
      }
      await rm(destination)
      throw new DamagedDownload()
    }
    let offset = (await fileSize(partial)) ?? 0
    progress?.(offset)
    if (offset > release.size) throw new DamagedDownload()
    if (offset < release.size) {
      const headers = {
        'Accept-Encoding': 'identity',
        ...(offset ? { Range: `bytes=${offset}-` } : {}),
      }
      const response = await get(release.url, {
        headers,
        signal,
        redirect: 'error',
        cache: 'no-store',
      })
      if (
        !response.body ||
        (response.headers.has('content-encoding') &&
          response.headers.get('content-encoding') !== 'identity') ||
        (response.status !== 200 &&
          !(
            offset > 0 &&
            response.status === 206 &&
            response.headers.get('content-range') ===
              `bytes ${offset}-${release.size - 1}/${release.size}`
          ))
      ) {
        await response.body?.cancel()
        return { ok: false, message: paused }
      }
      // A server can ignore Range and send the entire ZIP. Replace the partial in that case.
      if (response.status === 200) offset = 0
      const output = createWriteStream(partial, { flags: offset ? 'a' : 'w', mode: 0o600 })
      await pipeline(
        Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            timer.refresh()
            offset += chunk.length
            if (offset > release.size) throw new DamagedDownload()
            yield chunk
            progress?.(offset)
          }
        },
        output,
        { signal },
      )
    }
    if (offset !== release.size) return { ok: false, message: paused }
    if (!(await matchesDigest(partial, release.sha256))) throw new DamagedDownload()
    await rename(partial, destination)
    await removeSuperseded(directory, name)
    return { ok: true }
  } catch (error) {
    if (error instanceof DamagedDownload) {
      await rm(partial, { force: true })
      return { ok: false, message: damaged }
    }
    if (signal.aborted || error instanceof TypeError) return { ok: false, message: paused }
    if (error instanceof Error && 'code' in error && error.code === 'ENOSPC')
      return {
        ok: false,
        message: 'There is not enough space on the server. Free some space and try again.',
      }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

// Like staged ZIPs, this installation runs one app process. Only progress lives in memory.
// Partial bytes survive both a closed browser and a server restart.
const downloadKey = Symbol.for('lesson3.onlineMaterialsDownload')
const shared = globalThis as typeof globalThis & {
  [downloadKey]?: { sha256: string; status: OnlineDownload }
}

export function activeOnlineDownload() {
  const current = shared[downloadKey]
  return current?.status.state === 'downloading' ? current : undefined
}

export function onlineDownloadStatus(sha256: string): OnlineDownload {
  const current = shared[downloadKey]
  return current?.sha256 === sha256 ? current.status : { state: 'paused', message: paused }
}

export function startOnlineDownload(release: OnlineRelease, logError: (error: unknown) => void) {
  const current: NonNullable<(typeof shared)[typeof downloadKey]> = {
    sha256: release.sha256,
    status: { state: 'downloading', percent: 0 },
  }
  shared[downloadKey] = current
  void downloadRelease(release, onlineIncoming(), (received) => {
    current.status = {
      state: 'downloading',
      percent: Math.min(99, Math.floor((received * 100) / release.size)),
    }
  }).then(
    (result) => {
      current.status = result.ok ? { state: 'ready' } : { state: 'paused', message: result.message }
    },
    (error: unknown) => {
      current.status = { state: 'paused', message: paused }
      logError(error)
    },
  )
  return current.status
}
