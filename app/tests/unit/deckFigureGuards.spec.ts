/**
 * Lesson3's two checks around the vendored figure code @ e97ea246 (issue 749, `src/decks/figureGuards.ts`):
 * a histogram's frequency polygon is checked like a line graph's series, and a Venn diagram label
 * may not be moved into a set it does not belong to.
 */
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { buildDeckWithReport } from '../../src/decks'
import {
  checkHistogramSeries,
  checkVennLabels,
  type FigureModule,
} from '../../src/decks/figureGuards'
import { pilotV2, pilotV2Plan, stubArt } from '../helpers/pilotV2Fixture'

/** The vendored figure code as upstream wrote it, not the copy `src/decks` wraps. */
function freshFigures(): FigureModule {
  const require = createRequire(import.meta.url)
  const file = join(process.cwd(), 'src/decks/vendor/generators/presentations/lib/figures.js')
  delete require.cache[require.resolve(file)]
  return require(file) as FigureModule
}

/** Upstream's own documented nested example (FAMILY_DOCS.sets). */
const realNumbers = {
  family: 'sets',
  spec: {
    kind: 'nested',
    universal: 'ℝ Real numbers',
    sets: [
      { label: 'ℚ Rational numbers', items: ['2/3', '0.5'] },
      { label: 'ℤ Integers', items: ['-7'] },
      { label: 'ℕ Natural numbers', items: ['1', '7'] },
    ],
    outside: ['π', '√2'],
  },
}

const histogram = (series: unknown[]) => ({
  family: 'graph',
  spec: {
    kind: 'histogram',
    x: { label: 'Mass (kg)', min: 0, max: 20, step: 5 },
    y: { label: 'Frequency', unitless: true, min: 0, max: 10, step: 2 },
    bins: [
      { from: 0, to: 5, value: 3 },
      { from: 5, to: 10, value: 7 },
      { from: 10, to: 15, value: 5 },
      { from: 15, to: 20, value: 2 },
    ],
    series,
  },
})
const polygon = (points: number[][]) => [{ name: 'Polygon', points }]
const goodPolygon = [
  [2.5, 3],
  [7.5, 7],
  [12.5, 5],
  [17.5, 2],
]

const blankSlide = () => ({ addText: () => {}, addShape: () => {} })

function drawVenn(figures: FigureModule, spec: unknown, w: number, h: number) {
  const draw = checkVennLabels(figures.drawFigure)
  const fig = figures.buildFigure(spec)
  expect(fig.errors).toEqual([])
  return draw({ ShapeType: {} }, blankSlide(), { x: 0, y: 0, w, h }, fig, {})
}
const wrongSet = (errors: string[]) =>
  errors.filter((error) => error.includes('wrong set of the Venn diagram'))

describe('a Venn diagram label moved clear of lines', () => {
  it('is refused when it lands in a set it does not belong to', () => {
    const figures = freshFigures()
    for (const [w, h] of [
      [3, 3.5],
      [3.5, 3],
    ]) {
      // These boxes fit upstream, but it moves values out of their own sets.
      const upstream = figures.drawFigure(
        { ShapeType: {} },
        blankSlide(),
        { x: 0, y: 0, w: w!, h: h! },
        figures.buildFigure(realNumbers),
        {},
      )
      expect(upstream.errors).toEqual([])
      expect(wrongSet(drawVenn(figures, realNumbers, w!, h!).errors)).toEqual(
        expect.arrayContaining([
          expect.stringContaining("label '2/3,  0.5'"),
          expect.stringContaining("label 'π,  √2'"),
          expect.stringContaining("label '-7'"),
        ]),
      )
    }
  })

  it('is kept, with the same drawing, when every label stays in its own set', () => {
    const figures = freshFigures()
    // These boxes leave room to move the name of ℕ while keeping all labels in their sets.
    for (const [w, h] of [
      [4, 3],
      [6, 2.75],
    ]) {
      const report = drawVenn(figures, realNumbers, w!, h!)
      expect(report.warnings.join()).toContain('moved clear of lines')
      expect(report.errors).toEqual([])
    }

    const overlap = {
      family: 'sets',
      spec: {
        kind: 'overlap',
        universal: 'ξ = 40 learners',
        sets: [
          { label: 'Football', size: 17 },
          { label: 'Netball', size: 13 },
        ],
        regions: { A: '12', AB: '5', B: '8', none: '15' },
        total: 40,
      },
    }
    // At 4 × 3 the diagram's name moves just above the outer box and 'Netball' moves too: names
    // may, as long as they enter no set.
    for (const [w, h] of [
      [6, 4],
      [4, 3],
    ]) {
      expect(drawVenn(figures, overlap, w!, h!).errors).toEqual([])
    }

    // The wrapped drawing makes the same calls as upstream's.
    const calls = (draw: FigureModule['drawFigure']) => {
      const seen: unknown[] = []
      const slide = {
        addText: (...args: unknown[]) => void seen.push(['text', ...args]),
        addShape: (...args: unknown[]) => void seen.push(['shape', ...args]),
      }
      draw({ ShapeType: {} }, slide, { x: 1, y: 1, w: 6, h: 4 }, figures.buildFigure(realNumbers))
      return seen
    }
    expect(calls(checkVennLabels(figures.drawFigure))).toEqual(calls(figures.drawFigure))
  })

  it('checks labels against the drawn border when the drawing shifts within its box', () => {
    const figures = freshFigures()
    const shifted: FigureModule['drawFigure'] = (pptx, slide, box, fig, opts) =>
      figures.drawFigure(pptx, slide, { ...box, y: box.y + 0.5 }, fig, opts)
    expect(drawVenn({ ...figures, drawFigure: shifted }, realNumbers, 6, 4).errors).toEqual([])
  })
})

