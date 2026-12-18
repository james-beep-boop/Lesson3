import { createHash, createHmac } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { commitTransaction, initTransaction, killTransaction, type Payload } from 'payload'

import { pushTo } from '@/lib/pushTo'
import { relId } from '@/lib/relId'
import { attachedLessonNumber } from '@/lib/derivedLessonEffects'
import { officialAttachmentLayout } from '@/hooks/derivedDocumentAttachment'
import { lockRows } from '@/lib/txDb'
import type { SupportingFile } from '@/payload-types'
import type { IngestReq } from './index'
import type { SupportingDocument, SupportingFileInput } from './supportingFileInputs'
import {
  matchSupportingFileName,
  type SupportingFileName,
  type SupportingFileTarget,
} from './supportingFileNames'

type ImportDate = Pick<SupportingFile, 'aresReleaseDate' | 'setupFileDate'>

type Attachment = {
  lessonPlan: number
  title: string
  lessonNumber: number | null
  lessonKey?: string
  kind: SupportingFile['kind']
}

type SupportingDestination =
  | {
      target: Pick<SupportingFileTarget, 'id' | 'title' | 'previousNumbers'>
      lessonNumber: number | null
      lessonKey?: string
    }
  | { reason: string }

type ReportRow = { file: string } & (
  | { status: 'unmatched'; reason: string }
  | { status: 'matched' | 'alreadyHere'; attachment: Attachment; reason?: string }
)

export type SupportingFileReport = {
  rows: ReportRow[]
  previewToken: string
  imported: number
}

type Pending = {
  attachment: Attachment
  input: SupportingDocument
  previousLesson: string | number | null | undefined
}

const inputSize = (input: SupportingDocument) =>
  'bytes' in input ? input.bytes.length : input.size

async function targetsFor(prefixes: string[], req: IngestReq) {
  const targets = new Map<string, SupportingFileTarget[]>()
  if (prefixes.length === 0) return targets
  const { docs: versions } = await req.payload.find({
    collection: 'lesson-bundle-versions',
    where: { 'meta.filePrefix': { in: prefixes } },
    select: { meta: { filePrefix: true }, lessons: { number: true, lessonId: true } },
    depth: 0,
    pagination: false,
    req,
  })
  if (versions.length === 0) return targets
  const versionsById = new Map(versions.map((version) => [version.id, version]))
  const { docs: plans } = await req.payload.find({
    collection: 'lesson-plans',
    where: { officialVersion: { in: [...versionsById.keys()] } },
    select: { title: true, officialVersion: true },
    depth: 0,
    pagination: false,
    req,
  })
  for (const plan of plans) {
    const versionId = relId(plan.officialVersion)
    const version = versionId === null ? undefined : versionsById.get(versionId)
    if (!version || !version.meta?.filePrefix) continue
    const prefix = version.meta.filePrefix
    const target = {
      id: plan.id,
      title: plan.title,
      lessons: new Set(
        (version.lessons ?? []).flatMap(({ number }) => (number == null ? [] : [number])),
      ),
      quizListName: version.lessons?.some(({ lessonId }) => lessonId)
        ? `${prefix}_quiz.json`
        : undefined,
    }
    pushTo(targets, prefix, target)
  }
  return targets
}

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
      const hash = createHash('sha256')
      try {
        for await (const chunk of createReadStream(join(directory, filename))) hash.update(chunk)
      } catch (error) {
        // A removed row's file may disappear after the query.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
      contentHash = `sha256:${hash.digest('hex')}`
    }
    for (const key of matchingKeys) hashes.add(key + contentHash)
  }
  return hashes
}

export async function checkSupportingFiles(
  inputs: SupportingFileInput[],
  req: IngestReq,
  resolve?: (name: SupportingFileName) => SupportingDestination,
) {
  if (!resolve) {
    const prefixes = new Set<string>()
    for (const input of inputs) {
      if ('reason' in input) continue
      prefixes.add(input.name.prefix)
      if (input.name.literalPrefix) prefixes.add(input.name.literalPrefix)
    }
    const targets = await targetsFor([...prefixes], req)
    resolve = (name) => ({
      ...matchSupportingFileName(name, targets),
      lessonNumber: name.lessonNumber,
    })
  }
  const candidates = inputs.map((input): Pending | ReportRow => {
    if ('reason' in input) return { ...input, status: 'unmatched' }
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
        title: target.title,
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
  const previewToken = createHmac('sha256', req.payload.secret)
    .update(JSON.stringify([rows, pending.map(({ input }) => input.hash)]))
    .digest('hex')
  return { pending, report: { rows, previewToken, imported: 0 } }
}

export async function importSupportingFiles(
  payload: Payload,
  inputs: SupportingFileInput[],
  confirmation?: string,
): Promise<SupportingFileReport> {
  const req: IngestReq = { payload }
  const preview = await checkSupportingFiles(inputs, req)
  if (confirmation !== preview.report.previewToken || !preview.pending.length) return preview.report

  const written: string[] = []
  let report: SupportingFileReport
  await initTransaction(req)
  try {
    // Serialize imports for the same plans and re-check the match and hash after taking the locks.
    await lockRows(
      req,
      'lesson_plans',
      preview.pending.map(({ attachment }) => attachment.lessonPlan),
    )
    const current = await checkSupportingFiles(inputs, req)
    report = current.report
    if (confirmation === report.previewToken) {
      for (const { attachment, input } of current.pending) {
        await writeSupportingFile(req, attachment, input, written)
      }
      report.imported = written.length
    }
  } catch (error) {
    await killTransaction(req)
    await removeRolledBackFiles(payload, written)
    throw error
  }
  await commitTransaction(req)
  return report
}

export async function writeSupportingFile(
  req: IngestReq,
  { lessonPlan, lessonNumber, kind }: Attachment,
  input: Pending['input'],
  written: string[],
  dates?: ImportDate,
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
  )
}

export async function writeImportAttachment(
  req: IngestReq,
  data: Pick<SupportingFile, 'lessonPlan' | 'lessonNumber' | 'kind' | 'title'> & ImportDate,
  file: { name: string; mimetype: string; data: Buffer; size: number },
  written: string[],
) {
  const doc = await req.payload.create({
    collection: 'supporting-files',
    data,
    file: { ...file },
    depth: 0,
    context: { importingSupportingFiles: true },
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
