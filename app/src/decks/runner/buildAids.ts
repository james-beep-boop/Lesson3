/** Run the ARES Word builder with figure checks, keeping its files byte-identical. */
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import type * as FigureGuards from '../figureGuards'

type FigureItem = { figure?: unknown } | string
type Section = {
  figure?: unknown
  table?: FigureItem[][]
  cards?: FigureItem[]
}
type Handout = { title: string; sections: Section[] }

const requireLocal = createRequire(import.meta.url)
const { checkHistogramSeries, checkVennLabels } = requireLocal(
  '../figureGuards.ts',
) as typeof FigureGuards
const requireVendor = createRequire(
  requireLocal.resolve('../vendor/generators/presentations/build_aids.js'),
)
const figures = requireVendor('./lib/figures.js') as FigureGuards.FigureModule
const buildCheckedFigure = checkHistogramSeries(figures.buildFigure)
const drawCheckedFigure = checkVennLabels(figures.drawFigure)
figures.buildFigure = (json) => {
  const fig = buildCheckedFigure(json)
  if (!fig.errors.length && fig.family === 'sets') {
    const pptx = { ShapeType: {} }
    const slide = { addText() {}, addShape() {} }
    const box = { x: 0, y: 0, w: 470 / 72, h: 260 / 72 }
    fig.errors.push(...drawCheckedFigure(pptx, slide, box, fig).errors)
  }
  return fig
}

const { aids } = JSON.parse(readFileSync(process.argv[5]!, 'utf8')) as { aids: Handout[] }
const hasFigure = (item: FigureItem) => typeof item === 'object' && item?.figure
// build_aids.js numbers figures in this order, starting at one, across the whole handout file.
const handouts = aids.flatMap(({ title, sections }, index) =>
  sections.flatMap((section) =>
    [section, ...(section.table ?? []).flat(), ...(section.cards ?? [])]
      .filter(hasFigure)
      .map(() => `handout ${index + 1}, “${title}”`),
  ),
)
const wordFigures = requireVendor('./lib/word_figures.js') as {
  wordFigure: (data: unknown, id: number, width?: number, keepNext?: boolean) => unknown
}
const { wordFigure } = wordFigures
wordFigures.wordFigure = (data, id, width, keepNext) => {
  // Leave the message behind for the caller if the builder throws or the child is stopped.
  writeFileSync(
    'figure-error.txt',
    `A drawing in ${handouts[id - 1] ?? 'the handouts'} could not be drawn. Ask whoever made the files to check the drawing.`,
  )
  const figure = wordFigure(data, id, width, keepNext)
  unlinkSync('figure-error.txt')
  return figure
}

requireVendor('./build_aids.js')
