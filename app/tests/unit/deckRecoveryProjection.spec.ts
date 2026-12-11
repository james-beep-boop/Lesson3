import { expect, it } from 'vitest'

import { applyCapture, captureAnchors, projectCapture } from '../../src/lib/editRecovery/projection'
import { deckSeries } from '../../src/lib/versionSeries'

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
