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

const lesson = manifest.lesson
// The pilot deck has six slides before the spec's own slides, so spec slide i is deck slide i + 7.
const FIRST_SPEC_SLIDE = 7

let base: Buffer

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
