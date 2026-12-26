import { expect, it } from 'vitest'

import {
  entrySections,
  proseParts,
  slideName,
  slidePreview,
  type DeckSection,
} from '../../src/components/DeckEditor/model'
import { deckSpecErrors } from '../../src/decks/spec'
import { storeDeckSpec } from '../../src/decks/storage'
import { deckFormState as formState } from '../helpers/deckFormState'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { pilotV2 } from '../helpers/pilotV2Fixture'

const fields = formState(storeDeckSpec(pilotDeckSpec()))
const labels = (sections: DeckSection[], heading: string, editable: boolean) =>
  sections
    .find((section) => section.heading === heading)!
    .fields.filter((field) => field.editable === editable)
    .map((field) => field.label)

it('names each slide by its number and title', () => {
  expect(slideName(fields, 1)).toBe("2 · What is happening inside Amina's finger?")
})

it("shows a slide's words and its locked structure, split into the slide and its notes", () => {
  const sections = entrySections(fields, 1, false)
  expect(sections.map(({ heading }) => heading)).toEqual(['On the slide', 'Speaker notes'])
  expect(labels(sections, 'On the slide', true)).toEqual([
    'Title',
    'Subtitle',
    'Check for understanding: topic',
    'Time note',
    'Block 1 · Text',
    'Block 2 · Text',
    'Block 2 · Item 1',
    'Block 2 · Item 2',
  ])
  expect(labels(sections, 'On the slide', false)).toEqual(
    expect.arrayContaining(['Phase', 'Minutes', 'Timers · Time', 'Block 1 · Type']),
  )
  expect(labels(sections, 'Speaker notes', true)).toEqual(
    expect.arrayContaining(['Do 1', 'Say 3', 'Wait time', 'Why this works', 'Science note']),
  )
  expect(labels(sections, 'Speaker notes', false)).toEqual(['Answer key'])
  const field = sections[0]!.fields.find(({ label }) => label === 'Title')!
  expect(field.path).toBe('spec.slides.1.title')
})

it('lets an administrator edit answer keys and minutes, and nothing else structural', () => {
  const sections = entrySections(fields, 1, true)
  expect(labels(sections, 'Speaker notes', false)).toEqual([])
  expect(labels(sections, 'On the slide', true)).toContain('Minutes')
  expect(labels(sections, 'On the slide', false)).toContain('Phase')
})

it("offers the Summary's answers as its answer key, and not the notes' answer key the builder replaces", () => {
  const spec = storeDeckSpec(pilotDeckSpec()) as { summary: { notes: Record<string, unknown> } }
  spec.summary.notes.answer_key = [{ value: 'Never shown' }]
  const summary = (admin: boolean) =>
    entrySections(formState(spec), 'deck', admin).find(({ heading }) => heading === 'Summary')!
  const answers = ['Answer key: observe', 'Answer key: learn', 'Answer key: explain']
  expect(labels([summary(true)], 'Summary', true)).toEqual(expect.arrayContaining(answers))
  expect(labels([summary(false)], 'Summary', false)).toEqual(expect.arrayContaining(answers))
  for (const admin of [true, false]) {
    expect(summary(admin).fields.map(({ path }) => path)).not.toContain(
      'spec.summary.notes.answer_key.0.value',
    )
  }
})

it('gathers the parts about the lesson, without any slide', () => {
  const sections = entrySections(fields, 'deck', false)
  expect(sections.map(({ heading }) => heading)).toEqual(
    expect.arrayContaining([
      'Title',
      'One-liner',
      'Purpose',
      'Before class',
      'Goals',
      'Key words',
      'Safety',
      'At a glance',
      'Summary',
      'Unit map: speaker notes',
      'Goals: speaker notes',
    ]),
  )
  const all = sections.flatMap((section) => section.fields)
  expect(all.some(({ path }) => path.startsWith('spec.slides.'))).toBe(false)
  expect(all.find(({ path }) => path === 'spec.lesson_title_short')).toMatchObject({
    label: 'Title',
    editable: true,
  })
})

