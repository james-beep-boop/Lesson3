/**
 * The deck builder runs in a child Node process (issue 1265), so the web server keeps answering while
 * a presentation is made. These tests pin that the child gives the same file and report as the
 * in-process build it replaced, that the event loop stays free, and that a child that dies is an
 * ordinary failed build.
 */
import { createHash } from 'node:crypto'
import type * as ChildProcess from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import nextConfig from '../../next.config'
import { buildDeckWithChecks, buildDeckWithReport, DeckBuildError } from '../../src/decks'
import { buildAidsZip } from '../../src/decks/buildAids'
import { deckArtIds } from '../../src/decks/spec'
import rawBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import recorded from '../fixtures/deck-build-process.json'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { pilotV2, pilotV2Plan, withAresIds } from '../helpers/pilotV2Fixture'

/** The time limits given to child processes, and a shorter one for a test to use in their place. */
const limits = vi.hoisted(() => ({ given: [] as unknown[], use: undefined as number | undefined }))
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof ChildProcess>()
  type Done = (error: Error | null, stdout: string, stderr: string) => void
  return {
    ...real,
    execFile: (file: string, args: string[], options: { timeout?: number }, done: Done) => {
      limits.given.push(options.timeout)
      return real.execFile(file, args, { ...options, timeout: limits.use ?? options.timeout }, done)
    },
  }
})

type Spec = Record<string, unknown> & { slides: Record<string, unknown>[] }

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const cells = withAresIds(rawBundle, 'TEST00')
const logo = readFileSync(join(process.cwd(), 'src/decks/vendor/data/logos/Seavuria_Logo.png'))
const pilot = (lesson: 1 | 9) => structuredClone(pilotV2[lesson].spec) as unknown as Spec

/** One stored picture for every art id, so no picture encoder can change the pinned bytes. */
const pictures = (spec: Spec) => new Map([...deckArtIds(spec)].map((id) => [id, logo]))

function withQuizLinks(): Spec {
  const spec = pilotDeckSpec() as unknown as Spec
  const url = (id: string) => `http://ares.local/quiz/bio-g10-2-1-l01/1/question/${id}`
  spec.slides[0]!.quiz_links = [url('q02')]
  spec.slides[2]!.quiz_links = [url('q01')]
  return spec
}

function tooMuchText(): Spec {
  const spec = pilot(9)
  const slide = spec.slides.find((row) =>
    (row.blocks as { type: string }[]).some(({ type }) => type === 'text'),
  )!
  const block = (slide.blocks as { type: string; text: string }[]).find((b) => b.type === 'text')!
  block.text = 'Every leaf makes its own food from light, water and air. '.repeat(80)
  return spec
}

/** Upstream's own nested example (FAMILY_DOCS.sets), as in deckFigureGuards.spec.ts. */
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

/** Pilot Lesson 9 with a Venn diagram whose label the builder moves, which it reports as a warning. */
function movedLabel(): Spec {
  const spec = pilot(9)
  const blocks = spec.slides[5]!.blocks as { type: string; figure?: string }[]
  blocks.find(({ type }) => type === 'figure')!.figure = JSON.stringify(realNumbers)
  return spec
}

/** Lesson data the builder throws on. */
const unreadable = {
  ...pilotV2Plan(),
  LESSONS: pilotV2Plan().LESSONS.map((lesson) => ({ ...lesson, duration: '40 min' })),
}

const fixtures = {
  'Cell Structure Lesson 1': { spec: pilotDeckSpec() as unknown as Spec, plan: cells, lesson: 1 },
  'Cell Structure Lesson 1 with quiz links': { spec: withQuizLinks(), plan: cells, lesson: 1 },
  'Plant Nutrition Lesson 1': { spec: pilot(1), plan: pilotV2Plan(), lesson: 1 },
  'Plant Nutrition Lesson 9': { spec: pilot(9), plan: pilotV2Plan(), lesson: 9 },
  'a slide with too much text': { spec: tooMuchText(), plan: pilotV2Plan(), lesson: 9 },
  'a figure with a moved label': { spec: movedLabel(), plan: pilotV2Plan(), lesson: 9 },
  'a lesson length it cannot read': { spec: pilot(9), plan: unreadable, lesson: 9 },
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  limits.use = undefined
})

/** What one build gives, in the form `deck-build-process.json` holds it. */
async function outcome({ spec, plan, lesson }: (typeof fixtures)[keyof typeof fixtures]) {
  const art = pictures(spec)
  const { pptx, report } = await buildDeckWithReport(spec, plan, lesson, art)
  const checked = await buildDeckWithChecks(spec, plan, lesson, art).then(
    ({ pptx: file, checks }) => ({ sameFile: file.equals(pptx!), checks }),
    (error: DeckBuildError) => ({ refused: error.lines }),
  )
  return { sha256: pptx && sha256(pptx), report, ...checked }
}

describe('a deck built in its own process', () => {
  // `deck-build-process.json` was recorded on `main` at db325f20, where the builder still ran inside
  // the web server. Record it again only when a change is meant to alter the files (a new builder
  // version or credits line), together with DECK_RENDER_VERSION.
  it.each(Object.keys(fixtures) as (keyof typeof fixtures)[])(
    'gives the same file and report as before: %s',
    async (name) => {
      expect(await outcome(fixtures[name])).toEqual(recorded.decks[name])
    },
    60_000,
  )

  it.each([1, 9] as const)(
    'leaves the teacher aids of Lesson %i unchanged',
    async (lesson) => {
      const { aids } = pilotV2[lesson]
      const date = new Date('2026-03-04T05:06:08Z')
      const zip = await buildAidsZip(pilot(lesson), pilotV2Plan(), lesson, aids, date)
      expect(sha256(zip)).toBe(recorded.aids[lesson])
    },
    60_000,
  )
})

