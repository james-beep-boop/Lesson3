/**
 * Issue 897 (review follow-up): the PDF export of a plan with outside links, made by the real
 * converter (Gotenberg, through `docxToPdf`), keeps every outside link of the Word file it is made
 * from. The unit test `tests/unit/outsideLinkExport.spec.ts` checks the Word bytes and the hand-off
 * to the converter with a stub; this one checks what the converter actually writes.
 *
 * Runs in the CI stack, where `GOTENBERG_URL` points at the Gotenberg sidecar.
 */
import JSZip from 'jszip'
import { PDFDocument, PDFHexString, PDFDict, PDFName, PDFString } from 'pdf-lib'
import { expect, it } from 'vitest'

import sample from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'
import { bundleToAresData } from '../../src/generator/adapter'
import { generateDeliverableDocx } from '../../src/generator/index'
import { rawToBundle } from '../../src/ingest/toBundle'
import type { LessonBundleVersion } from '../../src/payload-types'
import { docxToPdf } from '../../src/generator/docxToPdf'
import { pdfInfo } from '../helpers/pdfInfo'
import { exportFiles, PHET, isolateArtifactCache, YOUTUBE } from '../helpers/offlineLinkExport'
import { AGENTD_SANDBOX_SKIP, inAgentdSandbox } from '../helpers/agentdSandbox'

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
  // The body and the page footer, which holds the credits links.
  const parts = await Promise.all(
    zip.file(/^word\/_rels\/.+\.rels$/).map((part) => part.async('string')),
  )
  const targets = [...parts.join('').matchAll(/<Relationship\b[^>]*>/g)]
    .map(([relationship]) => relationship)
    .filter((relationship) => relationship.includes('TargetMode="External"'))
    .map((relationship) => /Target="([^"]+)"/.exec(relationship)![1]!.replace(/&amp;/g, '&'))
  return [...new Set(targets)].sort()
}

it('the real converter keeps every outside link of each document', async ({ skip }) => {
  skip(inAgentdSandbox, AGENTD_SANDBOX_SKIP)
  const docxByName: Record<string, Buffer> = {}
  const pdfs = await exportFiles('pdf', async (docx, filename) => {
    docxByName[filename] = docx
    return docxToPdf(docx, filename)
  })
  const names = Object.keys(docxByName)
  expect(names.length).toBeGreaterThan(0)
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

it('the real converter gives a PDF that takes the document IDs of its Word file (issue 1165)', async ({
  skip,
}) => {
  skip(inAgentdSandbox, AGENTD_SANDBOX_SKIP)
  const data = bundleToAresData(rawToBundle(sample) as unknown as LessonBundleVersion)
  const docx = await generateDeliverableDocx(data, 'studentSummaryTable')
  const { unitId, documents } = sample.META
  const pdf = await docxToPdf(docx!)
  expect(await pdfInfo(pdf)).toMatchObject({
    Keywords: `${documents.StudentSummaryTable} ${unitId}`,
    documentId: documents.StudentSummaryTable,
    kind: 'StudentSummaryTable',
    unitId,
    docPropsVersion: '1',
  })
  expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThan(0)
}, 120_000)
