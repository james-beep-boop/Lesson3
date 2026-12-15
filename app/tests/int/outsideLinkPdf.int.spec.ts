/**
 * Issue 897 (review follow-up): the PDF export of a plan with outside links, made by the real
 * converter (Gotenberg, through `docxToPdf`), keeps every outside link of the Word file it is made
 * from. The unit test `tests/unit/outsideLinkExport.spec.ts` checks the Word bytes and the hand-off
 * to the converter with a stub; this one checks what the converter actually writes.
 *
 * It also checks that each PDF is byte for byte the one the real converter made from `origin/main`,
 * recorded in `tests/fixtures/offline-links/pdf-export-golden.json` (SHA-256 per PDF file name).
 * The fixture is recorded against the CI stack with the PDF code as it is on `main` (this branch
 * does not change that code): run this file, copy the four actual hashes from the failure message
 * into the fixture, then run it again and check the hashes do not change. If they change between
 * runs, stop: the converter stamps something per run and the byte check needs a decision first.
 *
 * Runs in the CI stack, where `GOTENBERG_URL` points at the Gotenberg sidecar.
 */
import JSZip from 'jszip'
import { PDFDocument, PDFHexString, PDFDict, PDFName, PDFString } from 'pdf-lib'
import { expect, it } from 'vitest'

import { docxToPdf } from '../../src/generator/docxToPdf'
import {
  exportFiles,
  isolateArtifactCache,
  PHET,
  pdfGolden,
  sha256,
  YOUTUBE,
} from '../helpers/offlineLinkExport'

isolateArtifactCache()

/** The distinct URIs of the link annotations in a PDF, sorted. */
async function pdfLinks(pdf: Buffer): Promise<string[]> {
  const doc = await PDFDocument.load(pdf)
  const uris = new Set<string>()
  for (const page of doc.getPages()) {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const annotation = doc.context.lookup(ref, PDFDict)
      const action = annotation.lookupMaybe(PDFName.of('A'), PDFDict)
      const uri = action?.lookupMaybe(PDFName.of('URI'), PDFString, PDFHexString)
      if (uri) uris.add(uri.decodeText())
    }
  }
  return [...uris].sort()
}

/** The external hyperlink targets of a Word file, sorted and de-duplicated. */
async function docxLinks(docx: Buffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(docx)
  const rels = await zip.file('word/_rels/document.xml.rels')!.async('string')
  const targets = [...rels.matchAll(/<Relationship\b[^>]*>/g)]
    .map(([relationship]) => relationship)
    .filter((relationship) => relationship.includes('TargetMode="External"'))
    .map((relationship) => /Target="([^"]+)"/.exec(relationship)![1]!.replace(/&amp;/g, '&'))
  return [...new Set(targets)].sort()
}

it('the real converter keeps every outside link of each document', async () => {
  const docxByName: Record<string, Buffer> = {}
  const pdfs = await exportFiles('pdf', async (docx, filename) => {
    docxByName[filename] = docx
    return docxToPdf(docx, filename)
  })
  const names = Object.keys(docxByName)
  expect(names.length).toBeGreaterThan(0)
  // Byte for byte: every PDF is the one recorded from main. Links alone would not catch a layout
  // change that keeps the links.
  expect(
    Object.fromEntries(Object.entries(pdfs).map(([name, pdf]) => [name, sha256(pdf)])),
  ).toEqual(pdfGolden)
  for (const name of names) {
    const pdf = pdfs[name.replace(/\.docx$/, '.pdf')]!
    expect(await pdfLinks(pdf), name).toEqual(await docxLinks(docxByName[name]!))
  }
  // Not vacuous: Mark's two outside links are in the lesson sequence PDF. It also carries the
  // credit and search links of the plan itself, so only these two are required to be present.
  const lessonSequence = names.find((name) => name.endsWith('_CBE_LessonSequence.docx'))!
  expect(await pdfLinks(pdfs[lessonSequence.replace(/\.docx$/, '.pdf')]!)).toEqual(
    expect.arrayContaining([PHET, YOUTUBE]),
  )
}, 300_000)
