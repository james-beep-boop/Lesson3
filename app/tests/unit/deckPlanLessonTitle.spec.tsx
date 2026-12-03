// @vitest-environment jsdom
/**
 * The plan-changed notice on the lesson page's Slides line, and the choice of which decks get it
 * (issue 535). The recorded title itself is written by the database hook and is covered by
 * tests/int/deckPlanLessonTitle.int.spec.ts.
 */
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import DocStrip from '../../src/components/DocStrip'
import { changedPlanLessonTitles } from '../../src/decks/planLessonTitle'

const decks = [
  { id: 101, lessonNumber: 1, officialVersion: 201 },
  { id: 102, lessonNumber: 2, officialVersion: 202 },
  { id: 103, lessonNumber: 3, officialVersion: 203 },
]
const lessons = [
  { number: 1, title: 'Cells' },
  { number: 2, title: 'Tissues' },
  { number: 3, title: 'Organs' },
]

/** Stands in for `payload.find` on deck versions. Only the recorded titles matter here. */
function recordedTitles(titles: Record<number, string | null>): Payload {
  const docs = Object.entries(titles).map(([id, planLessonTitle]) => ({
    id: Number(id),
    planLessonTitle,
  }))
  return { find: async () => ({ docs }) } as unknown as Payload
}

describe('changedPlanLessonTitles', () => {
  it('lists only the deck whose lesson the plan has retitled', async () => {
    const changed = await changedPlanLessonTitles(
      recordedTitles({ 201: 'Cells', 202: 'Tissue', 203: 'Organs' }),
      decks,
      lessons,
    )
    expect([...changed]).toEqual([[102, 'Tissue']])
  })

  it('lists nothing while every recorded title matches', async () => {
    const changed = await changedPlanLessonTitles(
      recordedTitles({ 201: 'Cells', 202: 'Tissues', 203: 'Organs' }),
      decks,
      lessons,
    )
    expect(changed.size).toBe(0)
  })

  it('lists nothing for a deck made before titles were recorded', async () => {
    const changed = await changedPlanLessonTitles(
      recordedTitles({ 201: null, 202: 'Tissues', 203: null }),
      decks,
      lessons,
    )
    expect(changed.size).toBe(0)
  })

  it('lists a deck whose lesson has left the plan', async () => {
    const changed = await changedPlanLessonTitles(
      recordedTitles({ 201: 'Cells', 202: 'Tissues', 203: 'Organs' }),
      decks,
      lessons.slice(0, 2),
    )
    expect([...changed]).toEqual([[103, 'Organs']])
  })
})

describe('DocStrip slides line', () => {
  it('shows the notice only beside a deck made for a title the plan has since changed', () => {
    const html = renderToStaticMarkup(
      <DocStrip
        versionId={7}
        tags={[]}
        slideDecks={[
          { id: 101, lessonNumber: 1, officialVersion: 201, madeForTitle: null },
          {
            id: 102,
            lessonNumber: 2,
            officialVersion: 202,
            madeForTitle: 'Tissue',
            hasAids: true,
          },
        ]}
      />,
    )
    expect(html).toContain(
      'This presentation was made for “Tissue”. The lesson plan has changed since.',
    )
    expect(html.split('This presentation was made for').length - 1).toBe(1)
    expect(html).toContain('Presentation · Lesson 1')
    expect(html).toContain('Teacher aids (.zip)')
    expect(html.split('Teacher aids (.zip)').length - 1).toBe(1)
    expect(html).toContain('planVersion=7&amp;deckVersion=202&amp;as=aids')
    expect(html).not.toContain('decks/101/download?planVersion=7&amp;deckVersion=201&amp;as=aids')
    expect(html).toContain('planVersion=7&amp;deckVersion=201&amp;as=pptx')
  })
})
