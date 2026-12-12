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
  nothingToCombine,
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
