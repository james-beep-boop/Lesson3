import type { ExecFileException } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import '../generator/attributionEnvironment'
import type { AresDataObject } from '../generator'
import { isObject } from '../ingest/resourceLinks'
import { builderNotes, fitRefusalLines, NO_PLAN_IDS, type DeckBuildReport } from './buildMessages'
import type { DeckRunResult } from './runner/buildDeck'
import { runBuilder } from './runner/runBuilder'

export { NO_PLAN_IDS }

const jpegSignature = Buffer.from([0xff, 0xd8, 0xff])

/** A deck that could not be built, with the reasons in plain words. */
export class DeckBuildError extends Error {
  constructor(
    readonly lines: string[],
    options?: ErrorOptions,
  ) {
    super(lines.join('\n'), options)
    this.name = 'DeckBuildError'
  }
}

// Two is what the prewarm jobs run at once (`JOBS_AUTORUN_LIMIT`). Each build is a process inside the
// app container's memory limit, so downloads made at the same time wait for a turn.
const MAX_BUILDS = 2
/** The test server makes two presentations and their PDFs in about 12 seconds; past this, one is stuck. */
const BUILD_TIMEOUT_MS = 5 * 60_000

// Next can load a separate server chunk for the jobs runner, so the count is kept on `globalThis`.
const buildsKey = Symbol.for('lesson3.deckBuilds')
type Builds = { running: number; waiting: (() => void)[] }
const globals = globalThis as unknown as Record<symbol, Builds | undefined>
const builds = (globals[buildsKey] ??= { running: 0, waiting: [] })

/** Run `build` when fewer than {@link MAX_BUILDS} are running, in the order they asked. */
async function inTurn<T>(build: () => Promise<T>): Promise<T> {
  if (builds.running < MAX_BUILDS) builds.running++
  else await new Promise<void>((resolve) => builds.waiting.push(resolve))
  try {
    return await build()
  } finally {
    // The next build takes over this turn, so `running` changes only when nobody waits.
    const next = builds.waiting.shift()
    if (next) next()
    else builds.running--
  }
}

/**
 * Run the builder on one lesson's merged ARES spec and bundle data, and return its file with its
 * report, errors included: the caller decides what they mean. The builder still writes a file when
 * it reports errors. When it throws instead (data it cannot read), there is no file and the thrown
 * message is the report's one error. When its process dies or takes too long, that is a
 * {@link DeckBuildError}: nothing is known about the deck, so there is no report to compare.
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

  // Upstream's exported build takes paths and writes a layout report alongside the deck.
  const dir = await mkdtemp(join(tmpdir(), 'lesson3-deck-'))
  try {
    const dataPath = join(dir, 'bundle.json')
    const specPath = join(dir, 'spec.json')
    const picturesPath = join(dir, 'pictures.json')
    const outputPath = join(dir, 'deck.pptx')
    const reportPath = join(dir, 'report.json')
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
    await writeFile(picturesPath, JSON.stringify(Object.fromEntries(artPaths)))
    // Lesson3 does not ship P1's ID ledger (issue 749). `none` skips only the builder's ledger
    // lookup: its ID format check and its spec-against-lesson check still run.
    process.env.ARES_ID_LEDGER = 'none'
    try {
      await inTurn(() =>
        runBuilder(
          join(process.cwd(), 'src/decks/runner/buildDeck.ts'),
          [dataPath, String(lessonNumber), specPath, picturesPath, outputPath, reportPath],
          // The app folder, not `dir`: a relative path in the variables below is read from here.
          process.cwd(),
          {
            timeout: BUILD_TIMEOUT_MS,
            killSignal: 'SIGKILL',
            // Everything else the builder reads. It looks for its measuring font under the home folder.
            env: {
              HOME: homedir(),
              ARES_ID_LEDGER: process.env.ARES_ID_LEDGER,
              DECK_ALLOW_MISSING_ART: process.env.DECK_ALLOW_MISSING_ART,
              DECK_ART_DIR: process.env.DECK_ART_DIR,
              DECK_ICONS: process.env.DECK_ICONS,
            },
          },
        ),
      )
    } catch (cause) {
      const line = (cause as ExecFileException).killed
        ? 'Making this presentation took too long, so it was stopped. Try again.'
        : 'Making this presentation stopped before it was finished. Try again.'
      throw new DeckBuildError([line], { cause })
    }
    const result = JSON.parse(await readFile(reportPath, 'utf8')) as DeckRunResult
    if ('error' in result) return { pptx: null, report: refused(result.error) }
    return { pptx: await readFile(outputPath), report: result }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// Upstream exports this rule with its builder, so it is run as the builds are: in a process of its own.
const LESSON_LENGTH =
  "require('./src/decks/vendor/generators/presentations/build_deck.js').lessonLength(JSON.parse(process.argv[1]))"
const lengths = new Map<string, Promise<number | null>>()

/**
 * The minutes the builder checks a lesson's slides against, or null when it reads no length from the
 * lesson, which it then refuses to build. Kept by what the rule reads, as each answer costs a process.
 */
export function lessonMinutes(data: AresDataObject, lessonNumber: number): Promise<number | null> {
  const lesson = (
    data.LESSONS as { number?: unknown; lessonId?: unknown; duration?: unknown }[]
  ).find(({ number }) => number === lessonNumber)
  if (!lesson) return Promise.resolve(null)
  const key = JSON.stringify({ lessonId: lesson.lessonId, duration: lesson.duration })
  const known = lengths.get(key)
  if (known) return known
  const length = runBuilder('-p', [LESSON_LENGTH, key], process.cwd(), { timeout: 30_000 }).then(
    ({ stdout }) => Number(stdout),
    (error: ExecFileException) => {
      // It ended by itself: the rule threw because it found no length.
      if (error.code === 1) return null
      lengths.delete(key)
      throw error
    },
  )
  lengths.set(key, length)
  return length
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
