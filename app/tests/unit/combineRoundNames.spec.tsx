// @vitest-environment jsdom
/**
 * Issue 770 (review of #795, R6): after a replace the same number can name two versions, a person's
 * 1.0.1 from the older plan and a 1.0.1 of the new one. The Combine review must say which text is
 * which wherever it names a side, not only in the version picker.
 */
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

vi.mock('@payloadcms/ui', () => ({
  Button: ({ children, disabled, onClick }: React.ComponentProps<'button'>) => (
    <button disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
}))

import CombineVersions, {
  choiceLabels,
  nothingToCombine,
  sideName,
  versionName,
  type Comparison,
} from '@/components/CombineVersions'

afterEach(cleanup)

const conflict = {
  key: 'lesson:L1',
  field: 'overview',
  heading: 'Lesson 1',
  label: 'Overview',
  a: 'Older plan text',
  b: 'New plan text',
  base: null,
}

const comparison = {
  a: { id: 1, semver: '1.0.1', note: 'Based on an older plan' },
  b: { id: 2, semver: '1.0.1', note: null },
  base: null,
  plan: {
    ok: true,
    start: 'a',
    ancestry: 'two-way',
    overlay: {},
    changes: [],
    conflicts: [conflict],
  },
} as unknown as Comparison

it('names each side with its round note', () => {
  expect(versionName(comparison.a)).toBe('1.0.1 (based on an older plan)')
  expect(versionName(comparison.b)).toBe('1.0.1')
  expect(versionName({ id: 3, semver: '2.0.0', note: 'Replaced' })).toBe('2.0.0 (replaced)')
})

it('tells the two 1.0.1s apart in the conflict choices', () => {
  render(
    <CombineVersions
      id={1}
      versions={[]}
      document={{}}
      editing
      available
      busy={false}
      comparison={comparison}
      context={{ resolvedKeys: [] } as never}
      remaining={1}
      onBegin={vi.fn()}
      onResolve={vi.fn()}
      valueFor={() => ''}
      onMessage={vi.fn()}
      onNarrow={vi.fn()}
    />,
  )
  expect(
    screen.getByRole('heading', {
      name: 'Combine version 1.0.1 (based on an older plan) with version 1.0.1',
    }),
  ).toBeTruthy()
  expect(
    screen.getByRole('button', { name: 'Use 1.0.1 (based on an older plan)’s text' }),
  ).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Use 1.0.1’s text' })).toBeTruthy()
  expect(screen.getByText('1.0.1 (based on an older plan)', { selector: 'strong' })).toBeTruthy()
})

it('names both sides in the nothing-to-combine message', () => {
  expect(
    nothingToCombine({
      ...comparison,
      alreadyIncluded: 'b',
      plan: { ...comparison.plan, conflicts: [] } as never,
    }),
  ).toBe(
    'Version 1.0.1 already includes everything in 1.0.1 (based on an older plan). Nothing to combine.',
  )
})

// Review of #795, R6: after a second replace, a teacher's 1.0.1 from each of the two older plans.
// Number and note are the same on both sides, so each side also says which it is.
const twoOlder = {
  ...comparison,
  a: { id: 1, semver: '1.0.1', note: 'Based on an older plan' },
  b: { id: 4, semver: '1.0.1', note: 'Based on an older plan' },
} as Comparison

const renderReview = (review: Comparison) =>
  render(
    <CombineVersions
      id={review.a.id}
      versions={[]}
      document={{}}
      editing
      available
      busy={false}
      comparison={review}
      context={{ resolvedKeys: [] } as never}
      remaining={1}
      onBegin={vi.fn()}
      onResolve={vi.fn()}
      valueFor={() => ''}
      onMessage={vi.fn()}
      onNarrow={vi.fn()}
    />,
  )

it('gives two sides with the same number and note different names', () => {
  expect(sideName(twoOlder, 'a')).toBe('1.0.1 (based on an older plan, this version)')
  expect(sideName(twoOlder, 'b')).toBe('1.0.1 (based on an older plan, the other version)')
  // Two Site-administrator "Replaced" 1.0.0s, and two plain numbers, are the same class.
  const replaced = { id: 5, semver: '1.0.0', note: 'Replaced' }
  expect(sideName({ a: replaced, b: { ...replaced, id: 6 } }, 'b')).toBe(
    '1.0.0 (replaced, the other version)',
  )
  expect(sideName({ a: { id: 7, semver: '2.0.0' }, b: { id: 8, semver: '2.0.0' } }, 'a')).toBe(
    '2.0.0 (this version)',
  )
  // Different names stay as they were.
  expect(sideName(comparison, 'a')).toBe('1.0.1 (based on an older plan)')
  expect(sideName(comparison, 'b')).toBe('1.0.1')
})

it('tells two older 1.0.1s apart in the conflict choices', () => {
  renderReview(twoOlder)
  const a = '1.0.1 (based on an older plan, this version)'
  const b = '1.0.1 (based on an older plan, the other version)'
  expect(
    screen.getByRole('heading', { name: `Combine version ${a} with version ${b}` }),
  ).toBeTruthy()
  expect(screen.getByRole('button', { name: `Use ${a}’s text` })).toBeTruthy()
  expect(screen.getByRole('button', { name: `Use ${b}’s text` })).toBeTruthy()
  expect(screen.getByText(a, { selector: 'strong' })).toBeTruthy()
  expect(screen.getByText(b, { selector: 'strong' })).toBeTruthy()
  expect(
    nothingToCombine({
      ...twoOlder,
      alreadyIncluded: 'b',
      plan: { ...twoOlder.plan, conflicts: [] } as never,
    }),
  ).toBe(`Version ${b} already includes everything in ${a}. Nothing to combine.`)
})

it('labels every choice in the picker differently', () => {
  const older = 'Based on an older plan'
  const labels = choiceLabels([
    { id: 1, semver: '1.0.1', note: older, createdAt: '2026-03-02T10:00:00.000Z' },
    { id: 2, semver: '1.0.1', note: older, createdAt: '2026-09-14T10:00:00.000Z' },
    { id: 3, semver: '1.0.1', note: null, createdAt: '2026-12-12T10:00:00.000Z' },
    // Same number, note and day: their order tells them apart.
    { id: 4, semver: '1.0.2', note: older, createdAt: '2026-05-01T12:00:00.000Z' },
    { id: 5, semver: '1.0.2', note: older, createdAt: '2026-05-01T09:00:00.000Z' },
  ])
  expect([...labels.values()]).toEqual([
    '1.0.1 · Based on an older plan · saved 02 Mar 2026',
    '1.0.1 · Based on an older plan · saved 14 Sept 2026',
    '1.0.1',
    '1.0.2 · Based on an older plan · saved 01 May 2026 (2 of 2)',
    '1.0.2 · Based on an older plan · saved 01 May 2026 (1 of 2)',
  ])
  expect(new Set(labels.values()).size).toBe(5)
  expect(choiceLabels([{ id: 9, semver: '1.0.0' }], 'Version ').get(9)).toBe('Version 1.0.0')
})

it('shows the distinct labels in the version picker', () => {
  const older = 'Based on an older plan'
  render(
    <CombineVersions
      id={9}
      versions={[
        { id: 9, semver: '1.0.0', note: null },
        { id: 1, semver: '1.0.1', note: older, createdAt: '2026-03-02T10:00:00.000Z' },
        { id: 2, semver: '1.0.1', note: older, createdAt: '2026-09-14T10:00:00.000Z' },
      ]}
      document={{}}
      editing={false}
      available
      busy={false}
      comparison={null}
      context={null}
      remaining={0}
      onBegin={vi.fn()}
      onResolve={vi.fn()}
      valueFor={() => ''}
      onMessage={vi.fn()}
      onNarrow={vi.fn()}
      startSignal={1}
    />,
  )
  const options = screen
    .getAllByRole('option')
    .map((option) => option.textContent)
    .filter(Boolean)
  expect(options).toEqual([
    '1.0.1 · Based on an older plan · saved 02 Mar 2026',
    '1.0.1 · Based on an older plan · saved 14 Sept 2026',
  ])
})
