import { expect, it } from 'vitest'

import {
  comparableDeckContent,
  deckFieldSplit,
  readDeckAids,
  storeDeckAids,
  storeDeckSpec,
} from '../../src/decks/storage'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const spec = pilotDeckSpec()

const aids = {
  aids: [
    {
      kind: 'reference_sheet',
      title: 'Cell parts',
      slide: spec.slides[0]!.title,
      intro: '',
      sections: [{ text: 'Use the table', table: [['Heading'], ['Text & <size>', '']] }],
    },
  ],
}

it('changes the content fingerprint when only the aids change', () => {
  const storedSpec = storeDeckSpec(spec)
  const changed = structuredClone(aids)
  changed.aids[0]!.sections[0]!.table[1]![1] = 'New cell text'
  const content = { spec: storedSpec, aids: storeDeckAids(aids).aids }
  expect(readDeckAids(content.aids)).toEqual(aids)
  expect(comparableDeckContent(content)).toBe(comparableDeckContent(structuredClone(content)))
  expect(comparableDeckContent(content)).not.toBe(
    comparableDeckContent({ spec: storedSpec, ...storeDeckAids(changed) }),
  )
})

it('carries source aids forward when a slide edit is saved', () => {
  const slide = { id: 'slide-1', title: 'Original slide title' }
  const source = { spec: { slides: [slide] }, ...storeDeckAids(aids) }
  const candidate = { spec: { slides: [{ ...slide, title: 'Changed slide title' }] }, aids: [] }
  const prepared = deckFieldSplit.prepare(candidate, source, true)
  const proseOnly = deckFieldSplit.restrict(prepared, source, false, (message) => {
    throw new Error(`The deck edit should be accepted: ${message}`)
  })
  for (const save of [prepared, proseOnly]) {
    expect(save.spec).toMatchObject(candidate.spec)
    expect(readDeckAids(save.aids)).toEqual(aids)
  }
})
