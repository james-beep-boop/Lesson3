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
  CharCodes,
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFInvalidObject,
  PDFName,
  PDFNumber,
  PDFParser,
  PDFRawStream,
  PDFRef,
  PDFString,
  type PDFContext,
  type PDFObject,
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
import { deckDocumentIds } from '../decks/spec'
import { pushTo } from '../lib/pushTo'
import { TECHNICAL_DETAILS } from '../lib/technicalDetails'
import type { SupportingFile } from '../payload-types'
import { openUploadZip, readBoundedZipEntry } from './memoryZip'
import { isObject } from './resourceLinks'

/** ARES's own properties take under 2 KB. Other programs also keep theirs in this part. */
export const MAX_CUSTOM_XML_BYTES = 256 * 1024
/** The parts of a PDF its Info dictionary can be packed in, expanded. */
const MAX_PDF_PACKED_BYTES = 32 * 1024 * 1024
const MAX_PDF_PACKED_OBJECTS = 250_000
/** How many times over the PDF parser may go back. A sound file needs about six. */
const MAX_PDF_REREADS = 20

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
    return {
      properties: customProperties(decodeXml(xml)),
      mimeType: zip.file('word/document.xml') ? DOCX : undefined,
    }
  } catch {
    return unreadable
  }
}

const pdfName = (name: string) => PDFName.of(name)
const aresNames = new Map(PROPERTY_NAMES.map((name) => [pdfName(name), name]))
const pdfNumber = (object: PDFObject | undefined) =>
  object instanceof PDFNumber ? object.asNumber() : NaN

/** What the parser of a PDF shares with the parsers of the objects packed inside it. */
class PdfState {
  /** Something could not be read, or contradicts itself, so a detail may be missing or wrong. */
  doubtful = false
  packedBytes = MAX_PDF_PACKED_BYTES
  packedObjects = MAX_PDF_PACKED_OBJECTS
  /** A dictionary somewhere has a document ID, even if the file is too damaged to follow to it. */
  identified = false
  /** Every different value given for `Info`, in any trailer: the one used can hide another. */
  readonly infos = new Set<PDFObject>()
  /** The ARES names given more than once in one dictionary: a dictionary keeps only the last. */
  readonly repeated = new Map<PDFDict, Set<string>>()
}

/**
 * ⚑ pdf-lib trusts the sizes and counts a PDF declares, and reads some damaged files again and again,
 * so a small file could fill the memory or never finish. This parser reads the packed objects itself,
 * never builds the cross-reference table, and stops when it has gone back over the file too often.
 */
class IdentityPdfParser extends PDFParser {
  readonly state = new PdfState()

  constructor(pdf: Uint8Array) {
    super(pdf, 500)
    const { bytes } = this
    const moveTo = bytes.moveTo.bind(bytes)
    let reread = pdf.length * MAX_PDF_REREADS + 100_000
    bytes.moveTo = (offset) => {
      reread -= Math.max(0, bytes.offset() - offset)
      if (reread < 0) {
        this.state.doubtful = true
        throw new Error('This PDF takes too long to read.')
      }
      moveTo(offset)
    }
  }

  protected parseDict(): PDFDict {
    const dict = PDFDict.withContext(this.context)
    this.bytes.assertNext(CharCodes.LessThan)
    this.bytes.assertNext(CharCodes.LessThan)
    this.skipWhitespaceAndComments()
    while (!this.bytes.done() && this.bytes.peek() !== CharCodes.GreaterThan) {
      const key = this.parseName()
      const value = this.parseObject()
      const name = aresNames.get(key)
      if (name === 'documentId') this.state.identified = true
      if (key === pdfName('Info')) this.state.infos.add(value)
      if (dict.get(key, true) !== undefined) {
        if (key === pdfName('Info')) this.state.doubtful = true
        if (name)
          this.state.repeated.set(dict, (this.state.repeated.get(dict) ?? new Set()).add(name))
      }
      dict.set(key, value)
      this.skipWhitespaceAndComments()
    }
    this.bytes.assertNext(CharCodes.GreaterThan)
    this.bytes.assertNext(CharCodes.GreaterThan)
    return dict
  }

  /** Never returns a stream, so pdf-lib unpacks nothing. Page contents and pictures are not kept. */
  protected parseDictOrStream(): PDFDict | PDFStream {
    const object = super.parseDictOrStream()
    if (!(object instanceof PDFRawStream)) return object
    const { dict } = object
    const type = dict.lookup(pdfName('Type'))
    try {
      if (type === pdfName('XRef')) this.readTrailer(object)
      if (type === pdfName('ObjStm')) this.readPacked(object)
    } catch {
      this.state.doubtful = true
    }
    return dict
  }

  private unpack({ dict, contents }: PDFRawStream): Uint8Array {
    const filter = dict.lookup(pdfName('Filter'))
    const filters = filter instanceof PDFArray ? filter.asArray() : filter ? [filter] : []
    if (!filters.length) return contents
    if (filters.length > 1 || filters[0] !== pdfName('FlateDecode'))
      throw new Error('This PDF is packed in a way that cannot be measured.')
    const unpacked = inflateSync(contents, {
      maxOutputLength: Math.max(this.state.packedBytes, 1),
      finishFlush: constants.Z_SYNC_FLUSH,
    })
    this.state.packedBytes -= unpacked.length
    return unpacked
  }

