import { AsyncLocalStorage } from 'node:async_hooks'
import { statSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'

import '../generator/attributionEnvironment'
import type { AresDataObject } from '../generator'
import type { DeckBuildReport } from './buildMessages'

type VendorReport = Pick<DeckBuildReport, 'errors' | 'warnings' | 'slides'>

type VendorBuild = (
  dataPath: string,
  lessonNumber: number,
  specPath: string,
  outputPath: string,
) => Promise<VendorReport>

const renderArt = new AsyncLocalStorage<ReadonlyMap<string, string>>()
let vendorBuild: VendorBuild | undefined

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
  const art = requireVendor('./lib/art.js') as { artPath: (id: string) => string | null }
  const vendorArtPath = art.artPath
  // The builder captures this function at load time. The paths themselves are per render.
  art.artPath = (id) => renderArt.getStore()?.get(id) ?? vendorArtPath(id)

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

const coreDate = /(<dcterms:(created|modified) xsi:type="dcterms:W3CDTF">)([^<]*)(<\/dcterms:\2>)/g

/**
 * Make an Office file (PPTX, DOCX) independent of when it was built. Both dates in
 * docProps/core.xml and every ZIP entry date become `timestamp`; entry order, the DEFLATE
 * compression the vendored builders use and every other part stay as they were.
 */
export async function normaliseOfficeZip(bytes: Buffer, timestamp: Date): Promise<Buffer> {
  const zip = await JSZip.loadAsync(bytes)
  const core = 'docProps/core.xml'
  const xml = await zip.file(core)?.async('string')
  if (xml === undefined) throw new Error(`${core} is missing`)
  const iso = timestamp.toISOString()
  let dates = 0
  const stamped = xml.replace(coreDate, (_match, open: string, _name, value: string, close) => {
    dates++
    // Keep the builder's format: pptxgenjs writes whole seconds, docx writes milliseconds.
    return open + (value.includes('.') ? iso : iso.replace(/\.\d{3}Z$/, 'Z')) + close
  })
  if (dates !== 2) throw new Error(`${core} has ${dates} of its 2 dates`)
  // Replacing an existing entry keeps its place in the ZIP.
  zip.file(core, stamped)
  zip.forEach((_path, file) => {
    file.date = timestamp
  })
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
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
  const build = (vendorBuild ??= loadVendorBuild())

  // Upstream's exported build takes paths and writes a layout report alongside the deck.
  const dir = await mkdtemp(join(tmpdir(), 'lesson3-deck-'))
  try {
    const dataPath = join(dir, 'bundle.json')
    const specPath = join(dir, 'spec.json')
    const outputPath = join(dir, 'deck.pptx')
    await writeFile(dataPath, JSON.stringify(data))
    await writeFile(specPath, JSON.stringify(spec))
    const artPaths = new Map<string, string>()
    for (const [id, bytes] of art) {
      // A generated basename keeps the path independent of the uploaded art id.
      const file = join(dir, `art-${artPaths.size}.png`)
      await writeFile(file, bytes)
      artPaths.set(id, file)
    }
    let report: VendorReport
    try {
      report = await renderArt.run(artPaths, () =>
        build(dataPath, lessonNumber, specPath, outputPath),
      )
    } catch (error) {
      return {
        pptx: null,
        report: {
          errors: [(error as Error).message],
          warnings: [],
          slides: [],
          errorPages: [null],
          warningPages: [],
        },
      }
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

/**
 * Render one lesson's deck from the merged ARES spec and bundle data. `timestamp` is written as
 * the file's dates, so the same inputs always give the same bytes.
 */
export async function buildDeck(
  spec: object,
  data: AresDataObject,
  lessonNumber: number,
  timestamp: Date,
  art: ReadonlyMap<string, Buffer> = new Map(),
): Promise<Buffer> {
  const { pptx, report } = await buildDeckWithReport(spec, data, lessonNumber, art)
  if (!pptx || report.errors.length) {
    throw new Error(`Lesson ${lessonNumber} deck failed to render:\n${report.errors.join('\n')}`)
  }
  return normaliseOfficeZip(pptx, timestamp)
}
