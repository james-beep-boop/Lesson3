/**
 * The permanent ARES identity inside an uploaded Word, PowerPoint or PDF file (issue 1215, SPEC §9).
 *
 * ⚑ THE FILES ARE UNTRUSTED, AND THIS NEVER THROWS. A file with no ARES property is `null` and is
 * handled by its name, as before. A file with any ARES property is either complete and consistent, or a
 * `problem`: it must never fall back to its name. What cannot be read far enough to tell is a
 * `problem` too, except a file that is not a readable Word, PowerPoint or PDF file at all.
 */
import { fileTypeFromBuffer } from 'file-type'

import {
  customProperties,
  DOC_PROPS_VERSION,
  DOCUMENT_RE,
  GENERATOR_KINDS,
  KINDS,
  LESSON_KINDS,
  PRESENTATION_KINDS,
  PROPERTY_NAMES,
} from '../generator/pdfIdentity'
import { deckDocumentIds } from '../decks/spec'
import { pushTo } from '../lib/pushTo'
import { TECHNICAL_DETAILS } from '../lib/technicalDetails'
import type { SupportingFile } from '../payload-types'
import { openUploadZip, readBoundedZipEntry } from './memoryZip'
import { readPdfDetails } from './pdfDetails'
import { isObject } from './resourceLinks'

/** ARES's own properties take under 2 KB. Other programs also keep theirs in this part. */
export const MAX_CUSTOM_XML_BYTES = 256 * 1024

const PDF = 'application/pdf'
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'

type StoredKind = Exclude<SupportingFile['kind'], 'deck-art' | 'other'>

/** The ARES kinds kept here, as Word or PDF, and the kind each is stored as. */
const storedKinds: Record<string, StoredKind> = {
  QuickCheck: 'quick-check',
  QuickCheckAnswerKey: 'answer-key',
  StudentMaterials: 'student-materials',
  MaterialsTeacherKey: 'materials-teacher-key',
  AssessmentMaterials: 'assessment-materials',
}
export const storedDocumentKinds = Object.values(storedKinds)

export type AresDocument = {
  documentId: string
  kind: string
  unitId: string
  lessonId?: string
  /** The quiz that a Quick Check or its answer key belongs to. */
  quizId?: string
  replacesDocumentId?: string
  /** What the bytes are. Only Word and PDF copies are kept. */
  mimeType?: typeof PDF | typeof DOCX
}
export type DocumentIdentity = AresDocument | { problem: string }

export const storedKindOf = ({ kind }: Pick<AresDocument, 'kind'>): StoredKind | undefined =>
  Object.hasOwn(storedKinds, kind) ? storedKinds[kind] : undefined

/** Documents built here from the lesson plan or the presentation. */
export const madeHere = ({ kind }: Pick<AresDocument, 'kind'>) =>
  GENERATOR_KINDS.includes(kind) || PRESENTATION_KINDS.includes(kind)

type Found = {
  properties: [name: string, value: string | null][]
  mimeType?: AresDocument['mimeType']
  /** It looks like a Word or PDF file, but Payload would refuse it when it is saved. */
  damaged?: boolean
}

const problem = (details: string) => ({
  problem: `The ARES details inside this file are incomplete or wrong. Ask whoever made the files. ${TECHNICAL_DETAILS} ${details}.`,
})
const unreadable = {
  problem:
    'The document details inside this file could not be read, so it cannot be placed safely. Ask whoever made the files.',
}

/** Office XML is UTF-8 or UTF-16. Other encodings count only when the file names them. */
function decodeXml(bytes: Buffer) {
  const [first, second] = bytes
  const encoding =
    (first === 0xff && second === 0xfe) || (first === 0x3c && second === 0)
      ? 'utf-16le'
      : (first === 0xfe && second === 0xff) || (first === 0 && second === 0x3c)
        ? 'utf-16be'
        : /^(?:\xef\xbb\xbf)?<\?xml[^>]*?\sencoding\s*=\s*["']([\w.:-]+)["']/.exec(
            bytes.toString('latin1', 0, 200),
          )?.[1]
  return new TextDecoder(encoding ?? 'utf-8', { fatal: true }).decode(bytes)
}

