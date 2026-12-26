import { expect, it } from 'vitest'

import {
  entrySections,
  entryTabs,
  proseParts,
  slideName,
  slidePreview,
  type DeckEntry,
  type DeckSection,
  type DeckTabSection,
} from '../../src/components/DeckEditor/model'
import { deckSpecErrors } from '../../src/decks/spec'
import { storeDeckSpec } from '../../src/decks/storage'
import rawL9 from '../../src/decks/vendor/fixtures/L9.spec.json'
import cueSpec from '../fixtures/lesson3_builder_set_2026-12-25/materials_cue.spec.json'
import noArtSpec from '../fixtures/lesson3_builder_set_2026-12-25/omit_art.spec.json'
import vectorSpec from '../fixtures/lesson3_builder_set_2026-12-25/vectors.spec.json'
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

const tabPaths = (sections: DeckTabSection[]) =>
  sections.flatMap(({ groups }) =>
    groups.flatMap(({ headingField, fields }) =>
      [...(headingField ? [headingField] : []), ...fields].map(({ path }) => path),
    ),
  )
const check = formState(storeDeckSpec(structuredClone(pilotV2[9].spec)))

it('puts every field of an entry in exactly one tab', () => {
  const entries: [string, typeof fields, DeckEntry][] = [
    ['a table slide', check, 3],
    ['a check slide', check, 6],
    ['part 2 of a check', check, 7],
    ['a plain slide', fields, 1],
    ['About this lesson', fields, 'deck'],
  ]
  for (const [name, form, entry] of entries) {
    for (const admin of [false, true]) {
      const all = entrySections(form, entry, admin).flatMap((section) =>
        section.fields.map(({ path }) => path),
      )
      const tabs = entryTabs(form, entry, admin)
      const placed = [...tabPaths(tabs.notes), ...tabPaths(tabs.words), ...tabPaths(tabs.details)]
      expect(placed.length, name).toBeGreaterThan(0)
      expect(placed.sort(), `${name}, administrator: ${admin}`).toEqual(all.sort())
      // Details holds nothing the person may edit.
      const details = tabs.details.flatMap(({ groups }) => groups.flatMap((group) => group.fields))
      expect(details.filter(({ editable }) => editable)).toEqual([])
    }
  }
})

it('keeps notes together, and a slide’s minutes with its words, whoever is editing', () => {
  for (const admin of [false, true]) {
    const slide = entryTabs(fields, 1, admin)
    expect(tabPaths(slide.notes).every((path) => path.startsWith('spec.slides.1.notes.'))).toBe(
      true,
    )
    expect(tabPaths(slide.notes)).toContain('spec.slides.1.notes.answer_key.0.value')
    expect(tabPaths(slide.words)).toEqual(
      expect.arrayContaining(['spec.slides.1.minutes', 'spec.slides.1.time_note']),
    )
    expect(tabPaths(slide.details)).toContain('spec.slides.1.phase')
    expect(tabPaths(entryTabs(check, 6, admin).details)).toEqual(
      expect.arrayContaining([
        'spec.slides.6.cfu.question',
        'spec.slides.6.cfu.options.3.value',
        'spec.slides.6.cfu.answer',
      ]),
    )
    const lesson = entryTabs(fields, 'deck', admin)
    expect(lesson.notes.map(({ heading }) => heading)).toEqual([
      'Before class',
      'Do not show',
      'Unit map: speaker notes',
      'Goals: speaker notes',
    ])
    expect(tabPaths(lesson.words)).toContain('spec.lesson_title_short')
    expect(tabPaths(lesson.details)).toContain('spec.hero.art_id')
  }
})

it('names ordered notes by their own labels, in their order', () => {
  const ordered = pilotV2[9].spec.slides[6]!.notes.ordered!
  for (const admin of [false, true]) {
    const groups = entryTabs(check, 6, admin).notes.flatMap((section) => section.groups)
    expect(groups.map(({ heading }) => heading)).toEqual(ordered.map(([label]) => label))
    const names = groups.map((group) => group.fields.map(({ label }) => label))
    expect(names[2]).toEqual(['LOOK FOR'])
    expect(names[3]!.slice(0, 2)).toEqual([
      'WHAT EACH WRONG ANSWER MEANS 1',
      'WHAT EACH WRONG ANSWER MEANS 2',
    ])
  }
})

