/** The lesson plan page's browser tab shows the plan's own title (issue 1122). */
import { beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  user: null as unknown,
  plan: null as unknown,
}))
vi.mock('@/lib/session', () => ({ getSession: async () => ({ payload: {}, user: state.user }) }))
vi.mock('@/lib/readBundle', () => ({
  findReadablePlan: async () => state.plan,
  // The Official version's sub-strand name can differ from the plan's title.
  findReadableVersion: async () => ({ meta: { substrand_name: 'Forces' } }),
}))

import { generateMetadata } from '../../src/app/(frontend)/lessons/[id]/page'

const tab = () => generateMetadata({ params: Promise.resolve({ id: '5' }) })

beforeEach(() => {
  state.user = { id: 1 }
  state.plan = null
})

it.each([
  ['Forces and Motion', 'Forces and Motion'],
  ['PHYSICS GRADE 10: FORCES AND MOTION', 'Forces And Motion'],
])('names the tab of a plan titled %s "%s"', async (title, expected) => {
  state.plan = { id: 5, title, officialVersion: 9 }
  expect(await tab()).toEqual({ title: expected })
})

it('keeps the default title when signed out or the plan is not readable', async () => {
  expect(await tab()).toEqual({})
  state.user = null
  state.plan = { id: 5, title: 'Forces and Motion' }
  expect(await tab()).toEqual({})
})
