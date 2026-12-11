import { createHash } from 'node:crypto'
import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'
import { afterEach, expect, it, vi } from 'vitest'

import { buildDeck, buildDeckWithReport } from '../../src/decks'
import { buildAidsZip } from '../../src/decks/buildAids'
import {
  buildReferenceFiguresPdf,
  selectReferenceFigureSlides,
} from '../../src/decks/referenceFigures'
import rawBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import manifest from '../../src/decks/vendor/fixtures/L1.manifest.json'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const spec = pilotDeckSpec()
const bundle = withAresIds(rawBundle)
const lesson = manifest.lesson
const versionDate = new Date('2026-03-04T05:06:08.123Z')
/** The one date the vendored builders stamp on every file they write (`lib/normalise.js`). */
const builderDate = new Date('2026-01-01T00:00:00Z')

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

it('gives the same bytes whenever the deck is built', async () => {
  vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
  const clocks = ['2026-12-06T10:00:01Z', '2026-12-06T10:00:06Z', '2027-07-19T23:59:58Z']
  const decks = []
  for (const clock of clocks) decks.push(await at(clock, () => buildDeck(spec, bundle, lesson)))
  expect(new Set(decks.map(sha256)).size).toBe(1)
}, 60_000)

it("keeps the builder's own file: one fixed date, the IDs as Keywords, one ZIP date", async () => {
  vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
  // Since upstream 01f16241 the builder stamps these itself (lib/normalise.js), so Lesson3 no
  // longer re-zips the file with the version's date (issue 712).
  const deck = await at('2026-12-06T19:18:27.900Z', () => buildDeck(spec, bundle, lesson))
  const { pptx } = await at('2027-07-19T23:59:58Z', () => buildDeckWithReport(spec, bundle, lesson))
  expect(pptx!.equals(deck)).toBe(true)

  const deckParts = await parts(deck)
  const core = deckParts.get('docProps/core.xml')!.toString()
  expect(core.match(/<dcterms:(?:created|modified)[^>]*>[^<]*</g)).toEqual([
    '<dcterms:created xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z<',
    '<dcterms:modified xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z<',
  ])
  const ids = `${bundle.META.unitId} ${bundle.LESSONS[lesson - 1]!.lessonId}`
  expect(core).toContain(`<cp:keywords>${ids}</cp:keywords>`)

  const entries = zipEntries(deck)
  expect(entries.length).toBe(deckParts.size)
  expect(entries).toEqual(
    entries.map(({ name, method }) => ({ name, method, ...dosStamp(builderDate) })),
  )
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

  // The aids builder runs in its own process on the real clock; it fixes its documents' dates
  // itself, and the wrapper dates the outer ZIP and the figures PDF with the version.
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

  // build_aids.js stamps its own documents with the builders' one fixed date (issue 712).
  const fixed = dosStamp(builderDate)
  const zip = await JSZip.loadAsync(first)
  for (const { name } of outer.filter(({ name }) => name.endsWith('.docx'))) {
    const docx = await zip.file(name)!.async('nodebuffer')
    expect(
      zipEntries(docx).every(({ time, date }) => time === fixed.time && date === fixed.date),
    ).toBe(true)
    const core = await (await JSZip.loadAsync(docx)).file('docProps/core.xml')!.async('string')
    expect(core.match(/<dcterms:(created|modified)[^>]*>[^<]*</g)).toEqual([
      '<dcterms:created xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z<',
      '<dcterms:modified xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z<',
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
