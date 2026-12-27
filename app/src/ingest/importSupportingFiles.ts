import { readdir, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { SUPPORTING_DOCUMENT_ID } from '@/fields/supportingDocumentId'
import { relId } from '@/lib/relId'
import { poolDb, rowsOf } from '@/lib/txDb'
import { attachedLessonNumber } from '@/lib/derivedLessonEffects'
import { officialAttachmentLayout } from '@/hooks/derivedDocumentAttachment'
import type { SupportingFile } from '@/payload-types'
import { sha256File } from './fileReads'
import type { IngestReq } from './types'
import type { FileOnDisk, SupportingDocument } from './supportingFileInputs'
import type { SupportingFileName, SupportingFileTarget } from './supportingFileNames'

type ImportDate = Pick<SupportingFile, 'aresReleaseDate' | 'setupFileDate'>

type Attachment = {
  lessonPlan: number
  lessonNumber: number | null
  lessonKey?: string
  kind: SupportingFile['kind']
}

type SupportingDestination =
  | {
      target: Pick<SupportingFileTarget, 'id' | 'previousNumbers'>
      lessonNumber: number | null
      lessonKey?: string
    }
  | { reason: string }

type ReportRow = { file: string } & (
  | { status: 'unmatched'; reason: string }
  | { status: 'matched' | 'alreadyHere'; attachment: Attachment; reason?: string }
)

type Pending = {
  attachment: Attachment
  input: SupportingDocument
  previousLesson: string | number | null | undefined
}

type WriteInput = { name: Pick<SupportingFileName, 'name' | 'mimeType'> } & (
  { bytes: Buffer; hash: string } | FileOnDisk
)

const inputSize = (input: WriteInput) => ('bytes' in input ? input.bytes.length : input.size)

function attachmentKey(
  plan: number | null,
  lesson: string | number | null | undefined,
  kind: SupportingFile['kind'],
  size: number,
): string {
  return JSON.stringify([plan, lesson ?? null, kind, size])
}

function storageDirectory(payload: Payload) {
  const directory = payload.collections['supporting-files'].config.upload?.staticDir
  if (!directory) throw new Error('The supporting files directory is missing.')
  return directory
}

// Use the fingerprint of the stored bytes, including files uploaded one at a time.
async function storedHashes(matches: Pending[], req: IngestReq) {
  const hashes = new Set<string>()
  if (!matches.some(({ attachment }) => attachment.lessonPlan > 0)) return hashes
  const keys = new Set(
    matches.flatMap(({ attachment: { lessonPlan, kind }, input, previousLesson }) =>
      previousLesson === undefined
        ? []
        : [attachmentKey(lessonPlan, previousLesson, kind, inputSize(input))],
    ),
  )
  const { docs } = await req.payload.find({
    collection: 'supporting-files',
    where: {
      lessonPlan: {
        in: [
          ...new Set(matches.map(({ attachment }) => attachment.lessonPlan).filter((id) => id > 0)),
        ],
      },
      filesize: { in: [...new Set(matches.map(({ input }) => inputSize(input)))] },
    },
    select: {
      filename: true,
      contentHash: true,
      filesize: true,
      lessonPlan: true,
      lessonNumber: true,
      lessonKey: true,
      kind: true,
    },
    depth: 0,
    pagination: false,
    req,
  })
  if (!docs.length) return hashes
  const trackedPlans = new Set(
    docs.flatMap((doc) =>
      doc.lessonKey && doc.lessonNumber != null ? (relId(doc.lessonPlan) ?? []) : [],
    ),
  )
  for (const { attachment } of matches) {
    if (attachment.lessonKey && attachment.lessonPlan > 0) trackedPlans.add(attachment.lessonPlan)
  }
  const layouts = new Map(
    await Promise.all(
      [...trackedPlans].map(async (id) => [id, await officialAttachmentLayout(req, id)] as const),
    ),
  )
  for (const doc of docs) {
    const { filesize, filename } = doc
    if (filesize == null || !filename) continue
    const planId = relId(doc.lessonPlan)!
    const layout = layouts.get(planId)
    const lessonNumber = doc.lessonKey
      ? layout && attachedLessonNumber(doc, layout)
      : doc.lessonNumber
    if (doc.lessonKey && lessonNumber == null) continue
    const lessonId = layout?.lessons?.find((lesson) => lesson.number === lessonNumber)?.lessonId
    const matchingKeys = [lessonNumber, ...(lessonId ? [`ares:${lessonId}`] : [])]
      .map((lesson) => attachmentKey(planId, lesson, doc.kind, filesize))
      .filter((key) => keys.has(key))
    if (!matchingKeys.length) continue
    if (basename(filename) !== filename) throw new Error('Invalid supporting file name.')
    let contentHash = doc.contentHash
    if (!contentHash) {
      const directory = storageDirectory(req.payload)
      try {
        contentHash = `sha256:${await sha256File(join(directory, filename))}`
      } catch (error) {
        // A removed row's file may disappear after the query.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
    }
    for (const key of matchingKeys) hashes.add(key + contentHash)
  }
  return hashes
}

export async function checkSupportingFiles(
  inputs: SupportingDocument[],
  req: IngestReq,
  resolve: (name: SupportingFileName) => SupportingDestination,
) {
  const candidates = inputs.map((input): Pending | ReportRow => {
    const match = resolve(input.name)
    if ('reason' in match) return { file: input.file, status: 'unmatched', reason: match.reason }
    const { lessonNumber, lessonKey, target } = match
    return {
      input,
      previousLesson:
        lessonKey ??
        (target.previousNumbers && lessonNumber != null
          ? target.previousNumbers[lessonNumber]
          : lessonNumber),
      attachment: {
        lessonPlan: target.id,
        lessonNumber,
        lessonKey,
        kind: input.name.kind,
      },
    }
  })
  const hashes = await storedHashes(
    candidates.filter((item) => 'input' in item),
    req,
  )
  const queued = new Set<string>()
  const pending: Pending[] = []
  const rows = candidates.map((candidate): ReportRow => {
    if (!('input' in candidate)) return candidate
    const { attachment, input, previousLesson } = candidate
    const { lessonPlan, lessonNumber, lessonKey, kind } = attachment
    const size = inputSize(input)
    const key = attachmentKey(lessonPlan, lessonKey ?? lessonNumber, kind, size) + input.hash
    const info = { file: input.file, attachment }
    if (
      previousLesson !== undefined &&
      hashes.has(attachmentKey(lessonPlan, previousLesson, kind, size) + `sha256:${input.hash}`)
    )
      return { ...info, status: 'alreadyHere' }
    if (queued.has(key))
      return { ...info, status: 'alreadyHere', reason: 'Same as another file in this upload.' }
    queued.add(key)
    pending.push(candidate)
    return { ...info, status: 'matched' }
  })
  return { pending, rows }
}

export async function writeSupportingFile(
  req: IngestReq,
  { lessonPlan, lessonNumber, kind }: Attachment,
  input: WriteInput,
  written: string[],
  dates?: ImportDate,
  documentId?: string,
) {
  return writeImportAttachment(
    req,
    { lessonPlan, lessonNumber, kind, title: input.name.name.slice(0, 200), ...dates },
    {
      name: input.name.name,
      mimetype: input.name.mimeType,
      data: 'bytes' in input ? input.bytes : await input.read(),
      size: inputSize(input),
    },
    written,
    documentId,
  )
}

export async function writeImportAttachment(
  req: IngestReq,
  data: Pick<SupportingFile, 'lessonPlan' | 'lessonNumber' | 'kind' | 'title'> & ImportDate,
  file: { name: string; mimetype: string; data: Buffer; size: number },
  written: string[],
  documentId?: string,
) {
  const doc = await req.payload.create({
    collection: 'supporting-files',
    data,
    file: { ...file },
    depth: 0,
    // Always set: Payload keeps a call's context on the request, so an earlier file's ID would stay.
    context: { importingSupportingFiles: true, [SUPPORTING_DOCUMENT_ID]: documentId ?? null },
    overrideAccess: true,
    req,
  })
  if (doc.filename) written.push(doc.filename)
  return doc
}

export async function removeRolledBackFiles(payload: Payload, written: string[]) {
  if (!written.length) return
  const directory = storageDirectory(payload)
  // Payload writes the bytes before inserting the row.
  for (const filename of written) {
    await rm(join(directory, filename), { force: true }).catch((err: unknown) => {
      payload.logger.error({ err, filename }, 'Could not remove a rolled-back supporting file')
    })
  }
}

/** The names `SupportingFiles` gives every stored file: a random UUID and the extension. */
const storedName = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?:\.[a-z\d]+)?$/

/**
 * Remove the files an import wrote before the server stopped (issue 1324). PostgreSQL rolled back
 * their rows, but the process that would have called `removeRolledBackFiles` is gone, and a new import
 * writes every file again under new names.
 *
 * ⚑ Call it only at start-up, when no import is running: a running import's files have no committed
 * row either. A file goes only if it was written after the stopped import was queued (`since`) and
 * neither a live record nor one in Recently deleted names it.
 */
export async function removeAbandonedFiles(payload: Payload, since: number) {
  const directory = storageDirectory(payload)
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [] // nothing was ever stored
    throw error
  })
  const written: string[] = []
  for (const name of names) {
    if (storedName.test(name) && (await stat(join(directory, name))).mtimeMs >= since)
      written.push(name)
  }
  if (!written.length) return
  const inUse = new Set(
    rowsOf(
      await poolDb(payload).execute(sql`
        SELECT filename FROM supporting_files WHERE filename IS NOT NULL
        UNION ALL SELECT filename FROM recently_deleted_files
      `),
    ).map(({ filename }) => filename),
  )
  await removeRolledBackFiles(
    payload,
    written.filter((name) => !inUse.has(name)),
  )
}
