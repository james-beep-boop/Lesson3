/**
 * `compareDecks` proves a Lesson3 deck matches ARES's from the same inputs. Two builds never match byte for
 * byte (PptxGenJS stamps the build time into docProps/core.xml, and every ZIP entry carries a date), so it
 * compares part contents and ignores only those stamps. These tests build real decks from the pilot spec.
 */
import JSZip from 'jszip'
import sharp from 'sharp'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'

import { buildDeck } from '../../src/decks'
import { compareDecks } from '../../src/decks/compareDecks'
import bundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import manifest from '../../src/decks/vendor/fixtures/L1.manifest.json'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

// Deck builds and whole-deck comparisons take about half a second each; leave room on a busy runner.
vi.setConfig({ testTimeout: 20_000 })

const lesson = manifest.lesson
// The pilot deck has six slides before the spec's own slides, so spec slide i is deck slide i + 7.
const FIRST_SPEC_SLIDE = 7

let base: Buffer
// A few real parts of the pilot deck, for tests that make many comparisons: every comparison parses
// each XML part of both decks, which for the full deck takes a fifth of a second per deck.
let small: Buffer
const SMALL_PARTS = [
  '[Content_Types].xml',
  'ppt/presentation.xml',
  'docProps/core.xml',
  'ppt/slides/slide2.xml',
  'ppt/slides/_rels/slide2.xml.rels',
  'ppt/slides/slide3.xml',
]

async function buildAt(time: string, spec = pilotDeckSpec(), art?: Map<string, Buffer>) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(time))
  try {
    return await buildDeck(spec, bundle, lesson, art)
  } finally {
    vi.useRealTimers()
  }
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

afterEach(() => vi.useRealTimers())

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

it('refuses a ZIP that is not a PowerPoint package', async () => {
  const readme = await new JSZip().file('readme.txt', 'hello').generateAsync({ type: 'nodebuffer' })
  await expect(compareDecks(readme, readme)).rejects.toThrow(
    'deck A is not a PowerPoint file: no [Content_Types].xml or ppt/presentation.xml',
  )
  const wordFile = await new JSZip()
    .file('[Content_Types].xml', '<Types/>')
    .file('word/document.xml', '<w:document xmlns:w="urn:w"/>')
    .generateAsync({ type: 'nodebuffer' })
  await expect(compareDecks(base, wordFile)).rejects.toThrow(
    'deck B is not a PowerPoint file: no ppt/presentation.xml',
  )
})

it('refuses an archive whose checksum does not match its contents', async () => {
  const damaged = Buffer.from(base)
  // Damage the first entry's CRC in its central-directory record and its local header; data intact.
  const centralDirectory = damaged.readUInt32LE(damaged.lastIndexOf('PK\x05\x06') + 16)
  const localHeader = damaged.readUInt32LE(centralDirectory + 42)
  damaged.writeUInt32LE(damaged.readUInt32LE(centralDirectory + 16) ^ 1, centralDirectory + 16)
  damaged.writeUInt32LE(damaged.readUInt32LE(localHeader + 14) ^ 1, localHeader + 14)
  await expect(compareDecks(base, damaged)).rejects.toThrow('deck B is not a PPTX (ZIP) file')
})

it('ignores the stamp only in the created and modified elements themselves', async () => {
  const core = await part(small, 'docProps/core.xml')
  const withCore = (edit: (xml: string) => string) =>
    withParts(small, { 'docProps/core.xml': edit(core) })
  const insert = (extra: string) =>
    withCore((xml) => xml.replace('</dc:title>', `</dc:title>${extra}`))
  const looksLikeStamp = (value: string) =>
    `<dcterms:created xsi:type="dcterms:W3CDTF">${value}</dcterms:created>`
  const coreDiffers = [{ part: 'docProps/core.xml', kind: 'content' }]

  // Stamp-shaped text inside a comment, CDATA section or processing instruction is still compared.
  for (const wrap of [
    (stamp: string) => `<!-- ${stamp} -->`,
    (stamp: string) => `<dc:subject><![CDATA[${stamp}]]></dc:subject>`,
    (stamp: string) => `<?note ${stamp}?>`,
  ]) {
    const draft = await insert(wrap(looksLikeStamp('draft')))
    const approved = await insert(wrap(looksLikeStamp('approved')))
    expect((await compareDecks(draft, approved)).differences).toEqual(coreDiffers)
  }

  // An attribute holding `>` neither hides the attribute nor stops the stamp being ignored.
  const stamped = (type: string, value: string) =>
    withCore((xml) =>
      xml.replace(/<dcterms:created[^>]*>[^<]*</, `<dcterms:created xsi:type="${type}">${value}<`),
    )
  expect(
    (await compareDecks(await stamped('a>b', '2026-01-01'), await stamped('a>b', '2027-02-02')))
      .same,
  ).toBe(true)
  expect(
    (await compareDecks(await stamped('a>b', '2026-01-01'), await stamped('a>c', '2026-01-01')))
      .differences,
  ).toEqual(coreDiffers)
})

