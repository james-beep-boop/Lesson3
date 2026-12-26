import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import JSZip from 'jszip'
import { expect, it } from 'vitest'

import { buildDeckWithReport } from '../../src/decks'
import { buildAidsZip } from '../../src/decks/buildAids'
import { deckSpecErrors } from '../../src/decks/spec'
import { readDeckSpec, storeDeckSpec } from '../../src/decks/storage'
import type { AresDataObject } from '../../src/generator'
import expected from '../fixtures/lesson3_builder_set_2026-12-25/expected.json'

const fixtures = new URL('../fixtures/lesson3_builder_set_2026-12-25/', import.meta.url)
const vendor = new URL('../../src/decks/vendor/', import.meta.url)
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

type Example = keyof typeof expected
type Slide = { title: string; blocks: { figure?: string }[] }

function fixture(name: Example) {
  const spec = JSON.parse(readFileSync(new URL(`${name}.spec.json`, fixtures), 'utf8')) as {
    slides: Slide[]
  }
  const plan = JSON.parse(
    readFileSync(new URL(`${name}.unit.json`, fixtures), 'utf8'),
  ) as AresDataObject
  return { spec, plan, lesson: expected[name].lesson }
}

it.each(Object.keys(expected) as Example[])(
  "reproduces Mark's PowerPoint for %s with the normal credits file",
  async (name) => {
    const { spec, plan, lesson } = fixture(name)
    expect(deckSpecErrors(spec)).toEqual([])
    const stored = readDeckSpec(storeDeckSpec(spec))
    const { pptx, report } = await buildDeckWithReport(stored as object, plan, lesson)
    expect(report.errors).toEqual([])
    expect(sha256(pptx!)).toBe(expected[name].sha256)
  },
  60_000,
)

it('places an approved SVG with its PNG fallback and a print figure on their slides', async () => {
  const { spec, plan, lesson } = fixture('omit_art')
  const approved = 'p2_approved_root_nodules'
  const print = 'red_cell_two_views'
  spec.slides[0]!.blocks[0]!.figure = JSON.stringify({
    family: 'drawing',
    spec: { drawing: approved, svg: true, alt: 'Root nodules on a bean plant' },
  })
  spec.slides[1]!.blocks[0]!.figure = JSON.stringify({
    family: 'drawing',
    spec: { drawing: print },
  })
  const { pptx, report } = await buildDeckWithReport(spec, plan, lesson)
  expect(report.errors).toEqual([])

  const zip = await JSZip.loadAsync(pptx!)
  const svg = await zip.file(`ppt/media/drawing-${approved}.svg`)!.async('nodebuffer')
  const approvedPath = `data/presentations_art_v5/final/${approved}`
  expect(sha256(svg)).toBe(sha256(readFileSync(new URL(`${approvedPath}.svg`, vendor))))
  const pngs = await Promise.all(
    zip.file(/^ppt\/media\/.*\.png$/).map(async (file) => sha256(await file.async('nodebuffer'))),
  )
  for (const path of [
    `${approvedPath}.png`,
    `generators/presentations/assets/print_figures/${print}.png`,
  ]) {
    expect(pngs).toContain(sha256(readFileSync(new URL(path, vendor))))
  }
  const slides = await Promise.all(
    zip.file(/^ppt\/slides\/slide\d+\.xml$/).map((file) => file.async('string')),
  )
  const approvedSlide = slides.find((xml) => xml.includes(spec.slides[0]!.title))
  expect(approvedSlide).toContain('Root nodules on a bean plant')
  expect(approvedSlide).toContain('asvg:svgBlip')
  expect(slides.find((xml) => xml.includes(spec.slides[1]!.title))).toContain(
    'Red blood cell seen from the face',
  )
}, 60_000)

it.each([false, true])(
  'builds identical teacher aids twice (document IDs: %s)',
  async (withIds) => {
    const { spec, plan, lesson } = fixture('materials_cue')
    const presentation = 'ARES-D-00000001'
    const notes = 'ARES-D-00000002'
    const handout = 'ARES-D-00000003'
    const raw = withIds
      ? { ...spec, documents: { Presentation: presentation, TeacherNotes: notes } }
      : spec
    const aids = {
      aids: [
        {
          kind: 'reference_sheet',
          title: 'Independent work',
          slide: spec.slides[0]!.title,
          intro: 'Follow the instructions.',
          sections: [{ text: 'Write one sentence.' }],
          ...(withIds ? { documentId: handout } : {}),
        },
      ],
    }
    const date = new Date('2026-12-25T12:00:00Z')
    const first = await buildAidsZip(raw, plan, lesson, aids, date)
    const second = await buildAidsZip(raw, plan, lesson, aids, date)
    expect(first.equals(second)).toBe(true)
    const zip = await JSZip.loadAsync(first)
    const files = [
      [`Lesson${lesson}_01_reference_sheet_Independent_work.docx`, handout, 'Student number'],
      [`Lesson${lesson}_TeacherNotes.docx`, notes, spec.slides[0]!.title],
    ] as const
    expect(Object.keys(zip.files)).toEqual(files.map(([name]) => name))
    for (const [name, id, text] of files) {
      const docx = await JSZip.loadAsync(await zip.file(name)!.async('nodebuffer'))
      expect(await docx.file('word/document.xml')!.async('string')).toContain(text)
      const custom = (await docx.file('docProps/custom.xml')?.async('string')) ?? ''
      if (withIds) expect(custom).toContain(id)
      else expect(custom).not.toContain('documentId')
    }
  },
  60_000,
)

it('leaves broken characters out of the teacher aids', async () => {
  const { spec, plan, lesson } = fixture('materials_cue')
  const build = (text: string) => {
    const aids = [{ kind: 'reference_sheet', title: 'Sheet', slide: spec.slides[0]!.title }]
    const sheet = { ...aids[0], intro: text, sections: [{ text }] }
    return buildAidsZip(spec, plan, lesson, { aids: [sheet] }, new Date('2026-12-25T12:00:00Z'))
  }
  expect((await build('Look \uFFFD🌍\uD83D here')).equals(await build('Look 🌍 here'))).toBe(true)
}, 60_000)
