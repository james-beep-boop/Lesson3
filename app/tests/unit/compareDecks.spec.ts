/**
 * `compareDecks` proves a Lesson3 deck matches ARES's from the same inputs. Two builds need not match
 * byte for byte (an older builder stamps the build time into docProps/core.xml, and every ZIP entry
 * carries a date), so it compares part contents and ignores only those stamps. These tests build real
 * decks from the pilot spec.
 */
import JSZip from 'jszip'
import sharp from 'sharp'
import { beforeAll, expect, it, vi } from 'vitest'

import { buildDeck } from '../../src/decks'
import { compareDecks } from '../../src/decks/compareDecks'
import rawBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import manifest from '../../src/decks/vendor/fixtures/L1.manifest.json'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const bundle = withAresIds(rawBundle)

// Deck builds and whole-deck comparisons take about half a second each; leave room on a busy runner.
vi.setConfig({ testTimeout: 20_000 })

const lesson = manifest.lesson
// The pilot deck has six slides before the spec's own slides, so spec slide i is deck slide i + 7.
const FIRST_SPEC_SLIDE = 7

let base: Buffer
// A few real parts of the pilot deck, for tests that rebuild an archive for each case.
let small: Buffer
const SMALL_PARTS = [
  '[Content_Types].xml',
  '_rels/.rels',
  'ppt/presentation.xml',
  'docProps/core.xml',
  'ppt/slides/slide2.xml',
  'ppt/slides/_rels/slide2.xml.rels',
  'ppt/slides/slide3.xml',
]