async function officeProperties(bytes: Buffer): Promise<Found | typeof unreadable | null> {
  const file = new File([], 'document')
  const zip = await openUploadZip(file, { bytes }).catch(() => null)
  // Only a Word or PowerPoint file has these properties. Any other ZIP is judged by its name.
  if (!zip?.file('[Content_Types].xml')) return null
  const parts = zip.file(/^docProps\/custom\.xml$/i)
  if (!parts.length) return null
  if (parts.length > 1) return unreadable
  try {
    // The ZIP reader keeps only the last of two parts with one name.
    await openUploadZip(file, { bytes, uniquePaths: true })
    const budget = { limit: MAX_CUSTOM_XML_BYTES, remaining: MAX_CUSTOM_XML_BYTES }
    const xml = await readBoundedZipEntry(parts[0], budget, MAX_CUSTOM_XML_BYTES, 'properties')
    // ⚑ Payload checks a file with this same library when it saves it, and a file it refuses then stops
    // the whole import. Keep the version in package.json the same as Payload's.
    const type = (await fileTypeFromBuffer(bytes))?.mime
    // Word can number its main part, such as word/document2.xml.
    const word = type === DOCX && zip.file(/^word\/document\d*\.xml$/).length > 0
    return {
      properties: customProperties(decodeXml(xml)),
      mimeType: word ? DOCX : undefined,
      damaged: !word && type !== PPTX,
    }
  } catch {
    return unreadable
  }
}

function pdfProperties(bytes: Buffer): Found | typeof unreadable | null {
  const properties = readPdfDetails(bytes, PROPERTY_NAMES, 'documentId')
  if (!properties) return null
  if (properties === 'unreadable') return unreadable
  // Payload looks for these two at the end of a PDF when it saves it.
  const end = bytes.toString('latin1', Math.max(0, bytes.length - 1024))
  return { properties, mimeType: PDF, damaged: !end.includes('%%EOF') || !end.includes('xref') }
}

const UNIT_RE = /^ARES-U-[0-9A-HJKMNP-TV-Z]{8}$/
const LESSON_RE = /^ARES-L-[0-9A-HJKMNP-TV-Z]{8}$/
const quizKinds = ['QuickCheck', 'QuickCheckAnswerKey']

function checkProperties({ properties, mimeType, damaged }: Found): DocumentIdentity | null {
  const found = properties.filter(([name]) => PROPERTY_NAMES.includes(name))
  if (!found.length) return null
  const values = new Map(found)
  const show = (name: string) => `${name} is ${JSON.stringify(values.get(name)?.slice(0, 60))}`
  if (values.size < found.length) return problem('one of the details is given more than once')
  const empty = found.find(([, value]) => !value?.trim())
  if (empty) return problem(`${empty[0]} has no text`)
  const missing = ['documentId', 'kind', 'unitId', 'docPropsVersion'].find(
    (name) => !values.has(name),
  )
  if (missing) return problem(`${missing} is missing`)
  const text = Object.fromEntries(values) as Record<string, string>
  const { documentId, kind, unitId, lessonId, quizId, replacesDocumentId } = text
  if (text.docPropsVersion !== DOC_PROPS_VERSION)
    return problem(`this app does not know this version, ${show('docPropsVersion')}`)
  if (!DOCUMENT_RE.test(documentId)) return problem(show('documentId'))
  if (!KINDS.includes(kind)) return problem(show('kind'))
  if (!UNIT_RE.test(unitId)) return problem(show('unitId'))
  if (lessonId !== undefined && !LESSON_RE.test(lessonId)) return problem(show('lessonId'))
  const forLesson = LESSON_KINDS.includes(kind)
  if (forLesson && !lessonId) return problem(`${kind} needs a lessonId`)
  if (!forLesson && lessonId) return problem(`${kind} is for a whole unit but has a lessonId`)
  const forQuiz = quizKinds.includes(kind)
  if (forQuiz && !quizId) return problem(`${kind} needs a quizId`)
  if (!forQuiz && quizId) return problem(`${kind} has a quizId`)
  if ((text.variant || text.stage) && storedKindOf({ kind }))
    return problem(`${kind} has a ${text.variant ? 'variant' : 'stage'}`)
  if (replacesDocumentId !== undefined && !DOCUMENT_RE.test(replacesDocumentId))
    return problem(show('replacesDocumentId'))
  if (replacesDocumentId === documentId) return problem('the document says it replaces itself')
  if (damaged && storedKindOf({ kind }))
    return {
      problem:
        'This file is damaged or is not a normal Word or PDF file, so it cannot be kept. Ask whoever made the files.',
    }
  return { documentId, kind, unitId, lessonId, quizId, replacesDocumentId, mimeType }
}

