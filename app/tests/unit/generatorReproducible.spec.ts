/**
 * Issue 714 (coordination #30): the same plan gives the same lesson-plan Word bytes on every build.
 * Every DOCX goes through upstream's `normaliseOfficeZip` (vendor/lib/normalise.js), exactly as
 * upstream's `build_docs.js` writes them: hyperlink ids `rIdH1…`, and 2026-01-01T00:00:00Z in
 * docProps/core.xml and on every ZIP entry. These run the REAL vendored generator.
 */
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'

import JSZip from 'jszip'
import { afterEach, describe, expect, it, vi } from 'vitest'

import rawBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { bundleToAresData } from '../../src/generator/adapter'
import { generateBundleDocx, type AresDataObject } from '../../src/generator/index'
import { withParenthesizedProseLinks } from '../../src/generator/proseLinks'
import { rawToBundle } from '../../src/ingest/toBundle'
import type { LessonBundleVersion } from '../../src/payload-types'

const require = createRequire(import.meta.url)
const { buildSoW, buildFinalExplanation } = require('../../src/generator/vendor/lib/build_docs.js')
const { Packer } = require('docx') as { Packer: { toBuffer: (doc: unknown) => Promise<Buffer> } }

const FIXED = '2026-01-01T00:00:00Z'
const RANDOM_ID = /^rId[A-Za-z0-9_-]{12,}$/
const PROSE = {
  overview: 'https://example.org/overview?a=1&b=2',
  framework: 'https://example.org/framework',
  instructions: 'https://example.org/instructions',
  exemplar: 'https://example.org/exemplar-teacher-only',
}

/** The pilot Biology plan (stored resource links in every lesson), plus prose links in four fields. */
function plan(): AresDataObject {
  const raw = structuredClone(rawBundle)
  const first = raw.LESSONS[0]!
  first.overview += ` Read more (${PROSE.overview}).`
  first.framework[0]!.learnerExperience += ` See (${PROSE.framework}).`
  raw.FINAL_EXPLANATION.instructions += ` Guide (${PROSE.instructions}).`
  raw.FINAL_EXPLANATION.sections[0]!.exemplar += ` Source (${PROSE.exemplar}).`
  return bundleToAresData(rawToBundle(raw) as unknown as LessonBundleVersion)
}

afterEach(() => vi.useRealTimers())

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** Build at a given wall-clock time, so a build-time date would show in the bytes. */
async function at<T>(clock: string, build: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(clock))
  try {
    return await build()
  } finally {
    vi.useRealTimers()
  }
}

/** Every local ZIP entry's name and DOS time and date, in ZIP order. */
function zipEntries(bytes: Buffer) {
  const entries: { name: string; time: number; date: number }[] = []
  let offset = 0
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const nameLength = bytes.readUInt16LE(offset + 26)
    const start = offset + 30
    entries.push({
      name: bytes.toString('utf8', start, start + nameLength),
      time: bytes.readUInt16LE(offset + 10),
      date: bytes.readUInt16LE(offset + 12),
    })
    offset = start + nameLength + bytes.readUInt16LE(offset + 28) + bytes.readUInt32LE(offset + 18)
  }
  return entries
}

/** A date as JSZip writes it into a ZIP entry (DOS time and date, from the UTC fields). */
function dosStamp(date: Date) {
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    date:
      ((date.getUTCFullYear() - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  }
}

const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1]

/** Each part's relationships: id → { target, external }. */
async function relationships(zip: JSZip, part: string) {
  const slash = part.lastIndexOf('/')
  const relsName = `${part.slice(0, slash)}/_rels/${part.slice(slash + 1)}.rels`
  const rels = (await zip.file(relsName)?.async('string')) ?? ''
  return new Map(
    [...rels.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => [
      attr(tag, 'Id')!,
      { target: attr(tag, 'Target')!, external: attr(tag, 'TargetMode') === 'External' },
    ]),
  )
}

