import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { APIError } from 'payload'

import { isSystemJunkFile } from '../../lib/systemJunkFile'
import { countAresJson, readAresSet, retainAresMedia } from '../aresUpload/inputs'
import {
  aresMemoryExpandedTooLarge,
  aresZipLimits,
  aresZipTooLarge,
  MAX_ARES_JSON_FILES,
  MAX_ARES_MEMORY_EXPANDED_BYTES,
  MAX_ARES_ZIP_BYTES,
} from '../aresUpload/limits'
import { recogniseFile } from '../aresUpload/registry'
import type { UploadInput } from '../aresUpload/types'
import { openZipFile, type ZipFile } from '../aresUpload/zipFile'
import { IngestError } from '../errors'
import { sha256 } from '../lessonManifest'
import { onlineIncoming, onlineZipName } from './onlineMaterials'

export type SetupSource = {
  id: string
  label: string
  snapshot?: string
  read: () => Promise<{ inputs: UploadInput[]; digest: string; systemJunkSkipped?: number }>
}

export const setupZipLimits = {
  ...aresZipLimits,
  maxBytes: MAX_ARES_ZIP_BYTES,
  zipTooLarge: aresZipTooLarge,
}

export async function readSetupZip(path: string, name: string) {
  const zip = await openZipFile(path, setupZipLimits)
  try {
    return await indexSetupZip(zip, name)
  } finally {
    await zip.close()
  }
}

export async function indexSetupZip(zip: ZipFile, name: string, { failOnIoError = false } = {}) {
  let ioError: Error | undefined
  const entries = zip.entries
    .filter((entry) => !isSystemJunkFile(entry.name))
    .map((entry) => ({
      path: entry.name,
      date: entry.date,
      read: async (max: number) => {
        try {
          return await zip.read(entry, max)
        } catch (error) {
          if (failOnIoError && error instanceof Error && 'syscall' in error) ioError = error
          throw error
        }
      },
      readSaved: () => zip.readSaved(entry),
    }))
  const systemJunkSkipped = zip.entries.length - entries.length
  if (!entries.length) throw new IngestError('This ZIP contains no files.')
  const reader = await readAresSet('zip-0', entries, {
    display: (path) => `${name}/${path}`,
    countJson: countAresJson(MAX_ARES_JSON_FILES),
  })
  const inputs: UploadInput[] = []
  const empty = Buffer.alloc(0)
  let jsonBytes = 0
  for (const entry of entries) {
    const file = await reader.readFile(entry, String(inputs.length + 1))
    // The set reader reports entry errors as refusals. A filesystem failure must leave
    // the private index retryable, even if other entries in the same ZIP can be read.
    if (ioError) throw ioError
    inputs.push(file)
    if (file.manifest || file.error) continue
    const kind = (await recogniseFile(file)).match?.kind
    retainAresMedia(file, kind, entry.readSaved)
    // Keep parsed teaching content for the cross-source review. Media bytes stay in the ZIP
    // and only the winning copies are loaded again when the writers need them.
    if (file.json) {
      jsonBytes += file.bytes.length
      if (jsonBytes > MAX_ARES_MEMORY_EXPANDED_BYTES)
        throw new IngestError(aresMemoryExpandedTooLarge)
    }
    file.bytes = empty
  }
  return {
    inputs,
    digest: sha256(JSON.stringify([[name], [await zip.digest()]])),
    systemJunkSkipped,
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
    .filter(
      (entry) =>
        (online ? onlineZipName : /\.zip$/i).test(entry.name) &&
        (entry.isFile() || entry.isSymbolicLink()),
    )
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ name }) => {
      const date = online && onlineZipName.exec(name)?.[1]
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
