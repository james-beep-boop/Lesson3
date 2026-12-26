/**
 * Offline school labels (issue 897) are for the web view only: the Word and PDF exports of a plan
 * with outside links (YouTube and PhET, as in Mark's plans) must stay byte for byte what they were.
 *
 * Runs the real export pipeline (`produceArtifacts` and `loadCachedExportZip`, as the export job
 * and endpoint do) and compares every file in the Word export with `export-golden.json`. That file
 * was recorded by this test run against `origin/main`'s code before the labels existed, and again for
 * the new credits text (issue 1165) and Mark's finished layout (issue 1284). The DOCX output is deterministic, so any change to any byte
 * fails here.
 *
 * The PDF export is each DOCX converted by Gotenberg (`docxToPdf`, the only PDF path). This file
 * checks the hand-off with a stub converter: it receives exactly the golden DOCX bytes, and the
 * export serves its output unchanged. What the real converter makes of those bytes (the links in
 * the PDF) is checked against Gotenberg in `tests/int/outsideLinkPdf.int.spec.ts`.
 */
import JSZip from 'jszip'
import { expect, it } from 'vitest'

import {
  exportFiles,
  golden,
  PHET,
  sha256,
  isolateArtifactCache,
  YOUTUBE,
} from '../helpers/offlineLinkExport'

isolateArtifactCache()

it('writes a Word export identical, byte for byte, to the one before the labels', async () => {
  const files = await exportFiles('docx', async () => {
    throw new Error('a Word export never converts')
  })
  expect(
    Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha256(bytes)])),
  ).toEqual(golden)
  // The outside links are real hyperlinks in the document, with no label.
  const lessonSequence = Object.keys(files).find((name) =>
    name.endsWith('_CBE_LessonSequence.docx'),
  )
  const docx = await JSZip.loadAsync(files[lessonSequence!]!)
  const rels = await docx.file('word/_rels/document.xml.rels')!.async('string')
  expect(rels).toContain(YOUTUBE)
  expect(rels).toContain(PHET)
  expect(await docx.file('word/document.xml')!.async('string')).not.toContain('needs internet')
})

it('hands the PDF converter the same DOCX bytes and serves its output unchanged', async () => {
  const converted: Record<string, string> = {}
  const files = await exportFiles('pdf', async (docx, filename) => {
    converted[filename] = sha256(docx)
    return Buffer.from(`pdf of ${filename}`)
  })
  expect(converted).toEqual(golden)
  expect(Object.keys(files)).toEqual(
    Object.keys(golden).map((name) => name.replace(/\.docx$/, '.pdf')),
  )
  for (const [name, bytes] of Object.entries(files))
    expect(bytes.toString()).toBe(`pdf of ${name.replace(/\.pdf$/, '.docx')}`)
})
