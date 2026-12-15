import { createHash } from 'node:crypto'
import { basename } from 'node:path'

import { IngestError } from '../errors'
import { assertNoProtoKeys } from '../extract'
import { isSystemJunkFile } from '../../lib/systemJunkFile'
import {
  MANIFEST_NAME,
  MISSING_FROM_SET,
  missingFromManifest,
  parseLessonManifest,
  sha256,
  type LessonManifest,
} from '../lessonManifest'
import { isObject } from '../resourceLinks'
import { MAX_FILE_BYTES, openUploadZip, readBoundedZipEntry } from '../uploadFiles'
import {
  aresMemoryExpandedTooLarge,
  aresMemoryZipTooLarge,
  MAX_ARES_FILE_BYTES,
  MAX_ARES_FILES,
  MAX_ARES_JSON_FILES,
  MAX_ARES_MEMORY_EXPANDED_BYTES,
  MAX_ARES_MEMORY_ZIP_BYTES,
  MAX_ARES_ZIP_ENTRIES,
} from './limits'
import type { UploadInput } from './types'

type Input = { path: string; date?: string; read: (max: number) => Promise<Buffer> }
export type AresUploadFile = Pick<File, 'name' | 'size' | 'arrayBuffer' | 'stream'>

export function safePath(path: string) {
  return (
    path.length <= 2048 &&
    path.split('/').every((part) => part && part !== '.' && part !== '..') &&
    !/[\\\x00-\x1f\x7f]/.test(path)
  )
}

const isZip = (bytes: Buffer) =>
  bytes[0] === 0x50 &&
  bytes[1] === 0x4b &&
  ((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6))
const isPdf = (bytes: Buffer) => bytes.subarray(0, 5).toString() === '%PDF-'

function looksLikeObject(bytes: Buffer) {
  let index = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0
  while ([0x20, 0x09, 0x0a, 0x0d].includes(bytes[index])) index++
  return bytes[index] === 0x7b
}

export function pictureBytes(bytes: Buffer) {
  return (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
    (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP')
  )
}

export async function hasDocumentContent(bytes: Buffer, mimeType: string) {
  if (mimeType === 'application/pdf') return isPdf(bytes)
  if (!isZip(bytes)) return false
  // Open only the central directory. An inner Word package's entries are never inflated.
  const file = new File([], 'document.docx')
  const zip = await openUploadZip(file, { bytes, maxEntries: 1000 }).catch(() => null)
  return !!zip?.file('[Content_Types].xml') && !!zip.file('word/document.xml')
}

async function fileHash(file: AresUploadFile) {
  const hash = createHash('sha256')
  const reader = file.stream().getReader()
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) return hash.digest('hex')
    hash.update(chunk.value)
  }
}

/** ARES writes a build log beside each presentation. It is never kept, so it is never read. */
export const isBuildLogFile = (path: string) => /\.buildlog\.json$/i.test(basename(path))

export async function readAresFile(
  path: string,
  relative: string,
  read: Input['read'],
  manifest?: LessonManifest,
  countJson?: () => void,
): Promise<Partial<UploadInput>> {
  if (isBuildLogFile(path)) return { bytes: Buffer.alloc(0), warnings: [] }
  const entry =
    manifest && Object.hasOwn(manifest.files, relative) ? manifest.files[relative] : undefined
  const declared = entry ? (entry.kind ?? 'lesson-plan') : undefined
  const warnings = manifest && !entry ? ['The file is missing from the list in LESSONS.json.'] : []
  const isJson = /\.json$/i.test(path)
  if (isJson) countJson?.()
  let bytes: Buffer
  try {
    const max = isJson
      ? MAX_FILE_BYTES
      : /\.(png|jpe?g|webp)$/i.test(path)
        ? 10 * 1024 * 1024
        : MAX_ARES_FILE_BYTES
    bytes = await read(max)
  } catch (error) {
    return {
      error: error instanceof IngestError ? error.message : 'The file could not be read.',
    }
  }
  if (!isJson && looksLikeObject(bytes)) {
    countJson?.()
    if (bytes.length > MAX_FILE_BYTES) {
      return { error: 'This JSON file is larger than 5 MB.' }
    }
  }
  if (entry && sha256(bytes) !== entry.sha256.toLowerCase()) {
    warnings.push('Looks damaged. The file differs from the copy listed in LESSONS.json.')
  }
  return { bytes, warnings, declared, release: manifest?.release }
}