  /** A cross-reference stream is also the trailer. Its table is only compared with its own sizes. */
  private readTrailer(stream: PDFRawStream) {
    const { dict } = stream
    const { trailerInfo } = this.context
    this.context.trailerInfo = {
      Root: dict.get(pdfName('Root')) ?? trailerInfo.Root,
      Encrypt: dict.get(pdfName('Encrypt')) ?? trailerInfo.Encrypt,
      Info: dict.get(pdfName('Info')) ?? trailerInfo.Info,
      ID: dict.get(pdfName('ID')) ?? trailerInfo.ID,
    }
    const numbers = (name: string) => {
      const array = dict.lookup(pdfName(name))
      return array instanceof PDFArray ? array.asArray().map(pdfNumber) : undefined
    }
    const widths = numbers('W') ?? []
    const index = numbers('Index') ?? [0, pdfNumber(dict.lookup(pdfName('Size')))]
    const whole = [...widths, ...index].every((n) => Number.isSafeInteger(n) && n >= 0)
    const width = widths.reduce((total, n) => total + n, 0)
    const rows = index.reduce((total, n, i) => (i % 2 ? total + n : total), 0)
    if (!whole || widths.length !== 3 || !width || index.length % 2)
      throw new Error('The cross-reference table has no valid size.')
    if (rows * width > this.unpack(stream).length)
      throw new Error('The cross-reference table is shorter than it says.')
  }

  private readPacked(stream: PDFRawStream) {
    const { dict } = stream
    const count = pdfNumber(dict.lookup(pdfName('N')))
    const first = pdfNumber(dict.lookup(pdfName('First')))
    if (!(count >= 0 && first >= 0 && count <= this.state.packedObjects))
      throw new Error('This PDF has too many packed objects.')
    this.state.packedObjects -= count
    const inner = new IdentityPdfParser(this.unpack(stream))
    Object.assign(inner, { context: this.context, state: this.state })
    const starts: [object: number, offset: number][] = []
    for (let i = 0; i < count; i++) {
      inner.skipWhitespaceAndComments()
      const object = inner.parseRawInt()
      inner.skipWhitespaceAndComments()
      starts.push([object, first + inner.parseRawInt()])
    }
    for (const [object, offset] of starts) {
      // They are in order and apart. One that starts inside another would be read again each time.
      if (offset < inner.bytes.offset()) throw new Error('Packed objects overlap.')
      inner.bytes.moveTo(offset)
      this.context.assign(PDFRef.of(object), inner.parseObject())
    }
  }
}

async function pdfProperties(bytes: Buffer): Promise<Found | typeof unreadable | null> {
  const parser = new IdentityPdfParser(bytes)
  const { state } = parser
  let context: PDFContext | undefined
  try {
    context = await parser.parseDocument()
  } catch {
    // Not a PDF this can follow. It is judged below by whether it still shows ARES's details.
  }
  // pdf-lib keeps what it cannot read as an invalid object, which can hold the details or the trailer.
  const lost = () =>
    context?.enumerateIndirectObjects().some(([, object]) => object instanceof PDFInvalidObject)
  const declared = context?.trailerInfo.Info
  const info = declared && context?.lookup(declared)
  if (!context || !(info instanceof PDFDict))
    return declared || state.doubtful || state.identified || lost() || bytes.includes('/documentId')
      ? unreadable
      : null
  const repeated = state.repeated.get(info)
  const properties = PROPERTY_NAMES.flatMap<[string, string | null]>((name) => {
    // The key counts even when its value is null or missing: only a file with no key goes by name.
    const given = info.get(pdfName(name), true)
    if (given === undefined) return []
    const value = context.lookup(given)
    const text = value instanceof PDFString || value instanceof PDFHexString
    const entry: [string, string | null] = [name, text ? value.decodeText() : null]
    return repeated?.has(name) ? [entry, entry] : [entry]
  })
  if (properties.length) return state.doubtful ? unreadable : { properties, mimeType: PDF }
  // The Info in use has no ARES key. Another one may have, or may be lost: the name is not safe then.
  const hidden = [...state.infos].some((value) => {
    const other = context.lookup(value)
    return other instanceof PDFDict
      ? other.keys().some((key) => aresNames.has(key))
      : state.doubtful && (!other || other instanceof PDFInvalidObject)
  })
  return state.identified || hidden ? unreadable : null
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

export const usedElsewhere = (id: string) =>
  `Another document already uses this file's document ID. Ask whoever made the files. ${TECHNICAL_DETAILS} ${id}.`

export const wrongPredecessor = ({ documentId, replacesDocumentId }: AresDocument) =>
  `This file says it replaces a document of another kind or sub-strand. Ask whoever made the files. ${TECHNICAL_DETAILS} ${documentId} replaces ${replacesDocumentId}.`

/** The document IDs that a lesson plan, presentation or handouts file (JSON) gives its documents. */
export function claimedDocumentIds(json: Record<string, unknown> | undefined): string[] {
  const plan = isObject(json?.META) ? json.META : undefined
  return [...deckDocumentIds(plan), ...deckDocumentIds(json, json)].map(({ id }) => id)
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
  const byId = groups(({ identity }) => identity.documentId)
  const byRetired = groups(({ identity }) => identity.replacesDocumentId)

  for (const file of files) {
    const { documentId, replacesDocumentId } = file.identity
    const id = [documentId, replacesDocumentId].find((id) => id && claimed.has(id))
    // The documents made here have the ID that their lesson plan or presentation gives them.
    if (id && storedKindOf(file.identity)) hold([file], usedElsewhere(id))
  }
  for (const [id, group] of byId) {
    if (differ(group, place))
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
