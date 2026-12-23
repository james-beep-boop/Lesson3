/**
 * Copies a plan document's ARES IDs from its DOCX into the PDF converted from it (SPEC §9).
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
const { PROPERTY_NAMES } = require('./vendor/lib/document_ids.js') as { PROPERTY_NAMES: string[] }

/** The ARES properties in the DOCX's docProps/custom.xml, in upstream's order. */
async function docxIdentity(docx: Buffer): Promise<Record<string, string>> {
  const zip = await JSZip.loadAsync(docx)
  const xml = (await zip.file('docProps/custom.xml')?.async('string')) ?? ''
  if (!xml) return {}
  const properties = new window.DOMParser()
    .parseFromString(xml, 'text/xml')
    .getElementsByTagName('property')
  const values = new Map(
    [...properties].map((property) => [property.getAttribute('name'), property.textContent]),
  )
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

/** The PDF with its DOCX's IDs. A DOCX without a `documentId` returns the PDF unchanged. */
export async function stampPdfIdentity(pdf: Buffer, docx: Buffer): Promise<Buffer> {
  const identity = await docxIdentity(docx)
  if (!identity.documentId) return pdf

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
