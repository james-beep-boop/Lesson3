import { AsyncLocalStorage } from 'node:async_hooks'
import { statSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import '../generator/attributionEnvironment'
import type { AresDataObject } from '../generator'
import { isObject } from '../ingest/resourceLinks'
import { builderNotes, fitRefusalLines, NO_PLAN_IDS, type DeckBuildReport } from './buildMessages'
import { checkHistogramSeries, checkVennLabels, type FigureModule } from './figureGuards'

export { NO_PLAN_IDS }

type VendorReport = Pick<DeckBuildReport, 'errors' | 'warnings' | 'slides'>

type VendorBuild = (
  dataPath: string,
  lessonNumber: number,
  specPath: string,
  outputPath: string,
) => Promise<VendorReport>

/**
 * What one build in progress reads beside the builder: the paths of its pictures, so builds running
 * at the same time never see each other's.
 */
type RenderInputs = { art: ReadonlyMap<string, string> }
const renderInputs = new AsyncLocalStorage<RenderInputs>()
let vendorBuild: VendorBuild | undefined
const jpegSignature = Buffer.from([0xff, 0xd8, 0xff])

/** A deck that could not be built, with the reasons in plain words. */
export class DeckBuildError extends Error {
  constructor(readonly lines: string[]) {
    super(lines.join('\n'))
    this.name = 'DeckBuildError'
  }
}

/** The builder page each message of a report's `errors` or `warnings` list was written on. */
const messagePages = new WeakMap<string[], (number | null)[]>()

/**
 * Record, from now on, the page the builder is drawing (its last slide) beside each message it adds
 * to `report[list]`, so a message can name its slide even when two slides share a title (issue 656).
 * Messages written before this are recorded as on an unknown page.
 */
function trackMessagePages(report: VendorReport, list: 'errors' | 'warnings') {
  const messages = report[list]
  if (messagePages.has(messages)) return
  const pages: (number | null)[] = messages.map(() => null)
  messagePages.set(messages, pages)
  // The builder always adds with `report.errors.push(...)`, so an own `push` sees every message.
  Object.defineProperty(messages, 'push', {
    value: (...added: string[]) => {
      for (const _ of added) pages.push(report.slides.length - 1)
      return Array.prototype.push.apply(messages, added)
    },
  })
}

const pagesOf = (messages: string[]) =>
  messagePages.get(messages) ?? messages.map((): number | null => null)

function loadVendorBuild(): VendorBuild {
  // Turbopack rewrites bundled __dirname. The upstream builder uses it to find config, logos and
  // icons, so load it with Node from its original directory. The fixed path.join calls tell
  // Turbopack's standalone tracer to ship those directories and the runtime packages it needs.
  const vendor = join(process.cwd(), 'src/decks/vendor')
  const dependencies = [
    join(process.cwd(), 'node_modules/@napi-rs'),
    join(process.cwd(), 'node_modules/pptxgenjs'),
    join(process.cwd(), 'node_modules/image-size'),
    join(process.cwd(), 'node_modules/js-yaml'),
    join(process.cwd(), 'node_modules/argparse'),
    join(process.cwd(), 'node_modules/jszip'),
    join(process.cwd(), 'node_modules/lie'),
    join(process.cwd(), 'node_modules/immediate'),
    join(process.cwd(), 'node_modules/pako'),
    join(process.cwd(), 'node_modules/readable-stream'),
    join(process.cwd(), 'node_modules/core-util-is'),
    join(process.cwd(), 'node_modules/inherits'),
    join(process.cwd(), 'node_modules/process-nextick-args'),
    join(process.cwd(), 'node_modules/safe-buffer'),
    join(process.cwd(), 'node_modules/string_decoder'),
    join(process.cwd(), 'node_modules/util-deprecate'),
    join(process.cwd(), 'node_modules/setimmediate'),
  ]
  for (const directory of dependencies) statSync(directory)

  const requireVendor = createRequire(join(vendor, 'generators/presentations/build_deck.js'))
  type Micrograph = { path: string; w: number; h: number; alt: string; credit: string }
  const art = requireVendor('./lib/art.js') as {
    artPath: (id: string) => string | null
    microInfo: (id: string) => Micrograph | null
  }
  const { artPath: vendorArtPath, microInfo: vendorMicroInfo } = art
  // The builder captures these functions at load time. The paths themselves are per render.
  art.artPath = (id) => renderInputs.getStore()?.art.get(id) ?? vendorArtPath(id)
  art.microInfo = (id) => {
    const micrograph = vendorMicroInfo(id)
    const supplied = renderInputs.getStore()?.art.get(id)
    // Use the supplied file with the builder's layout and credit for this known micrograph.
    return micrograph && supplied ? { ...micrograph, path: supplied } : micrograph
  }

  // `blocks.js` captures these two at load time too, so they are wrapped before it is required.
  const figures = requireVendor('./lib/figures.js') as FigureModule
  figures.buildFigure = checkHistogramSeries(figures.buildFigure)
  figures.drawFigure = checkVennLabels(figures.drawFigure)

  const quiz = requireVendor('./lib/quizlinks.js') as {
    plan: (meta: unknown, lesson: number, slides: { quiz_links?: string[] }[]) => unknown
  }
  // Lesson3 stores the links on the slides. The upstream registry references quiz source files
  // that are not part of a Lesson3 import.
  quiz.plan = (_meta, _lesson, slides) => {
    const bySlide = new Map(
      slides.map((slide, index) => {
        const links = (slide.quiz_links ?? []).map((url, linkIndex) => {
          const q = /\/question\/(q\d+)(?:[?#]|$)/.exec(url)?.[1]
          const n = q ? Number(q.slice(1)) : linkIndex + 1
          return { url, n, q: q ?? `q${String(n).padStart(2, '0')}`, seq: 0, total: 0 }
        })
        return [index, links.sort((a, b) => a.n - b.n)] as const
      }),
    )
    // Upstream's rule (quizlinks.js plan): seq is the order the teacher meets the icons in the
    // deck, across slides, not the question id, because a quiz file can list its questions out of
    // order. The URL keeps the id.
    const rows = [...bySlide.values()].flat()
    rows.forEach((link, i) => {
      link.seq = i + 1
      link.total = rows.length
    })
    return { unplaced: [], bySlide }
  }

  const blocks = requireVendor('./lib/blocks.js') as {
    render: (...args: [unknown, unknown, unknown, unknown, { report?: VendorReport }?]) => unknown
  }
  const vendorRender = blocks.render
  // The builder captures this function at load time, like `artPath`. Every slide with text blocks
  // passes the build's report to it, which is the first place the report can be reached.
  blocks.render = (...args) => {
    const report = args[4]?.report
    if (report && Array.isArray(report.slides)) {
      trackMessagePages(report, 'errors')
      trackMessagePages(report, 'warnings')
    }
    return vendorRender(...args)
  }

  return (requireVendor('./build_deck.js') as { build: VendorBuild }).build
}

/**
 * Run the builder on one lesson's merged ARES spec and bundle data, and return its file with its
 * report, errors included: the caller decides what they mean. The builder still writes a file when
 * it reports errors. When it throws instead (data it cannot read), there is no file and the thrown
 * message is the report's one error.
 */
export async function buildDeckWithReport(
  spec: object,
  data: AresDataObject,
  lessonNumber: number,
  art: ReadonlyMap<string, Buffer> = new Map(),
): Promise<{ pptx: Buffer | null; report: DeckBuildReport }> {
  const lesson = data.LESSONS.find(
    (row) => (row as { number?: unknown } | null)?.number === lessonNumber,
  ) as { lessonId?: unknown } | undefined
  const unitId = (data.META as { unitId?: unknown } | null)?.unitId
  const lessonId = lesson?.lessonId
  // A plan from before contract 1.2.0. (A lesson that is not in the plan is the builder's error.)
  if (
    lesson &&
    (typeof unitId !== 'string' || !unitId || typeof lessonId !== 'string' || !lessonId)
  ) {
    return { pptx: null, report: refused(NO_PLAN_IDS) }
  }
  const build = (vendorBuild ??= loadVendorBuild())

  // Upstream's exported build takes paths and writes a layout report alongside the deck.
  const dir = await mkdtemp(join(tmpdir(), 'lesson3-deck-'))
  try {
    const dataPath = join(dir, 'bundle.json')
    const specPath = join(dir, 'spec.json')
    const outputPath = join(dir, 'deck.pptx')
    await writeFile(dataPath, JSON.stringify(data))
    // The builder reads the IDs it writes into the file from the spec, which may leave these two out.
    await writeFile(specPath, JSON.stringify({ unitId, lessonId, ...spec }))
    const artPaths = new Map<string, string>()
    for (const [id, bytes] of art) {
      // PptxGenJS uses the extension in media parts and relationships. Upstream uses .jpg for JPEGs.
      // A generated basename keeps the path independent of the uploaded art id.
      const extension = bytes.subarray(0, jpegSignature.length).equals(jpegSignature)
        ? 'jpg'
        : 'png'
      const file = join(dir, `art-${artPaths.size}.${extension}`)
      await writeFile(file, bytes)
      artPaths.set(id, file)
    }
    // Lesson3 does not ship P1's ID ledger (issue 749). `none` skips only the builder's ledger
    // lookup: its ID format check and its spec-against-lesson check still run. The builder reads
    // this when it is called, and the value never changes, so builds at the same time agree.
    process.env.ARES_ID_LEDGER = 'none'
    let report: VendorReport
    try {
      report = await renderInputs.run({ art: artPaths }, () =>
        build(dataPath, lessonNumber, specPath, outputPath),
      )
    } catch (error) {
      return { pptx: null, report: refused((error as Error).message) }
    }
    return {
      pptx: await readFile(outputPath),
      report: {
        errors: [...report.errors],
        warnings: [...report.warnings],
        slides: report.slides,
        errorPages: pagesOf(report.errors),
        warningPages: pagesOf(report.warnings),
      },
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** The report of a build that stopped before the builder wrote a file. */
const refused = (message: string): DeckBuildReport => ({
  errors: [message],
  warnings: [],
  slides: [],
  errorPages: [null],
  warningPages: [],
})

/**
 * Render one lesson's deck from the merged ARES spec and bundle data, as the builder writes it: it
 * stamps one fixed date, the IDs as Keywords and the ZIP itself, so the same inputs always give the
 * same bytes. A deck with errors throws a {@link DeckBuildError} in plain words.
 */
export async function buildDeck(
  spec: object,
  data: AresDataObject,
  lessonNumber: number,
  art: ReadonlyMap<string, Buffer> = new Map(),
): Promise<Buffer> {
  return (await buildDeckWithChecks(spec, data, lessonNumber, art)).pptx
}

export type DeckCheckPosition = { cfuId: string; slide: number; pdfPage: number }

export async function buildDeckWithChecks(
  spec: object,
  data: AresDataObject,
  lessonNumber: number,
  art: ReadonlyMap<string, Buffer> = new Map(),
): Promise<{ pptx: Buffer; checks: DeckCheckPosition[] }> {
  const { pptx, report } = await buildDeckWithReport(spec, data, lessonNumber, art)
  if (!pptx || report.errors.length) {
    throw new DeckBuildError(fitRefusalLines(builderNotes(report, spec).errors))
  }
  const slides = isObject(spec) && Array.isArray(spec.slides) ? spec.slides : []
  const checks: DeckCheckPosition[] = []
  let phaseIndex = 0
  let pdfPage = 0
  for (const [index, kind] of report.slides.entries()) {
    // These are the hidden flags passed to startSlide in build_deck.js.
    const hidden =
      kind === 'how' ||
      kind === 'glance' ||
      kind === 'resources' ||
      (kind === 'summary' &&
        isObject(spec) &&
        isObject(spec.summary) &&
        spec.summary.teacher_only === true)
    if (!hidden) pdfPage++
    // The builder emits one phase slide per spec row, including each part of a check.
    if (!kind.startsWith('phase:')) continue
    const row: unknown = slides[phaseIndex++]
    if (isObject(row) && typeof row.cfu_id === 'string' && row.cfu_id) {
      checks.push({ cfuId: row.cfu_id, slide: index + 1, pdfPage })
    }
  }
  if (phaseIndex !== slides.length) throw new Error('Unexpected phase slide count in deck report.')
  return { pptx, checks }
}
