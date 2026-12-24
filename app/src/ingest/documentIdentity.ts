/**
 * The permanent ARES identity inside an uploaded Word, PowerPoint or PDF file (issue 1215, SPEC §9).
 *
 * ⚑ THE FILES ARE UNTRUSTED, AND THIS NEVER THROWS. A file with no ARES property is `null` and is
 * handled by its name, as before. A file with any ARES property is either complete and consistent, or a
 * `problem`: it must never fall back to its name. What cannot be read far enough to tell is a
 * `problem` too, except a file that is not a readable Word, PowerPoint or PDF file at all.
 */
import { constants, inflateSync } from 'node:zlib'

import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFParser,
  PDFRawStream,
  PDFString,
  type PDFContext,
  type PDFStream,
} from 'pdf-lib'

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
import { pushTo } from '../lib/pushTo'
import { TECHNICAL_DETAILS } from '../lib/technicalDetails'
import type { SupportingFile } from '../payload-types'
import { openUploadZip, readBoundedZipEntry } from './memoryZip'

/** ARES's own properties take under 2 KB. Other programs also keep theirs in this part. */
export const MAX_CUSTOM_XML_BYTES = 256 * 1024
/** The parts of a PDF its Info dictionary can be packed in, expanded. */
const MAX_PDF_PACKED_BYTES = 32 * 1024 * 1024

const PDF = 'application/pdf'
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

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
}

const problem = (details: string) => ({
  problem: `The ARES details inside this file are incomplete or wrong. Ask whoever made the files. ${TECHNICAL_DETAILS} ${details}.`,
})
const unreadable = {
  problem:
    'The document details inside this file could not be read, so it cannot be placed safely. Ask whoever made the files.',
}

async function officeProperties(bytes: Buffer): Promise<Found | typeof unreadable | null> {
  const zip = await openUploadZip(new File([], 'document'), { bytes }).catch(() => null)
  // Only a Word or PowerPoint file has these properties. Any other ZIP is judged by its name.
  if (!zip?.file('[Content_Types].xml')) return null
  const parts = zip.file(/^docProps\/custom\.xml$/i)
  if (!parts.length) return null
  if (parts.length > 1) return unreadable
  try {
    const budget = { limit: MAX_CUSTOM_XML_BYTES, remaining: MAX_CUSTOM_XML_BYTES }
    const xml = await readBoundedZipEntry(parts[0], budget, MAX_CUSTOM_XML_BYTES, 'properties')
    return {
      properties: customProperties(new TextDecoder('utf-8', { fatal: true }).decode(xml)),
      mimeType: zip.file('word/document.xml') ? DOCX : undefined,
    }
  } catch {
    return unreadable
  }
}

/**
 * pdf-lib expands packed objects without a limit, so a small file could fill the memory. This parser
 * measures each one first, and leaves out what is too large or packed in a way it cannot measure.
 */
class BoundedPdfParser extends PDFParser {
  skipped = false
  private remaining = MAX_PDF_PACKED_BYTES

  protected parseDictOrStream(): PDFDict | PDFStream {
    const object = super.parseDictOrStream()
    if (!(object instanceof PDFRawStream)) return object
    const type = object.dict.lookup(PDFName.of('Type'))
    // Page contents, fonts and pictures are never needed, so they are not kept in memory.
    if (type !== PDFName.of('ObjStm') && type !== PDFName.of('XRef')) return object.dict
    if (this.fits(object)) return object
    this.skipped = true
    return object.dict
  }

  private fits({ dict, contents }: PDFRawStream) {
    const filter = dict.lookup(PDFName.of('Filter'))
    const filters = filter instanceof PDFArray ? filter.asArray() : filter ? [filter] : []
    if (!filters.length) return true
    if (filters.length > 1 || filters[0] !== PDFName.of('FlateDecode')) return false
    try {
      this.remaining -= inflateSync(contents, {
        maxOutputLength: Math.max(this.remaining, 1),
        finishFlush: constants.Z_SYNC_FLUSH,
      }).length
      return this.remaining > 0
    } catch {
      return false
    }
  }
}

function pdfInfo(context: PDFContext) {
  const { Info } = context.trailerInfo
  const info = Info && context.lookup(Info)
  return info instanceof PDFDict ? info : undefined
}