describe("a histogram's frequency polygon", () => {
  it('is checked as a line graph series is', () => {
    const figures = freshFigures()
    const build = checkHistogramSeries(figures.buildFigure)
    const beyond = histogram(polygon([...goodPolygon, [25, 0]]))
    // Upstream accepts a polygon point beyond the x axis.
    expect(figures.buildFigure(beyond).errors).toEqual([])
    expect(build(beyond).errors).toEqual(['graph: Polygon point (25, 0) is outside the axes'])
    expect(build(JSON.stringify(beyond)).errors).toEqual([
      'graph: Polygon point (25, 0) is outside the axes',
    ])
    expect(build(histogram(polygon([[-5, 0], ...goodPolygon]))).errors).toEqual([
      'graph: Polygon point (-5, 0) is outside the axes',
    ])
    expect(build(histogram(polygon([...goodPolygon, [20, 12]]))).errors).toEqual([
      'graph: Polygon point (20, 12) is outside the axes',
    ])
    expect(
      build(
        histogram(
          polygon([
            [7.5, 7],
            [2.5, 3],
          ]),
        ),
      ).errors,
    ).toEqual([
      'graph: Polygon x values must increase along a joined line (sort the points, or use style "none")',
    ])
  })

  it('inside the axes, or left out, builds as upstream builds it', () => {
    const figures = freshFigures()
    const build = checkHistogramSeries(figures.buildFigure)
    for (const spec of [histogram(polygon(goodPolygon)), histogram([])]) {
      expect(build(spec)).toEqual(figures.buildFigure(spec))
      expect(build(spec).errors).toEqual([])
    }
  })
})

describe('a deck with such a figure', () => {
  type Spec = { slides: { blocks: Record<string, unknown>[] }[] }
  /**
   * Pilot Lesson 9 with `figure` in place of its flow figure (slide 6, beside a text block), or added
   * to slide 3 (beside an illustration and cards).
   */
  async function build(figure: object, slide: 5 | 2 = 5) {
    const spec = structuredClone(pilotV2[9].spec) as unknown as Spec
    const block = structuredClone(spec.slides[5]!.blocks.find((b) => b.type === 'figure')!)
    block.figure = JSON.stringify(figure)
    const blocks = spec.slides[slide]!.blocks
    if (slide === 5) blocks[blocks.findIndex((b) => b.type === 'figure')] = block
    else blocks.push(block)
    return (await buildDeckWithReport(spec, pilotV2Plan(), 9, await stubArt(spec))).report
  }

  it('is refused when its histogram polygon leaves the axes, and builds when it does not', async () => {
    expect((await build(histogram(polygon([...goodPolygon, [25, 0]])))).errors).toEqual([
      'graph: Polygon point (25, 0) is outside the axes',
    ])
    expect((await build(histogram(polygon(goodPolygon)))).errors).toEqual([])
  }, 30_000)

  it("is refused when a Venn diagram's label would sit in the wrong set", async () => {
    expect(wrongSet((await build(realNumbers, 2)).errors)).toContainEqual(
      expect.stringContaining("label '2/3,  0.5' would sit in the wrong set"),
    )
    expect((await build(realNumbers)).errors).toEqual([])
  }, 30_000)
})

describe('periodic table symbols at small figure sizes', () => {
  it('fits the first 20 elements at 4.6 × 3 inches and rejects a 3 × 2 inch area', () => {
    const figures = freshFigures()
    const fig = figures.buildFigure({ family: 'periodic', spec: { rows: 'first20' } })
    expect(fig.errors).toEqual([])
    const draw = (w: number, h: number) =>
      figures.drawFigure({ ShapeType: {} }, blankSlide(), { x: 0, y: 0, w, h }, fig, {})
    expect(draw(4.6, 3).errors).toEqual([])
    expect(draw(3, 2).errors).toEqual([expect.stringContaining('figure needs at least')])
  })
})
