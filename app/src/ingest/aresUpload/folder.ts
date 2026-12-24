import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import type { PayloadRequest } from 'payload'

import { isSystemJunkFile } from '../../lib/systemJunkFile'
import { IngestError } from '../errors'
import { openImportFile, readExact } from '../fileReads'
import { MANIFEST_NAME, sha256 } from '../lessonManifest'
import { checkAresUpload } from './check'
import { staleUpload } from './commit'
import { indexFile, loadIndexedInput, type IndexedFile } from './indexFile'
import { countAresJson, readAresSet } from './inputs'
import { JSON_MEMORY_FACTOR, MAX_ARES_UNIT_BYTES } from './limits'
import { loadOfficialPlans } from './plans'
import type { UploadInput, UploadRow } from './types'
import { groupIntoUnits } from './unitGrouping'

async function listFiles(root: string, directory = ''): Promise<string[]> {
  const names: string[] = []
  for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
    const name = directory ? `${directory}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) throw new IngestError(`Symbolic links are not supported: ${name}`)
    if (entry.isDirectory()) names.push(...(await listFiles(root, name)))
    else if (entry.isFile()) names.push(name)
    else throw new IngestError(`Only regular files can be imported: ${name}`)
  }
  return names
}

async function readFile(filename: string, max: number) {
  const handle = await openImportFile(filename)
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new IngestError('Only regular files can be imported.')
    const { size } = stat
    if (size > max) throw new IngestError('This file is too large.')
    // Read the known length, even if another process extends the file while it is open.
    const bytes = await readExact(handle, 0, size, () => new IngestError(staleUpload))
    if ((await handle.stat()).size !== size) throw new IngestError(staleUpload)
    return bytes
  } finally {
    await handle.close()
  }
}

/** The files of one upload: a server folder or a ZIP on disk. */
export type AresFileSource = {
  set: string
  names: string[]
  read: (name: string, max: number) => Promise<Buffer>
  /** The name shown in the report. */
  display?: (name: string) => string
}

export async function indexAresFolder(req: PayloadRequest, directory: string) {
  const root = path.resolve(directory)
  const stat = await lstat(root)
  if (stat.isSymbolicLink())
    throw new IngestError('Symbolic links are not supported as import folders.')
  if (!stat.isDirectory()) throw new IngestError('Import path must be a directory.')
  return indexAresFiles(req, {
    set: root,
    names: await listFiles(root),
    read: (name, max) => readFile(path.join(root, name), max),
  })
}

/**
 * Indexes every file without keeping its bytes, then groups the files by unit so that each unit
 * can be checked and imported on its own. The web upload also lists files of unknown kinds.
 */
export async function indexAresFiles(
  req: PayloadRequest,
  source: AresFileSource,
  options: {
    listUnknown?: true
    progress?: (done: number, total: number) => void
    /** JSON is counted by content, as the upload checked in one request counts it. */
    maxJsonFiles?: number
  } = {},
) {
  const names = source.names.filter((name) => !isSystemJunkFile(name)).sort()
  const systemJunkSkipped = source.names.length - names.length
  const sourceEntry = (name: string) => ({
    path: name,
    read: (max: number) => source.read(name, max),
  })
  const entries = names.map(sourceEntry)
  const reader = await readAresSet(source.set, entries, {
    display: source.display,
    countJson: options.maxJsonFiles === undefined ? undefined : countAresJson(options.maxJsonFiles),
  })

  const files: IndexedFile[] = []
  for (const entry of entries) {
    if (entry.path === MANIFEST_NAME) continue
    files.push(await indexFile(reader, entry, String(files.length + 1)))
    options.progress?.(files.length, names.length)
  }

  const official = await loadOfficialPlans(req)
  const { units, unitsFor } = groupIntoUnits(files, official, options.listUnknown)

  return {
    officialPlans: official,
    units,
    unitsFor,
    ...(systemJunkSkipped ? { systemJunkSkipped } : {}),
    manifest: reader.manifestFile?.file,
    warnings: reader.manifestFile?.warnings ?? [],
    async readUnit(unit: { label?: string; files: IndexedFile[] }) {
      if (!(await reader.manifestUnchanged())) throw new IngestError(staleUpload)
      const inputs: UploadInput[] = []
      let held = 0
      for (const file of unit.files) {
        if (file.error || file.picture) {
          inputs.push({ ...file, bytes: Buffer.alloc(0) })
          continue
        }
        const input = await loadIndexedInput(reader, sourceEntry(file.path), file.id)
        if (input.error || sha256(input.bytes) !== file.hash) throw new IngestError(staleUpload)
        input.duplicateDeckLessonId = file.duplicateDeckLessonId
        input.identity = file.identity
        input.documentConflict = file.documentConflict
        if (file.document) {
          // Checked against the copy indexed, then left on disk until it is written.
          inputs.push({ ...input, bytes: Buffer.alloc(0), document: file.document })
          continue
        }
        // Parsed JSON takes more memory than its text: up to about 21 times for `[{},{},…]`.
        held += input.json ? input.bytes.length * JSON_MEMORY_FACTOR : input.bytes.length
        if (held > MAX_ARES_UNIT_BYTES)
          throw new IngestError(
            `The files for ${unit.label ?? 'one unit'} are too large to check together. Upload fewer files at a time, without files that aren't ARES files.`,
          )
        input.bytes = input.json ? Buffer.alloc(0) : input.bytes
        inputs.push(input)
      }
      return {
        inputs,
        digest: sha256(JSON.stringify(unit.files.map(({ path, hash }) => [path, hash]))),
      }
    },
  }
}

/** Check for a saved release conflict anywhere in a manifested set before writing any unit. */
export async function indexedReleaseRefusal(
  req: PayloadRequest,
  index: Awaited<ReturnType<typeof indexAresFiles>>,
  folder?: true,
) {
  if (!index.manifest) return
  for (const unit of index.units) {
    const plans = unit.files.filter(({ kind }) => kind === 'lesson-plan')
    if (!plans.length) continue
    const { inputs, digest } = await index.readUnit({ files: plans })
    const { ctx, report } = await checkAresUpload(
      req,
      inputs,
      digest,
      { destinations: {}, replace: [], replaceAll: false },
      folder ? { folder } : { background: true },
    )
    if (ctx.refusedSets.size) return releaseRefusalMessage(report.rows, ctx.refusedSets)
  }
}

export function releaseRefusalMessage(rows: UploadRow[], refusals: ReadonlyMap<string, string>) {
  const reasons = new Set(refusals.values())
  return (
    rows.find((row) => row.detail && reasons.has(row.detail))?.detail ??
    'This ARES release conflicts with a release already here. Nothing from this set was imported.'
  )
}
