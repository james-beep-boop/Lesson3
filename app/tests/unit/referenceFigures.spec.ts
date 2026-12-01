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
  })
})