async function pdfProperties(bytes: Buffer): Promise<Found | typeof unreadable | null> {
  let info: PDFDict | undefined
  let skipped = false
  try {
    const parser = new BoundedPdfParser(bytes, 500)
    const context = await parser.parseDocument()
    info = pdfInfo(context)
    skipped = parser.skipped
  } catch {
    // Not a PDF this can follow. It is judged below by whether it still shows ARES's details.
  }
  if (!info) return skipped || bytes.includes('/documentId') ? unreadable : null
  const properties = PROPERTY_NAMES.flatMap<[string, string | null]>((name) => {
    const value = info.lookup(PDFName.of(name))
    if (value === undefined) return []
    const text = value instanceof PDFString || value instanceof PDFHexString
    return [[name, text ? value.decodeText() : null]]
  })
  return { properties, mimeType: PDF }
}

const UNIT_RE = /^ARES-U-[0-9A-HJKMNP-TV-Z]{8}$/
const LESSON_RE = /^ARES-L-[0-9A-HJKMNP-TV-Z]{8}$/
const quizKinds = ['QuickCheck', 'QuickCheckAnswerKey']

function checkProperties({ properties, mimeType }: Found): DocumentIdentity | null {
  const found = properties.filter(([name]) => PROPERTY_NAMES.includes(name))
  if (!found.length) return null
  const values = new Map(found)
  const show = (name: string) => `${name} is ${JSON.stringify(values.get(name)?.slice(0, 60))}`
  if (values.size < found.length) return problem('one of the details is given more than once')
  const empty = found.find(([, value]) => !value)
  if (empty) return problem(`${empty[0]} has no text`)
  const missing = ['documentId', 'kind', 'unitId', 'docPropsVersion'].find(
    (name) => !values.has(name),
  )
  if (missing) return problem(`${missing} is missing`)
  const text = Object.fromEntries(values) as Record<string, string>
  const { documentId, kind, unitId, lessonId, replacesDocumentId } = text
  if (text.docPropsVersion !== DOC_PROPS_VERSION)
    return problem(`this app does not know this version, ${show('docPropsVersion')}`)
  if (!DOCUMENT_RE.test(documentId)) return problem(show('documentId'))
  if (!KINDS.includes(kind)) return problem(show('kind'))
  if (!UNIT_RE.test(unitId)) return problem(show('unitId'))
  if (lessonId !== undefined && !LESSON_RE.test(lessonId)) return problem(show('lessonId'))
  const forLesson = LESSON_KINDS.includes(kind)
  if (forLesson && !lessonId) return problem(`${kind} needs a lessonId`)
  if (!forLesson && lessonId) return problem(`${kind} is for a whole unit but has a lessonId`)
  if (text.quizId && !quizKinds.includes(kind)) return problem(`${kind} has a quizId`)
  if ((text.variant || text.stage) && storedKindOf({ kind }))
    return problem(`${kind} has a ${text.variant ? 'variant' : 'stage'}`)
  if (replacesDocumentId !== undefined && !DOCUMENT_RE.test(replacesDocumentId))
    return problem(show('replacesDocumentId'))
  if (replacesDocumentId === documentId) return problem('the document says it replaces itself')
  return { documentId, kind, unitId, lessonId, replacesDocumentId, mimeType }
}

/** The file's ARES identity, why it cannot be used, or `null` for a file with no ARES details. */
export async function readDocumentIdentity(bytes: Buffer): Promise<DocumentIdentity | null> {
  const start = bytes.subarray(0, 5).toString('latin1')
  try {
    const found = start.startsWith('PK')
      ? await officeProperties(bytes)
      : start === '%PDF-'
        ? await pdfProperties(bytes)
        : null
    return found && 'properties' in found ? checkProperties(found) : found
  } catch {
    return unreadable
  }
}

type ConflictFile = { id: string; identity: AresDocument; hash: string }

/**
 * Files in one upload whose IDs contradict each other, with the reason, by file. `sources` compares
 * files of separate ZIPs instead (Set up this school): there the newest copy of a document wins, so
 * only one ID used for two documents, or two unrelated documents for one place, is a conflict.
 */
export function documentConflicts(files: ConflictFile[], sources = false): Map<string, string> {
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
  const byId = groups(({ identity }) => identity.documentId)
  const byRetired = groups(({ identity }) => identity.replacesDocumentId)

  for (const [id, group] of byId)
    if (differ(group, place))
      hold(
        group,
        `Files for different documents have the same document ID. Ask whoever made the files. ${TECHNICAL_DETAILS} ${id}.`,
      )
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
    const old = byId.get(retired)
    if (old && !sources)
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
