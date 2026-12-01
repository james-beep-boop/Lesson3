import { PDFDocument } from 'pdf-lib'

/** Return zero-based PDF page indexes for spec slides with a figure, diagram or table block. */
export function referenceFigurePageIndexes(spec: unknown): number[] {
  if (!spec || typeof spec !== 'object') return []
  const slides = (spec as { slides?: unknown }).slides
  if (!Array.isArray(slides)) return []

  const safety = (spec as { safety?: { rules?: unknown } }).safety
  const hasSafetySlide = Array.isArray(safety?.rules) && safety.rules.length > 0

  return slides.flatMap((slide, position) => {
    if (!slide || typeof slide !== 'object') return []
    const blocks = (slide as { blocks?: unknown }).blocks
    if (
      !Array.isArray(blocks) ||
      !blocks.some(
        (block) =>
          block &&
          typeof block === 'object' &&
          ['figure', 'diagram', 'table'].includes(String((block as { type?: unknown }).type)),
      )
    ) {
      return []
    }

    // The PDF omits hidden slides 2–4. Before the spec slides it keeps the title, unit map and
    // goals pages, plus the safety page when the spec has safety rules.
    return [position + 3 + Number(hasSafetySlide)]
  })
}

/** Copy selected deck pages into one printable PDF, or return null when the spec has none. */
export async function buildReferenceFiguresPdf(
  deckPdf: Buffer,
  spec: unknown,
): Promise<Buffer | null> {
  const indexes = referenceFigurePageIndexes(spec)
  if (!indexes.length) return null

  const source = await PDFDocument.load(deckPdf)
  const output = await PDFDocument.create()
  const pages = await output.copyPages(source, indexes)
  pages.forEach((page) => output.addPage(page))
  return Buffer.from(await output.save())
}
