import { describe, expect, it } from 'vitest'

import { deckFieldAccess, describeDeckPath } from '../../src/decks/fieldShape'
import { deckLinkChangeMessage } from '../../src/decks/linkCheck'
import { deckFieldSplit, readDeckSpec, storeDeckSpec } from '../../src/decks/storage'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { pilotV2 } from '../helpers/pilotV2Fixture'

type Doc = Record<string, unknown>
type Spec = Doc & {
  hero: Doc
  unit_map_minutes: number
  goals_minutes: number
  unit_map_notes: Doc & { answer_key: Doc[]; say: Doc[] }
  safety: Doc & { minutes: number; notes: { answer_key: Doc[] } }
  summary: Doc & {
    minutes: number
    answer_observe: string
    answer_learn: string
    answer_explain: string
    notes: Doc & { answer_key?: Doc[] }
  }
  key_words: Doc[]
  slides: (Doc & {
    title: string
    phase: string
    minutes: number
    check_for_understanding: boolean
    quiz_links?: Doc[]
    resources: Doc[]
    timers: Doc[]
    blocks: (Doc & { type: string; template: string; items: Doc[] })[]
    notes: Doc & { say: Doc[]; answer_key: Doc[] }
  })[]
}

/** A stored spec with a row id on every array row, as Payload stores and posts it. */
function withRowIds(stored: Doc): Doc {
  let next = 0
  const label = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map((row) =>
        row && typeof row === 'object' ? { ...(label(row) as Doc), id: `row-${next++}` } : row,
      )
    }
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, label(child)]))
  }
  return label(stored) as Doc
}

/** The stored pilot spec with a row id on every array row, as Payload stores and posts it. */
function storedWithIds(): { spec: Spec } {
  const spec = withRowIds(storeDeckSpec(pilotDeckSpec())) as Spec
  // The pilot has no answer key in these notes; give it one so administrators have one to edit.
  spec.unit_map_notes.answer_key = [{ value: 'Cells', id: 'unit-map-key' }]
  spec.safety.notes.answer_key = [{ value: 'Wash hands', id: 'safety-key' }]
  return { spec }
}

const roles = [
  { role: 'a teacher with editing access', admin: false },
  { role: 'an administrator', admin: true },
] as const

function save<S>(source: { spec: S }, edit: (spec: S) => void, admin: boolean) {
  const candidate = structuredClone(source)
  edit(candidate.spec)
  const prepared = deckFieldSplit.prepare(candidate, source, true)
  return deckFieldSplit.restrict(prepared, source, admin, (message) => {
    throw new Error(message)
  }) as { spec: S }
}

describe('who may change which presentation field', () => {
  it('lets everyone with editing access change words on slides and in speaker notes', () => {
    for (const path of [
      'lesson_title_short',
      'slides.title',
      'slides.blocks.text',
      'slides.blocks.items.value',
      'slides.blocks.rows.cells.value',
      'slides.notes.say.value',
      'slides.notes.why_this_works',
      'unit_map_notes.do.value',
      'safety.notes.look_for.value',
      'glance.rows.what',
    ]) {
      expect(deckFieldAccess(path), path).toBe('everyone')
    }
  })

  it('keeps answer keys and the listed minutes for administrators', () => {
    for (const path of [
      'slides.notes.answer_key.value',
      'unit_map_notes.answer_key.value',
      'goals_notes.answer_key.value',
      'safety.notes.answer_key.value',
      // The Summary's answer key: the builder writes these into its notes.
      'summary.answer_observe',
      'summary.answer_learn',
      'summary.answer_explain',
      'slides.minutes',
      'unit_map_minutes',
      'goals_minutes',
      'safety.minutes',
    ]) {
      expect(deckFieldAccess(path), path).toBe('admin')
    }
  })

  it('fixes the rest of the structure for every role and hides system fields', () => {
    for (const path of [
      'slides.phase',
      'slides.check_for_understanding',
      'slides.student_task',
      'slides.blocks.type',
      'slides.blocks.template',
      'slides.blocks.figure',
      'slides.blocks.art_id',
      'slides.blocks.labels.value',
      'slides.timers.time',
      'slides.resources.value',
      'slides.quiz_links.value',
      'hero.art_id',
      'summary.minutes',
      'is_practical',
    ]) {
      expect(deckFieldAccess(path), path).toBe('nobody')
    }
    // The builder replaces the Summary's `notes.answer_key` with its three answers, so an edit
    // there would never reach the presentation.
    for (const path of [
      'build_log',
      'hero.prompt',
      'slides.blocks.art_prompt',
      'summary.notes.answer_key.value',
    ]) {
      expect(deckFieldAccess(path), path).toBe('hidden')
    }
  })

  it('names a field the way a teacher reads it', () => {
    expect(describeDeckPath('slides.2.notes.answer_key.0.value')).toBe(
      'Slide 3 › notes › answer key 1',
    )
    expect(describeDeckPath('slides.0.blocks.1.rows.2.cells.3.value')).toBe(
      'Slide 1 › blocks 2 › rows 3 › cell 4',
    )
  })
})

