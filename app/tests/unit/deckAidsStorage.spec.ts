import { expect, it } from 'vitest'

import {
  comparableDeckContent,
  deckFieldSplit,
  readDeckAids,
  readDeckAidsFile,
  storeDeckAids,
  storeDeckSpec,
} from '../../src/decks/storage'
import { deckImportFingerprint } from '../../src/decks/importFiles'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { drawnHandout } from '../helpers/drawnHandout'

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

it('reads legacy native text rows and compares them to the same uploaded handout', () => {
  const stored = {
    spec: storeDeckSpec(spec),
    aids: [
      {
        id: 'old-aid',
        kind: 'reference_sheet',
        title: 'Old handout',
        slide: spec.slides[0]!.title,
        intro: null,
        answers: [],
        sections: [
          {
            id: 'old-section',
            figure: null,
            after_figure: null,
            cards: [{ id: 'old-card', value: 'Text only', figure: null }],
            table: [{ id: 'old-row', cells: [{ id: 'old-cell', value: '', figure: null }] }],
          },
        ],
      },
    ],
  }
  const file = {
    aids: [
      {
        kind: 'reference_sheet',
        title: 'Old handout',
        slide: spec.slides[0]!.title,
        intro: '',
        sections: [{ table: [['']], cards: ['Text only'] }],
      },
    ],
  }
  expect(readDeckAidsFile(stored)).toEqual(file)
  expect(comparableDeckContent(stored)).toBe(
    comparableDeckContent({ spec: stored.spec, ...storeDeckAids(file) }),
  )
})

it('retains empty text, optional fields and key order, including after a version save', () => {
  const slide = { id: 'slide-1', title: 'Before' }
  const source = { spec: { slides: [slide] }, ...storeDeckAids(drawnHandout) }
  const candidate = {
    spec: { slides: [{ ...slide, title: 'After' }] },
    ...storeDeckAids(aids),
  }
  const prepared = deckFieldSplit.prepare(candidate, source, true)
  for (const admin of [false, true]) {
    const saved = deckFieldSplit.restrict(prepared, source, admin, (message) => {
      throw new Error(message)
    })
    expect(saved.spec).toEqual(candidate.spec)
    expect(JSON.stringify(readDeckAidsFile(saved))).toBe(JSON.stringify(drawnHandout))
  }
})

it('detects a change to just a drawing or its caption', () => {
  const fingerprint = (aids: typeof drawnHandout) =>
    deckImportFingerprint({
      raw: spec,
      aids,
      title: spec.lesson_title_short,
      lessonNumber: 1,
      artIds: new Set(),
    })
  const comparable = (aids: typeof drawnHandout) =>
    comparableDeckContent({ spec: storeDeckSpec(spec), ...storeDeckAids(aids) })
  const caption = structuredClone(drawnHandout)
  caption.aids[0]!.sections[0]!.after_figure = 'Write a label.'
  const drawing = structuredClone(drawnHandout)
  const section = drawing.aids[0]!.sections[0]!
  section.figure = { ...section.figure, shapes: [{ ...section.figure.shapes[0]!, x: 3 }] }
  expect(fingerprint(structuredClone(drawnHandout))).toBe(fingerprint(drawnHandout))
  for (const changed of [caption, drawing]) {
    expect(fingerprint(changed)).not.toBe(fingerprint(drawnHandout))
    expect(comparable(changed)).not.toBe(comparable(drawnHandout))
  }
})
