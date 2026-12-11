import { describe, expect, it } from 'vitest'

import { deckLinkChangeMessage, deckLinkChanges } from '../../src/decks/linkCheck'
import { storeDeckSpec } from '../../src/decks/storage'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { pilotV2 } from '../helpers/pilotV2Fixture'

type Doc = Record<string, unknown>
type Block = Doc & { type: string; template: string; figure: string; art_id?: string }
type Slide = Doc & {
  id: string
  phase: string
  check_for_understanding: boolean
  title: string
  resources: Doc[]
  quiz_links?: Doc[]
  blocks: Block[]
  notes: { say: Doc[] }
}
type Spec = Doc & { hero: Doc; slides: Slide[] }

/** A stored spec with row ids on slides and blocks, a resource and a quiz link on slide 1. */
function stored(): Spec {
  const spec = storeDeckSpec(pilotDeckSpec()) as Spec
  spec.slides.forEach((slide, index) => {
    slide.id = `slide-${index}`
    slide.blocks.forEach((block, blockIndex) => {
      block.id = `slide-${index}-block-${blockIndex}`
    })
  })
  spec.slides[0]!.resources = [{ value: 'hand_lens' }]
  spec.slides[0]!.quiz_links = [{ value: 'https://quiz.example/question/q01' }]
  return spec
}

function changes(edit: (spec: Spec) => void): string[] {
  const after = structuredClone(stored())
  edit(after)
  return deckLinkChanges(stored(), after)
}

/** The same spec as another saved version stores it: every row has a new id. */
function newRowIds(spec: Spec) {
  spec.slides.forEach((slide, index) => {
    slide.id = `saved-${index}`
    slide.blocks.forEach((block, blockIndex) => (block.id = `saved-${index}-${blockIndex}`))
  })
}

it('passes a change to words only', () => {
  expect(
    changes((spec) => {
      spec.slides[2]!.title = 'A new title'
      spec.slides[2]!.notes.say[0]!.value = 'A new note'
      spec.lesson_title_short = 'A new lesson title'
    }),
  ).toEqual([])
})

it('compares two saved versions, whose row ids differ, by what is at each position', () => {
  expect(changes(newRowIds)).toEqual([])
  expect(
    changes((spec) => {
      newRowIds(spec)
      spec.slides[5]!.phase = 'model'
    }),
  ).toEqual(["slide 6's phase (explain → model)"])
})

it('refuses each change that could move or drop a link or picture', () => {
  const cases: [string, (spec: Spec) => void][] = [
    ['the number of slides (14 → 13)', (spec) => void spec.slides.pop()],
    [
      'the number of slides (14 → 15)',
      (spec) => void spec.slides.push({ ...spec.slides[0]!, id: 'new' }),
    ],
    [
      'the order of the slides',
      (spec) => void ([spec.slides[0], spec.slides[1]] = [spec.slides[1]!, spec.slides[0]!]),
    ],
    [
      'the order of the slides',
      (spec) => {
        newRowIds(spec)
        spec.slides.reverse()
      },
    ],
    [
      'whether slide 1 is a check for understanding (no → yes)',
      (spec) => void (spec.slides[0]!.check_for_understanding = true),
    ],
    [
      'whether slide 2 is a check for understanding (yes → no)',
      (spec) => void (spec.slides[1]!.check_for_understanding = false),
    ],
    ["slide 6's phase (explain → model)", (spec) => void (spec.slides[5]!.phase = 'model')],
    ["slide 1's resources", (spec) => void (spec.slides[0]!.resources = [])],
    ["slide 1's resources", (spec) => void (spec.slides[0]!.resources[0]!.value = 'microscope')],
    ["slide 1's quiz links", (spec) => void spec.slides[0]!.quiz_links!.pop()],
    [
      "slide 2's quiz links",
      (spec) => void (spec.slides[1]!.quiz_links = [{ value: 'https://q' }]),
    ],
    ["slide 1's blocks", (spec) => void spec.slides[0]!.blocks.pop()],
    ["the order of slide 1's blocks", (spec) => void spec.slides[0]!.blocks.reverse()],
    [
      "the order of slide 1's blocks",
      (spec) => {
        newRowIds(spec)
        spec.slides[0]!.blocks.reverse()
      },
    ],
    ["slide 1, block 2's type", (spec) => void (spec.slides[0]!.blocks[1]!.type = 'numbered')],
    [
      "slide 2, block 2's template",
      (spec) => void (spec.slides[1]!.blocks[1]!.template = 'animal_cell'),
    ],
    ["slide 2, block 2's figure", (spec) => void (spec.slides[1]!.blocks[1]!.figure = 'fig_1')],
    ["slide 1, block 1's picture", (spec) => void (spec.slides[0]!.blocks[0]!.art_id = 'other')],
    ['the cover picture', (spec) => void (spec.hero.art_id = 'other')],
  ]
  for (const [change, edit] of cases) expect(changes(edit)[0], change).toBe(change)
})