it('ignores the stamp in a UTF-16 core.xml, whatever its byte order', async () => {
  const core = await part(small, 'docProps/core.xml')
  const restamped = (xml: string) =>
    xml.replace(/(<dcterms:(created|modified)[^>]*>)[^<]*/g, '$12027-02-02T00:00:00Z')
  const retitled = (xml: string) => xml.replace(/<dc:title>[^<]*</, '<dc:title>Another<')
  const encodings = {
    'UTF-16LE with a byte-order mark': (xml: string) => Buffer.from(`\ufeff${xml}`, 'utf16le'),
    'UTF-16BE with a byte-order mark': (xml: string) =>
      Buffer.from(`\ufeff${xml}`, 'utf16le').swap16(),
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

  // A part that does not survive decoding unchanged is refused, not compared without its last byte.
  const odd = Buffer.concat([Buffer.from(`\ufeff${core}`, 'utf16le'), Buffer.from([0x41])])
  await expect(
    compareDecks(small, await withParts(small, { 'docProps/core.xml': odd })),
  ).rejects.toThrow('deck B: docProps/core.xml is not valid UTF-8 or UTF-16 text')
})

it('ignores the stamp when the end tag has whitespace before its >, and still compares that whitespace', async () => {
  const core = await part(small, 'docProps/core.xml')
  const deck = (space: string, value: string) =>
    withParts(small, {
      'docProps/core.xml': core.replace(
        /(<dcterms:created[^>]*>)[^<]*<\/dcterms:created>/,
        `$1${value}</dcterms:created${space}>`,
      ),
    })
  for (const space of [' ', '\t', '\n  ']) {
    const earlier = await deck(space, '2026-01-01T00:00:00Z')
    const later = await deck(space, '2027-02-02T00:00:00Z')
    expect((await compareDecks(earlier, later)).same, JSON.stringify(space)).toBe(true)
  }
  expect(
    (await compareDecks(await deck(' ', '2026-01-01'), await deck('', '2026-01-01'))).differences,
  ).toEqual([{ part: 'docProps/core.xml', kind: 'content' }])
})

it('refuses a deck whose XML parts cannot be read, even when compared with itself', async () => {
  const presentation = await part(small, 'ppt/presentation.xml')
  const slide = await part(small, 'ppt/slides/slide2.xml')
  const damaged: [string, string | Buffer, string][] = [
    ['ppt/presentation.xml', '', 'ppt/presentation.xml is not well-formed XML'],
    ['ppt/presentation.xml', presentation.slice(0, presentation.length / 2), 'not well-formed'],
    ['ppt/presentation.xml', 'not xml', 'not well-formed'],
    ['ppt/presentation.xml', slide, 'ppt/presentation.xml is not a presentation part (root <sld>)'],
    ['ppt/presentation.xml', Buffer.from([0x3c, 0x61, 0xff, 0x2f, 0x3e]), 'not valid UTF-8'],
    ['[Content_Types].xml', '<Other/>', '[Content_Types].xml is not a Types part'],
    ['ppt/slides/slide2.xml', '', 'ppt/slides/slide2.xml is not well-formed XML'],
    ['ppt/slides/_rels/slide2.xml.rels', '<Relationships', 'slide2.xml.rels is not well-formed'],
  ]
  for (const [name, content, message] of damaged) {
    const bad = await withParts(small, { [name]: content })
    await expect(compareDecks(bad, bad), name).rejects.toThrow(message)
    await expect(compareDecks(small, bad), name).rejects.toThrow(`deck B: ${name}`)
  }
})

it('refuses an archive whose entry names repeat or would be cleaned up into another name', async () => {
  const zip = await JSZip.loadAsync(small)
  const shared = 'ppt/slides/slide2.xml'
  const other = await zip.file('ppt/slides/slide3.xml')!.async('uint8array')
  const withExtra = async (extraName: string, extraFirst: boolean) => {
    const out = new JSZip()
    if (extraFirst) out.file(extraName, other)
    for (const file of Object.values(zip.files)) {
      if (!file.dir) out.file(file.name, await file.async('uint8array'))
    }
    if (!extraFirst) out.file(extraName, other)
    return out.generateAsync({ type: 'nodebuffer' })
  }
  for (const extraName of [
    'ppt/slides//slide2.xml',
    'ppt/./slides/slide2.xml',
    'ppt/x/../slides/slide2.xml',
  ]) {
    for (const extraFirst of [true, false]) {
      await expect(
        compareDecks(small, await withExtra(extraName, extraFirst)),
        extraName,
      ).rejects.toThrow('deck B has entries with repeated or ambiguous names')
    }
  }
  // The same name twice: write a same-length stand-in, then rename it in the archive's headers.
  const standIn = shared.replace('slide2', 'slideX')
  const twice = await withExtra(standIn, true)
  const renamed = Buffer.from(twice.toString('latin1').replaceAll(standIn, shared), 'latin1')
  expect(renamed.indexOf(standIn)).toBe(-1)
  await expect(compareDecks(renamed, small)).rejects.toThrow(
    'deck A has entries with repeated or ambiguous names',
  )
})
