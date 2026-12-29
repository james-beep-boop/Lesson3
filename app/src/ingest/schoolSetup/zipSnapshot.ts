import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, open, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

import { syncDirectory } from '../../lib/supportingFileStorage'
import { expiresAfter } from '../aresUpload/uploadTempDirectory'
import { openZipFile, type ZipFile } from '../aresUpload/zipFile'
import type { SetupImport } from './run'
import { indexSetupZip, setupZipLimits, type SetupSource } from './sources'

/**
 * `kept` is the snapshot ID of a copy that `keep` left on disk for a queued job. That copy is already
 * private to the job, so it is read where it is and stays there until the job ends.
 */
export function setupZipSnapshot(id: string, name: string, path: string, kept?: string) {
  const snapshot = kept ?? randomUUID()
  let zip: ZipFile | undefined
  let indexed: ReturnType<typeof indexSetupZip> | undefined
  let closed = false

  async function verify() {
    const copy = kept ? path : `${path}.setup-${snapshot}`
    try {
      if (!kept) await copyFile(path, copy, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
      zip = await openZipFile(copy, setupZipLimits, { detachPrivateCopy: !kept })
      return await indexSetupZip(zip, name, { failOnIoError: true })
    } catch (error) {
      await zip?.close()
      zip = undefined
      if (!kept) await rm(copy, { force: true })
      throw error
    }
  }

  const source: SetupSource & { snapshot: string; keep: (target: string) => Promise<void> } = {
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
    /**
     * Leave a copy on disk for the queued job, in case the app restarts before the job starts. It is
     * synced because the job's row survives a power cut at once, and the copy must too. It needs no
     * check here: after a restart its bytes must give the digest in the signed job's review token.
     */
    async keep(target: string) {
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      await copyFile(path, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
      const handle = await open(target, 'r')
      try {
        await handle.sync()
      } finally {
        await handle.close()
      }
      await syncDirectory(dirname(target))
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
// A restart drops the detached file. The queued import then reads the copy kept on disk for it.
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

/** The checked ZIP for a job that is starting. `kept` is where its copy on disk is. */
export function takeSetupSnapshot(
  { ticket, owner, phone }: Pick<SetupImport, 'ticket' | 'owner' | 'phone'>,
  kept: string,
): { source: SetupSource; finish: Finish } | undefined {
  if (!phone?.snapshot) return
  const entry = queued.get(ticket)
  if (
    entry &&
    (entry.owner !== owner ||
      entry.zip.source.id !== phone.id ||
      entry.zip.source.snapshot !== phone.snapshot)
  )
    return
  forgetSetupSnapshot(ticket)
  // No entry: the app restarted after the import was accepted. The kept copy is read and checked
  // once more, and the import is refused unless it is the ZIP that was reviewed.
  const zip = entry?.zip ?? setupZipSnapshot(phone.id, phone.label, kept, phone.snapshot)
  return {
    source: zip.source,
    async finish(installed) {
      await (entry ? entry.finish(installed) : zip.close())
      await rm(kept, { force: true }).catch((error: unknown) => {
        console.error('Could not remove the temporary school setup ZIP.', error)
      })
    },
  }
}