it("refuses a change to a resource's match setting, which decides whether it is a link", () => {
  const cases: ((notes: Doc[]) => void)[] = [
    (notes) => void (notes[0]!.match = 'do_not_use'),
    (notes) => void (notes[1]!.match = 'best_match'),
    (notes) => void (notes[0]!.key = 'other.video'),
    (notes) => void notes.pop(),
    (notes) => void notes.reverse(),
  ]
  for (const edit of cases) {
    expect(
      changes((spec) => edit((spec.glance as { resource_notes: Doc[] }).resource_notes)),
    ).toEqual(["the resources' match settings (which resources are links)"])
  }
  expect(
    changes(
      (spec) =>
        void ((spec.glance as { resource_notes: Doc[] }).resource_notes[0]!.note = 'A new note'),
    ),
  ).toEqual([])
})

it('refuses a reorder of rows whose compared values are the same, by their row ids', () => {
  // Slides 3 and 4 (and slide 3's blocks 1 and 2) alike in everything the check compares.
  const alike = (): Spec => {
    const spec = stored()
    const blocks = spec.slides[2]!.blocks
    blocks[1] = { ...structuredClone(blocks[0]!), id: 'slide-2-block-1' }
    spec.slides[3] = { ...structuredClone(spec.slides[2]!), id: 'slide-3', title: 'Other title' }
    spec.slides[3]!.blocks.forEach((block, index) => (block.id = `slide-3-block-${index}`))
    return spec
  }
  const swapped = (edit: (spec: Spec) => void) => {
    const after = alike()
    edit(after)
    return deckLinkChanges(alike(), after)
  }
  expect(
    swapped((spec) => void ([spec.slides[2], spec.slides[3]] = [spec.slides[3]!, spec.slides[2]!])),
  ).toEqual(['the order of the slides'])
  expect(swapped((spec) => void spec.slides[2]!.blocks.reverse())).toEqual([
    "the order of slide 3's blocks",
  ])
  // Without shared row ids the unchanged slides are found in each other's places. (Slide 3's two
  // blocks are exact copies, so swapping those changes nothing at all.)
  expect(
    swapped((spec) => {
      newRowIds(spec)
      ;[spec.slides[2], spec.slides[3]] = [spec.slides[3]!, spec.slides[2]!]
    }),
  ).toEqual(['the order of the slides'])
})

/** Neighbouring pilot slides that differ only in their words: indexes of the first of each pair. */
function pairsAlikeInLinks(): number[] {
  const slides = stored().slides
  const signature = (slide: Slide) =>
    JSON.stringify([
      slide.phase,
      slide.check_for_understanding,
      slide.resources,
      slide.quiz_links ?? [],
      slide.blocks.map((block) => [block.type, block.template, block.figure, block.art_id]),
    ])
  return slides
    .map((_, index) => index)
    .filter(
      (index) =>
        index + 1 < slides.length && signature(slides[index]!) === signature(slides[index + 1]!),
    )
}

it('refuses a swap of two distinct explain slides with the same blocks and no resources, by row ids', () => {
  // Pilot slides 6 and 7: both explain slides of one text block, no resource and no quiz link, with
  // different words. The swap reverses their row ids, so the order changed.
  const swap = (spec: Spec) =>
    void ([spec.slides[5], spec.slides[6]] = [spec.slides[6]!, spec.slides[5]!])
  expect(changes(swap)).toEqual(['the order of the slides'])
  expect(
    changes((spec) => {
      newRowIds(spec)
      swap(spec)
    }),
  ).toEqual(['the order of the slides'])
})

it('refuses a reorder of saved slides alike in every link, even with their words edited', () => {
  const pairs = pairsAlikeInLinks()
  expect(pairs.length).toBeGreaterThan(0)
  for (const index of pairs) {
    const swap = (spec: Spec) => {
      newRowIds(spec)
      ;[spec.slides[index], spec.slides[index + 1]] = [spec.slides[index + 1]!, spec.slides[index]!]
    }
    expect(changes(swap), `slides ${index + 1} and ${index + 2}`).toEqual([
      'the order of the slides',
    ])
    expect(
      changes((spec) => {
        swap(spec)
        spec.slides[index + 1]!.title = 'Edited after the move'
      }),
      `slides ${index + 1} and ${index + 2}, one edited`,
    ).toEqual(['the order of the slides'])
  }
})

