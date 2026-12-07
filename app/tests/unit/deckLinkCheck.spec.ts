import { expect, it } from 'vitest'

import { deckLinkChangeMessage, deckLinkChanges } from '../../src/decks/linkCheck'
import { storeDeckSpec } from '../../src/decks/storage'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

type Doc = Record<string, unknown>
type Block = Doc & { type: string; template: string; figure: string; art_id?: string }
type Slide = Doc & {
  id: string
  phase: string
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

it('passes a change to words only', () => {
  expect(
    changes((spec) => {
      spec.slides[2]!.title = 'A new title'
      spec.slides[2]!.notes.say[0]!.value = 'A new note'
      spec.lesson_title_short = 'A new lesson title'
    }),
  ).toEqual([])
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
    ["slide 6's phase (explain → model)", (spec) => void (spec.slides[5]!.phase = 'model')],
    ["slide 1's resources", (spec) => void (spec.slides[0]!.resources = [])],
    ["slide 1's resources", (spec) => void (spec.slides[0]!.resources[0]!.value = 'microscope')],
    ["slide 1's quiz links", (spec) => void spec.slides[0]!.quiz_links!.pop()],
    [
      "slide 2's quiz links",
      (spec) => void (spec.slides[1]!.quiz_links = [{ value: 'https://q' }]),
    ],
    ["slide 1's blocks", (spec) => void spec.slides[0]!.blocks.pop()],
    ["slide 1's blocks", (spec) => void spec.slides[0]!.blocks.reverse()],
    ["slide 1, block 2's type", (spec) => void (spec.slides[0]!.blocks[1]!.type = 'numbered')],
    [
      "slide 2, block 2's template",
      (spec) => void (spec.slides[1]!.blocks[1]!.template = 'animal_cell'),
    ],
    ["slide 2, block 2's figure", (spec) => void (spec.slides[1]!.blocks[1]!.figure = 'fig_1')],
    ["slide 1, block 1's picture", (spec) => void (spec.slides[0]!.blocks[0]!.art_id = 'other')],
    ['the cover picture', (spec) => void (spec.hero.art_id = 'other')],
  ]
  // Swapping two slides also changes what sits at each position, so only the first change is fixed.
  for (const [change, edit] of cases) expect(changes(edit)[0], change).toBe(change)
})

it('names every change in one plain message', () => {
  const found = changes((spec) => {
    spec.slides[5]!.phase = 'model'
    spec.hero.art_id = 'other'
  })
  expect(found).toEqual(['the cover picture', "slide 6's phase (explain → model)"])
  expect(deckLinkChangeMessage(found)).toBe(
    "This save would change the cover picture, slide 6's phase (explain → model). These decide where links and pictures appear, so only a new file from ARES can change them. Nothing was saved.",
  )
})