describe('saving a presentation', () => {
  for (const { role, admin } of roles) {
    it(`saves ${role}'s words on slides and in notes`, () => {
      const source = storedWithIds()
      const saved = save(
        source,
        (spec) => {
          spec.slides[2]!.title = 'A new title'
          spec.slides[2]!.notes.say[0]!.value = 'A new note'
          spec.slides[0]!.blocks[1]!.items[0]!.value = 'A new bullet'
          spec.key_words[0]!.definition = 'A new definition'
        },
        admin,
      )
      expect(saved.spec.slides[2]).toMatchObject({ title: 'A new title' })
      expect(saved.spec.slides[2]!.notes.say[0]!.value).toBe('A new note')
      // The builder's icon name before the words is kept (`preserveIcon`).
      expect(saved.spec.slides[0]!.blocks[1]!.items[0]!.value).toBe('eyes :: A new bullet')
      expect(saved.spec.key_words[0]!.definition).toBe('A new definition')
    })

    it(`refuses ${role}'s change to fixed structure`, () => {
      const edits: [string, (spec: Spec) => void][] = [
        ['Slide 1 › phase', (spec) => void (spec.slides[0]!.phase = 'model')],
        ['Slide 1 › blocks 1 › type', (spec) => void (spec.slides[0]!.blocks[0]!.type = 'text')],
        [
          'Slide 2 › blocks 2 › template',
          (spec) => void (spec.slides[1]!.blocks[1]!.template = 'animal_cell'),
        ],
        [
          'Slide 3 › check for understanding',
          (spec) =>
            void (spec.slides[2]!.check_for_understanding =
              !spec.slides[2]!.check_for_understanding),
        ],
        ['Slide 2 › timers 1 › time', (spec) => void (spec.slides[1]!.timers[0]!.time = '9:00')],
        ['Hero › art id', (spec) => void (spec.hero.art_id = 'another_picture')],
        ['Summary › minutes', (spec) => void (spec.summary.minutes = 30)],
        [
          'Summary › notes › answer key 1',
          (spec) => void (spec.summary.notes.answer_key = [{ value: 'Unused', id: 'summary-key' }]),
        ],
      ]
      for (const [field, edit] of edits) {
        const source = storedWithIds()
        source.spec.summary.notes.answer_key = [{ value: 'From ARES', id: 'summary-key' }]
        expect(() => save(source, edit, admin), field).toThrow(
          `${field} can't be changed. A presentation's structure comes only from ARES`,
        )
      }
    })

    it(`refuses ${role}'s added, removed or reordered entries`, () => {
      const edits: [string, (spec: Spec) => void][] = [
        ['Slides', (spec) => void spec.slides.pop()],
        ['Slides', (spec) => void spec.slides.push({ ...spec.slides[0]!, id: undefined })],
        ['Slides', (spec) => void spec.slides.reverse()],
        ['Slides', (spec) => void spec.slides.push(structuredClone(spec.slides[0]!))],
        ['Slide 1 › blocks', (spec) => void spec.slides[0]!.blocks.reverse()],
        ['Slide 1 › blocks 2 › items', (spec) => void spec.slides[0]!.blocks[1]!.items.pop()],
        ['Slide 1 › notes › say', (spec) => void spec.slides[0]!.notes.say.push({ value: 'x' })],
        ['Key words', (spec) => void spec.key_words.shift()],
        [
          'Slide 1 › quiz links',
          (spec) => void (spec.slides[0]!.quiz_links = [{ value: 'https://quiz.example/1' }]),
        ],
        ['Slide 1 › resources', (spec) => void spec.slides[0]!.resources.push({ value: 'kit' })],
      ]
      for (const [field, edit] of edits) {
        expect(() => save(storedWithIds(), edit, admin), field).toThrow(
          `${field} can't be added to, removed from or reordered.`,
        )
      }
    })
  }

  it("refuses a teacher's change to an answer key or the listed minutes", () => {
    const edits: [string, (spec: Spec) => void][] = [
      [
        'Slide 2 › notes › answer key 1',
        (spec) => void (spec.slides[1]!.notes.answer_key[0]!.value = 'Changed'),
      ],
      [
        'unit map notes › answer key 1',
        (spec) => void (spec.unit_map_notes.answer_key[0]!.value = 'Changed'),
      ],
      [
        'safety › notes › answer key 1',
        (spec) => void (spec.safety.notes.answer_key[0]!.value = 'Changed'),
      ],
      ['Slide 1 › minutes', (spec) => void (spec.slides[0]!.minutes = 9)],
      ['unit map minutes', (spec) => void (spec.unit_map_minutes = 9)],
      ['goals minutes', (spec) => void (spec.goals_minutes = 9)],
      ['safety › minutes', (spec) => void (spec.safety.minutes = 9)],
      ['summary › answer observe', (spec) => void (spec.summary.answer_observe = 'Changed')],
      ['summary › answer explain', (spec) => void (spec.summary.answer_explain = 'Changed')],
    ]
    for (const [field, edit] of edits) {
      expect(() => save(storedWithIds(), edit, false), field).toThrow(
        `Only an administrator can change ${field}.`,
      )
    }
  })

  it('saves an administrator’s answer keys and minutes', () => {
    const saved = save(
      storedWithIds(),
      (spec) => {
        spec.slides[1]!.notes.answer_key[0]!.value = 'A new answer'
        spec.unit_map_notes.answer_key[0]!.value = 'A new unit map answer'
        spec.slides[0]!.minutes = 9
        spec.unit_map_minutes = 2
        spec.goals_minutes = 3
        spec.safety.minutes = 4
        spec.summary.answer_observe = 'A new Summary answer'
        spec.summary.answer_learn = 'Another Summary answer'
      },
      true,
    )
    const spec = readDeckSpec(saved.spec) as ReturnType<typeof pilotDeckSpec> & Doc
    expect(spec.slides[1]!.notes.answer_key).toEqual(['A new answer'])
    expect((spec.unit_map_notes as { answer_key: string[] }).answer_key).toEqual([
      'A new unit map answer',
    ])
    expect(spec.slides[0]!.minutes).toBe(9)
    expect(spec).toMatchObject({ unit_map_minutes: 2, goals_minutes: 3 })
    expect((spec.safety as { minutes: number }).minutes).toBe(4)
    expect(spec.summary).toMatchObject({
      answer_observe: 'A new Summary answer',
      answer_learn: 'Another Summary answer',
    })
  })

  const minutesFields: [string, (spec: Spec, value: unknown) => void][] = [
    ['Slide 1', (spec, value) => void ((spec.slides[0] as Doc).minutes = value)],
    ['Slide 3', (spec, value) => void ((spec.slides[2] as Doc).minutes = value)],
    ['Unit map', (spec, value) => void ((spec as Doc).unit_map_minutes = value)],
    ['Goals', (spec, value) => void ((spec as Doc).goals_minutes = value)],
    ['Safety', (spec, value) => void ((spec.safety as Doc).minutes = value)],
  ]

  it.each(minutesFields)(
    'refuses minutes that are not a whole number of 0 or more: %s',
    (at, set) => {
      const refusal = `${at}: Minutes must be a whole number, 0 or more.`
      for (const value of [-5, 1.5, null, '7']) {
        expect(
          () => save(storedWithIds(), (spec) => set(spec, value), true),
          String(value),
        ).toThrow(refusal)
      }
      expect(() => save(storedWithIds(), (spec) => set(spec, 0), true)).not.toThrow()
    },
  )

  it('refuses -5 minutes when another slide keeps the lesson’s total right', () => {
    const edit = (spec: Spec) => {
      spec.slides[1]!.minutes += spec.slides[0]!.minutes + 5
      spec.slides[0]!.minutes = -5
    }
    const total = (spec: Spec) => spec.slides.reduce((sum, { minutes }) => sum + minutes, 0)
    const { spec } = storedWithIds()
    const before = total(spec)
    edit(spec)
    expect(total(spec)).toBe(before)
    expect(() => save(storedWithIds(), edit, true)).toThrow('Slide 1: Minutes must be')
  })

  it('lets a version that already holds bad minutes be edited, and the minutes corrected', () => {
    const source = storedWithIds()
    source.spec.slides[2]!.minutes = -5
    for (const { admin } of roles) {
      const saved = save(source, (spec) => void (spec.slides[2]!.title = 'New words'), admin)
      expect(saved.spec.slides[2]).toMatchObject({ title: 'New words', minutes: -5 })
    }
    const edit = (minutes: number) => (spec: Spec) => void (spec.slides[2]!.minutes = minutes)
    expect(save(source, edit(5), true).spec.slides[2]!.minutes).toBe(5)
    expect(() => save(source, edit(-4), true)).toThrow('Slide 3: Minutes must be')
  })

  it('accepts an unchanged form that sends empty values as null or false', () => {
    const source = storedWithIds()
    const saved = save(
      source,
      (spec) => {
        const block = spec.slides[0]!.blocks[1]! as Doc
        const slide = spec.slides[0]! as Doc
        block.figure = null
        slide.student_task = slide.student_task || false
      },
      false,
    )
    expect(saved.spec.slides[0]!.blocks[1]).toEqual(source.spec.slides[0]!.blocks[1])
  })

  it('keeps the stored system fields whatever is sent', () => {
    const source = storedWithIds()
    const saved = save(source, (spec) => void (spec.hero.prompt = 'A forged prompt'), true)
    expect(saved.spec.hero.prompt).toBe(source.spec.hero.prompt)
  })
})