it('passes a saved version whose words make one slide the same as its neighbour', () => {
  for (const index of pairsAlikeInLinks()) {
    expect(
      changes((spec) => {
        newRowIds(spec)
        spec.slides[index + 1] = { ...structuredClone(spec.slides[index]!), id: 'edited' }
      }),
      `slide ${index + 2} written like slide ${index + 1}`,
    ).toEqual([])
  }
})

it('refuses adding or removing the Safety slide, which moves every later slide', () => {
  const rules = (spec: Spec) => (spec.safety as { rules: Doc[] }).rules
  expect(rules(stored())).toEqual([])
  expect(changes((spec) => void rules(spec).push({ value: 'Wash your hands' }))).toEqual([
    'whether there is a Safety slide (no → yes)',
  ])
  const withRules = (): Spec => {
    const spec = stored()
    rules(spec).push(
      { value: 'Wash your hands', id: 'rule-0' },
      { value: 'Tie hair back', id: 'rule-1' },
    )
    return spec
  }
  const after = withRules()
  rules(after).length = 0
  expect(deckLinkChanges(withRules(), after)).toEqual([
    'whether there is a Safety slide (yes → no)',
  ])
  // Changing the rules' words, or how many there are, keeps the slide where it is.
  const edited = withRules()
  rules(edited).pop()
  rules(edited)[0]!.value = 'Wash and dry your hands'
  expect(deckLinkChanges(withRules(), edited)).toEqual([])
})

it('names every change in one plain message', () => {
  const found = changes((spec) => {
    spec.slides[5]!.phase = 'model'
    spec.hero.art_id = 'other'
  })
  expect(found).toEqual(['the cover picture', "slide 6's phase (explain → model)"])
  expect(deckLinkChangeMessage(found)).toBe(
    "This would change the cover picture, slide 6's phase (explain → model). These decide where links and pictures appear, so only a new file from ARES can change them. Nothing was changed.",
  )
})

describe('the fields only ARES may change (issue 712)', () => {
  type V2 = Doc & {
    cfu_expected: Doc[]
    slides: (Doc & { cfu_id: string; cfu?: Doc & { options: Doc[] } })[]
  }
  /** P2's lesson 9 as stored, with every row given an id `prefix-n`. */
  const storedV2 = (prefix: string) => {
    let next = 0
    const label = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map((row) =>
            row && typeof row === 'object'
              ? { ...(label(row) as Doc), id: `${prefix}-${next++}` }
              : row,
          )
        : value && typeof value === 'object'
          ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, label(child)]))
          : value
    return label(storeDeckSpec(structuredClone(pilotV2[9].spec))) as V2
  }

  it('passes the same IDs and checks for understanding in another saved version', () => {
    expect(deckLinkChanges(storedV2('a'), storedV2('b'))).toEqual([])
  })

  it('refuses a change to the IDs or to a check for understanding', () => {
    const edits: [string, (spec: V2) => void][] = [
      ['the unit ID', (spec) => void (spec.unitId = 'ARES-U-AAAAAAAA')],
      ['the lesson ID', (spec) => void delete spec.lessonId],
      ['the checks for understanding the lesson expects', (spec) => void (spec.cfu_expected = [])],
      [
        'the checks for understanding held back',
        (spec) => void (spec.cfu_held = [{ value: 'C1' }]),
      ],
      ['the exit ticket', (spec) => void (spec.exit_ticket = 'One sentence')],
      ["slide 7's check for understanding", (spec) => void (spec.slides[6]!.cfu_id = '')],
      [
        "slide 8's check for understanding",
        (spec) => void (spec.slides[7]!.cfu!.options[2]!.value = 'Another option'),
      ],
      ["slide 8's check for understanding", (spec) => void delete spec.slides[7]!.cfu],
    ]
    for (const [change, edit] of edits) {
      const after = storedV2('b')
      edit(after)
      expect(deckLinkChanges(storedV2('a'), after), change).toEqual([change])
    }
  })

  it('says why in the refusal', () => {
    expect(deckLinkChangeMessage(["slide 7's check for understanding", 'the unit ID'])).toBe(
      "This would change slide 7's check for understanding, the unit ID. These come from ARES with the lesson, so only a new file from ARES can change them. Nothing was changed.",
    )
    expect(deckLinkChangeMessage(['the cover picture', 'the lesson ID'])).toBe(
      'This would change the cover picture, the lesson ID. These decide where links and pictures appear or come from ARES with the lesson, so only a new file from ARES can change them. Nothing was changed.',
    )
  })
})