it('names every field, numbering the rows of a list that is its own section', () => {
  const sections = entrySections(fields, 'deck', true)
  const spec = pilotDeckSpec()
  const lists: [string, unknown[]][] = [
    ['Purpose', spec.purpose],
    ['Before class', spec.before_class],
    ['Goals', spec.goals],
  ]
  for (const [name, list] of lists) {
    const count = list.length
    expect(count, name).toBeGreaterThan(1)
    expect(labels(sections, name, true)).toEqual(
      Array.from({ length: count }, (_, index) => `${name} ${index + 1}`),
    )
  }
  expect(labels(sections, 'Key words', true)).toEqual(
    expect.arrayContaining(['Key words 1 · Word', 'Key words 2 · Definition']),
  )
  // A list of one row is named by its heading alone.
  const one = formState(storeDeckSpec({ ...spec, goals: ['Only goal'] }))
  expect(labels(entrySections(one, 'deck', true), 'Goals', true)).toEqual(['Goals'])
  // No field anywhere is left without a name.
  for (const entry of ['deck' as const, ...spec.slides.map((_, index) => index)]) {
    for (const admin of [false, true]) {
      const all = entrySections(fields, entry, admin).flatMap((section) => section.fields)
      expect(all.filter(({ label }) => !label.trim()).map(({ path }) => path)).toEqual([])
    }
  }
})

it('previews the slide with its words, without builder icon names', () => {
  const preview = slidePreview(fields, 0)
  expect(preview.title).toBe('Listen: Amina cuts her finger')
  expect(preview.blocks.map(({ type }) => type)).toEqual(['illustration', 'bullets'])
  expect(preview.blocks[1]!.items).toHaveLength(3)
  expect(preview.blocks[1]!.items.join('')).not.toContain('::')
  const typed = { ...fields, 'spec.slides.0.title': { value: 'Typed title' } }
  expect(slidePreview(typed, 0).title).toBe('Typed title')
})

it('skips an empty list, which Payload holds as 0 with no rows, rather than showing it as a value', () => {
  expect(fields['spec.slides.2.notes.answer_key']).toEqual({ value: 0 })
  const sections = entrySections(fields, 2, false)
  const all = sections.flatMap((section) => section.fields)
  expect(all.some(({ path }) => /\.answer_key$/.test(path))).toBe(false)
  expect(labels(sections, 'Speaker notes', false)).toEqual([])
})

it('marks number fields by the schema and icon fields by their block type', () => {
  const all = entrySections(fields, 9, true).flatMap((section) => section.fields)
  const leaf = (path: string) => all.find((field) => field.path === path)!
  expect(leaf('spec.slides.9.minutes')).toMatchObject({ numeric: true, editable: true })
  expect(leaf('spec.slides.9.title')).toMatchObject({ numeric: false, takesIcon: false })
  expect(leaf('spec.slides.9.blocks.0.items.0.value').takesIcon).toBe(true) // columns
  expect(leaf('spec.slides.9.blocks.1.text').takesIcon).toBe(true) // callout
  expect(leaf('spec.slides.9.blocks.0.text').takesIcon).toBe(false)
})

it('splits prose into paragraphs and "- " bullet runs', () => {
  expect(proseParts('First.\n- one\n- two\n\nLast.')).toEqual([
    { list: false, text: 'First.' },
    { list: true, items: ['one', 'two'] },
    { list: false, text: 'Last.' },
  ])
  expect(proseParts('')).toEqual([])
})

it('keeps a column heading in the preview and drops only catalogued icon names', () => {
  const columns = slidePreview(fields, 9).blocks[0]!
  expect(columns.type).toBe('columns')
  expect(columns.items[0]).toMatch(/^Yellow :: /)
  const text = { ...fields, 'spec.slides.1.blocks.0.text': { value: 'eyes :: Look' } }
  expect(slidePreview(text, 1).blocks[0]!.text).toEqual([{ list: false, text: 'eyes :: Look' }])
})

it("shows a CFU slide's notes only in their fixed order, the only notes the builders read there", () => {
  const v2 = formState(storeDeckSpec(structuredClone(pilotV2[9].spec)))
  for (const admin of [false, true]) {
    const notes = entrySections(v2, 6, admin).find(({ heading }) => heading === 'Speaker notes')!
    expect(notes.fields.length).toBeGreaterThan(0)
    expect(notes.fields.every(({ path }) => path.startsWith('spec.slides.6.notes.ordered.'))).toBe(
      true,
    )
    expect(notes.fields.filter(({ editable }) => editable).length).toBeGreaterThan(0)
  }
  // A slide without them shows its notes as before.
  const plain = entrySections(v2, 5, false).find(({ heading }) => heading === 'Speaker notes')!
  expect(plain.fields.map(({ label }) => label)).toContain('Do 1')
})

