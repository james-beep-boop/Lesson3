/**
 * Puts a document's ARES IDs into its PDF (SPEC §9): copied from the Word or PowerPoint file it was
 * converted from, or given directly for a PDF Lesson3 builds itself (`ReferenceFigures.pdf`).
 *
 * The converter keeps Keywords but drops custom document properties, and its metadata option accepts
 * only standard names. So the IDs are added to the PDF's document information dictionary here, as
 * upstream's `stamp_pdf` (scripts/document_ids.py) does: one incremental update after the
 * converter's own bytes, which stay as they are.
 */
import { createRequire } from 'node:module'

import JSZip from 'jszip'
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString } from 'pdf-lib'

import { window } from '../lib/domWindow'

const require = createRequire(import.meta.url)
/** ARES's own names and rules, shared with the reader of uploaded files (`ingest/documentIdentity.ts`). */
export const {
  DOCUMENT_RE,
  DOC_PROPS_VERSION,
  GENERATOR_KINDS,
  KINDS,
  LESSON_KINDS,
  PRESENTATION_KINDS,
  PROPERTY_NAMES,
} = require('./vendor/lib/document_ids.js') as {
  DOCUMENT_RE: RegExp
  DOC_PROPS_VERSION: string
  GENERATOR_KINDS: string[]
  KINDS: string[]
  LESSON_KINDS: string[]
  PRESENTATION_KINDS: string[]
  PROPERTY_NAMES: string[]
}

const PROPERTIES_NS = [
  'http://schemas.openxmlformats.org/officeDocument/2006/custom-properties',
  'http://purl.oclc.org/ooxml/officeDocument/customProperties',
]
const VALUE_NS = [
  'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes',
  'http://purl.oclc.org/ooxml/officeDocument/docPropsVTypes',
]

/** The property's text, or null when it is not one plain text value, the only type ARES writes. */
function textValue(property: Element): string | null {
  const root = property.ownerDocument.documentElement
  const [value, ...others] = property.children
  return property.parentNode === root &&
    root.localName === 'Properties' &&
    PROPERTIES_NS.includes(root.namespaceURI ?? '') &&
    property.namespaceURI === root.namespaceURI &&
    value &&
    !others.length &&
    VALUE_NS.includes(value.namespaceURI ?? '') &&
    ['lpwstr', 'lpstr'].includes(value.localName) &&
    !value.children.length &&
    property.textContent?.trim() === value.textContent?.trim()
    ? value.textContent
    : null
}

/**
 * Every property in a docProps/custom.xml, in file order, with null for a value that is not text.
 * ⚑ A document type is refused before the parser sees it: the parser expands the entities one
 * declares. Throws for XML it cannot read.
 */
export function customProperties(xml: string): [name: string, value: string | null][] {
  if (/<!DOCTYPE/i.test(xml)) throw new Error('The document properties declare a document type.')
  const document = new window.DOMParser().parseFromString(xml, 'text/xml')
  if (document.getElementsByTagName('parsererror').length)
    throw new Error('The document properties are not valid XML.')
  return [...document.getElementsByTagNameNS('*', 'property')].map((property) => [
    property.getAttribute('name') ?? '',
    textValue(property),
  ])
}

/** The ARES properties in the file's docProps/custom.xml, in upstream's order. */
async function officeIdentity(office: Buffer): Promise<Record<string, string>> {
  const zip = await JSZip.loadAsync(office)
  const xml = (await zip.file('docProps/custom.xml')?.async('string')) ?? ''
  if (!xml) return {}
  const values = new Map(customProperties(xml))
  return Object.fromEntries(
    PROPERTY_NAMES.flatMap((name) => (values.get(name) ? [[name, values.get(name)!]] : [])),
  )
}

