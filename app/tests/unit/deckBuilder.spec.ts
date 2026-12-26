import Ajv from 'ajv'
import { JSDOM } from 'jsdom'
import JSZip from 'jszip'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'

import { buildDeck } from '../../src/decks'
import { deckSpecErrors, deckSpecSchema } from '../../src/decks/spec'
import { readDeckSpec, storeDeckSpec } from '../../src/decks/storage'
import rawBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import manifest from '../../src/decks/vendor/fixtures/L1.manifest.json'
import rawPilotSpec from '../../src/decks/vendor/fixtures/L1.spec.json'
import lessonNineSpec from '../../src/decks/vendor/fixtures/L9.spec.json'
import { attributionText } from '../helpers/attributionText'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const spec = pilotDeckSpec()
// The builder refuses lesson data without ARES IDs (issue 712).
const bundle = withAresIds(rawBundle)

afterEach(() => vi.unstubAllEnvs())

it('validates the merged pilot spec against the upstream authoring schema', () => {
  const validate = new Ajv({ allErrors: true }).compile(deckSpecSchema)
  expect(validate(spec), JSON.stringify(validate.errors)).toBe(true)
  expect(deckSpecErrors(spec)).toEqual([])
  expect(deckSpecErrors({ ...spec, so_far: '' })).toEqual([])
  expect(readDeckSpec(storeDeckSpec(spec))).toEqual(spec)
})

it('requires big ideas and a topic for each check-for-understanding stop', () => {
  expect(deckSpecErrors(lessonNineSpec)).toEqual([])
  expect(readDeckSpec(storeDeckSpec(lessonNineSpec))).toEqual(lessonNineSpec)
  expect(deckSpecErrors(rawPilotSpec)).toContain('glance.big_ideas: required field missing')

  const slides = rawPilotSpec.slides
  expect(deckSpecErrors({ ...spec, slides })).toEqual(
    slides.flatMap((slide, index) =>
      slide.check_for_understanding ? [`slides[${index}].cfu_about: required field missing`] : [],
    ),
  )
})

it('renders the big idea and stop topic at a glance and one STOP banner in Lesson 9', async () => {
  vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
  const deck = await JSZip.loadAsync(await buildDeck(lessonNineSpec, bundle, 9))
  const files = deck.file(/^ppt\/slides\/slide\d+\.xml$/)
  const { window } = new JSDOM()
  try {
    const parser = new window.DOMParser()
    const slideTexts = await Promise.all(
      files.map(async (file) => {
        const slide = parser.parseFromString(await file.async('string'), 'application/xml')
        return Array.from(slide.getElementsByTagName('a:t'), (node) => node.textContent ?? '')
      }),
    )
    const glance = slideTexts.find((text) => text.includes('Lesson 9 at a glance'))
    const stop = lessonNineSpec.slides.find((slide) => slide.check_for_understanding)!
    expect(glance).toEqual(
      expect.arrayContaining([
        expect.stringContaining(lessonNineSpec.glance.big_ideas[0]!),
        'Where the stops are',
        expect.stringContaining(stop.cfu_about!),
      ]),
    )
    expect(
      slideTexts.filter((text) => text.includes('STOP – CHECK FOR UNDERSTANDING')),
    ).toHaveLength(1)
  } finally {
    window.close()
  }
}, 20_000)

it('validates nested fields and quiz links before accepting a deck', () => {
  const first = spec.slides[0]
  expect(deckSpecErrors({ ...spec, slides: [{ ...first, minutes: '4', phase: 'intro' }] })).toEqual(
    expect.arrayContaining([
      expect.stringContaining('.minutes'),
      expect.stringContaining('.phase'),
    ]),
  )
  expect(deckSpecErrors({ ...spec, slides: [{ ...first, quiz_links: ['file:///test'] }] })).toEqual(
    ['slides[0].quiz_links: use only HTTP or HTTPS links'],
  )
  expect(
    deckSpecErrors({
      ...spec,
      slides: [{ ...first, quiz_links: ['https://quiz.example/lesson1'] }],
    }),
  ).toEqual([])
})

it('renders the pilot slide count and titles in order with placeholder art', async () => {
  vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
  const lessonNumber = manifest.lesson
  const deck = await JSZip.loadAsync(await buildDeck(spec, bundle, lessonNumber))
  const files = deck.file(/^ppt\/slides\/slide\d+\.xml$/)
  const titles = [
    spec.lesson_title_short,
    'How these lessons work: one routine, five phases',
    `Lesson ${lessonNumber} at a glance`,
    `ARES resources for Lesson ${lessonNumber}`,
    'Where we are in the unit',
    'By the end of this lesson you can…',
    // Since upstream cd13c577 a check-for-understanding slide uses one fixed STOP layout in place of
    // its title, so the old-style pilot spec (seven CFU flags) shows the banner on those slides.
    // Since 01f16241 that banner is the first part of the two-part template, with an en dash.
    ...spec.slides.map(({ title, check_for_understanding }) =>
      check_for_understanding ? 'STOP – CHECK FOR UNDERSTANDING' : title,
    ),
    `Summary Table: Lesson ${lessonNumber}`,
  ]
  expect(files).toHaveLength(manifest.slideCount)
  expect(files).toHaveLength(titles.length)

  const { window } = new JSDOM()
  try {
    const parser = new window.DOMParser()
    for (const [index, title] of titles.entries()) {
      const xml = await deck.file(`ppt/slides/slide${index + 1}.xml`)!.async('string')
      const slide = parser.parseFromString(xml, 'application/xml')
      const text = Array.from(slide.getElementsByTagName('a:t'), (node) => node.textContent)
      expect(text, `Slide ${index + 1}`).toContain(title)
      // Since upstream 163af651 the placeholder draws no emoji icon (icons are off by default), so
      // it carries only its text label. The alt text travels with real art: see the next test.
      if (index === 0) expect(text).toContain(`[illustration: ${spec.hero.art_id}]`)
    }
  } finally {
    window.close()
  }
}, 20_000)