/** The file's ARES identity, why it cannot be used, or `null` for a file with no ARES details. */
export async function readDocumentIdentity(bytes: Buffer): Promise<DocumentIdentity | null> {
  const start = bytes.subarray(0, 5).toString('latin1')
  try {
    const found = start.startsWith('PK')
      ? await officeProperties(bytes)
      : start === '%PDF-'
        ? pdfProperties(bytes)
        : null
    return found && 'properties' in found ? checkProperties(found) : found
  } catch {
    return unreadable
  }
}

export const usedElsewhere = (id: string) =>
  `Another document already uses this file's document ID. Ask whoever made the files. ${TECHNICAL_DETAILS} ${id}.`

export const wrongPredecessor = ({ documentId, replacesDocumentId }: AresDocument) =>
  `This file says it replaces a document of another kind or sub-strand. Ask whoever made the files. ${TECHNICAL_DETAILS} ${documentId} replaces ${replacesDocumentId}.`

export function planDocumentIds(json: Record<string, unknown> | undefined) {
  const meta = isObject(json?.META) ? json.META : undefined
  const unitId = typeof meta?.unitId === 'string' ? meta.unitId : undefined
  return deckDocumentIds(meta).map(({ kind, id }) => ({ kind, id, unitId }))
}

/** The document IDs that a lesson plan, presentation or handouts file (JSON) gives its documents. */
export function claimedDocumentIds(json: Record<string, unknown> | undefined): string[] {
  return [...planDocumentIds(json), ...deckDocumentIds(json, json)].map(({ id }) => id)
}

export type PlanDocumentClaim<T> = {
  item: T
  file: string
  kind: string
  id: string
  unitId?: string
}

/** One refusal per file. School setup can compare copies across ZIPs by passing the unit ID. */
export function planDocumentConflicts<T>(claims: PlanDocumentClaim<T>[]) {
  const sameDocument = (a: PlanDocumentClaim<T>, b: PlanDocumentClaim<T>) =>
    a.item === b.item || (a.unitId !== undefined && a.unitId === b.unitId && a.kind === b.kind)
  const byId = new Map<string, PlanDocumentClaim<T>[]>()
  for (const claim of claims) pushTo(byId, claim.id, claim)
  const conflicts = new Map<T, string>()
  for (const group of byId.values()) {
    const first = group[0]
    const other = group.find((claim) => !sameDocument(first, claim))
    if (!other) continue
    for (const claim of group) {
      const { item, kind, id } = claim
      if (conflicts.has(item)) continue
      const { file } = sameDocument(first, claim) ? other : first
      conflicts.set(
        item,
        `This file and “${file}” use the same document ID. Ask whoever made the files. ${TECHNICAL_DETAILS} META.documents.${kind} has ${id}.`,
      )
    }
  }
  return conflicts
}

type ConflictFile = { id: string; identity: AresDocument; hash: string }

