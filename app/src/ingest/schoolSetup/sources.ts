import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { APIError } from 'payload'

import { isSystemJunkFile } from '../../lib/systemJunkFile'
import { readAresFile, safePath } from '../aresUpload/inputs'
import {
  aresExpandedTooLarge,
  aresMemoryExpandedTooLarge,
  aresZipTooLarge,
  MAX_ARES_EXPANDED_BYTES,
  MAX_ARES_FILES,
  MAX_ARES_JSON_FILES,
  MAX_ARES_MEMORY_EXPANDED_BYTES,
  MAX_ARES_ZIP_BYTES,
  MAX_ARES_ZIP_ENTRIES,
} from '../aresUpload/limits'
import { recogniseFile } from '../aresUpload/registry'
import type { UploadInput } from '../aresUpload/types'
import { openZipFile } from '../aresUpload/zipFile'
import { IngestError } from '../errors'
import {
  MANIFEST_NAME,
  MISSING_FROM_SET,
  missingFromManifest,
  parseLessonManifest,
  sha256,
} from '../lessonManifest'
import { MAX_FILE_BYTES } from '../uploadFiles'
import { onlineIncoming, onlineZipName } from './onlineMaterials'

export type SetupSource = {
  id: string
  label: string
  read: () => Promise<{ inputs: UploadInput[]; digest: string; systemJunkSkipped?: number }>
}

export async function readSetupZip(path: string, name: string) {
  const zip = await openZipFile(path, {
    maxBytes: MAX_ARES_ZIP_BYTES,
    zipTooLarge: aresZipTooLarge,
    maxEntries: MAX_ARES_ZIP_ENTRIES,
    maxFiles: MAX_ARES_FILES,
    maxExpandedBytes: MAX_ARES_EXPANDED_BYTES,
    tooManyFiles: `Choose up to ${MAX_ARES_FILES} files at a time.`,
    expandedTooLarge: aresExpandedTooLarge,
  })
  try {
    const entries = zip.entries.filter((entry) => !isSystemJunkFile(entry.name))
    const systemJunkSkipped = zip.entries.length - entries.length
    if (!entries.length) throw new IngestError('This ZIP contains no files.')
    const envelope = entries.find((entry) => entry.name === MANIFEST_NAME)
    const manifest =
      envelope && parseLessonManifest((await zip.read(envelope, MAX_FILE_BYTES)).toString('utf8'))
    const inputs: UploadInput[] = []
    const empty = Buffer.alloc(0)
    let jsonCount = 0
    let jsonBytes = 0
    for (const entry of entries) {
      const file: UploadInput = {
        id: String(inputs.length + 1),
        set: 'zip-0',
        path: entry.name,
        file: `${name}/${entry.name}`,
        bytes: empty,
        warnings: [],
      }
      inputs.push(file)
      if (entry === envelope) {
        file.manifest = true
        file.release = manifest?.release
        file.warnings = missingFromManifest(manifest, new Set(entries.map(({ name }) => name))).map(
          (name) => `${name}. ${MISSING_FROM_SET}`,
        )
        continue
      }
      if (!safePath(entry.name)) {
        file.error = 'This file has an invalid path.'
        continue
      }
      file.fileDate = entry.date
      Object.assign(
        file,
        await readAresFile(
          entry.name,
          entry.name,
          (max) => zip.read(entry, max),
          manifest,
          () => {
            jsonCount++
          },
        ),
      )
      if (jsonCount > MAX_ARES_JSON_FILES)
        throw new IngestError(`Choose up to ${MAX_ARES_JSON_FILES} JSON files at a time.`)
      if (file.error) continue
      const kind = (await recogniseFile(file)).match?.kind
      const read = () => zip.readSaved(entry)
      if (file.picture && 'data' in file.picture) {
        const { name, mimetype, size } = file.picture
        file.picture = { name, mimetype, size, hash: sha256(file.bytes), read }
      } else if (kind === 'supporting-file') {
        file.document = { size: file.bytes.length, hash: sha256(file.bytes), read }
      }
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
  } finally {
    await zip.close()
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
