import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'
import { afterEach, expect, it, vi } from 'vitest'

import { buildDeck } from '../../src/decks'
import { buildAidsZip } from '../../src/decks/buildAids'
import {
  buildReferenceFiguresPdf,
  selectReferenceFigureSlides,
} from '../../src/decks/referenceFigures'
import bundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import manifest from '../../src/decks/vendor/fixtures/L1.manifest.json'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const spec = pilotDeckSpec()
const lesson = manifest.lesson
const versionDate = new Date('2026-03-04T05:06:08.123Z')
const otherDate = new Date('2026-11-30T22:41:16.456Z')

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** Build at a given wall-clock time, so a test can prove that time does not reach the bytes. */
async function at<T>(clock: string, build: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(clock))
  try {
    return await build()
  } finally {
    vi.useRealTimers()
  }
}

/** Every entry's name, compression method and DOS time and date, in ZIP order. */
function zipEntries(bytes: Buffer) {
  const entries: { name: string; method: number; time: number; date: number }[] = []
  let offset = 0
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const nameLength = bytes.readUInt16LE(offset + 26)
    const start = offset + 30
    entries.push({
      name: bytes.toString('utf8', start, start + nameLength),
      method: bytes.readUInt16LE(offset + 8),
      time: bytes.readUInt16LE(offset + 10),
      date: bytes.readUInt16LE(offset + 12),
    })
    offset = start + nameLength + bytes.readUInt16LE(offset + 28) + bytes.readUInt32LE(offset + 18)
  }
  return entries
}

