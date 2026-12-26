/**
 * Two checks Lesson3 adds around the vendored figure code (`lib/figures.js` @ e97ea246, issue 749)
 * until upstream has them. The vendored files stay byte-identical to Mark's; a deck whose figures
 * pass both checks is drawn exactly as his builder draws it, and one that fails is refused with an
 * error instead of being drawn wrong without a word.
 *
 * - A histogram's frequency polygon (`series`) skips the series checks the other graph kinds run, so
 *   points outside the axes were drawn beyond the figure. It now gets those same checks.
 * - A Venn diagram (`sets`) moves labels clear of lines like every other figure, and a moved label
 *   can land in a different set. A value must end inside exactly the sets it belongs to; a set's
 *   name may also sit outside the outer box, but must not enter or leave any set inside it.
 */

type Shape = { t: string; [key: string]: unknown }
type Figure = {
  errors: string[]
  family?: string
  notes?: string
  w: number
  h: number
  shapes: Shape[]
}
type Box = { x: number; y: number; w: number; h: number }
type TextPlace = { x: number; y: number; w: number; h: number }
type Slide = {
  addText: (text: string, options: TextPlace) => unknown
  addShape: (...args: unknown[]) => unknown
}
type DrawReport = { errors: string[]; warnings: string[]; scale: number }

export type FigureModule = {
  buildFigure: (json: unknown) => Figure
  drawFigure: (pptx: unknown, slide: Slide, box: Box, fig: Figure, opts?: object) => DrawReport
}

/** `buildFigure`, with a histogram's frequency polygon checked as a line graph's series are. */
export function checkHistogramSeries(
  build: FigureModule['buildFigure'],
): FigureModule['buildFigure'] {
  return (json) => {
    const fig = build(json)
    let sp: { family?: unknown; spec?: { kind?: unknown; series?: unknown } } | null
    try {
      sp = typeof json === 'string' ? JSON.parse(json) : (json as typeof sp)
    } catch {
      return fig
    }
    const spec = sp?.spec
    if (fig.errors.length || sp?.family !== 'graph' || spec?.kind !== 'histogram') return fig
    if (!Array.isArray(spec.series) || !spec.series.length) return fig
    // The same axes drawn as a line graph run upstream's own series checks; the axes have passed.
    const asLine = build({ ...sp, spec: { ...spec, kind: 'line' } })
    return asLine.errors.length ? { ...fig, errors: asLine.errors } : fig
  }
}

/** The sets (in drawing order) that contain the point `[x, y]`, in figure units. */
const setsAt = (areas: Shape[], [x, y]: [number, number]) =>
  areas
    .map((a) => {
      const n = a as unknown as Record<string, number>
      return a.t === 'rect'
        ? x > n.x! && x < n.x! + n.w! && y > n.y! && y < n.y! + n.h!
        : Math.hypot((x - n.cx!) / n.rx!, (y - n.cy!) / n.ry!) < 1
    })
    .map((inside) => (inside ? '1' : '0'))
    .join('')

/**
 * The sets each label of a Venn diagram belongs to. In a nested diagram a label belongs to the
 * level it was written for (its box and the boxes around it): the innermost set's items are written
 * on its own bottom line, so where they start says nothing. In an overlap diagram every label starts
 * well inside its own region.
 */
function intendedSets(fig: Figure, areas: Shape[]): string[] {
  const texts: string[] = []
  if (fig.notes === 'nested sets') {
    let level = -1
    for (const sh of fig.shapes) {
      if (sh.t === 'rect') level += 1
      else if (sh.t === 'text') {
        texts.push(areas.map((_, i) => (i <= level ? '1' : '0')).join(''))
      }
    }
    return texts
  }
  for (const sh of fig.shapes) {
    if (sh.t === 'text') texts.push(setsAt(areas, [sh.x as number, sh.y as number]))
  }
  return texts
}

/** `drawFigure`, refusing a Venn diagram whose labels were moved into sets they do not belong to. */
export function checkVennLabels(draw: FigureModule['drawFigure']): FigureModule['drawFigure'] {
  return (pptx, slide, box, fig, opts) => {
    if (fig.family !== 'sets') return draw(pptx, slide, box, fig, opts)
    const placed: TextPlace[] = []
    let outerBox: Pick<Box, 'x' | 'y'> | undefined
    const recording: Slide = {
      addShape: (...args) => {
        // The first shape is the universal set's rectangle. Use its actual position because the
        // builder may crop the figure to its ink, shifting its origin when it centres the result.
        if (!outerBox) {
          const { x, y } = args[1] as Pick<Box, 'x' | 'y'>
          outerBox = { x, y }
        }
        return slide.addShape(...args)
      },
      addText: (text, options) => {
        placed.push(options)
        return slide.addText(text, options)
      },
    }
    const report = draw(pptx, recording, box, fig, opts)
    if (!outerBox) return report

    const s = report.scale
    const areas = fig.shapes.filter((sh) => sh.t === 'rect' || sh.t === 'ell')
    const ox = outerBox.x - Number(areas[0]!.x) * s
    const oy = outerBox.y - Number(areas[0]!.y) * s
    const texts = fig.shapes.filter((sh) => sh.t === 'text')
    const intended = intendedSets(fig, areas)
    texts.forEach((sh, i) => {
      const at = placed[i]
      if (!at) return
      // A point of the drawn words: labels are only ever left where no line crosses them.
      const inset = 0.06
      const x =
        sh.align === 'l' ? at.x + inset : sh.align === 'r' ? at.x + at.w - inset : at.x + at.w / 2
      const point: [number, number] = [(x - ox) / s, (at.y + at.h / 2 - oy) / s]
      // A set's name (bold) may sit just outside the outer box; a value must stay in its region.
      const from = sh.bold ? 1 : 0
      if (setsAt(areas, point).slice(from) !== intended[i]!.slice(from)) {
        report.errors.push(
          `figure: label '${String(sh.text).slice(0, 24)}' would sit in the wrong set of the Venn diagram once moved clear of its lines (give the figure more room, or shorten the items)`,
        )
      }
    })
    return report
  }
}
