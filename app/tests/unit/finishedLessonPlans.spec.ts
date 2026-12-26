/**
 * Issue 1284: Mark's finished lesson plan code (upstream 59481c4a) with the plans Content Manager
 * stores. `documentIdsUpstream.spec.ts` pins his exact bytes; these cover what that plan does not hold.
 */
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'

import sample from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'
import nextConfig from '../../next.config'
import { bundleToAresData } from '../../src/generator/adapter'
import related from '../../src/generator/config/related_topic_links.json'
import { generateBundleDocx, generateLessonSequenceDocx } from '../../src/generator/index'
import { rawToBundle } from '../../src/ingest/toBundle'
import type { LessonBundleVersion } from '../../src/payload-types'
import { xmlText } from '../helpers/attributionText'

type Resource = Record<string, unknown> | null
type Sample = Omit<typeof sample, 'LESSONS'> & {
  LESSONS: (Omit<(typeof sample.LESSONS)[number], 'lessonId' | 'resourceLinks'> & {
    lessonId?: string
    resourceLinks: Record<string, { video: Resource; reading: Resource }>
  })[]
}

/** The generator's data for a stored plan: Mark's sample unit, changed by `edit`. */
function plan(edit: (raw: Sample) => void = () => {}) {
  const raw = structuredClone(sample) as unknown as Sample
  edit(raw)
  return bundleToAresData(rawToBundle(raw) as unknown as LessonBundleVersion)
}

async function xmlOf(docx: Buffer | null) {
  const zip = await JSZip.loadAsync(docx!)
  return zip.file('word/document.xml')!.async('string')
}

const video = (more: object) => ({
  title: 'A video',
  source: 'ARES',
  content_type: 'video',
  direct_url: 'http://ares.local/modules/a.mp4',
  search_url: 'http://ares.local/modules/search',
  search_terms: '',
  exact_search_url: 'http://ares.local/modules/exact',
  has_transcript: false,
  tier: 0,
  ...more,
})

/** A Lesson Sequence whose first lesson has this video in its Driving Question Board phase. */
async function withVideo(more: object, lessonId?: string) {
  const docx = await generateLessonSequenceDocx(
    plan(({ LESSONS }) => {
      LESSONS.splice(1)
      LESSONS[0]!.lessonId = lessonId
      LESSONS[0]!.resourceLinks.dqb!.video = video(more)
    }),
  )
  const rels = await (
    await JSZip.loadAsync(docx)
  )
    .file('word/_rels/document.xml.rels')!
    .async('string')
  return { xml: await xmlOf(docx), rels }
}

describe('rows that may break over two pages', () => {
  const build = (filePrefix: string) =>
    generateBundleDocx(plan(({ META }) => void (META.filePrefix = filePrefix)))

  it('are every row of the Lesson Sequence on Mark’s list, and of no other file', async () => {
    const listed = await build('Mathematics_Linear_Motion')
    const lessonSequence = await xmlOf(listed.lessonSequence)
    expect(lessonSequence).not.toContain('w:cantSplit')
    expect(lessonSequence).toContain('📹') // no character was cut in two on the way
    expect(await xmlOf(listed.teacherKey)).toContain('<w:cantSplit/>')

    const other = await xmlOf((await build('Mathematics_Vectors')).lessonSequence)
    expect(other).toContain('<w:cantSplit/>')
    expect(other.replaceAll('<w:cantSplit/>', '')).toBe(lessonSequence)
  }, 60_000)
})