it.each([false, true])(
  'links credits only on the title and last shown slide (hidden summary: %s)',
  async (hidden) => {
    vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
    const resource = bundle.LESSONS[6]!.resourceLinks.dqb.video
    const plan = structuredClone(bundle)
    const lessonNumber = manifest.lesson
    plan.LESSONS[lessonNumber - 1]!.resourceLinks.dqb.video = resource
    const data = { ...spec, summary: { ...spec.summary, teacher_only: hidden } }
    const deck = await JSZip.loadAsync(await buildDeck(data, plan, lessonNumber))
    const { window } = new JSDOM()
    try {
      const parser = new window.DOMParser()
      const readXml = async (path: string) =>
        parser.parseFromString(await deck.file(path)!.async('string'), 'application/xml')
      const textOf = (node: Element) =>
        Array.from(node.getElementsByTagName('a:t'), (run) => run.textContent).join('')
      const credits = [
        ['SeaVuria', 'https://www.seavuria.org/'],
        ['ARES Education', 'https://areseducation.org/'],
      ] as const
      const { mode, footer: line } = attributionText()
      const lines = mode === 'draft' ? line.split(/ · (?=© )/) : [line]
      for (let number = 1; number <= manifest.slideCount; number++) {
        const slide = await readXml(`ppt/slides/slide${number}.xml`)
        const rels = await readXml(`ppt/slides/_rels/slide${number}.xml.rels`)
        const targets = new Map(
          Array.from(rels.getElementsByTagName('Relationship'), (rel) => [
            rel.getAttribute('Id'),
            rel.getAttribute('Target'),
          ]),
        )
        const footers = Array.from(slide.getElementsByTagName('p:sp')).filter(
          (sp) =>
            sp.getElementsByTagName('p:cNvPr')[0]?.getAttribute('name') === 'File attribution',
        )
        const alt = Array.from(slide.getElementsByTagName('p:pic'), (pic) =>
          pic.getElementsByTagName('p:cNvPr')[0]?.getAttribute('descr'),
        )
        expect(alt).toEqual(expect.arrayContaining(['ARES Education logo', 'SeaVuria logo']))
        if (number === manifest.slideCount) {
          expect(slide.documentElement.getAttribute('show') === '0').toBe(hidden)
        }
        const credited = number === 1 || number === manifest.slideCount - Number(hidden)
        expect(footers, `Slide ${number}`).toHaveLength(credited ? 1 : 0)
        const notes = await readXml(`ppt/notesSlides/notesSlide${number}.xml`)
        const notesFooter = Array.from(notes.getElementsByTagName('p:sp')).find(
          (sp) =>
            sp.getElementsByTagName('p:cNvPr')[0]?.getAttribute('name') === 'File attribution',
        )
        expect(Array.from(notesFooter!.getElementsByTagName('a:p'), textOf)).toEqual(lines)
        if (!credited) continue
        const footer = footers[0]!
        const paragraphs = Array.from(footer.getElementsByTagName('a:p'))
        expect(paragraphs.map(textOf)).toEqual(lines)
        if (mode === 'draft') {
          expect(paragraphs[0]!.getElementsByTagName('a:hlinkClick')).toHaveLength(0)
          expect(textOf(paragraphs[1]!)).toMatch(/^© /)
        }
        const runs = Array.from(footer.getElementsByTagName('a:r'))
        const linked = runs.flatMap((run) => {
          const link = run.getElementsByTagName('a:hlinkClick')[0]
          return link ? [[textOf(run), targets.get(link.getAttribute('r:id'))]] : []
        })
        expect(linked).toEqual(credits)
      }

      const resources = textOf((await readXml('ppt/slides/slide4.xml')).documentElement)
      expect(resources).toContain(`ARES resources for Lesson ${lessonNumber}`)
      expect(resources).toContain(resource.title)
      expect(resources).toContain('SeaVuria. ')
      expect(resources).not.toContain('Seavuria. ')
      const resourceRels = await readXml('ppt/slides/_rels/slide4.xml.rels')
      expect(
        Array.from(resourceRels.getElementsByTagName('Relationship'), (rel) =>
          rel.getAttribute('Target'),
        ),
      ).toContain(resource.direct_url)
    } finally {
      window.close()
    }
  },
  20_000,
)

it('places uploaded art on the title slide with the spec alt text', async () => {
  vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
  const png = await sharp({
    create: { width: 8, height: 8, channels: 3, background: '#88aa66' },
  })
    .png()
    .toBuffer()
  const art = new Map([[spec.hero.art_id, png]])
  const deck = await JSZip.loadAsync(await buildDeck(spec, bundle, manifest.lesson, art))
  const xml = await deck.file('ppt/slides/slide1.xml')!.async('string')
  const { window } = new JSDOM()
  try {
    const slide = new window.DOMParser().parseFromString(xml, 'application/xml')
    const text = Array.from(slide.getElementsByTagName('a:t'), (node) => node.textContent)
    expect(text).not.toContain(`[illustration: ${spec.hero.art_id}]`)
    const altText = Array.from(slide.getElementsByTagName('p:pic'), (pic) =>
      pic.getElementsByTagName('p:cNvPr')[0]?.getAttribute('descr'),
    )
    expect(altText).toContain(spec.hero.alt)
  } finally {
    window.close()
  }
}, 20_000)
