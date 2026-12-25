// @vitest-environment jsdom
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { Payload } from 'payload'
import type { User } from '../../src/payload-types'
import LessonReference from '../../src/components/LessonReference'
import PostReferenceFrame from '../../src/components/Discussions/PostReferenceFrame'
import { presentationHref, splitReferenceLabel } from '../../src/lib/lessonReference'
import { resolveVersionReferences } from '../../src/lib/resolveLessonReferences'

afterEach(cleanup)
const user = { id: 7 } as User

describe('shared lesson references', () => {
  it('includes a named slide in the presentation link', () => {
    expect(presentationHref(601, 3, 1830, undefined, 3)).toBe(
      '/lessons/601?presentation=1830&slide=3#lesson-3',
    )
    expect(presentationHref(601, 3, 1830, 4, 1)).toBe(
      '/lessons/601?presentation=1830&planVersion=4&slide=1#lesson-3',
    )
    expect(presentationHref(601, 3, 1830, undefined, null)).toBe(
      '/lessons/601?presentation=1830#lesson-3',
    )
  })

  it('uses batched caller-scoped reads, deduplicates versions, and only compares readable sources', async () => {
    const find = vi
      .fn()
      .mockResolvedValueOnce({
        docs: [
          { id: 12, lessonPlan: 3, sourceVersion: 11 },
          { id: 14, lessonPlan: 3, sourceVersion: 13 },
        ],
      })
      .mockResolvedValueOnce({ docs: [{ id: 11 }] })
    const refs = await resolveVersionReferences({ find } as unknown as Payload, user, [
      { refVersion: 12, refLabel: 'Fractions · v1.0.1' },
      { refVersion: 12, refLabel: 'Fractions · v1.0.1' },
      { refVersion: 14, refLabel: 'Fractions · v1.0.2' },
      { refVersion: null, refLabel: 'Fractions · v0.9.0' },
      { refVersion: null, refLabel: null },
    ])
    expect(find).toHaveBeenCalledTimes(2)
    expect(find.mock.calls[0][0]).toMatchObject({
      overrideAccess: false,
      user,
      where: { id: { in: [12, 14] } },
      depth: 0,
    })
    expect(find.mock.calls[1][0]).toMatchObject({
      overrideAccess: false,
      user,
      where: { id: { in: [11, 13] } },
    })
    expect(refs[0]).toEqual({
      label: 'Fractions · v1.0.1',
      lessonHref: '/lessons/3?version=12',
      compareHref: '/lessons/3/compare?from=11&to=12',
    })
    expect(refs[2]?.compareHref).toBeNull()
    expect(refs[3]).toEqual({ label: 'Fractions · v0.9.0', lessonHref: null, compareHref: null })
    expect(refs[4]).toBeNull()
  })

  it('keeps a deleted presentation version a presentation: its reference is cleared, its label kept', async () => {
    const find = vi.fn()
    // Deleting the version sets `refDeckVersion` to null; only the server-written label is left.
    const presentations = [
      'Cells · Lesson 2 presentation (1.0.2)',
      'Chemicals of Life · Lesson 12 presentation (?)',
      'Lesson 3 presentation · Lesson 1 presentation (2.0.0)',
      'A presentation',
    ]
    // Lesson labels always end "· v<version>", even when the plan's name mentions a presentation.
    const lessons = [
      'Fractions · v1.0.1',
      'Lesson 1 presentation (draft) · v1.0.0',
      'A lesson version',
    ]
    const refs = await resolveVersionReferences(
      { find } as unknown as Payload,
      user,
      [...presentations, ...lessons].map((refLabel) => ({
        refVersion: null,
        refDeckVersion: null,
        refLabel,
      })),
    )
    expect(find).not.toHaveBeenCalled()
    expect(refs).toEqual([
      ...presentations.map((label) => ({
        label,
        lessonHref: null,
        compareHref: null,
        presentation: true,
      })),
      ...lessons.map((label) => ({ label, lessonHref: null, compareHref: null })),
    ])
    render(<LessonReference reference={refs[0]!} />)
    expect(screen.getByText('Presentation:')).toBeTruthy()
    expect(screen.getByText('(this version is no longer available)')).toBeTruthy()
  })

  it('links retained working copies for a Teacher using only parent ids and the saved labels', async () => {
    const find = vi.fn().mockImplementation(async ({ collection, overrideAccess }) => {
      if (collection === 'decks') {
        return { docs: [{ id: 4, lessonPlan: 3, lessonNumber: 2, officialVersion: 21 }] }
      }
      if (collection === 'lesson-plans') return { docs: [{ id: 3, officialVersion: 13 }] }
      if (!overrideAccess) return { docs: [] }
      return {
        docs:
          collection === 'lesson-bundle-versions'
            ? [{ id: 12, lessonPlan: 3 }]
            : [
                { id: 20, deck: 4 },
                { id: 21, deck: 4 },
              ],
      }
    })
    const refs = await resolveVersionReferences({ find } as unknown as Payload, user, [
      { refVersion: 12, refLabel: 'Cells · v1.0.1' },
      { refVersion: 14, refLabel: 'Cells · v1.0.2' },
      { refDeckVersion: 20, refLabel: 'Cells · Lesson 2 presentation (1.0.1)' },
      { refDeckVersion: 21, refLabel: 'Cells · Lesson 2 presentation (1.0.2)' },
    ])
    expect(refs.map((ref) => ref?.lessonHref)).toEqual([
      '/lessons/3?version=12',
      null,
      '/lessons/3?presentation=20#lesson-2',
      null,
    ])
    expect(refs.map((ref) => ref?.compareHref)).toEqual([null, null, null, null])
    expect(
      find.mock.calls
        .filter(([options]) => options.overrideAccess)
        .map(([options]) => options.select),
    ).toEqual([{ lessonPlan: true }, { deck: true }])
  })

  it('does not hide a database failure as an unavailable reference', async () => {
    const failure = new Error('database unavailable')
    const find = vi.fn().mockRejectedValue(failure)
    await expect(
      resolveVersionReferences({ find } as unknown as Payload, user, [{ refVersion: 12 }]),
    ).rejects.toBe(failure)
  })

  it('shows an unavailable snapshot without a lesson or comparison link', () => {
    render(
      <LessonReference
        reference={{ label: 'Fractions · v1.0.1', lessonHref: null, compareHref: null }}
      />,
    )
    expect(screen.getByText('Fractions · v1.0.1')).toBeTruthy()
    expect(screen.getByText('(this version is no longer available)')).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('renders a whole-lesson link without an unavailable-version warning', () => {
    render(
      <LessonReference
        reference={{ label: 'Fractions', lessonHref: '/lessons/3', compareHref: null }}
        className="msg-link"
      />,
    )
    expect(
      screen.getByRole('link', { name: 'Fractions, opens in a new tab' }).getAttribute('href'),
    ).toBe('/lessons/3')
    expect(screen.queryByText('(this version is no longer available)')).toBeNull()
  })

  // Operator decision 2026-10-22: on the forum and in Messages a reference keeps the reader's place.
  it('opens the lesson and the comparison in a new tab, without a handle back to this page', () => {
    render(
      <LessonReference
        reference={{
          label: 'Fractions · v1.0.1',
          lessonHref: '/lessons/3?version=7',
          compareHref: '/lessons/3/compare?from=6&to=7',
        }}
      />,
    )
    const links = screen.getAllByRole('link')
    expect(links.map((a) => a.getAttribute('aria-label'))).toEqual([
      'Fractions · v1.0.1, opens in a new tab',
      'Compare changes, opens in a new tab',
    ])
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank')
      expect(a.getAttribute('rel')).toBe('noopener noreferrer')
    }
  })
})

describe('the frame under a forum post', () => {
  const plan = {
    label: 'Moments of Equilibrium · v1.0.1',
    name: 'Moments of Equilibrium · Lesson 1',
    detail: 'Lesson plan · Physics · Grade 10 · Version 1.0.1',
    lessonHref: '/lessons/3?version=7',
    compareHref: '/lessons/3/compare?from=6&to=7',
  }
  const links = () =>
    screen
      .queryAllByRole('link')
      .map((a) => [a.getAttribute('aria-label'), a.getAttribute('href'), a.getAttribute('target')])

  it('opens the lesson plan and compares its changes, at the addresses Messages uses', () => {
    render(<PostReferenceFrame reference={plan} />)
    expect(screen.getByText(plan.name)).toBeTruthy()
    expect(screen.getByText(plan.detail)).toBeTruthy()
    expect(links()).toEqual([
      ['Open lesson plan, opens in a new tab', plan.lessonHref, '_blank'],
      ['Compare changes, opens in a new tab', plan.compareHref, '_blank'],
    ])
  })

  it('opens a presentation, with nothing to compare', () => {
    const lessonHref = '/lessons/5?presentation=44#lesson-3'
    render(
      <PostReferenceFrame
        reference={{ ...plan, lessonHref, compareHref: null, presentation: true }}
      />,
    )
    expect(links()).toEqual([['Open presentation, opens in a new tab', lessonHref, '_blank']])
  })

  it('says when the version is gone, and has no button', () => {
    render(<PostReferenceFrame reference={{ ...plan, lessonHref: null, compareHref: null }} />)
    expect(screen.getByText(plan.name)).toBeTruthy()
    expect(screen.getByText('(this version is no longer available)')).toBeTruthy()
    expect(links()).toEqual([])
  })
})

it.each([
  ['Cells · v1.0.1', 'Cells', null, '1.0.1'],
  ['Cells · Part · v2 · v1.0.1', 'Cells · Part · v2', null, '1.0.1'],
  ['Cells · v?', 'Cells', null, null],
  ['Cells · Lesson 12 presentation (1.0.2)', 'Cells', 12, '1.0.2'],
  ['Cells · Lesson 2 presentation (?)', 'Cells', 2, null],
  // ARES ingest keeps a line break inside a plan's name.
  ['Moments of\nEquilibrium · v1.0.1', 'Moments of\nEquilibrium', null, '1.0.1'],
  ['Moments of\r\nEquilibrium · v?', 'Moments of\r\nEquilibrium', null, null],
  ['Moments\u2028of\n\nEquilibrium · v1.0.1', 'Moments\u2028of\n\nEquilibrium', null, '1.0.1'],
  [
    'Moments of\nEquilibrium · Lesson 3 presentation (1.0.2)',
    'Moments of\nEquilibrium',
    3,
    '1.0.2',
  ],
  ['A presentation', 'A presentation', null, null],
  ['A lesson version', 'A lesson version', null, null],
])('splits the stored label “%s”', (label, name, lesson, version) => {
  expect(splitReferenceLabel(label)).toEqual({ name, lesson, version })
})
