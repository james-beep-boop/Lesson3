import { expect, it } from 'vitest'

import { entrySections } from '../../src/components/DeckEditor/model'
import { groupsOf } from '../../src/components/EditRecovery/restoreGroups'
import { storeDeckSpec } from '../../src/decks/storage'
import { applyCapture, captureAnchors, projectCapture } from '../../src/lib/editRecovery/projection'
import { deckSeries } from '../../src/lib/versionSeries'
import { deckFormState } from '../helpers/deckFormState'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { pilotV2 } from '../helpers/pilotV2Fixture'

it('restores deck prose by row ID and preserves the live structure', () => {
  const collection = deckSeries.versions
  const first = {
    id: 'one',
    title: 'First slide',
    phase: 'observe',
    notes: { say: [{ id: 'note', value: 'Read this' }] },
  }
  const second = { id: 'two', title: 'Second slide' }
  const editedNotes = { say: [{ id: 'note', value: 'Look here' }] }
  const updated = {
    spec: {
      slides: [
        { ...first, title: '', phase: 'model', notes: editedNotes },
        { id: 'gone', title: 'A new slide' },
      ],
      goals: [{ id: 'goal', value: 'New goal' }],
      hero: { art_id: 'different_picture', prompt: 'A private prompt' },
    },
  }
  const current = {
    spec: {
      slides: [second, first],
      goals: [{ id: 'goal', value: 'Old goal' }],
      hero: { art_id: 'original_picture' },
    },
  }
  const capture = projectCapture(updated, collection)
  expect(capture).toEqual({
    'deck.slides:one': { title: '' },
    'deck.slides.notes.say:note': { value: 'Look here' },
    'deck.slides:gone': { title: 'A new slide' },
    'deck.goals:goal': { value: 'New goal' },
  })
  expect(captureAnchors(current, collection)).toContainEqual({
    key: 'deck.slides:one',
    heading: 'Slide 2',
  })
  const { doc, report } = applyCapture(current, capture, collection)
  expect(report).toEqual({ applied: 3, droppedKeys: ['deck.slides:gone'] })
  expect(doc).toEqual({
    spec: {
      ...current.spec,
      slides: [second, { ...first, title: '', notes: editedNotes }],
      goals: [{ id: 'goal', value: 'New goal' }],
    },
  })
})

it("keeps a CFU part-1 slide's answer-key notes rows out of drafts, and restores the rest (issue 718)", () => {
  const collection = deckSeries.versions
  const row = (id: string, label: string, value: string) => ({
    id,
    label,
    items: [{ id: `${id}-1`, value }],
  })
  const slides = (said: string) => [
    {
      id: 'part1',
      title: 'Check',
      cfu: { part: 1 },
      notes: {
        ordered: [
          row('big', 'BIG IDEA BEING CHECKED', `Big ${said}`),
          row('do', 'DO', `Do ${said}`),
          row('look', 'LOOK FOR', `Correct answer: B ${said}`),
          row('wrong', 'WHAT EACH WRONG ANSWER MEANS', `A (M2) ${said}`),
          row('next', 'NEXT', `Next ${said}`),
        ],
      },
    },
    {
      id: 'part2',
      title: 'Why',
      cfu: { part: 2 },
      notes: { ordered: [row('look2', 'LOOK FOR', `Reason ${said}`)] },
    },
  ]
  const answerKeys = [
    'deck.slides.notes.ordered.items:look-1',
    'deck.slides.notes.ordered.items:wrong-1',
  ]
  const current = { spec: { slides: slides('as saved') } }
  const edited = { spec: { slides: slides('edited') } }

  // Not captured: every other row of part 1, and part 2's LOOK FOR, are.
  const capture = projectCapture(edited, collection)
  expect(Object.keys(capture).sort()).toEqual([
    'deck.slides.notes.ordered.items:big-1',
    'deck.slides.notes.ordered.items:do-1',
    'deck.slides.notes.ordered.items:look2-1',
    'deck.slides.notes.ordered.items:next-1',
    'deck.slides:part1',
    'deck.slides:part2',
  ])
  const anchors = captureAnchors(current, collection).map(({ key }) => key)
  for (const key of answerKeys) expect(anchors).not.toContain(key)

  // A draft saved before the rule still holds them: restoring it puts back only the rest.
  const old = {
    ...capture,
    [answerKeys[0]!]: { value: 'Correct answer: C' },
    [answerKeys[1]!]: { value: 'A means nothing' },
  }
  const { doc, report } = applyCapture(current, old, collection)
  expect(report.droppedKeys.sort()).toEqual(answerKeys)
  const [first, second] = (doc.spec as { slides: ReturnType<typeof slides> }).slides
  expect(first!.notes.ordered.map(({ items }) => items[0]!.value)).toEqual([
    'Big edited',
    'Do edited',
    'Correct answer: B as saved',
    'A (M2) as saved',
    'Next edited',
  ])
  expect(second!.notes.ordered[0]!.items[0]!.value).toBe('Reason edited')
})

type Doc = Record<string, unknown>

