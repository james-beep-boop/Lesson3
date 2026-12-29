// @vitest-environment jsdom
/**
 * The presentation Compare page (issue 1302, `decks/[id]/compare`): who gets a 404, the notice for a
 * version that is gone, the default pair and the rows. The page is shared with lesson plans
 * (`components/Compare/renderComparePage.tsx`); access over the wire is `deckCompare.http.spec.ts`.
 */
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { CompareGroup } from '@/generator/htmlDiffCache'

const state = vi.hoisted(() => ({
  user: null as unknown,
  deck: null as unknown,
  versions: [] as unknown[],
  diff: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND')
  },
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/lib/session', () => ({
  getSession: async () => ({ payload: {}, user: state.user }),
  requireUserOrNotFound: async () => ({
    payload: { logger: { error: vi.fn() } },
    user: state.user,
  }),
}))
vi.mock('@/lib/readBundle', () => ({
  findReadableDeck: async () => state.deck,
  findReadableDeckVersions: async () => state.versions,
}))
vi.mock('@/decks/compareVersions', () => ({ diffDeckVersionsCached: state.diff }))

import DeckCompareView, { generateMetadata } from '@/app/(frontend)/decks/[id]/compare/page'

const params = Promise.resolve({ id: '3' })
const show = async (query: { from?: string; to?: string } = {}) =>
  render(await DeckCompareView({ params, searchParams: Promise.resolve(query) }))

const group = (n: number, changed: boolean): CompareGroup => {
  const identity = { key: `slide:${n}`, doc: 'Presentation', label: `Slide ${n} · T`, lesson: null }
  return changed
    ? {
        ...identity,
        changed,
        presence: 'to-only',
        structureOnly: false,
        oldHtml: '',
        newHtml: '<p>New</p>',
      }
    : { ...identity, changed, html: '<p>Same</p>' }
}

beforeEach(() => {
  state.user = { id: 1 }
  state.deck = {
    id: 3,
    title: 'Cells',
    lessonNumber: 2,
    lessonPlan: 5,
    officialVersion: 12,
    round: 2,
  }
  state.versions = [
    { id: 11, semver: '1.0.1', round: 1 },
    { id: 12, semver: '1.0.0', round: 2 },
    { id: 13, semver: '1.0.1', round: 2 },
  ]
  state.diff.mockReset().mockResolvedValue([group(1, false), group(2, true)])
})
afterEach(cleanup)

it('compares the oldest version with the Official one unless the address names others', async () => {
  await show()
  expect(state.diff).toHaveBeenLastCalledWith(expect.anything(), 11, 12)
  cleanup()
  await show({ from: '12', to: '13' })
  expect(state.diff).toHaveBeenLastCalledWith(expect.anything(), 12, 13)
})

it('has the lesson plan page’s parts: heading, Back, pickers, summary, index and rows', async () => {
  await show()
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Compare: Lesson 2 · Cells')
  expect(screen.getByRole('link', { name: 'Back to lesson' }).getAttribute('href')).toBe(
    '/lessons/5',
  )
  const from = screen.getByRole('combobox', { name: 'Compare from version' })
  expect(
    within(from)
      .getAllByRole('option')
      .map((o) => o.textContent),
  ).toEqual(['1.0.1 · Based on an older presentation', '1.0.0 · Official', '1.0.1'])
  expect(screen.getByText('1 changed area')).toBeTruthy()
  const index = screen.getByRole('navigation', { name: 'Changed areas' })
  const row = index.querySelector('a')!
  expect(row.textContent).toBe('Slide 2 · T')
  const target = document.querySelector(row.getAttribute('href')!)!
  expect(target.getAttribute('data-changed')).toBe('true')
  expect(target.textContent).toContain('Not present in this version')
  expect(screen.getByRole('button', { name: 'Changes only' })).toBeTruthy()
})

it('says so when the words are the same, and what is not compared', async () => {
  state.diff.mockResolvedValue([group(1, false)])
  await show()
  expect(screen.getByText(/^The words and teacher notes are the same/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Changes only' })).toBeNull()
})

it('shows the pickers and a message without reading the diff for the same version', async () => {
  const { container } = await show({ from: '12', to: '12' })
  expect(screen.getByText('These are the same version.')).toBeTruthy()
  expect(screen.getAllByRole('combobox')).toHaveLength(2)
  expect(screen.queryByRole('button', { name: 'Changes only' })).toBeNull()
  expect(screen.queryByRole('navigation', { name: 'Changed areas' })).toBeNull()
  expect(container.querySelector('.compare-grid')).toBeNull()
  expect(state.diff).not.toHaveBeenCalled()
})

it('uses deletion and insertion semantics for changed words', async () => {
  state.diff.mockResolvedValue([
    {
      ...group(1, true),
      presence: 'both',
      oldHtml: '<p>Give each pair a <span data-match-type="delete">ruler</span>.</p>',
      newHtml: '<p>Give each pair a <span data-match-type="create">lens</span>.</p>',
    },
  ])
  await show()
  expect(screen.getByText('ruler').tagName).toBe('DEL')
  expect(screen.getByText('lens').tagName).toBe('INS')
})

it('states a version that is gone and compares nothing', async () => {
  await show({ from: '10', to: '12' })
  expect(screen.getByText('A version in this comparison is no longer available.')).toBeTruthy()
  expect(state.diff).not.toHaveBeenCalled()
})

it('is not found without a readable presentation, without readable versions, or with only one', async () => {
  state.versions = state.versions.slice(0, 1)
  await expect(show()).rejects.toThrow('NOT_FOUND')
  state.versions = []
  await expect(show({ from: '11', to: '12' })).rejects.toThrow('NOT_FOUND')
  state.deck = null
  await expect(show()).rejects.toThrow('NOT_FOUND')
  expect(state.diff).not.toHaveBeenCalled()
})

it('names the browser tab after the heading, and not for someone signed out', async () => {
  expect(await generateMetadata({ params })).toEqual({ title: 'Compare: Lesson 2 · Cells' })
  state.user = null
  expect(await generateMetadata({ params })).toEqual({})
})
