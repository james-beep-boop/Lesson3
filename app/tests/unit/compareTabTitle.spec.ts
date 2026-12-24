/** The compare page's browser tab names the comparison by its heading's lesson name (issue 1148). */
import { beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  user: null as unknown,
  plan: null as unknown,
  versions: [] as unknown[],
}))
vi.mock('@/lib/session', () => ({ getSession: async () => ({ payload: {}, user: state.user }) }))
vi.mock('@/lib/readBundle', () => ({
  findReadablePlan: async () => state.plan,
  findReadableVersions: async () => state.versions,
}))

import { generateMetadata } from '../../src/app/(frontend)/lessons/[id]/compare/page'

const tab = () => generateMetadata({ params: Promise.resolve({ id: '5' }) })

beforeEach(() => {
  state.user = { id: 1 }
  state.plan = { id: 5, title: 'PHYSICS GRADE 10: FORCES AND MOTION', officialVersion: 9 }
  state.versions = [{ id: 9, meta: { substrand_name: 'Moments of Equilibrium' } }]
})

it('names the tab "Compare: " plus the lesson name the heading shows', async () => {
  expect(await tab()).toEqual({ title: 'Compare: Moments of Equilibrium' })
})

it('falls back to the plan title when no version carries a sub-strand name', async () => {
  state.plan = { id: 5, title: 'Forces and Motion', officialVersion: 9 }
  state.versions = []
  expect(await tab()).toEqual({ title: 'Compare: Forces and Motion' })
})

it('keeps the default title when signed out or the plan cannot be read', async () => {
  state.user = null
  expect(await tab()).toEqual({})
  state.user = { id: 1 }
  state.plan = null
  expect(await tab()).toEqual({})
})