describe('resource links', () => {
  it.each([
    [
      'prints an ARES address in its agreed form',
      'http://192.168.1.5/modules/x.pdf',
      'http://ares.local/modules/x.pdf',
    ],
    [
      'keeps an ARES address without an agreed form',
      'http://ares.local/www2/old.php',
      'http://ares.local/www2/old.php',
    ],
    ['keeps another site’s address', 'https://example.org/x', 'https://example.org/x'],
    ['skips an unsafe address', 'javascript:alert(1)', 'http://ares.local/modules/exact'],
  ])('%s', async (_, direct_url, printed) => {
    const { xml, rels } = await withVideo({ direct_url })
    const id = /<w:hyperlink [^>]*r:id="([^"]+)"[^>]*>(?:(?!<\/w:hyperlink>).)*A video</.exec(
      xml,
    )![1]
    const link = rels.match(/<Relationship [^>]*>/g)!.find((rel) => rel.includes(`Id="${id}"`))
    expect(link).toContain(`Target="${printed}"`)
    expect(rels).not.toContain('javascript:')
  })

  it('spells the organisation SeaVuria', async () => {
    const { xml } = await withVideo({ source: 'Seavuria' })
    expect(xml).toContain('Source: SeaVuria')
    expect(xml).not.toContain('Seavuria')
  })

  it('keeps the label with the title, and the title in one piece', async () => {
    const { xml } = await withVideo({})
    const layoutOf = (text: string) =>
      xml.match(/<w:p>.*?<\/w:p>/gs)!.find((p) => xmlText(p) === text)
    expect(layoutOf('📹 VIDEO:')).toContain('<w:keepNext/>')
    expect(layoutOf('A video')).toContain('<w:keepLines/>')
  })

  const NOTE = 'Related topic: not an exact match for this lesson.'
  const lessonId = 'ARES-L-07DQCPJY'
  const title = related[lessonId]['dqb.video']
  it.each([
    ['the rated link', { title }, lessonId, 1],
    ['another title in the same place', { title: 'A newer video' }, lessonId, 0],
    ['the same title in another lesson', { title }, 'ARES-L-00000001', 0],
    ['a stored plan without lesson IDs', { title }, undefined, 0],
  ])('prints the Related topic note for the right link: %s', async (_, more, id, notes) => {
    expect((await withVideo(more, id)).xml.split(NOTE)).toHaveLength(notes + 1)
  })
})

it('makes all six files of a stored plan without any IDs', async () => {
  const files = await generateBundleDocx(
    plan(({ META, LESSONS }) => {
      Object.assign(META, { unitId: undefined, documents: undefined })
      for (const lesson of LESSONS) delete lesson.lessonId
    }),
  )
  expect(Object.values(files).filter(Buffer.isBuffer)).toHaveLength(6)
}, 60_000)

it('leaves broken characters out of all six files, and nothing else', async () => {
  const withText = (text: string) =>
    generateBundleDocx(
      plan(({ META, LESSONS, FINAL_EXPLANATION, SUMMARY_TABLE }) => {
        META.substrand_name = text
        LESSONS[0]!.overview = text
        LESSONS[0]!.summaryTablePrompt.observed = text
        FINAL_EXPLANATION.instructions = text
        FINAL_EXPLANATION.sections[0]!.exemplar = text
        SUMMARY_TABLE.lessons[0]!.observed = text
      }),
    )
  // U+FFFD, and half of an emoji, which turns into U+FFFD when the file is written.
  const broken = await withText('Indices \uFFFD🌍\uD83D 2³')
  expect(broken).toEqual(await withText('Indices 🌍 2³'))
  expect(await xmlOf(broken.lessonSequence)).toContain('🌍')
}, 60_000)

it('a diagram typed with characters does not stop a download', async () => {
  // Upstream's `checkModule` refuses this text (typed_drawing.js). Lesson3 never calls it.
  const files = await generateBundleDocx(
    plan(({ LESSONS }) => void (LESSONS[0]!.overview = '+-----+\n|  x  |\n+-----+')),
  )
  expect(xmlText(await xmlOf(files.lessonSequence))).toContain('+-----+')
}, 60_000)

it('the production build can find the config file typed_drawing.js asks for', () => {
  expect(nextConfig.turbopack?.resolveAlias).toHaveProperty([
    '/ROOT/src/generator/config/typed_drawings.json',
  ])
})
