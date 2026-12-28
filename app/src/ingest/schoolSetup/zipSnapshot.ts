import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, rm } from 'node:fs/promises'

import { expiresAfter } from '../aresUpload/uploadTempDirectory'
import { openZipFile, type ZipFile } from '../aresUpload/zipFile'
import { indexSetupZip, setupZipLimits, type SetupSource } from './sources'

export function setupZipSnapshot(id: string, name: string, path: string) {
  const snapshot = randomUUID()
  let zip: ZipFile | undefined
  let indexed: ReturnType<typeof indexSetupZip> | undefined
  let closed = false

  async function verify() {
    const copy = `${path}.setup-${snapshot}`
    try {
      await copyFile(path, copy, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
      zip = await openZipFile(copy, setupZipLimits, { detachPrivateCopy: true })
      return await indexSetupZip(zip, name, { failOnIoError: true })
    } catch (error) {
      await zip?.close()
      zip = undefined
      await rm(copy, { force: true })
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
      } catch (error) {
        console.error('Could not close the temporary school setup ZIP.', error)
      }
    },
  }
}

export type SetupZipSnapshot = ReturnType<typeof setupZipSnapshot>
type Finish = (installed: boolean) => Promise<void>
type Queued = { owner: number; zip: SetupZipSnapshot; expiry: NodeJS.Timeout; finish: Finish }

// The endpoint and the Payload runner may load separate copies of this module in one process.
// A restart drops the detached file. A queued import with a missing snapshot needs a new review.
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

export function takeSetupSnapshot(ticket: string, owner: number, id: string, snapshot: string) {
  const entry = queued.get(ticket)
  if (
    entry?.owner !== owner ||
    entry.zip.source.id !== id ||
    entry.zip.source.snapshot !== snapshot
  )
    return
  forgetSetupSnapshot(ticket)
  return { source: entry.zip.source, finish: entry.finish }
}
