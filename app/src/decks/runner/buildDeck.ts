/**
 * Lesson3's way to run the vendored deck builder: a script of its own, started by `runBuilder` in
 * the app folder, with the files of one build in a temp folder (issue 1265).
 *
 *   node buildDeck.ts <bundle.json> <lesson number> <spec.json> <pictures.json> <deck.pptx> <report.json>
 *
 * `pictures.json` maps each art id to its picture's path. It writes the deck and a
 * {@link DeckRunResult}. `build_deck.js` has a command line too, but Lesson3 changes some of its
 * functions first (below), and the vendored files stay as Mark wrote them.
 *
 * Node runs this file as it is, removing the types. So it imports app files only as types, or with
 * their `.ts` name through `require`. ⚑ `next.config.ts` ships it, and what it loads, by name.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import type { DeckBuildReport } from '../buildMessages'
import type * as FigureGuards from '../figureGuards'

/** The builder's report, or the message it threw on data it cannot read (there is then no deck). */
export type DeckRunResult = DeckBuildReport | { error: string }

type VendorReport = Pick<DeckBuildReport, 'errors' | 'warnings' | 'slides'>

type VendorBuild = (
  dataPath: string,
  lessonNumber: number,
  specPath: string,
  outputPath: string,
) => Promise<VendorReport>

const [dataPath, lessonNumber, specPath, picturesPath, outputPath, reportPath] = process.argv.slice(
  2,
) as [string, string, string, string, string, string]
const pictures = new Map(
  Object.entries(JSON.parse(readFileSync(picturesPath, 'utf8')) as Record<string, string>),
)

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
  const requireLocal = createRequire(import.meta.url)
  const { checkHistogramSeries, checkVennLabels } = requireLocal(
    '../figureGuards.ts',
  ) as typeof FigureGuards
  const requireVendor = createRequire(
    requireLocal.resolve('../vendor/generators/presentations/build_deck.js'),
  )

  // `resources.js` captures this function at load time. It throws for an ARES link that has no agreed
  // form. An older plan may hold one and must still build, so its own link is printed, as in the Word
  // documents (`printedUrl` in generator/vendor/aresResources.js).
  const links = requireVendor('../lib/ares_links.js') as { documentLink: (url: string) => string }
  const { documentLink } = links
  links.documentLink = (url) => {
    try {
      return documentLink(url)
    } catch {
      return url
    }
  }

  type Micrograph = { path: string; w: number; h: number; alt: string; credit: string }
  const art = requireVendor('./lib/art.js') as {
    artPath: (id: string) => string | null
    microInfo: (id: string) => Micrograph | null
  }
  const { artPath: vendorArtPath, microInfo: vendorMicroInfo } = art
  // The builder captures these functions at load time.
  art.artPath = (id) => pictures.get(id) ?? vendorArtPath(id)
  art.microInfo = (id) => {
    const micrograph = vendorMicroInfo(id)
    const supplied = pictures.get(id)
    // Use the supplied file with the builder's layout and credit for this known micrograph.
    return micrograph && supplied ? { ...micrograph, path: supplied } : micrograph
  }

  // `blocks.js` captures these two at load time too, so they are wrapped before it is required.
  const figures = requireVendor('./lib/figures.js') as FigureGuards.FigureModule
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

let result: DeckRunResult
const build = loadVendorBuild()
try {
  const report = await build(dataPath, Number(lessonNumber), specPath, outputPath)
  result = {
    errors: report.errors,
    warnings: report.warnings,
    slides: report.slides,
    errorPages: pagesOf(report.errors),
    warningPages: pagesOf(report.warnings),
  }
} catch (error) {
  result = { error: (error as Error).message }
}
writeFileSync(reportPath, JSON.stringify(result))
