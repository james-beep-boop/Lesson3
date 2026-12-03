import { createHash } from 'node:crypto'
import { basename } from 'node:path'

import { IngestError } from '../errors'
import { assertNoProtoKeys } from '../extract'
import {
  MANIFEST_NAME,
  MISSING_FROM_SET,
  missingFromManifest,
  parseLessonManifest,
  sha256,
  type LessonManifest,
} from '../lessonManifest'
import { isObject } from '../resourceLinks'
import { MAX_SUPPORTING_FILES, supportingFilesTooLarge } from '../supportingFileInputs'
import {
  MAX_BODY_BYTES,
  MAX_EXPANDED_BYTES,
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_ZIP_BYTES,
  openUploadZip,
  readBoundedZipEntry,
} from '../uploadFiles'
import type { UploadInput } from './types'

type Input = { path: string; read: (max: number) => Promise<Buffer> }

function safePath(path: string) {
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

async function fileHash(file: File) {
  const hash = createHash('sha256')
  const reader = file.stream().getReader()
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) return hash.digest('hex')
    hash.update(chunk.value)
  }
}

export async function readAresUpload(files: File[], paths?: string[]) {
  if (!files.length || files.length > MAX_SUPPORTING_FILES)
    throw new IngestError(`Choose between 1 and ${MAX_SUPPORTING_FILES} files.`)
  if (files.reduce((total, file) => total + file.size, 0) > MAX_BODY_BYTES)
    throw new IngestError(supportingFilesTooLarge)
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
  const budget = { limit: MAX_EXPANDED_BYTES, remaining: MAX_EXPANDED_BYTES }
  let jsonCount = 0

  function add(set: string, path: string, file: string, fields: Partial<UploadInput>) {
    if (inputs.length >= MAX_SUPPORTING_FILES)
      throw new IngestError(`Choose up to ${MAX_SUPPORTING_FILES} files at a time.`)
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
    const envelope = entries.find(({ path }) => path === root + MANIFEST_NAME)
    let manifest: LessonManifest | undefined
    let envelopeError: string | undefined
    if (envelope) {
      try {
        const bytes = await envelope.read(MAX_FILE_BYTES)
        manifest = parseLessonManifest(bytes.toString('utf8'))
      } catch (error) {
        if (budget.remaining < 0) throw new IngestError(supportingFilesTooLarge)
        envelopeError =
          error instanceof Error ? error.message : 'The list of ARES files cannot be read.'
      }
    }
    for (const { path, read } of entries) {
      const file = display(path)
      const relative = path.slice(root.length)
      if (path === root + MANIFEST_NAME) {
        const warnings = missingFromManifest(
          manifest,
          new Set(entries.map((entry) => entry.path.slice(root.length))),
        ).map((name) => `${name}. ${MISSING_FROM_SET}`)
        add(set, path, file, { manifest: true, error: envelopeError, warnings })
        continue
      }
      if (envelopeError || !safePath(path)) {
        add(set, path, file, { error: envelopeError ?? 'This file has an invalid path.' })
        continue
      }
      const entry =
        manifest && Object.hasOwn(manifest.files, relative) ? manifest.files[relative] : undefined
      const declared = entry ? (entry.kind ?? 'lesson-plan') : undefined
      const warnings =
        manifest && !entry ? ['The file is missing from the list in LESSONS.json.'] : []
      const isJson = /\.json$/i.test(path)
      const countJson = () => {
        if (++jsonCount > MAX_FILES)
          throw new IngestError(`Choose up to ${MAX_FILES} JSON files at a time.`)
      }
      if (isJson) countJson()
      let bytes: Buffer
      try {
        const max = isJson
          ? MAX_FILE_BYTES
          : /\.(png|jpe?g|webp)$/i.test(path)
            ? 10 * 1024 * 1024
            : MAX_EXPANDED_BYTES
        bytes = await read(max)
      } catch (error) {
        if (budget.remaining < 0) throw new IngestError(supportingFilesTooLarge)
        add(set, path, file, {
          error: error instanceof IngestError ? error.message : 'The file could not be read.',
        })
        continue
      }
      if (!isJson && looksLikeObject(bytes)) {
        countJson()
        if (bytes.length > MAX_FILE_BYTES) {
          add(set, path, file, { error: 'This JSON file is larger than 5 MB.' })
          continue
        }
      }
      if (entry && sha256(bytes) !== entry.sha256.toLowerCase()) {
        warnings.push('Looks damaged. The file differs from the copy listed in LESSONS.json.')
      }
      add(set, path, file, { bytes, warnings, declared, release: manifest?.release })
    }
  }

  const loose: Input[] = []
  for (const [index, file] of files.entries()) {
    const path = paths?.[index] ?? file.name
    if (!paths && /\.zip$/i.test(path)) {
      const set = `zip-${index}`
      if (file.size > MAX_ZIP_BYTES) {
        // The top-level digest binds even files omitted from the report's importable subset.
        digest[index] = await fileHash(file)
        add(set, path, path, { error: 'This ZIP is larger than 50 MB.' })
        continue
      }
      const bytes = Buffer.from(await file.arrayBuffer())
      digest[index] = sha256(bytes)
      let zip
      try {
        zip = await openUploadZip(file, { bytes, maxEntries: 1000, uniquePaths: true })
      } catch (error) {
        if (!(error instanceof IngestError)) throw error
        add(set, path, path, { error: error.message })
        continue
      }
      const entries = Object.values(zip.files)
        .filter((entry) => !entry.dir)
        .map((entry) => ({
          path: entry.unsafeOriginalName ?? entry.name,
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
          if (budget.remaining < 0) throw new IngestError(supportingFilesTooLarge)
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