it.each([
  [
    'two rows of one item',
    [
      ['SAY', ['One']],
      ['DO', ['Two']],
      ['SAY', ['Three']],
    ],
    [['SAY 1'], ['DO'], ['SAY 2']],
  ],
  [
    'rows of one and of several items',
    [
      ['SAY', ['One']],
      ['SAY', ['Two', 'Three']],
      ['LOOK FOR', ['Four']],
      ['SAY', ['Five']],
    ],
    [['SAY 1'], ['SAY 2', 'SAY 3'], ['LOOK FOR'], ['SAY 4']],
  ],
  [
    'an answer-key row that repeats',
    [
      ['LOOK FOR', ['One']],
      ['LOOK FOR', ['Two']],
    ],
    [['LOOK FOR 1'], ['LOOK FOR 2']],
  ],
] as [string, [string, string[]][], string[][]][])(
  'gives each box its own name when ordered notes repeat a label: %s',
  (_name, ordered, names) => {
    const spec = structuredClone(pilotV2[9].spec)
    spec.slides[6]!.notes.ordered = ordered
    const form = formState(storeDeckSpec(spec))
    for (const admin of [false, true]) {
      const groups = entryTabs(form, 6, admin).notes.flatMap((section) => section.groups)
      expect(groups.map(({ heading }) => heading)).toEqual(ordered.map(([label]) => label))
      expect(groups.map((group) => group.fields.map(({ label }) => label))).toEqual(names)
    }
  },
)

it('groups a table’s cells, and a list’s items under one heading', () => {
  const words = entryTabs(check, 3, false).words.flatMap((section) => section.groups)
  const table = words.find(({ heading }) => heading.endsWith('Table'))!
  const rows = pilotV2[9].spec.slides[3]!.blocks.find((block) => block.rows.length)!.rows
  expect(table.fields).toHaveLength(rows.flat().length)
  expect(table.fields[0]!.label).toMatch(/^Block \d+ · Row 1 · Column 1$/)
  const items = entryTabs(fields, 1, false).words.flatMap((section) => section.groups)
  expect(items.map(({ heading }) => heading)).toContain('Block 2 · Items')
})

/** Every presentation in the test files, as the editor's form holds it. */
const presentations = Object.entries({
  'pilot 1': pilotDeckSpec(),
  'pilot 9': rawL9,
  'plant nutrition 1': pilotV2[1].spec,
  'plant nutrition 9': pilotV2[9].spec,
  'with a materials cue': cueSpec,
  'without a cover picture': noArtSpec,
  'with column vectors': vectorSpec,
}).map(([name, spec]) => ({
  name,
  form: formState(storeDeckSpec(structuredClone(spec) as Record<string, unknown>)),
  slides: spec.slides,
}))

it('shows no stored code and no JSON in Details, in any test presentation', () => {
  const stored = /^(dqb|predict|observe|explain|model)$|[a-z0-9]_[a-z0-9]|^[a-z]+\.[a-z]+$|[{}]/
  let codes = 0
  for (const { name, form, slides } of presentations) {
    for (const entry of ['deck' as const, ...slides.keys()]) {
      for (const { groups } of entryTabs(form, entry, false).details) {
        for (const { path, value, shown, label } of groups.flatMap((group) => group.fields)) {
          if (stored.test(String(value))) codes++
          expect(shown, `${name}: ${path}`).not.toMatch(stored)
          expect(label, `${name}: ${path}`).not.toMatch(stored)
        }
      }
    }
  }
  expect(codes).toBeGreaterThan(100)
})

it.each([
  ['slides.0.phase', 'dqb', 'Driving Question Board'],
  ['slides.0.phase', 'new_phase', 'new_phase'],
  ['slides.0.blocks.0.type', 'illustration', 'Illustration'],
  ['slides.0.blocks.0.template', 'root_hair_cell', 'Root hair cell'],
  ['slides.0.blocks.0.art_id', 'amina_healing_finger', 'Amina healing finger'],
  ['slides.0.blocks.0.figure', '{"family":"numberline","spec":{"min":0}}', 'Number line'],
  ['slides.0.blocks.0.figure', '{"family":"new_kind"}', 'new_kind'],
  ['slides.0.blocks.0.figure', '{"family":', 'Figure'],
  ['slides.0.student_task', true, 'Yes'],
  ['glance.rows.0.group', 'dqb', 'Driving Question Board'],
  ['glance.rows.0.group', 'opening', 'Opening'],
  ['glance.resource_notes.0.match', 'use_later', 'Use later'],
  ['glance.resource_notes.0.match', 'use_never', 'use_never'],
  ['glance.resource_notes.0.key', 'dqb.video', 'Driving Question Board: video'],
  ['glance.resource_notes.0.key', 'other.video', 'other.video'],
  ['glance.resource_notes.0.key', 'predict.reading', 'Predict: reading'],
  ['glance.resource_notes.0.key', 'predict.future', 'predict.future'],
  ['glance.resource_notes.0.key', 'predict.future.code', 'predict.future.code'],
  ['glance.resource_notes.0.key', 'predict.video.code', 'predict.video.code'],
  ['glance.resource_notes.0.key', 'predict', 'predict'],
])('shows %s %j as %j, and a code nobody has named as stored', (path, value, name) => {
  const form = formState(storeDeckSpec(structuredClone(vectorSpec) as Record<string, unknown>))
  const all = entrySections(
    { ...form, [`spec.${path}`]: { value } },
    path.startsWith('slides.0.') ? 0 : 'deck',
    false,
  ).flatMap((section) => section.fields)
  expect(all.find((field) => field.path === `spec.${path}`)!.shown).toBe(name)
})

