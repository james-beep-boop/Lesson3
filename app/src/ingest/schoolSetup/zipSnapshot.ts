import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { syncDirectory } from '../../lib/supportingFileStorage'
import { expiresAfter } from '../aresUpload/uploadTempDirectory'
import { openZipFile, type ZipFile } from '../aresUpload/zipFile'
import { indexSetupZip, setupZipLimits, type SetupSource } from './sources'

const ticketPattern = /^[a-f0-9-]{36}$/
const setupZips = () => join(process.env.ARTIFACT_CACHE_DIR ?? '/var/cache/lesson3', 'school-setup')

export function setupZip(ticket: string) {
  if (!ticketPattern.test(ticket)) throw new Error('Invalid school setup ticket')
  return join(setupZips(), ticket)
}

/** Remove the ZIPs kept for jobs that no longer wait. The folder also holds the online downloads. */
export async function removeOtherSetupZips(waiting: Set<unknown>) {
  const names = await readdir(setupZips()).catch((error: NodeJS.ErrnoException): string[] => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const name of names)
    if (ticketPattern.test(name) && !waiting.has(name)) await rm(setupZip(name), { force: true })
}

/**
 * The private copy of a sent ZIP. It is read and checked once, and stays on disk until `close`, so a
 * job that was accepted before a restart can still install it. Without a `path` the copy is already
 * there: an earlier process made it.
 */
export function setupZipSnapshot(
  id: string,
  name: string,
  path: string | undefined,
  snapshot: string = randomUUID(),
) {
  const copy = setupZip(snapshot)
  let zip: ZipFile | undefined
  let indexed: ReturnType<typeof indexSetupZip> | undefined
  let closed = false

  async function verify() {
    try {
      if (path) {
        await mkdir(dirname(copy), { recursive: true, mode: 0o700 })
        await copyFile(path, copy, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
        // A queued job survives a power cut, so its ZIP must too: sync the file, its name in the
        // folder, and the folder's own name. Do it here, before setup takes any lock.
        for (const written of [copy, dirname(copy), dirname(dirname(copy))])
          await syncDirectory(written)
      }
      // Every later read of a document checks that this file has not changed since it was opened.
      zip = await openZipFile(copy, setupZipLimits)
      return await indexSetupZip(zip, name, { failOnIoError: true })
    } catch (error) {
      await zip?.close()
      zip = undefined
      if (path) await rm(copy, { force: true })
      throw error
    }
  }

  const source: SetupSource & { snapshot: string } = {
    id,
    label: name,
    snapshot,
    async read() {
      if (closed) throw new Error('The school setup snapshot is closed')
      const { inputs, ...index } = await (indexed ??= verify().catch((error: unknown) => {
        indexed = undefined
        throw error
      }))
      // Each review assigns row IDs and adds its own conflict results to the input records.
      return { ...index, inputs: inputs.map((file) => ({ ...file, warnings: [...file.warnings] })) }
    },
  }
  return {
    source,
    async close() {
      closed = true
      await indexed?.catch(() => {})
      const opened = zip
      zip = undefined
      indexed = undefined
      try {
        await opened?.close()
        await rm(copy, { force: true })
      } catch (error) {
        console.error('Could not remove the temporary school setup ZIP.', error)
      }
    },
  }
}

export type SetupZipSnapshot = ReturnType<typeof setupZipSnapshot>
type Finish = (installed: boolean) => Promise<void>
type Queued = { owner: number; zip: SetupZipSnapshot; expiry: NodeJS.Timeout; finish: Finish }

// The endpoint and the Payload runner may load separate copies of this module in one process.
// A restart empties it. The queued import then reads the copy on disk again.
const registry = Symbol.for('lesson3.setupZipSnapshots')
const shared = globalThis as typeof globalThis & { [registry]?: Map<string, Queued> }
const queued = (shared[registry] ??= new Map<string, Queued>())

export function queueSetupSnapshot(
  ticket: string,
  owner: number,
  zip: SetupZipSnapshot,
  finishUpload: Finish,
) {
  const finish: Finish = async (installed) => {
    await zip.close()
    await finishUpload(installed)
  }
  const expiry = setTimeout(() => {
    forgetSetupSnapshot(ticket)
    void finish(false)
  }, expiresAfter).unref()
  queued.set(ticket, { owner, zip, expiry, finish })
}

export function forgetSetupSnapshot(ticket: string) {
  clearTimeout(queued.get(ticket)?.expiry)
  queued.delete(ticket)
}

export function takeSetupSnapshot(
  ticket: string,
  owner: number,
  { id, label, snapshot }: { id: string; label: string; snapshot?: string },
): { source: SetupSource; finish: Finish } | undefined {
  const entry = queued.get(ticket)
  if (!entry) {
    // The app restarted after the import was accepted. The copy is read and checked once more, and
    // the import is refused unless it gives the digest in the signed job's review token.
    if (snapshot !== ticket) return
    const { source, close } = setupZipSnapshot(id, label, undefined, snapshot)
    return { source, finish: close }
  }
  if (entry.owner !== owner || entry.zip.source.id !== id || entry.zip.source.snapshot !== snapshot)
    return
  forgetSetupSnapshot(ticket)
  return { source: entry.zip.source, finish: entry.finish }
}