type Cfu = Doc & {
  figure_id: string
  question: string
  options: Doc[]
  answer: string
  part: number
  returned?: Doc | null
}
type V2Spec = Doc & {
  unitId: string
  lessonId: string
  cfu_expected: Doc[]
  slides: (Doc & {
    title: string
    cfu_id: string
    cfu?: Cfu
    notes: Doc & { ordered: (Doc & { label: string; items: Doc[] })[] }
  })[]
}

type Notes = { do: Doc[]; say: Doc[]; look_for: Doc[]; wait_time: string }

/** P2's lesson 9, whose slides 7 and 8 are the two parts of check for understanding C1. */
const storedV2 = () => ({
  spec: withRowIds(storeDeckSpec(structuredClone(pilotV2[9].spec))) as V2Spec,
})

describe('a presentation with checks for understanding (issue 712)', () => {
  it('hides the IDs and the rest of the check, shows its question fixed, and keeps CFU notes editable', () => {
    for (const path of [
      'unitId',
      'lessonId',
      'cfu_expected',
      'cfu_held',
      'exit_ticket',
      'slides.cfu_id',
      'slides.cfu',
      'slides.cfu.id',
      'slides.cfu.module',
      'slides.cfu.lesson_id',
      'slides.cfu.part',
      'slides.cfu.returned.title',
    ]) {
      expect(deckFieldAccess(path), path).toBe('hidden')
    }
    // Shown as locked values, for every role (issue 718).
    for (const path of ['slides.cfu.question', 'slides.cfu.options.value', 'slides.cfu.answer']) {
      expect(deckFieldAccess(path), path).toBe('nobody')
    }
    expect(deckFieldAccess('slides.notes.ordered.items.value')).toBe('everyone')
    expect(deckFieldAccess('slides.notes.ordered.label')).toBe('nobody')
  })

  for (const { role, admin } of roles) {
    it(`refuses ${role}'s change to a CFU question or option, or to the IDs`, () => {
      const cfu = (spec: V2Spec, index: number) => spec.slides[index]!.cfu!
      const edits: [string, (spec: V2Spec) => void][] = [
        ["slide 7's check for understanding", (spec) => void (cfu(spec, 6).question = 'Changed?')],
        [
          "slide 7's check for understanding",
          (spec) => void (cfu(spec, 6).options[1]!.value = 'Changed.'),
        ],
        ["slide 8's check for understanding", (spec) => void (cfu(spec, 7).answer = 'A')],
        ["slide 8's check for understanding", (spec) => void (cfu(spec, 7).returned = null)],
        ["slide 7's check for understanding", (spec) => void (spec.slides[6]!.cfu_id = 'C2')],
        ["slide 3's check for understanding", (spec) => void (spec.slides[2]!.cfu = cfu(spec, 6))],
        ['the unit ID', (spec) => void (spec.unitId = 'ARES-U-AAAAAAAA')],
        ['the lesson ID', (spec) => void (spec.lessonId = 'ARES-L-AAAAAAAA')],
        [
          'the checks for understanding the lesson expects',
          (spec) => void spec.cfu_expected.push({ value: 'C2' }),
        ],
        ['the exit ticket', (spec) => void (spec.exit_ticket = 'Write one sentence.')],
      ]
      for (const [field, edit] of edits) {
        expect(() => save(storedV2(), edit, admin), field).toThrow(deckLinkChangeMessage([field]))
      }
      expect(deckLinkChangeMessage(['the lesson ID'])).toBe(
        'This would change the lesson ID. These come from ARES with the lesson, so only a new file from ARES can change them. Nothing was changed.',
      )
    })

    it(`refuses ${role}'s change to a CFU slide's notes outside their fixed order`, () => {
      // Both builders read only `notes.ordered` on these slides, so a change elsewhere would be lost.
      const notes = (spec: V2Spec, index: number) => spec.slides[index]!.notes as unknown as Notes
      const edits: [string, (spec: V2Spec) => void][] = [
        ['Slide 7 › notes › do', (spec) => void (notes(spec, 6).do[0]!.value = 'Changed.')],
        ['Slide 7 › notes › wait time', (spec) => void (notes(spec, 6).wait_time = '1 minute')],
        ['Slide 8 › notes › look for', (spec) => void (notes(spec, 7).look_for[1]!.value = 'B')],
        ['Slide 8 › notes › say', (spec) => void notes(spec, 7).say.push({ value: 'Hello.' })],
      ]
      for (const [field, edit] of edits) {
        expect(() => save(storedV2(), edit, admin), field).toThrow(
          `${field} isn't used: this slide's speaker notes are in their fixed order. Change the words there.`,
        )
      }
      // Other slides' notes are unaffected.
      const saved = save(storedV2(), (spec) => void (notes(spec, 5).wait_time = 'A minute'), admin)
      expect(saved.spec.slides[5]!.notes.wait_time).toBe('A minute')
    })

    it(`saves ${role}'s notes on a CFU slide and keeps its question and options`, () => {
      const source = storedV2()
      const saved = save(
        source,
        (spec) => {
          const notes = spec.slides[6]!.notes
          notes.ordered[0]!.items[0]!.value = 'A new big idea'
          notes.ordered[1]!.items[0]!.value = 'Ask for a show of letter cards.'
          // A form that leaves the hidden fields out, or sends them back unchanged, is not a change.
          delete spec.slides[6]!.cfu
          delete (spec as Doc).unitId
        },
        admin,
      )
      const ordered = saved.spec.slides[6]!.notes.ordered
      expect(ordered[0]!.items[0]!.value).toBe('A new big idea')
      expect(ordered[1]!.items[0]!.value).toBe('Ask for a show of letter cards.')
      expect(ordered.map(({ label }) => label)).toEqual(
        source.spec.slides[6]!.notes.ordered.map(({ label }) => label),
      )
      expect(saved.spec.slides[6]!.cfu).toEqual(source.spec.slides[6]!.cfu)
      expect(saved.spec.unitId).toBe(source.spec.unitId)
      expect(save(source, () => {}, admin).spec).toEqual(source.spec)
    })
  }
})