/** Reads a direct upload, or a ZIP checked in one request, into memory. */
export async function readAresUpload(files: AresUploadFile[], paths?: string[]) {
  const kept = files.flatMap((file, index) => {
    const path = paths?.[index] ?? file.name
    return isSystemJunkFile(path) ? [] : [{ file, path }]
  })
  let systemJunkSkipped = files.length - kept.length
  files = kept.map(({ file }) => file)
  paths = paths ? kept.map(({ path }) => path) : undefined
  if (!files.length || files.length > MAX_ARES_FILES)
    throw new IngestError(`Choose between 1 and ${MAX_ARES_FILES} files.`)
  if (files.reduce((total, file) => total + file.size, 0) > MAX_ARES_MEMORY_EXPANDED_BYTES)
    throw new IngestError(aresMemoryExpandedTooLarge)
  if (
    paths &&
    (paths.length !== files.length ||
      !paths.every(safePath) ||
      paths.some((path) => path.split('/')[0] !== paths[0]?.split('/')[0] || !path.includes('/')) ||
      new Set(paths).size !== paths.length)
  )
    throw new IngestError('Choose one folder and keep its file paths.')

  const inputs: UploadInput[] = []
  const digest = new Array<string>(files.length)
  const budget = {
    limit: MAX_ARES_MEMORY_EXPANDED_BYTES,
    remaining: MAX_ARES_MEMORY_EXPANDED_BYTES,
  }
  let jsonCount = 0

  function add(set: string, path: string, file: string, fields: Partial<UploadInput>) {
    if (inputs.length >= MAX_ARES_FILES)
      throw new IngestError(`Choose up to ${MAX_ARES_FILES} files at a time.`)
    inputs.push({
      id: String(inputs.length + 1),
      set,
      path,
      file,
      bytes: Buffer.alloc(0),
      warnings: [],
      ...fields,
    })
  }
  async function readSet(
    set: string,
    entries: Input[],
    root: string,
    display: (path: string) => string,
  ) {
    if (inputs.length + entries.length > MAX_ARES_FILES)
      throw new IngestError(`Choose up to ${MAX_ARES_FILES} files at a time.`)
    const envelope = entries.find(({ path }) => path === root + MANIFEST_NAME)
    let manifest: LessonManifest | undefined
    let envelopeError: string | undefined
    if (envelope) {
      try {
        const bytes = await envelope.read(MAX_FILE_BYTES)
        manifest = parseLessonManifest(bytes.toString('utf8'))
      } catch (error) {
        if (budget.remaining < 0) throw new IngestError(aresMemoryExpandedTooLarge)
        envelopeError = error instanceof Error ? error.message : 'The list of files cannot be read.'
      }
    }
    for (const { path, read, date } of entries) {
      const file = display(path)
      const relative = path.slice(root.length)
      if (path === root + MANIFEST_NAME) {
        const warnings = missingFromManifest(
          manifest,
          new Set(entries.map((entry) => entry.path.slice(root.length))),
        ).map((name) => `${name}. ${MISSING_FROM_SET}`)
        add(set, path, file, {
          manifest: true,
          error: envelopeError,
          warnings,
          release: manifest?.release,
        })
        continue
      }
      if (envelopeError) {
        add(set, path, file, { error: envelopeError, refusedSet: display(root + MANIFEST_NAME) })
        continue
      }
      if (!safePath(path)) {
        add(set, path, file, { error: 'This file has an invalid path.' })
        continue
      }
      const fields = await readAresFile(path, relative, read, manifest, () => {
        if (++jsonCount > MAX_ARES_JSON_FILES)
          throw new IngestError(`Choose up to ${MAX_ARES_JSON_FILES} JSON files at a time.`)
      })
      if (budget.remaining < 0) throw new IngestError(aresMemoryExpandedTooLarge)
      add(set, path, file, { ...fields, fileDate: date })
    }
  }

  const loose: Input[] = []
  for (const [index, file] of files.entries()) {
    const path = paths?.[index] ?? file.name
    if (!paths && /\.zip$/i.test(path)) {
      const set = `zip-${index}`
      if (file.size > MAX_ARES_MEMORY_ZIP_BYTES) throw new IngestError(aresMemoryZipTooLarge)
      const bytes = Buffer.from(await file.arrayBuffer())
      digest[index] = sha256(bytes)
      let zip
      try {
        zip = await openUploadZip(file, {
          bytes,
          maxBytes: MAX_ARES_MEMORY_ZIP_BYTES,
          maxEntries: MAX_ARES_ZIP_ENTRIES,
          uniquePaths: true,
        })
      } catch (error) {
        if (!(error instanceof IngestError)) throw error
        add(set, path, path, { error: error.message })
        continue
      }
      const zipFiles = Object.values(zip.files).filter((entry) => !entry.dir)
      systemJunkSkipped += zipFiles.filter((entry) =>
        isSystemJunkFile(entry.unsafeOriginalName ?? entry.name),
      ).length
      const entries = zipFiles
        .filter((entry) => !isSystemJunkFile(entry.unsafeOriginalName ?? entry.name))
        .map((entry) => ({
          path: entry.unsafeOriginalName ?? entry.name,
          date: Number.isFinite(entry.date.getTime())
            ? entry.date.toISOString().slice(0, 10)
            : undefined,
          read: (max: number) => readBoundedZipEntry(entry, budget, max, 'file'),
        }))
      if (!entries.length) add(set, path, path, { error: 'This ZIP contains no files.' })
      await readSet(set, entries, '', (name) => `${path}/${name}`)
    } else {
      loose.push({
        path,
        read: async (max) => {
          if (file.size > max) throw new IngestError('This file is too large.')
          const bytes = Buffer.from(await file.arrayBuffer())
          digest[index] = sha256(bytes)
          budget.remaining -= bytes.length
          if (budget.remaining < 0) throw new IngestError(aresMemoryExpandedTooLarge)
          return bytes
        },
      })
    }
  }
  if (loose.length) {
    const root = paths ? `${paths[0].split('/')[0]}/` : ''
    await readSet('files', loose, root, (path) => path)
  }
  // Bind even loose files skipped because a path or manifest was invalid.
  for (const [index, file] of files.entries()) {
    digest[index] ??= await fileHash(file)
  }

  return {
    inputs,
    systemJunkSkipped,
    digest: sha256(JSON.stringify([paths ?? files.map((file) => file.name), digest])),
  }
}

export function inspectJson(file: UploadInput) {
  const bytes = file.bytes
  if (file.json || bytes.length > MAX_FILE_BYTES || !looksLikeObject(bytes)) return
  // File paths are not used to decide which JSON schema to try.
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))
    if (!isObject(value)) return
    assertNoProtoKeys(value)
    file.json = value
  } catch {
    // Invalid JSON cannot pass a JSON content check.
  }
}

export const fileStem = (path: string) => basename(path).replace(/\.[^.]+$/, '')
