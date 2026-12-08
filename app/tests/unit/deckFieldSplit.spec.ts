import { describe, expect, it } from 'vitest'

import { deckFieldAccess, describeDeckPath } from '../../src/decks/fieldShape'
import { deckFieldSplit, readDeckSpec, storeDeckSpec } from '../../src/decks/storage'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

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

/** The stored pilot spec with a row id on every array row, as Payload stores and posts it. */
function storedWithIds(): { spec: Spec } {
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
  const spec = label(storeDeckSpec(pilotDeckSpec())) as Spec
  // The pilot has no answer key in these notes; give it one so administrators have one to edit.
  spec.unit_map_notes.answer_key = [{ value: 'Cells', id: 'unit-map-key' }]
  spec.safety.notes.answer_key = [{ value: 'Wash hands', id: 'safety-key' }]
  return { spec }
}

const roles = [
  { role: 'a teacher with editing access', admin: false },
  { role: 'an administrator', admin: true },
] as const

function save(source: { spec: Spec }, edit: (spec: Spec) => void, admin: boolean) {
  const candidate = structuredClone(source)
  edit(candidate.spec)
  const prepared = deckFieldSplit.prepare(candidate, source, true)
  return deckFieldSplit.restrict(prepared, source, admin, (message) => {
    throw new Error(message)
  }) as { spec: Spec }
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