describe("a CFU slide's question in the editor and its answer key in the notes (issue 718)", () => {
  /** What the editor's form sends of a slide's check: the parts it shows, and the part. */
  const asTheFormSends = (spec: V2Spec) => {
    for (const slide of spec.slides) {
      if (!slide.cfu) continue
      const { question, options, answer, part } = slide.cfu
      slide.cfu = { question, options, answer, part } as Cfu
    }
  }
  const answerKeyRefusal = (slide: number, label: string) =>
    `Only an administrator can change the answer key in Slide ${slide}'s speaker notes (${label}).`

  for (const { role, admin } of roles) {
    it(`saves ${role}'s form, which holds only part of each check, and refuses a change to it`, () => {
      const source = storedV2()
      expect(save(source, asTheFormSends, admin).spec).toEqual(source.spec)
      const edits: ((spec: V2Spec) => void)[] = [
        (spec) => void (spec.slides[6]!.cfu!.question = 'Changed?'),
        (spec) => void (spec.slides[6]!.cfu!.options[3]!.value = 'Changed.'),
        (spec) => void (spec.slides[6]!.cfu!.answer = 'C'),
        (spec) => void (spec.slides[6]!.cfu!.part = 2),
      ]
      for (const edit of edits) {
        expect(() =>
          save(
            source,
            (spec) => {
              asTheFormSends(spec)
              edit(spec)
            },
            admin,
          ),
        ).toThrow(deckLinkChangeMessage(["slide 7's check for understanding"]))
      }
    })
  }

  const ordered = (spec: V2Spec, slide: number) => spec.slides[slide]!.notes.ordered
  const rowOf = (spec: V2Spec, slide: number, label: string) =>
    ordered(spec, slide).find((row) => row.label === label)!

  it("refuses a teacher's change to part 1's LOOK FOR or WHAT EACH WRONG ANSWER MEANS row", () => {
    for (const label of ['LOOK FOR', 'WHAT EACH WRONG ANSWER MEANS']) {
      const edit = (spec: V2Spec) => void (rowOf(spec, 6, label).items[0]!.value = 'Changed.')
      expect(() => save(storedV2(), edit, false), label).toThrow(answerKeyRefusal(7, label))
      // An administrator (Subject or Site: both administer the subject-grade) may change it.
      const saved = save(storedV2(), edit, true)
      expect(rowOf(saved.spec, 6, label).items[0]!.value).toBe('Changed.')
    }
  })

  it("saves a teacher's change to part 1's other rows and to every row of part 2", () => {
    const source = storedV2()
    const labels = (slide: number) => ordered(source.spec, slide).map(({ label }) => label)
    expect(labels(6)).toEqual([
      'BIG IDEA BEING CHECKED',
      'DO',
      'LOOK FOR',
      'WHAT EACH WRONG ANSWER MEANS',
      'NEXT',
    ])
    const edits: [number, string][] = [
      [6, 'BIG IDEA BEING CHECKED'],
      [6, 'DO'],
      [6, 'NEXT'],
      ...labels(7).map((label): [number, string] => [7, label]),
    ]
    expect(edits.map(([, label]) => label)).toContain('LOOK FOR')
    for (const [slide, label] of edits) {
      const saved = save(
        source,
        (spec) => void (rowOf(spec, slide, label).items[0]!.value = 'Changed.'),
        false,
      )
      expect(rowOf(saved.spec, slide, label).items[0]!.value, label).toBe('Changed.')
    }
    // Sending the answer key back unchanged is not a change.
    expect(save(source, () => {}, false).spec).toEqual(source.spec)
  })

  it('tells the answer key by its label, wherever the row stands', () => {
    const source = storedV2()
    const rows = ordered(source.spec, 6)
    ;[rows[1], rows[2]] = [rows[2]!, rows[1]!]
    expect(rows[1]!.label).toBe('LOOK FOR')
    const edit = (index: number) => (spec: V2Spec) =>
      void (ordered(spec, 6)[index]!.items[0]!.value = 'Changed.')
    expect(() => save(source, edit(1), false)).toThrow(answerKeyRefusal(7, 'LOOK FOR'))
    expect(ordered(save(source, edit(2), false).spec, 6)[2]!.items[0]!.value).toBe('Changed.')
  })
})