/** The visible text and resolved target of every hyperlink in a part, in document order. */
async function hyperlinks(zip: JSZip, part: string) {
  const xml = await zip.file(part)!.async('string')
  const rels = await relationships(zip, part)
  return [...xml.matchAll(/<w:hyperlink\b([^>]*)>([\s\S]*?)<\/w:hyperlink>/g)].map(
    ([, a, body]) => {
      const id = attr(a!, 'r:id')!
      return {
        id,
        text: [...body!.matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(''),
        target: rels.get(id)?.target,
      }
    },
  )
}

/** The structural checks for one normalised .docx; returns its document hyperlinks. */
async function expectNormalised(name: string, bytes: Buffer) {
  const zip = await JSZip.loadAsync(bytes)
  const core = await zip.file('docProps/core.xml')!.async('string')
  expect(core.match(/<dcterms:(?:created|modified)[^>]*>[^<]*</g), name).toEqual([
    `<dcterms:created xsi:type="dcterms:W3CDTF">${FIXED}<`,
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${FIXED}<`,
  ])

  const stamp = dosStamp(new Date(FIXED))
  const entries = zipEntries(bytes)
  expect(entries.length, name).toBe(Object.keys(zip.files).length)
  expect(entries, name).toEqual(entries.map(({ name: n }) => ({ name: n, ...stamp })))

  for (const relsName of Object.keys(zip.files).filter((n) => n.endsWith('.rels'))) {
    const part = relsName.replace(/_rels\/([^/]+)\.rels$/, '$1')
    const rels = await relationships(zip, part)
    for (const id of rels.keys()) expect(id, `${name} ${relsName}`).not.toMatch(RANDOM_ID)
    // Hyperlinks (the only external relationships here) are rIdH1…rIdHn, in order.
    const external = [...rels].filter(([, r]) => r.external).map(([id]) => id)
    expect(external, `${name} ${relsName}`).toEqual(external.map((_, i) => `rIdH${i + 1}`))
    // Every r:id the part uses points at a relationship that exists.
    const xml = (await zip.file(part)?.async('string')) ?? ''
    for (const [, id] of xml.matchAll(/\br:id="([^"]+)"/g)) {
      expect(rels.has(id!), `${name} ${part} uses ${id}`).toBe(true)
    }
  }
  return hyperlinks(zip, 'word/document.xml')
}

describe('lesson-plan Word files are the same bytes on every build (issue 714)', () => {
  it('every deliverable: two builds a day apart give identical bytes, fixed dates and stable ids', async () => {
    const first = await at('2026-12-11T09:00:01Z', () => generateBundleDocx(plan()))
    const second = await at('2026-12-12T17:30:59Z', () => generateBundleDocx(plan()))
    const names = Object.keys(first) as (keyof typeof first)[]
    expect(names).toHaveLength(6)
    for (const name of names) {
      expect(first[name], name).not.toBeNull()
      expect(sha256(second[name]!), name).toBe(sha256(first[name]!))
      await expectNormalised(name, first[name]!)
    }

    // The lesson sequence has the resource links, the prose links and the attribution link.
    const links = await hyperlinks(await JSZip.loadAsync(first.lessonSequence), 'word/document.xml')
    expect(links.map((l) => l.id)).toEqual(links.map((_, i) => `rIdH${i + 1}`))
    const targets = links.map((l) => l.target)
    expect(targets).toEqual(expect.arrayContaining([PROSE.overview.replace('&', '&amp;')]))
    expect(targets).toContain(PROSE.framework)
    const resourceUrls = rawBundle.LESSONS.flatMap((l) =>
      Object.values(l.resourceLinks).flatMap((slot) =>
        [slot.video?.direct_url, slot.reading?.direct_url].filter(Boolean),
      ),
    )
    expect(resourceUrls.length).toBeGreaterThan(10)
    for (const url of resourceUrls) expect(targets).toContain(url!.replace(/&/g, '&amp;'))
  }, 60_000)

  it('renaming the ids keeps every link on its own target (lesson sequence and teacher key)', async () => {
    // Build the same documents without the normaliser: the docx package's random ids.
    const data = withParenthesizedProseLinks(plan())
    const raw = {
      lessonSequence: await Packer.toBuffer(await buildSoW(data.META, data.UNIT, data.LESSONS)),
      teacherKey: await Packer.toBuffer(
        await buildFinalExplanation(data.META, data.FINAL_EXPLANATION, 'teacher'),
      ),
    }
    const built = await generateBundleDocx(plan())
    for (const name of ['lessonSequence', 'teacherKey'] as const) {
      const before = await hyperlinks(await JSZip.loadAsync(raw[name]), 'word/document.xml')
      expect(
        before.some((l) => RANDOM_ID.test(l.id)),
        name,
      ).toBe(true)
      const after = await expectNormalised(name, built[name]!)
      const pairs = (ls: typeof before) => ls.map(({ text, target }) => ({ text, target }))
      expect(pairs(after), name).toEqual(pairs(before))
      expect(
        after.every((l) => l.target),
        name,
      ).toBe(true)
    }
  }, 60_000)

  it('the Final Explanation teacher key: identical bytes, and its own prose links are stable', async () => {
    const one = await at('2026-12-11T09:00:01Z', () => generateBundleDocx(plan()))
    const two = await at('2027-03-01T00:00:03Z', () => generateBundleDocx(plan()))
    expect(sha256(two.teacherKey!)).toBe(sha256(one.teacherKey!))
    expect(sha256(two.teacherKey!)).not.toBe(sha256(one.finalExplanation!))
    const links = await expectNormalised('teacherKey', one.teacherKey!)
    expect(links.map((l) => l.target)).toEqual(
      expect.arrayContaining([PROSE.instructions, PROSE.exemplar]),
    )
    // The exemplar link is teacher-only: the student document has one link fewer.
    const student = await expectNormalised('finalExplanation', one.finalExplanation!)
    expect(student.map((l) => l.target)).not.toContain(PROSE.exemplar)
    expect(student.map((l) => l.target)).toContain(PROSE.instructions)
  }, 60_000)

  it('without the normaliser the same plan would not give the same bytes', async () => {
    const data = withParenthesizedProseLinks(plan())
    const build = async () => Packer.toBuffer(await buildSoW(data.META, data.UNIT, data.LESSONS))
    const a = await at('2026-12-11T09:00:01Z', build)
    const b = await at('2026-12-12T17:30:59Z', build)
    expect(sha256(a)).not.toBe(sha256(b))
  }, 60_000)
})