describe('reads a relative path in the environment from the app folder', () => {
  const name = 'Cell Structure Lesson 1'
  const { spec, plan, lesson } = fixtures[name]
  let root = ''
  beforeEach(() => {
    // Keep this relative to the app so it tests path resolution from the app folder.
    root = relative(process.cwd(), mkdtempSync(join(process.cwd(), '.deck-paths-')))
    mkdirSync(join(root, 'final'))
    cpSync('src/decks/vendor/fonts/carlito', join(root, '.fonts/carlito'), { recursive: true })
  })
  afterEach(() => {
    if (root) rmSync(root, { recursive: true })
    root = ''
  })

  it.each([
    ['ATTRIBUTION_YAML', () => 'src/generator/config/attribution.yaml'],
    ['DECK_ART_DIR', () => root],
    ['HOME', () => root],
    ['TMPDIR', () => root],
  ])(
    '%s',
    async (variable, path) => {
      const art = pictures(spec)
      if (variable === 'DECK_ART_DIR') {
        // The builder finds the same pictures in its own folder instead.
        for (const id of art.keys()) writeFileSync(join(root, 'final', `${id}.png`), logo)
        art.clear()
      }
      vi.stubEnv(variable, path())
      const { pptx, report } = await buildDeckWithReport(spec, plan, lesson, art)
      expect(report).toEqual(recorded.decks[name].report)
      expect(sha256(pptx!)).toBe(recorded.decks[name].sha256)
    },
    60_000,
  )
})

it('keeps the event loop free while a deck builds', async () => {
  const spec = pilot(9)
  spec.slides = Array.from({ length: 10 }, () => spec.slides).flat()
  const art = pictures(spec)
  let last = performance.now()
  let longest = 0
  const timer = setInterval(() => {
    const now = performance.now()
    longest = Math.max(longest, now - last)
    last = now
  }, 50)
  try {
    await buildDeckWithReport(spec, pilotV2Plan(), 9, art)
  } finally {
    clearInterval(timer)
  }
  longest = Math.max(longest, performance.now() - last)
  expect(longest).toBeLessThanOrEqual(250)
}, 60_000)

describe('with a stub in place of the runner', () => {
  let root: string
  let temp: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'deck-stub-'))
    temp = join(root, 'tmp')
    mkdirSync(temp)
    mkdirSync(join(root, 'src/decks/runner'), { recursive: true })
    vi.stubEnv('TMPDIR', temp)
    // The app finds its scripts from the working directory.
    vi.spyOn(process, 'cwd').mockReturnValue(root)
  })
  afterEach(() => rmSync(root, { recursive: true }))

  const useRunner = (source: string) =>
    writeFileSync(join(root, 'src/decks/runner/buildDeck.ts'), source)
  const build = () => buildDeckWithReport(pilot(9), pilotV2Plan(), 9)

  const stopped = 'Making this presentation stopped before it was finished. Try again.'
  const late = 'Making this presentation took too long, so it was stopped. Try again.'
  it.each([
    ['exits with an error', 'process.exit(3)', stopped, undefined],
    ['throws', "throw new Error('boom')", stopped, undefined],
    ['is killed', "process.kill(process.pid, 'SIGKILL')", stopped, undefined],
    ['never finishes', 'for (;;) {}', late, 500],
  ])('is a failed build when the builder %s', async (_, source, line, timeout) => {
    limits.use = timeout
    useRunner(source)
    const failure = await build().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(DeckBuildError)
    expect((failure as DeckBuildError).lines).toEqual([line])
    // The log keeps what really happened.
    expect((failure as DeckBuildError).cause).toBeInstanceOf(Error)
    expect(limits.given.at(-1)).toBe(5 * 60_000)
    expect(readdirSync(temp)).toEqual([])
  })

  it('runs two builds at once, and the others wait for their turn', async () => {
    const log = join(root, 'log')
    useRunner(`
      import { appendFileSync, writeFileSync } from 'node:fs'
      const [, , , , deck, report] = process.argv.slice(2)
      appendFileSync(${JSON.stringify(log)}, '+')
      setTimeout(() => {
        writeFileSync(deck, 'deck')
        writeFileSync(report, JSON.stringify({ errors: [], warnings: [], slides: [] }))
        appendFileSync(${JSON.stringify(log)}, '-')
      }, 300)`)
    const built = await Promise.all(Array.from({ length: 5 }, build))
    expect(built.map(({ pptx }) => pptx?.toString())).toEqual(Array(5).fill('deck'))
    let running = 0
    const counts = [...readFileSync(log, 'utf8')].map((mark) => (running += mark === '+' ? 1 : -1))
    expect(counts).toHaveLength(10)
    expect(Math.max(...counts)).toBe(2)
    expect(readdirSync(temp)).toEqual([])
  }, 20_000)
})

it('ships the runner and what it loads in the production image', () => {
  expect(nextConfig.outputFileTracingIncludes?.['/api/*']).toEqual(
    expect.arrayContaining([
      './src/decks/runner/buildDeck.ts',
      './src/decks/figureGuards.ts',
      './src/decks/vendor/{config,data,generators}/**/*',
    ]),
  )
})
