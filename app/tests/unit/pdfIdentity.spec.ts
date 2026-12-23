/**
 * Issue 1165: the document IDs in a PDF converted from a plan document (`generator/pdfIdentity.ts`).
 * The LibreOffice sample is a copy of ARES's Student Summary Table PDF in `vendor/ares-curriculum/`,
 * kept here because the test container sees only `app/`. What the installed converter
 * (Gotenberg) writes is checked in `tests/int/outsideLinkPdf.int.spec.ts`.
 */
import { readFileSync } from 'node:fs'

import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'

import { stampPdfIdentity } from '../../src/generator/pdfIdentity'
import { pdfInfo } from '../helpers/pdfInfo'

const IDENTITY = {
  documentId: 'ARES-D-Y1GK3X84',
  kind: 'StudentSummaryTable',
  unitId: 'ARES-U-C1DF7840',
  docPropsVersion: '1',
}

/** A DOCX with only the part that is read: its custom properties, as the docx package writes them. */
async function docxWith(properties: Record<string, string>) {
  const rows = Object.entries(properties).map(
    ([name, value], i) =>
      `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${i + 2}" name="${name}">` +
      `<vt:lpwstr>${value}</vt:lpwstr></property>`,
  )
  const namespaces =
    'xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" ' +
    'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"'
  const zip = new JSZip()
  zip.file('docProps/custom.xml', `<Properties ${namespaces}>${rows.join('')}</Properties>`)
  return zip.generateAsync({ type: 'nodebuffer' })
}

/** A one-page PDF whose objects are listed in a table, or in a stream as PDF 1.5 allows. */
async function smallPdf(useObjectStreams: boolean, keywords?: string) {
  const pdf = await PDFDocument.create({ updateMetadata: false })
  pdf.addPage([200, 100])
  pdf.setTitle('Résumé (draft)')
  if (keywords !== undefined) pdf.setKeywords([keywords])
  pdf.setCreationDate(new Date('2026-12-22T00:00:00Z'))
  return Buffer.from(await pdf.save({ useObjectStreams }))
}

const libreOffice = readFileSync(
  new URL('../fixtures/companion-documents/studentSummaryTable.pdf', import.meta.url),
)

/** The number in the file's last `startxref`: where a PDF reader starts. */
const startOf = (pdf: Buffer) =>
  Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(pdf.toString('latin1'))![1])

/**
 * The offset the last cross-reference section gives the Info object. pdf-lib scans the whole file
 * instead of using offsets, so a wrong one would pass its check and fail in a real reader.
 */
function infoOffset(pdf: Buffer) {
  const start = startOf(pdf)
  const section = pdf.toString('latin1', start)
  const table = /^xref\n\d+ 1\n(\d{10}) 00000 n \ntrailer\n/.exec(section)
  if (table) return Number(table[1])
  expect(section).toMatch(/^\d+ 0 obj\n<< \/Type \/XRef /)
  const data = start + section.indexOf('stream\n') + 'stream\n'.length
  expect(pdf.readUInt32BE(data + 7)).toBe(start) // its second row is the stream itself
  return pdf.readUInt32BE(data + 1)
}

describe.each([
  ['a LibreOffice PDF', () => libreOffice],
  ['a small PDF with a cross-reference table', () => smallPdf(false)],
  ['a small PDF with a cross-reference stream', () => smallPdf(true)],
])('%s', (_name, source) => {
  it('gets the IDs in its information dictionary and stays the same otherwise', async () => {
    const pdf = await source()
    const before = await pdfInfo(pdf)
    const stamped = await stampPdfIdentity(pdf, await docxWith(IDENTITY))

    // An incremental update: the converter's own bytes, then ours.
    expect(stamped.subarray(0, pdf.length).equals(pdf)).toBe(true)
    expect(await pdfInfo(stamped)).toEqual({
      ...before,
      Keywords: 'ARES-D-Y1GK3X84 ARES-U-C1DF7840',
      ...IDENTITY,
    })
    const { context } = await PDFDocument.load(stamped, { updateMetadata: false })
    const info = String(context.trailerInfo.Info).replace(/ R$/, ' obj')
    expect(stamped.toString('latin1', infoOffset(stamped))).toMatch(new RegExp(`^${info}\\n<<`))
    expect(stamped.toString('latin1', startOf(stamped))).toContain(`/Prev ${startOf(pdf)} `)
  })

  it('gives the same bytes when it is stamped twice', async () => {
    const docx = await docxWith(IDENTITY)
    const once = await stampPdfIdentity(await source(), docx)
    expect((await stampPdfIdentity(once, docx)).equals(once)).toBe(true)
  })
})

