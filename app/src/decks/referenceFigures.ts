import { PDFDocument } from 'pdf-lib'

import { isObject } from '../ingest/resourceLinks'

export function selectReferenceFigureSlides(spec: Record<string, unknown>) {
  const slides = Array.isArray(spec.slides) ? spec.slides : []
  const positions = slides.flatMap((slide, position) => {
    if (!isObject(slide) || !Array.isArray(slide.blocks)) return []
    return slide.blocks.some(
      (block) => isObject(block) && ['figure', 'diagram', 'table'].includes(String(block.type)),
    )
      ? [position]
      : []
  })
  // A teacher-only summary is a hidden slide, so the exported PDF has no page for it.
  const summaryHidden = isObject(spec.summary) && spec.summary.teacher_only === true
  return { slideCount: slides.length, positions, summaryHidden }
}

type Selection = ReturnType<typeof selectReferenceFigureSlides>

/** Convert spec positions to zero-based page indexes in the exported PDF. */
export function referenceFigurePageIndexes(selection: Selection, pageCount: number): number[] {
  // The spec slides run up to the final summary page, or to the end when the summary is hidden.
  // Counting from there accounts for hidden teacher slides and the optional safety slide before
  // the spec slides.
  const summaryPages = selection.summaryHidden ? 0 : 1
  const firstSpecPage = pageCount - selection.slideCount - summaryPages
  if (selection.positions.length && (firstSpecPage < 3 || firstSpecPage > 7)) {
    throw new Error('Deck PDF has an unexpected number of pages.')
  }
  return selection.positions.map((position) => firstSpecPage + position)
}

/** Copy selected deck pages into one printable PDF. */
export async function buildReferenceFiguresPdf(
  deckPdf: Buffer,
  selection: Selection,
): Promise<Buffer> {
  const source = await PDFDocument.load(deckPdf)
  const indexes = referenceFigurePageIndexes(selection, source.getPageCount())
  const output = await PDFDocument.create()
  const pages = await output.copyPages(source, indexes)
  pages.forEach((page) => output.addPage(page))
  return Buffer.from(await output.save())
}

/** One page of a deck PDF as its own PDF: the real slide the editor shows (issue 656). */
export async function singlePagePdf(deckPdf: Buffer, pageIndex: number): Promise<Buffer> {
  const source = await PDFDocument.load(deckPdf)
  const output = await PDFDocument.create()
  const [page] = await output.copyPages(source, [pageIndex])
  output.addPage(page!)
  return Buffer.from(await output.save())
}