/** A stored spec whose rows have their form path as ID, as `deckFormState` gives them. */
function withPathIds(value: unknown, path = 'spec'): unknown {
  if (Array.isArray(value)) return value.map((row, index) => withPathIds(row, `${path}.${index}`))
  if (!value || typeof value !== 'object') return value
  return {
    ...Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, withPathIds(child, `${path}.${key}`)]),
    ),
    ...(/\.\d+$/.test(path) ? { id: path } : {}),
  }
}
const first = { spec: withPathIds(storeDeckSpec(pilotDeckSpec())) } as Doc
const ninthSpec = pilotV2[9].spec
const ninth = { spec: withPathIds(storeDeckSpec(structuredClone(ninthSpec))) } as Doc

// The keys are what stored drafts hold; only the headings are for people.
it.each([
  [
    ninth,
    'deck.slides.blocks.rows.cells:spec.slides.3.blocks.0.rows.1.cells.2',
    'Slide 4 · Block 1 · Row 2 · Column 3',
  ],
  [ninth, 'deck.slides:spec.slides.3', 'Slide 4'],
  [
    ninth,
    'deck.slides.notes.ordered.items:spec.slides.6.notes.ordered.1.items.0',
    'Slide 7 · Speaker notes · DO',
  ],
  [first, 'deck.slides.notes.say:spec.slides.1.notes.say.2', 'Slide 2 · Speaker notes · Say 3'],
  [first, 'deck.slides.notes:spec.slides.1', 'Slide 2 · Speaker notes'],
  [first, 'deck.', 'About this lesson'],
  [first, 'deck.goals:spec.goals.1', 'About this lesson · Goals 2'],
  [first, 'deck.glance.rows:spec.glance.rows.0', 'About this lesson · At a glance · Row 1'],
  [first, 'deck.unit_map_notes', 'About this lesson · Unit map: speaker notes'],
])('heads a change with the editor’s own names (%#)', (doc, key, heading) => {
  const anchors = captureAnchors(doc, deckSeries.versions)
  expect(anchors.find((anchor) => anchor.key === key)?.heading).toBe(heading)
})

it('shows no stored name anywhere in the draft comparison', () => {
  for (const doc of [first, ninth]) {
    const content = Object.fromEntries(
      Object.entries(projectCapture(doc, deckSeries.versions)).map(([key, leaves]) => [
        key,
        Object.fromEntries(Object.keys(leaves).map((leaf) => [leaf, 'Changed'])),
      ]),
    )
    const groups = groupsOf(
      { content } as Parameters<typeof groupsOf>[0],
      captureAnchors(doc, deckSeries.versions),
      {},
    )
    expect(groups.length).toBeGreaterThan(100)
    // A stored name has an underscore or starts with a small letter; the editor's never does.
    for (const { heading, lines } of groups) {
      for (const part of [...heading.split(' · '), ...lines.map(({ field }) => field)]) {
        expect(part, heading).toMatch(/^[A-Z][^_]*$/)
      }
    }
  }
})

it('names a slide’s blocks and notes as the editor does', () => {
  const anchors = new Map(
    captureAnchors(ninth, deckSeries.versions).map(({ key, heading }) => [key, heading]),
  )
  const form = deckFormState(storeDeckSpec(structuredClone(ninthSpec)))
  let compared = 0
  for (const slide of ninthSpec.slides.keys()) {
    for (const { heading, fields } of entrySections(form, slide, true)) {
      const place = heading === 'Speaker notes' ? `${heading} · ` : ''
      for (const { path, label } of fields.filter((field) => field.path.endsWith('.value'))) {
        const row = path.replace(/\.value$/, '')
        const key = `deck.${row.replace(/^spec\./, '').replace(/\.\d+/g, '')}:${row}`
        if (!anchors.has(key)) continue
        expect(anchors.get(key)).toBe(`Slide ${slide + 1} · ${place}${label}`)
        compared++
      }
    }
  }
  expect(compared).toBeGreaterThan(50)
})

it('restores a draft saved before the headings changed', () => {
  // The keys as they were written on 2026-12-26, before issue 1293.
  const stored = {
    'deck.': { lesson_oneliner: 'Draft line' },
    'deck.goals:g1': { value: 'Draft goal' },
    'deck.slides:s1': { title: 'Draft title' },
    'deck.slides.notes.say:n1': { value: 'Draft note' },
    'deck.slides.blocks.rows.cells:c1': { value: 'Draft cell' },
  }
  const row = { id: 'r1', cells: [{ id: 'c1', value: 'Cell' }] }
  const current = {
    spec: {
      lesson_oneliner: 'Line',
      goals: [{ id: 'g1', value: 'Goal' }],
      slides: [
        {
          id: 's1',
          title: 'Title',
          notes: { say: [{ id: 'n1', value: 'Note' }] },
          blocks: [{ id: 'b1', type: 'table', rows: [row] }],
        },
      ],
    },
  }
  const { doc, report } = applyCapture(current, stored, deckSeries.versions)
  expect(report).toEqual({ applied: 5, droppedKeys: [] })
  expect(projectCapture(doc, deckSeries.versions)).toEqual(stored)
})