it("shows a CFU slide's question, options and answer locked to every role, and its answer key to administrators (issue 718)", () => {
  const spec = structuredClone(pilotV2[9].spec)
  const v2 = formState(storeDeckSpec(spec))
  const check = spec.slides[6]!.cfu!
  // A Teacher with editing access, then an administrator: a Subject Administrator for the
  // subject-grade or a Site Administrator, which `isSubjectAdminFor` both count.
  for (const admin of [false, true]) {
    const sections = entrySections(v2, 6, admin)
    const cfu = sections.find(({ heading }) => heading === 'Check for understanding')!
    expect(cfu.fields.map(({ label, value, editable }) => [label, value, editable])).toEqual([
      ['Question', check.question, false],
      ...check.options.map((option, i) => [`Option ${'ABCD'[i]}`, option, false]),
      ['Correct answer', 'B', false],
    ])
    // Part 2 shows the same check; the rest of it (id, module, part…) is never shown.
    const second = entrySections(v2, 7, admin).find(({ heading }) => heading === cfu.heading)!
    expect(second.fields.map(({ label }) => label)).toEqual(cfu.fields.map(({ label }) => label))

    const notes = sections.find(({ heading }) => heading === 'Speaker notes')!
    const row = (n: number) =>
      notes.fields.filter(({ path }) => path.includes(`ordered.${n}.items`))
    // LOOK FOR (row 3) and WHAT EACH WRONG ANSWER MEANS (row 4) hold part 1's answer key.
    for (const n of [2, 3]) expect(row(n).every(({ editable }) => editable === admin)).toBe(true)
    for (const n of [0, 1, 4]) expect(row(n).every(({ editable }) => editable)).toBe(true)
    // Part 2's LOOK FOR is everyone's.
    const partTwo = entrySections(v2, 7, admin).find(({ heading }) => heading === 'Speaker notes')!
    expect(partTwo.fields.filter(({ editable }) => !editable).map(({ label }) => label)).toEqual(
      partTwo.fields.filter(({ label }) => /Label$/.test(label)).map(({ label }) => label),
    )
  }
  // A slide without a check shows none.
  expect(entrySections(v2, 5, false).map(({ heading }) => heading)).not.toContain(
    'Check for understanding',
  )
})

it('draws the question and its options A–D on part 1 of a check, and the question on part 2', () => {
  const spec = structuredClone(pilotV2[9].spec)
  const v2 = formState(storeDeckSpec(spec))
  const check = spec.slides[6]!.cfu!
  expect(slidePreview(v2, 6).check).toEqual({
    part: 1,
    question: check.question,
    options: check.options,
  })
  expect(slidePreview(v2, 7).check).toEqual({
    part: 2,
    question: check.question,
    options: [],
  })
  expect(slidePreview(v2, 5).check).toBeUndefined()
})

it('shows the options, answer and preview of a check whose question is empty or blank', () => {
  for (const question of ['', '   ']) {
    const spec = structuredClone(pilotV2[9].spec)
    spec.slides[6]!.cfu!.question = question
    spec.slides[7]!.cfu!.question = question
    // An empty question is a valid spec, so the editor must still show the rest of the check.
    expect(deckSpecErrors(spec)).toEqual([])
    const v2 = formState(storeDeckSpec(spec))
    const check = spec.slides[6]!.cfu!
    for (const index of [6, 7]) {
      const cfu = entrySections(v2, index, false).find(
        ({ heading }) => heading === 'Check for understanding',
      )!
      expect(cfu.fields.map(({ label }) => label)).toEqual([
        'Question',
        'Option A',
        'Option B',
        'Option C',
        'Option D',
        'Correct answer',
      ])
    }
    expect(slidePreview(v2, 6).check).toEqual({ part: 1, question, options: check.options })
    expect(slidePreview(v2, 7).check).toEqual({ part: 2, question, options: [] })
  }
})
