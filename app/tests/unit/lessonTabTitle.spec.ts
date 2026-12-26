/** The lesson page's browser tab names the version the heading shows. */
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

import { generateMetadata } from '../../src/app/(frontend)/lessons/[id]/page'

const tab = (version?: string | string[]) =>
  generateMetadata({
    params: Promise.resolve({ id: '5' }),
    searchParams: Promise.resolve({ version }),
  })

beforeEach(() => {
  state.user = { id: 1 }
  state.plan = { id: 5, title: 'PHYSICS GRADE 10: MOMENTS AND EQUILIBRIUM', officialVersion: 9 }
  state.versions = [
    { id: 9, meta: { substrand_name: 'Moments of Equilibrium' } },
    { id: 10, meta: { substrand_name: 'Moments and turning effects' } },
  ]
})

it.each([
  [undefined, 'Moments of Equilibrium'],
  ['10', 'Moments and turning effects'],
  ['11', 'Moments of Equilibrium'],
  [['9', '10'], 'Moments of Equilibrium'],
])('matches the name on the lesson page for version query %j', async (query, title) => {
  expect(await tab(query)).toEqual({ title })
})

it('uses the heading’s stored title fallback if the version has no sub-strand name', async () => {
  state.versions = [{ id: 9, title: 'PHYSICS GRADE 10: FORCES AND MOTION' }]
  expect(await tab()).toEqual({ title: 'FORCES AND MOTION' })
})

it('keeps the default title when signed out or the plan is not readable', async () => {
  const plan = state.plan
  state.plan = null
  expect(await tab()).toEqual({})
  state.user = null
  state.plan = plan
  expect(await tab()).toEqual({})
})
