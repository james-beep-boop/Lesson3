import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'

import {
  buildReferenceFiguresPdf,
  referenceFigurePageIndexes,
  selectReferenceFigureSlides,
} from '../../src/decks/referenceFigures'

describe('reference figure PDF pages', () => {
  const selection = selectReferenceFigureSlides({
    slides: [
      { title: 'Repeated title', blocks: [{ type: 'figure' }, { type: 'table' }] },
      { title: 'Repeated title', blocks: [{ type: 'text' }] },
      { blocks: [{ type: 'diagram' }] },
      { blocks: [{ type: 'table' }] },
    ],
  })

  it('maps figures, diagrams and tables in spec order, once per slide', () => {
    // Four spec slides and a summary, after three opening pages in the PDF.
    expect(referenceFigurePageIndexes(selection, 8)).toEqual([3, 5, 6])
    // A safety slide adds a page. Hidden teacher slides contribute two or three pages when kept.
    expect(referenceFigurePageIndexes(selection, 9)).toEqual([4, 6, 7])
    expect(referenceFigurePageIndexes(selection, 10)).toEqual([5, 7, 8])
    expect(referenceFigurePageIndexes(selection, 11)).toEqual([6, 8, 9])
    expect(referenceFigurePageIndexes(selection, 12)).toEqual([7, 9, 10])
  })

  it('maps the same slides when a teacher-only summary is hidden from the PDF', () => {
    // An assessment deck: the hidden summary has no page, so the spec slides run to the end.
    const hidden = selectReferenceFigureSlides({
      slides: [
        { blocks: [{ type: 'figure' }] },
        { blocks: [{ type: 'text' }] },
        { blocks: [{ type: 'table' }] },
      ],
      summary: { teacher_only: true },
    })
    // Three opening pages, no safety slide: the first spec slide is page 3, not the safety page.
    expect(referenceFigurePageIndexes(hidden, 6)).toEqual([3, 5])
    // With a safety slide, and with hidden teacher slides kept.
    expect(referenceFigurePageIndexes(hidden, 7)).toEqual([4, 6])
    expect(referenceFigurePageIndexes(hidden, 9)).toEqual([6, 8])
    expect(referenceFigurePageIndexes(hidden, 10)).toEqual([7, 9])
    // A visible summary, or a non-boolean flag, still takes the last page.
    for (const summary of [{}, { teacher_only: false }, { teacher_only: 'yes' }, undefined]) {
      const visible = selectReferenceFigureSlides({
        slides: [{ blocks: [{ type: 'figure' }] }, { blocks: [] }, { blocks: [{ type: 'table' }] }],
        summary,
      })
      expect(referenceFigurePageIndexes(visible, 7)).toEqual([3, 5])
    }
  })

  it('selects no pages for a deck with only text and illustrations', () => {
    const noFigures = selectReferenceFigureSlides({
      slides: [{ blocks: [{ type: 'text' }, { type: 'illustration' }] }],
    })
    expect(referenceFigurePageIndexes(noFigures, 5)).toEqual([])
  })

  it('copies only the selected pages from the full PDF', async () => {
    const source = await PDFDocument.create()
    for (let index = 0; index < 11; index++) source.addPage([100 + index, 100])

    const bytes = await buildReferenceFiguresPdf(Buffer.from(await source.save()), selection)
    const figures = await PDFDocument.load(bytes)
    expect(figures.getPages().map((page) => page.getWidth())).toEqual([106, 108, 109])

    // Without the summary page, the same figures are the last pages of a shorter PDF.
    const hiddenSummary = { ...selection, summaryHidden: true }
    const shorter = await PDFDocument.create()
    for (let index = 0; index < 10; index++) shorter.addPage([100 + index, 100])
    const hiddenBytes = await buildReferenceFiguresPdf(
      Buffer.from(await shorter.save()),
      hiddenSummary,
    )
    const hiddenFigures = await PDFDocument.load(hiddenBytes)
    expect(hiddenFigures.getPages().map((page) => page.getWidth())).toEqual([106, 108, 109])
  })
})