const has = (form: typeof fields, slide: number, path: string) =>
  entrySections(form, slide, false)
    .flatMap((section) => section.fields)
    .some((field) => field.path === path)

it('offers a topic only on a check slide or where it has text', () => {
  const topic = (form: typeof fields, slide: number) =>
    has(form, slide, `spec.slides.${slide}.cfu_about`)
  const { slides } = pilotV2[9].spec
  expect(slides.map((_, slide) => topic(check, slide))).toEqual(
    slides.map((slide) => slide.check_for_understanding),
  )
  const path = 'spec.slides.5.cfu_about'
  expect(topic({ ...check, [path]: { value: 'Roots' } }, 5)).toBe(true)
  // The box stays while its text is being cleared and typed again.
  expect(topic({ ...check, [path]: { value: '', initialValue: 'Roots' } }, 5)).toBe(true)
  // A check slide without a stored check, as in the first pilot, has one too.
  expect(topic(fields, 1)).toBe(true)
})

it('leaves out a table’s own text, which the builder does not draw, only when it is empty', () => {
  const path = 'spec.slides.3.blocks.0.text'
  const type = 'spec.slides.3.blocks.0.type'
  expect(check[type]?.value).toBe('table')
  expect(has(check, 3, path)).toBe(false)
  expect(has({ ...check, [path]: { value: 'Table 1' } }, 3, path)).toBe(true)
  expect(has({ ...check, [type]: { value: 'text' } }, 3, path)).toBe(true)
})

it('takes a check slide and its timer from the builder’s flag, not from a stored check', () => {
  const hint = (form: typeof fields, slide: number) =>
    entrySections(form, slide, false)
      .flatMap((section) => section.fields)
      .find(({ path }) => path === `spec.slides.${slide}.minutes`)!.hint
  const flagged = (flag: boolean, timers: { time: string; label: string }[] = []) => {
    const spec = structuredClone(pilotV2[9].spec)
    Object.assign(spec.slides[6]!, { check_for_understanding: flag, cfu_about: '', timers })
    expect(spec.slides[6]!.cfu!.part).toBe(1)
    expect(deckSpecErrors(spec)).toEqual([])
    return formState(storeDeckSpec(spec))
  }
  const topic = 'spec.slides.6.cfu_about'
  const regular = flagged(false)
  expect(has(regular, 6, topic)).toBe(false)
  expect(hint(regular, 6)).toBeUndefined()
  expect(slidePreview(regular, 6).check).toBeUndefined()
  // The builder gives a check a timer even when none is stored.
  const drawn = flagged(true)
  expect(has(drawn, 6, topic)).toBe(true)
  expect(hint(drawn, 6)).toBeTruthy()
  expect(slidePreview(drawn, 6).check).toBeDefined()
  // A regular slide's own timer is drawn, except beside a large picture across the slide.
  const timed = flagged(false, [{ time: '2:00', label: 'Talk' }])
  expect(hint(timed, 6)).toBeTruthy()
  const picture = {
    ...timed,
    'spec.slides.6.blocks': { rows: [{ id: 'picture' }] },
    'spec.slides.6.blocks.0.type': { value: 'illustration' },
  }
  const styled = (value: string) => ({ ...picture, 'spec.slides.6.blocks.0.style': { value } })
  expect(hint(styled('normal'), 6)).toBeTruthy()
  expect(hint(styled('emphasis'), 6)).toBeUndefined()
})