it('writes every ARES property the DOCX has, and no other', async () => {
  const lesson = {
    ...IDENTITY,
    lessonId: 'ARES-L-0N54VWBP',
    variant: 'A (short)',
    stage: 'pre',
    quizId: 'ARES-Q-1',
    replacesDocumentId: 'ARES-D-ZWNC5ZFS',
  }
  const docx = await docxWith({ ...lesson, Reviewer: 'someone' })
  const info = await pdfInfo(await stampPdfIdentity(await smallPdf(false), docx))
  expect(info).toMatchObject({
    ...lesson,
    Keywords: 'ARES-D-Y1GK3X84 ARES-U-C1DF7840 ARES-L-0N54VWBP',
  })
  expect(info).not.toHaveProperty('Reviewer')
})

it.each([
  ['A &amp; B (practice)', 'A & B (practice)'],
  ['&lt;A&gt; &quot;B&quot; &apos;C&apos;', `<A> "B" 'C'`],
  ['A &#38; B &#x2013; C', 'A & B – C'],
  ['A &amp;amp; B', 'A &amp; B'],
  ['Hisabati – Jaribio \\ 1', 'Hisabati – Jaribio \\ 1'],
])('writes the property value the XML %s stands for', async (xml, value) => {
  const docx = await docxWith({ ...IDENTITY, variant: xml })
  const once = await stampPdfIdentity(await smallPdf(false), docx)
  expect((await pdfInfo(once)).variant).toBe(value)
  expect((await stampPdfIdentity(once, docx)).equals(once)).toBe(true)
})

it.each([
  ['teaching maths', ' teaching maths'],
  ['Résumé – maths', ' Résumé – maths'],
  ['maths ARES-D-ZWNC5ZFS, ARES-U-ZWNC5ZFS ARES-L-ZWNC5ZFS indices', ' maths indices'],
  ['ARES-Q-1', ' ARES-Q-1'],
  ['', ''],
])('puts the IDs before the other keywords of the PDF: %j', async (old, kept) => {
  const docx = await docxWith(IDENTITY)
  const once = await stampPdfIdentity(await smallPdf(false, old), docx)
  expect((await pdfInfo(once)).Keywords).toBe(`ARES-D-Y1GK3X84 ARES-U-C1DF7840${kept}`)
  expect((await stampPdfIdentity(once, docx)).equals(once)).toBe(true)
})

it('leaves the PDF of a DOCX without a document ID unchanged', async () => {
  for (const docx of [
    await docxWith({}),
    await docxWith({ unitId: IDENTITY.unitId }),
    await new JSZip().file('word/document.xml', '<w:document/>').generateAsync({
      type: 'nodebuffer',
    }),
  ]) {
    expect(await stampPdfIdentity(libreOffice, docx)).toBe(libreOffice)
  }
})

it('refuses a PDF with nowhere to put the IDs, instead of losing them', async () => {
  const pdf = await PDFDocument.create({ updateMetadata: false })
  pdf.addPage()
  const bytes = Buffer.from(await pdf.save({ useObjectStreams: false }))
  await expect(stampPdfIdentity(bytes, await docxWith(IDENTITY))).rejects.toThrow(
    'The document IDs could not be added',
  )
})
