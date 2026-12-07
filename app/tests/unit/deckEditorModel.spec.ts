import { expect, it } from 'vitest'

import {
  entrySections,
  slideName,
  slidePreview,
  type DeckSection,
} from '../../src/components/DeckEditor/model'
import { storeDeckSpec } from '../../src/decks/storage'
import { deckFormState as formState } from '../helpers/deckFormState'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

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

it('gathers the deck-wide parts, without any slide', () => {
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

it('previews the slide with its words, without builder icon names', () => {
  const preview = slidePreview(fields, 0)
  expect(preview.title).toBe('Listen: Amina cuts her finger')
  expect(preview.blocks.map(({ type }) => type)).toEqual(['illustration', 'bullets'])
  expect(preview.blocks[1]!.items).toHaveLength(3)
  expect(preview.blocks[1]!.items.join('')).not.toContain('::')
  const typed = { ...fields, 'spec.slides.0.title': { value: 'Typed title' } }
  expect(slidePreview(typed, 0).title).toBe('Typed title')
})
