import { afterEach, expect, it, vi } from 'vitest'

import { pptxToPdf } from '../../src/generator/docxToPdf'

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

  await pptxToPdf(Buffer.from('pptx'), options)

  expect(fetchMock).toHaveBeenCalledOnce()
  const form = fetchMock.mock.calls[0]![1]?.body as FormData
  expect(form.get('exportHiddenSlides')).toBe(exportHiddenSlides)
})