/**
 * Files in one upload whose IDs contradict each other, with the reason, by file. `claimed` are the
 * IDs that the upload's lesson plans and presentations give their own documents. `sources` compares
 * files of separate ZIPs instead (Set up this school): there the newest copy of a document wins, so
 * two different copies, or a document beside the one it replaces, are not a conflict.
 */
export function documentConflicts(
  files: ConflictFile[],
  claimed: ReadonlySet<string>,
  sources = false,
): Map<string, string> {
  const conflicts = new Map<string, string>()
  const hold = (held: ConflictFile[], reason: string) => {
    for (const { id } of held) if (!conflicts.has(id)) conflicts.set(id, reason)
  }
  const groups = (keyOf: (file: ConflictFile) => string | undefined) => {
    const found = new Map<string, ConflictFile[]>()
    for (const file of files) {
      const key = keyOf(file)
      if (key) pushTo(found, key, file)
    }
    return found
  }
  const differ = (group: ConflictFile[], valueOf: (file: ConflictFile) => unknown) =>
    new Set(group.map(valueOf)).size > 1
  const place = ({ identity: { kind, unitId, lessonId } }: ConflictFile) =>
    JSON.stringify([kind, unitId, lessonId])
  /** What every format of one document must agree on. */
  const subject = (file: ConflictFile) => JSON.stringify([place(file), file.identity.quizId])
  const byId = groups(({ identity }) => identity.documentId)
  const byRetired = groups(({ identity }) => identity.replacesDocumentId)

  for (const file of files) {
    const { documentId, replacesDocumentId } = file.identity
    const id = [documentId, replacesDocumentId].find((id) => id && claimed.has(id))
    // The documents made here have the ID that their lesson plan or presentation gives them.
    if (id && storedKindOf(file.identity)) hold([file], usedElsewhere(id))
  }
  for (const [id, group] of byId) {
    if (differ(group, subject))
      hold(
        group,
        `Files for different documents have the same document ID. Ask whoever made the files. ${TECHNICAL_DETAILS} ${id}.`,
      )
    const replacing = group.filter(({ identity }) => identity.replacesDocumentId)
    if (differ(replacing, ({ identity }) => identity.replacesDocumentId))
      hold(
        group,
        `Files of one document say that they replace different older ones. Ask whoever made the files. ${TECHNICAL_DETAILS} ${id}.`,
      )
  }
  if (!sources)
    for (const group of groups(
      ({ identity: { documentId, mimeType } }) =>
        mimeType && JSON.stringify([documentId, mimeType]),
    ).values())
      if (differ(group, ({ hash }) => hash))
        hold(
          group,
          `Two different files in this upload have the same document ID. Keep one. ${TECHNICAL_DETAILS} ${group[0].identity.documentId}.`,
        )
  for (const [retired, group] of byRetired) {
    if (differ(group, ({ identity }) => identity.documentId))
      hold(
        group,
        `Two different documents in this upload replace the same older one. Ask whoever made the files. ${TECHNICAL_DETAILS} ${retired}.`,
      )
    const old = byId.get(retired) ?? []
    const unrelated = group.filter(({ identity: { kind, unitId } }) =>
      old.some(({ identity }) => identity.kind !== kind || identity.unitId !== unitId),
    )
    for (const file of unrelated) hold([file], wrongPredecessor(file.identity))
    if (old.length && !unrelated.length && !sources)
      hold(
        [...group, ...old],
        `This upload has both a document and the older one it replaces. Keep only the newer one. ${TECHNICAL_DETAILS} ${group[0].identity.documentId} replaces ${retired}.`,
      )
  }
  for (const group of groups((file) => storedKindOf(file.identity) && place(file)).values()) {
    const current = group.filter(({ identity }) => !byRetired.has(identity.documentId))
    if (differ(current, ({ identity }) => identity.documentId))
      hold(
        current,
        `Two different documents in this upload are for the same place. Ask whoever made the files. ${TECHNICAL_DETAILS} ${[...new Set(current.map(({ identity }) => identity.documentId))].join(', ')}.`,
      )
  }
  return conflicts
}
