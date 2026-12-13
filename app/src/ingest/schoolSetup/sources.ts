import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { APIError } from 'payload'

import { readAresUpload } from '../aresUpload/inputs'
import { aresMemoryZipTooLarge, MAX_ARES_MEMORY_ZIP_BYTES } from '../aresUpload/limits'
import { IngestError } from '../errors'
import { onlineIncoming } from './onlineMaterials'

export type SetupSource = {
  id: string
  label: string
  read: () => ReturnType<typeof readAresUpload>
}

export async function readSetupZip(path: string, name: string) {
  // The directory is supplied by the deployment. Never follow a link or block on a pipe inside it.
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new IngestError('This is not a ZIP file.')
    if (stat.size > MAX_ARES_MEMORY_ZIP_BYTES) throw new IngestError(aresMemoryZipTooLarge)
    const bytes = new ArrayBuffer(stat.size)
    const buffer = new Uint8Array(bytes)
    let offset = 0
    while (offset < stat.size) {
      const { bytesRead } = await handle.read(buffer, offset, stat.size - offset, offset)
      if (!bytesRead) throw new IngestError('The ZIP changed while it was being read. Try again.')
      offset += bytesRead
    }
    const checked = await handle.stat()
    if (checked.size !== stat.size || checked.mtimeMs !== stat.mtimeMs)
      throw new IngestError('The ZIP changed while it was being read. Try again.')
    return await readAresUpload([
      {
        name,
        size: stat.size,
        arrayBuffer: async () => bytes,
        stream: () => new Blob([bytes]).stream(),
      },
    ])
  } finally {
    await handle.close()
  }
}

async function listIncoming(directory: string | undefined, online = false): Promise<SetupSource[]> {
  if (!directory) return []
  const entries = await readdir(directory, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    },
  )
  return entries
    .filter((entry) => /\.zip$/i.test(entry.name) && (entry.isFile() || entry.isSymbolicLink()))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ name }) => {
      const date = online && /^ares-(\d{4}-\d{2}-\d{2})-[0-9a-f]{64}\.zip$/.exec(name)?.[1]
      return {
        id: createHash('sha256')
          .update(online ? 'school-online:' : 'school-incoming:')
          .update(name)
          .digest('hex'),
        label: date ? `Online release · ${date}` : name,
        read: () => readSetupZip(join(directory, name), name),
      }
    })
}

export async function incomingSources(directory = process.env.SCHOOL_INCOMING_DIR) {
  const [local, online] = await Promise.all([
    listIncoming(directory),
    listIncoming(onlineIncoming(), true),
  ])
  return [...local, ...online]
}

export function chooseSources<T extends { id: string }>(sources: T[], ids: string[]) {
  const byId = new Map(sources.map((source) => [source.id, source]))
  return ids.map((id) => {
    const source = byId.get(id)
    if (!source) throw new APIError('A ZIP is no longer available. Check the sources again.', 404)
    return source
  })
}

export async function inspectSetupSource(source: SetupSource) {
  try {
    const upload = await source.read()
    const problem =
      upload.inputs.find((file) => file.manifest && file.error) ??
      (upload.inputs.length === 1 && upload.inputs[0].error ? upload.inputs[0] : undefined)
    if (problem) throw new IngestError(problem.error!)
    const date = upload.inputs.find((file) => file.manifest)?.release?.date
    const newestFile = upload.inputs.reduce<string | null>(
      (newest, { fileDate }) => (fileDate && fileDate > (newest ?? '') ? fileDate : newest),
      null,
    )
    const dating = date ? { date } : { date: newestFile, guessed: true }
    return { source, upload, dating }
  } catch (error) {
    if (!(error instanceof IngestError) && !(error instanceof Error && 'code' in error)) throw error
    return { source, error: "This ZIP couldn't be read." }
  }
}