/** Our IDs first, then the PDF's other keywords: its old ARES IDs are replaced (`merge_keywords`). */
function mergeKeywords(old: string, identity: Record<string, string>) {
  const others = old.replace(/ARES-[DUL]-[0-9A-HJKMNP-TV-Z]{8},?/g, ' ').split(/\s+/)
  return [identity.documentId, identity.unitId, identity.lessonId, ...others]
    .filter(Boolean)
    .join(' ')
}

/** Plain ASCII as readable text; anything else as UTF-16, since PDF text is not UTF-8. */
const pdfText = (value: string) =>
  /^[ -~]*$/.test(value)
    ? PDFString.of(value.replace(/[\\()]/g, '\\$&'))
    : PDFHexString.fromText(value)

/** The PDF with its DOCX's or PPTX's IDs. A file without a `documentId` returns the PDF unchanged. */
export async function stampPdfIdentity(pdf: Buffer, office: Buffer): Promise<Buffer> {
  const identity = await officeIdentity(office)
  return identity.documentId ? addPdfIdentity(pdf, identity) : pdf
}

/** The PDF with these ARES properties and their Keywords. */
export async function addPdfIdentity(
  pdf: Buffer,
  identity: Record<string, string>,
): Promise<Buffer> {
  const { context } = await PDFDocument.load(pdf, { updateMetadata: false })
  const { Root, Info, ID } = context.trailerInfo
  const source = pdf.toString('latin1')
  const previous = Number(
    /startxref\s+(\d+)/.exec(source.slice(source.lastIndexOf('startxref')))?.[1],
  )
  const size = Number(/\/Size\s+(\d+)/.exec(source.slice(previous))?.[1])
  if (!(Info instanceof PDFRef) || !previous || !size) {
    throw new Error('The document IDs could not be added: the converted PDF has an unknown layout.')
  }

  const info = context.lookup(Info, PDFDict)
  const current = (name: string) =>
    info.lookupMaybe(PDFName.of(name), PDFString, PDFHexString)?.decodeText()
  const entries = Object.entries({
    Keywords: mergeKeywords(current('Keywords') ?? '', identity),
    ...identity,
  })
  if (entries.every(([name, value]) => current(name) === value)) return pdf
  for (const [name, value] of entries) {
    info.set(PDFName.of(name), pdfText(value))
  }

  const infoAt = pdf.length + 1
  const object = `\n${Info.objectNumber} ${Info.generationNumber} obj\n${info}\nendobj\n`
  const xrefAt = pdf.length + object.length
  const trailer = `/Root ${Root} /Info ${Info}${ID ? ` /ID ${ID}` : ''} /Prev ${previous}`
  // An update uses the same kind of cross-reference as the file it extends: a table or a stream.
  const xref = source.startsWith('xref', previous)
    ? `xref\n${Info.objectNumber} 1\n${String(infoAt).padStart(10, '0')} ` +
      `${String(Info.generationNumber).padStart(5, '0')} n \n` +
      `trailer\n<< /Size ${size} ${trailer} >>\n`
    : xrefStream(size, Info, infoAt, xrefAt, trailer)
  return Buffer.concat([
    pdf,
    Buffer.from(`${object}${xref}startxref\n${xrefAt}\n%%EOF\n`, 'latin1'),
  ])
}

/** A cross-reference stream (a new object, numbered `size`) listing the Info object and itself. */
function xrefStream(size: number, info: PDFRef, infoAt: number, xrefAt: number, trailer: string) {
  const rows = Buffer.alloc(12)
  for (const [row, offset, generation] of [
    [0, infoAt, info.generationNumber],
    [6, xrefAt, 0],
  ] as const) {
    rows.writeUInt8(1, row)
    rows.writeUInt32BE(offset, row + 1)
    rows.writeUInt8(generation, row + 5)
  }
  return (
    `${size} 0 obj\n<< /Type /XRef /Size ${size + 1} /W [1 4 1] ` +
    `/Index [${info.objectNumber} 1 ${size} 1] /Length ${rows.length} ${trailer} >>\n` +
    `stream\n${rows.toString('latin1')}\nendstream\nendobj\n`
  )
}
