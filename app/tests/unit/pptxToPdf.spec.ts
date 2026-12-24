import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'
import { afterEach, expect, it, vi } from 'vitest'

import { pptxToPdf } from '../../src/generator/docxToPdf'
import { officeFile } from '../helpers/officeFile'
import { pdfInfo } from '../helpers/pdfInfo'

afterEach(() => vi.unstubAllGlobals())

it.each([
  { mode: 'presentation downloads', options: undefined, exportHiddenSlides: 'false' },
  {
    mode: 'the real-slide preview',
    options: { includeHiddenSlides: true },
    exportHiddenSlides: 'true',
  },
])('sets the hidden-slide export flag for $mode', async ({ options, exportHiddenSlides }) => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('%PDF-1.7'))
  vi.stubGlobal('fetch', fetchMock)

  const pptx = await new JSZip().file('ppt/presentation.xml', '<p/>').generateAsync({
    type: 'nodebuffer',
  })
  const pdf = await pptxToPdf(pptx, options)

  expect(fetchMock).toHaveBeenCalledOnce()
  const form = fetchMock.mock.calls[0]![1]?.body as FormData
  expect(form.get('exportHiddenSlides')).toBe(exportHiddenSlides)
  // No document ID in the PowerPoint file, so the converter's bytes stay as they are (issue 1201).
  expect(pdf.toString()).toBe('%PDF-1.7')
})

it("copies the ARES IDs in the PowerPoint file's properties into its PDF", async () => {
  const converted = await PDFDocument.create({ updateMetadata: false })
  converted.addPage()
  converted.setKeywords(['ARES-U-C1DF7840 ARES-L-0N54VWBP'])
  const bytes = Buffer.from(await converted.save())
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(bytes)))
  const identity = {
    documentId: 'ARES-D-Y1GK3X84',
    kind: 'Presentation',
    unitId: 'ARES-U-C1DF7840',
    lessonId: 'ARES-L-0N54VWBP',
    docPropsVersion: '1',
  }

  const pdf = await pptxToPdf(await officeFile(identity))
  expect(pdf.subarray(0, bytes.length).equals(bytes)).toBe(true)
  expect(await pdfInfo(pdf)).toMatchObject({
    ...identity,
    Keywords: 'ARES-D-Y1GK3X84 ARES-U-C1DF7840 ARES-L-0N54VWBP',
  })
})
