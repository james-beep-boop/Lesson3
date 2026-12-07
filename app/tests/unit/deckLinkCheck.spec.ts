import { expect, it } from 'vitest'

import { deckLinkChangeMessage, deckLinkChanges } from '../../src/decks/linkCheck'
import { storeDeckSpec } from '../../src/decks/storage'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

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
      "slide 1, block 1's type",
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
  // Without shared row ids the same swap looks like two edited titles, which is allowed.
  expect(
    swapped((spec) => {
      newRowIds(spec)
      ;[spec.slides[2], spec.slides[3]] = [spec.slides[3]!, spec.slides[2]!]
    }),
  ).toEqual([])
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