function dosStamp(date: Date) {
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    date:
      ((date.getUTCFullYear() - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  }
}

async function parts(bytes: Buffer) {
  const zip = await JSZip.loadAsync(bytes)
  const out = new Map<string, Buffer>()
  for (const name of Object.keys(zip.files)) {
    out.set(name, await zip.files[name]!.async('nodebuffer'))
  }
  return out
}

/** The vendored builder's own output, as buildDeck sees it before normalising. */
async function rawDeck(): Promise<Buffer> {
  // buildDeck has loaded the builder and applied Lesson3's art and quiz hooks to the shared modules.
  const requireVendor = createRequire(
    join(process.cwd(), 'src/decks/vendor/generators/presentations/build_deck.js'),
  )
  const { build } = requireVendor('./build_deck.js') as {
    build: (data: string, lesson: number, spec: string, out: string) => Promise<unknown>
  }
  const dir = await mkdtemp(join(tmpdir(), 'lesson3-raw-deck-'))
  try {
    await writeFile(join(dir, 'bundle.json'), JSON.stringify(bundle))
    await writeFile(join(dir, 'spec.json'), JSON.stringify(spec))
    await build(join(dir, 'bundle.json'), lesson, join(dir, 'spec.json'), join(dir, 'deck.pptx'))
    return await readFile(join(dir, 'deck.pptx'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

it('gives the same bytes for the same version date, whenever the deck is built', async () => {
  vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
  const clocks = ['2026-12-06T10:00:01Z', '2026-12-06T10:00:06Z', '2027-07-19T23:59:58Z']
  const decks = []
  for (const clock of clocks)
    decks.push(await at(clock, () => buildDeck(spec, bundle, lesson, versionDate)))
  expect(new Set(decks.map(sha256)).size).toBe(1)
}, 60_000)

it('changes only docProps/core.xml for a different version date', async () => {
  vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
  const first = await parts(await buildDeck(spec, bundle, lesson, versionDate))
  const second = await parts(await buildDeck(spec, bundle, lesson, otherDate))
  expect([...second.keys()]).toEqual([...first.keys()])
  const changed = [...first].filter(([name, bytes]) => !bytes.equals(second.get(name)!))
  expect(changed.map(([name]) => name)).toEqual(['docProps/core.xml'])
  const core = second.get('docProps/core.xml')!.toString()
  expect(core).toContain('<dcterms:created xsi:type="dcterms:W3CDTF">2026-11-30T22:41:16Z<')
  expect(core).toContain('<dcterms:modified xsi:type="dcterms:W3CDTF">2026-11-30T22:41:16Z<')
}, 60_000)

it('changes nothing but the two dates and the ZIP entry dates of the builder output', async () => {
  vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
  // The same clock for both builds, so the raw output and the normalised one share one build time.
  const clock = '2026-12-06T19:18:27.900Z'
  const normalised = await at(clock, () => buildDeck(spec, bundle, lesson, versionDate))
  const raw = await at(clock, rawDeck)

  const rawParts = await parts(raw)
  const normalisedParts = await parts(normalised)
  expect([...normalisedParts.keys()]).toEqual([...rawParts.keys()])
  for (const [name, bytes] of rawParts) {
    const expected =
      name === 'docProps/core.xml'
        ? Buffer.from(bytes.toString().replaceAll('2026-12-06T19:18:27Z', '2026-03-04T05:06:08Z'))
        : bytes
    expect(normalisedParts.get(name)!.equals(expected), name).toBe(true)
  }
  expect(rawParts.get('docProps/core.xml')!.toString()).toContain('2026-12-06T19:18:27Z')

  const rawEntries = zipEntries(raw)
  expect(rawEntries.length).toBe(rawParts.size)
  expect(zipEntries(normalised)).toEqual(
    rawEntries.map(({ name, method }) => ({ name, method, ...dosStamp(versionDate) })),
  )
  // Files are DEFLATE (8); only folder entries are stored (0).
  expect(
    rawEntries.filter(({ name }) => !name.endsWith('/')).every(({ method }) => method === 8),
  ).toBe(true)
}, 60_000)

const aids = {
  aids: [
    {
      kind: 'reference_sheet',
      title: 'Cell structures',
      slide: spec.slides[0]!.title,
      intro: 'Use this sheet to compare cells.',
      sections: [{ heading: 'Compare', text: 'Plant cells have a wall.', lines: 2 }],
      answers: ['A plant cell has a cell wall.'],
    },
  ],
}

/** The same slide pages as a deck PDF, with the dates and producer of a given conversion time. */
async function deckPdf(clock: string): Promise<Buffer> {
  const pdf = await PDFDocument.create({ updateMetadata: false })
  for (let page = 0; page < 9; page++) pdf.addPage([960 + page, 540])
  pdf.setProducer('LibreOffice')
  pdf.setCreationDate(new Date(clock))
  pdf.setModificationDate(new Date(clock))
  return Buffer.from(await pdf.save())
}

/** ReferenceFigures.pdf as the download makes it, from a deck PDF and at a given wall-clock time. */
async function referenceFigures(clock: string, deckClock: string): Promise<Buffer> {
  const selection = selectReferenceFigureSlides({
    slides: [{ blocks: [{ type: 'figure' }] }, { blocks: [] }, { blocks: [{ type: 'table' }] }],
  })
  const source = await deckPdf(deckClock)
  return at(clock, () => buildReferenceFiguresPdf(source, selection))
}

it('gives the same teacher aids bytes for the same version date', async () => {
  // pdf-lib stamps ReferenceFigures.pdf with the time it was made, and the deck PDF it copies from
  // carries its own conversion time.
  const figures = [
    await referenceFigures('2026-12-06T10:00:01.250Z', '2026-12-01T08:00:00Z'),
    await referenceFigures('2026-12-06T10:00:06.750Z', '2026-12-01T08:00:00Z'),
    await referenceFigures('2027-07-19T23:59:58Z', '2027-07-19T23:59:00Z'),
  ]
  expect(new Set(figures.map(sha256)).size).toBe(3)

  // The aids builder runs in its own process on the real clock. Its documents record the time to
  // the millisecond, so two builds always differ unless the wrapper fixes the dates.
  const zips = []
  for (const pdf of figures)
    zips.push(await buildAidsZip(spec, bundle, lesson, aids, versionDate, pdf))
  expect(new Set(zips.map(sha256)).size).toBe(1)
  const first = zips[0]!

  const stamp = dosStamp(versionDate)
  const outer = zipEntries(first)
  expect(outer.map(({ name }) => name)).toEqual([
    `Lesson${lesson}_01_reference_sheet_Cell_structures.docx`,
    `Lesson${lesson}_TeacherNotes.docx`,
    'ReferenceFigures.pdf',
  ])
  expect(outer.every(({ time, date }) => time === stamp.time && date === stamp.date)).toBe(true)

  const zip = await JSZip.loadAsync(first)
  for (const { name } of outer.filter(({ name }) => name.endsWith('.docx'))) {
    const docx = await zip.file(name)!.async('nodebuffer')
    expect(
      zipEntries(docx).every(({ time, date }) => time === stamp.time && date === stamp.date),
    ).toBe(true)
    const core = await (await JSZip.loadAsync(docx)).file('docProps/core.xml')!.async('string')
    expect(core.match(/<dcterms:(created|modified)[^>]*>[^<]*</g)).toEqual([
      '<dcterms:created xsi:type="dcterms:W3CDTF">2026-03-04T05:06:08.123Z<',
      '<dcterms:modified xsi:type="dcterms:W3CDTF">2026-03-04T05:06:08.123Z<',
    ])
  }

  const pdf = await PDFDocument.load(await zip.file('ReferenceFigures.pdf')!.async('nodebuffer'), {
    updateMetadata: false,
  })
  expect(pdf.getPageCount()).toBe(2)
  expect(pdf.getPages().map((page) => page.getWidth())).toEqual([965, 967])
  expect(pdf.getCreationDate()?.toISOString()).toBe('2026-03-04T05:06:08.000Z')
  expect(pdf.getModificationDate()?.toISOString()).toBe('2026-03-04T05:06:08.000Z')
}, 60_000)