// The builder now stamps one fixed date (issue 712), but a deck from ARES may still carry the time
// it was built. Restamp the build with `time`, as a build at that moment by such a builder would.
async function buildAt(time: string, spec = pilotDeckSpec(), art?: Map<string, Buffer>) {
  const deck = await JSZip.loadAsync(await buildDeck(spec, bundle, lesson, art))
  const stamp = new Date(time)
  const core = await deck.file('docProps/core.xml')!.async('string')
  const restamped = new JSZip()
  for (const file of Object.values(deck.files)) {
    if (file.dir) continue
    const bytes =
      file.name === 'docProps/core.xml'
        ? core.replaceAll('2026-01-01T00:00:00Z', time.replace(/\.\d+Z$/, 'Z'))
        : await file.async('uint8array')
    restamped.file(file.name, bytes, { date: stamp })
  }
  return restamped.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

async function part(deck: Buffer, name: string) {
  return (await JSZip.loadAsync(deck)).file(name)!.async('string')
}

const png = (background: string) =>
  sharp({ create: { width: 8, height: 8, channels: 3, background } })
    .png()
    .toBuffer()

beforeAll(async () => {
  vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
  base = await buildAt('2026-01-05T08:00:00Z')
  const full = await JSZip.loadAsync(base)
  const zip = new JSZip()
  for (const name of SMALL_PARTS) zip.file(name, await full.file(name)!.async('uint8array'))
  small = await zip.generateAsync({ type: 'nodebuffer' })
}, 30_000)

it('treats the same inputs built at different times as the same deck', async () => {
  const later = await buildAt('2026-06-20T15:30:00Z')
  expect(later.equals(base)).toBe(false)
  expect(await part(later, 'docProps/core.xml')).not.toBe(await part(base, 'docProps/core.xml'))
  expect(await part(later, 'docProps/core.xml')).toContain('2026-06-20T15:30:00Z')

  expect(await compareDecks(base, later)).toEqual({ same: true, differences: [] })
}, 30_000)

it('ignores compression level and entry order', async () => {
  const zip = await JSZip.loadAsync(base)
  const reordered = new JSZip()
  for (const file of Object.values(zip.files).reverse()) {
    if (!file.dir) reordered.file(file.name, await file.async('uint8array'))
  }
  const stored = await reordered.generateAsync({ type: 'nodebuffer', compression: 'STORE' })
  expect(stored.equals(base)).toBe(false)
  expect((await compareDecks(base, stored)).same).toBe(true)
})

it('still compares the rest of docProps/core.xml', async () => {
  const zip = await JSZip.loadAsync(base)
  const core = await zip.file('docProps/core.xml')!.async('string')
  zip.file('docProps/core.xml', core.replace(/<dc:title>[^<]*</, '<dc:title>Another title<'))
  const retitled = await zip.generateAsync({ type: 'nodebuffer' })
  expect(await compareDecks(base, retitled)).toEqual({
    same: false,
    differences: [{ part: 'docProps/core.xml', kind: 'content' }],
  })
})

it('names the slide whose text changed', async () => {
  const spec = pilotDeckSpec()
  spec.slides[2]!.title = 'A different title'
  const result = await compareDecks(base, await buildAt('2026-01-05T08:00:00Z', spec))
  expect(result.same).toBe(false)
  expect(result.differences).toEqual([
    { part: `ppt/slides/slide${FIRST_SPEC_SLIDE + 2}.xml`, kind: 'content', slide: 9 },
  ])
}, 30_000)

it('names the notes part and slide whose speaker note changed', async () => {
  const spec = pilotDeckSpec()
  spec.slides[4]!.notes.do[0] = 'A different instruction for the teacher.'
  const result = await compareDecks(base, await buildAt('2026-01-05T08:00:00Z', spec))
  expect(result.differences).toEqual([
    {
      part: `ppt/notesSlides/notesSlide${FIRST_SPEC_SLIDE + 4}.xml`,
      kind: 'content',
      slide: 11,
    },
  ])
}, 30_000)

it('reports a changed picture under ppt/media/', async () => {
  const artId = pilotDeckSpec().hero.art_id
  const [green, red] = await Promise.all([png('#88aa66'), png('#cc3311')])
  const result = await compareDecks(
    await buildAt('2026-01-05T08:00:00Z', undefined, new Map([[artId, green]])),
    await buildAt('2026-03-05T08:00:00Z', undefined, new Map([[artId, red]])),
  )
  expect(result.same).toBe(false)
  expect(result.differences.length).toBeGreaterThan(0)
  for (const difference of result.differences) {
    expect(difference).toEqual({ part: expect.stringMatching(/^ppt\/media\//), kind: 'content' })
  }
}, 30_000)

it('reports a part present in only one file as missing from the other', async () => {
  const zip = await JSZip.loadAsync(base)
  const removed = 'ppt/slides/slide3.xml'
  zip.remove(removed)
  zip.file('ppt/extra.xml', '<extra/>')
  const changed = await zip.generateAsync({ type: 'nodebuffer' })

  expect((await compareDecks(base, changed)).differences).toEqual([
    { part: 'ppt/extra.xml', kind: 'missing-in-a' },
    { part: removed, kind: 'missing-in-b', slide: 3 },
  ])
  expect((await compareDecks(changed, base)).differences).toEqual([
    { part: 'ppt/extra.xml', kind: 'missing-in-b' },
    { part: removed, kind: 'missing-in-a', slide: 3 },
  ])
})

it('refuses a file that is not a presentation', async () => {
  await expect(compareDecks(base, Buffer.from('not a zip'))).rejects.toThrow(
    'deck B is not a PPTX (ZIP) file',
  )
})

async function withParts(deck: Buffer, parts: Record<string, string | Buffer>) {
  const zip = await JSZip.loadAsync(deck)
  for (const [name, content] of Object.entries(parts)) zip.file(name, content)
  return zip.generateAsync({ type: 'nodebuffer' })
}

it('compares whatever parts JSZip reads, reporting a missing or damaged part as a difference', async () => {
  const without = async (name: string) => {
    const zip = await JSZip.loadAsync(small)
    zip.remove(name)
    return zip.generateAsync({ type: 'nodebuffer' })
  }
  for (const name of ['_rels/.rels', '[Content_Types].xml', 'ppt/presentation.xml']) {
    const missing = await without(name)
    expect((await compareDecks(small, missing)).differences, name).toEqual([
      { part: name, kind: 'missing-in-b' },
    ])
    expect((await compareDecks(missing, missing)).same, name).toBe(true)
  }
  for (const content of ['', 'not xml', '<a', '<parsererror>example text</parsererror>']) {
    const changed = await withParts(small, { 'ppt/presentation.xml': content })
    expect((await compareDecks(small, changed)).differences, content).toEqual([
      { part: 'ppt/presentation.xml', kind: 'content' },
    ])
    expect((await compareDecks(changed, changed)).same, content).toBe(true)
  }
  // A ZIP with no PowerPoint parts at all is still a readable archive.
  const readme = await new JSZip().file('readme.txt', 'hello').generateAsync({ type: 'nodebuffer' })
  expect(await compareDecks(readme, readme)).toEqual({ same: true, differences: [] })
})

it('compares the parts JSZip exposes, however the archive spells their names', async () => {
  const zip = await JSZip.loadAsync(small)
  const respelled = async (from: string, to: string) => {
    const out = new JSZip()
    for (const file of Object.values(zip.files)) {
      if (!file.dir) out.file(file.name === from ? to : file.name, await file.async('uint8array'))
    }
    return out.generateAsync({ type: 'nodebuffer' })
  }
  for (const name of [
    'ppt/slides/./slide2.xml',
    'ppt/slides//slide2.xml',
    'ppt/x/../slides/slide2.xml',
  ]) {
    const deck = await respelled('ppt/slides/slide2.xml', name)
    expect(deck.includes(name), name).toBe(true)
    expect(await compareDecks(small, deck), name).toEqual({ same: true, differences: [] })
  }
})

/** Rewrite an archive's end records as ZIP64, with 0xffff / 0xffffffff in the old fields. */
function asZip64(zip: Buffer): Buffer {
  const end = zip.lastIndexOf('PK\x05\x06')
  const entries = BigInt(zip.readUInt16LE(end + 10))
  const record = Buffer.alloc(56)
  record.writeUInt32LE(0x06064b50, 0)
  record.writeBigUInt64LE(44n, 4)
  record.writeUInt16LE(45, 12)
  record.writeUInt16LE(45, 14)
  record.writeBigUInt64LE(entries, 24)
  record.writeBigUInt64LE(entries, 32)
  record.writeBigUInt64LE(BigInt(zip.readUInt32LE(end + 12)), 40)
  record.writeBigUInt64LE(BigInt(zip.readUInt32LE(end + 16)), 48)
  const locator = Buffer.alloc(20)
  locator.writeUInt32LE(0x07064b50, 0)
  locator.writeBigUInt64LE(BigInt(end), 8)
  locator.writeUInt32LE(1, 16)
  const legacy = Buffer.alloc(22)
  legacy.writeUInt32LE(0x06054b50, 0)
  legacy.writeUInt16LE(0xffff, 8)
  legacy.writeUInt16LE(0xffff, 10)
  legacy.writeUInt32LE(0xffffffff, 12)
  legacy.writeUInt32LE(0xffffffff, 16)
  return Buffer.concat([zip.subarray(0, end), record, locator, legacy])
}

it('reads a ZIP64 package', async () => {
  for (const deck of [small, base]) {
    expect(await compareDecks(deck, asZip64(deck))).toEqual({ same: true, differences: [] })
  }
})

it('compares the parts of an archive whose checksums are wrong but whose data is intact', async () => {
  const damaged = Buffer.from(base)
  const centralDirectory = damaged.readUInt32LE(damaged.lastIndexOf('PK\x05\x06') + 16)
  const localHeader = damaged.readUInt32LE(centralDirectory + 42)
  damaged.writeUInt32LE(damaged.readUInt32LE(centralDirectory + 16) ^ 1, centralDirectory + 16)
  damaged.writeUInt32LE(damaged.readUInt32LE(localHeader + 14) ^ 1, localHeader + 14)
  expect(await compareDecks(base, damaged)).toEqual({ same: true, differences: [] })
})

it('ignores the stamp only in the created and modified elements themselves', async () => {
  const core = await part(small, 'docProps/core.xml')
  const insert = (extra: string) =>
    withParts(small, {
      'docProps/core.xml': core.replace('</dc:title>', `</dc:title>${extra}`),
    })
  const looksLikeStamp = (value: string) =>
    `<dcterms:created xsi:type="dcterms:W3CDTF">${value}</dcterms:created>`
  // Stamp-shaped text inside a comment, CDATA section or processing instruction is still compared.
  for (const wrap of [
    (stamp: string) => `<!-- ${stamp} -->`,
    (stamp: string) => `<dc:subject><![CDATA[${stamp}]]></dc:subject>`,
    (stamp: string) => `<?note ${stamp}?>`,
  ]) {
    const draft = await insert(wrap(looksLikeStamp('draft')))
    const approved = await insert(wrap(looksLikeStamp('approved')))
    expect((await compareDecks(draft, approved)).differences).toEqual([
      { part: 'docProps/core.xml', kind: 'content' },
    ])
  }
})

it('ignores only the stamp form PptxGenJS writes; any other form is compared byte for byte', async () => {
  const core = await part(small, 'docProps/core.xml')
  const DCTERMS = 'xmlns:dcterms="http://purl.org/dc/terms/"'
  const stampValue = /(<dcterms:created[^>]*>)[^<]*(<\/dcterms:created>)/
  // The exact form: only the value changes, so the parts are the same.
  const exact = (date: string) => core.replace(stampValue, `$1${date}$2`)
  const otherForms: Record<string, (date: string) => string> = {
    'another xsi:type': (date) =>
      core.replace(stampValue, `<dcterms:created xsi:type="xsd:string">${date}$2`),
    'no xsi:type': (date) => core.replace(stampValue, `<dcterms:created>${date}$2`),
    'an extra attribute': (date) =>
      core.replace(stampValue, `<dcterms:created xsi:type="dcterms:W3CDTF" x="1">${date}$2`),
    'whitespace before the end tag >': (date) =>
      core.replace(stampValue, `$1${date}</dcterms:created >`),
    'another prefix bound to dcterms': (date) =>
      core
        .replace(DCTERMS, `${DCTERMS} xmlns:t="http://purl.org/dc/terms/"`)
        .replace(stampValue, `<t:created xsi:type="dcterms:W3CDTF">${date}</t:created>`),
    'a CDATA value': (date) => core.replace(stampValue, `$1<![CDATA[${date}]]>$2`),
    'a comment inside the value': (date) => core.replace(stampValue, `$1${date}<!-- x -->$2`),
  }
  const compare = async (form: (date: string) => string) =>
    compareDecks(
      await withParts(small, { 'docProps/core.xml': form('2026-01-01T00:00:00Z') }),
      await withParts(small, { 'docProps/core.xml': form('2027-02-02T00:00:00Z') }),
    )
  expect((await compare(exact)).same).toBe(true)
  for (const [name, form] of Object.entries(otherForms)) {
    expect((await compare(form)).differences, name).toEqual([
      { part: 'docProps/core.xml', kind: 'content' },
    ])
  }
})

it('ignores the stamp in a UTF-16 core.xml, whatever its byte order', async () => {
  const core = await part(small, 'docProps/core.xml')
  const restamped = (xml: string) =>
    xml.replace(/(<dcterms:(created|modified)[^>]*>)[^<]*/g, '$12027-02-02T00:00:00Z')
  const retitled = (xml: string) => xml.replace(/<dc:title>[^<]*</, '<dc:title>Another<')
  const encodings = {
    'UTF-16LE with a byte-order mark': (xml: string) => Buffer.from(`﻿${xml}`, 'utf16le'),
    'UTF-16BE with a byte-order mark': (xml: string) => Buffer.from(`﻿${xml}`, 'utf16le').swap16(),
    'UTF-16LE without one': (xml: string) => Buffer.from(xml, 'utf16le'),
  }
  for (const [name, encode] of Object.entries(encodings)) {
    const deck = (xml: string) => withParts(small, { 'docProps/core.xml': encode(xml) })
    const original = await deck(core)
    expect((await compareDecks(original, await deck(restamped(core)))).same, name).toBe(true)
    expect((await compareDecks(original, await deck(retitled(core)))).differences, name).toEqual([
      { part: 'docProps/core.xml', kind: 'content' },
    ])
  }

  // A part that does not decode exactly is compared as it is, never without its last byte.
  for (const encode of [
    encodings['UTF-16LE with a byte-order mark'],
    encodings['UTF-16BE with a byte-order mark'],
  ]) {
    const odd = (xml: string) => Buffer.concat([encode(xml), Buffer.from([0x41])])
    const a = await withParts(small, { 'docProps/core.xml': odd(core) })
    const b = await withParts(small, { 'docProps/core.xml': odd(restamped(core)) })
    expect((await compareDecks(a, b)).differences).toEqual([
      { part: 'docProps/core.xml', kind: 'content' },
    ])
    expect((await compareDecks(a, a)).same).toBe(true)
  }
})
