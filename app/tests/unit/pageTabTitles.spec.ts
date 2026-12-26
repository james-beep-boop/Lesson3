/**
 * Pages without a title of their own named their browser tab with the product name alone (issue
 * 1148). Each page below names its tab after its heading; the layout's template adds the product
 * name.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  user: null as unknown,
  forumEnabled: true,
  topic: null as unknown,
}))
vi.mock('@/lib/session', () => ({ getSession: async () => ({ payload: {}, user: state.user }) }))
vi.mock('@/lib/systemFlags', () => ({
  systemFlagsForRender: async () => ({ forumEnabled: state.forumEnabled }),
}))
vi.mock('@/lib/discussionPages', () => ({
  findReadableTopic: async () => state.topic,
  requireForum: async () => state.forumEnabled,
  loadThread: async () => {
    throw new Error('not used by generateMetadata')
  },
}))

import { generateMetadata as threadMetadata } from '../../src/app/(frontend)/discuss/[id]/page'
import { metadata as mostDiscussed } from '../../src/app/(frontend)/discuss/most-discussed/page'
import { metadata as mostEdited } from '../../src/app/(frontend)/discuss/most-edited/page'
import { metadata as newDiscussion } from '../../src/app/(frontend)/discuss/new/page'
import { metadata as aresUpload } from '../../src/app/(frontend)/ares-upload/page'
import { metadata as setup } from '../../src/app/(frontend)/setup/page'
import { metadata as update } from '../../src/app/(frontend)/update/page'

// Each title is the page's heading. Update's heading names the product; the template adds the
// product name, so the tab says "Update".
it.each([
  ['discuss/most-discussed', mostDiscussed, 'Most discussed'],
  ['discuss/most-edited', mostEdited, 'Most edited'],
  ['discuss/new', newDiscussion, 'Start a discussion'],
  ['ares-upload', aresUpload, 'Upload lesson plans, presentations and documents'],
  ['setup', setup, 'Set up this school'],
  ['update', update, 'Update'],
])('names the %s tab after its heading', (_page, metadata, title) => {
  expect(metadata).toEqual({ title })
})

describe('discussion tab title', () => {
  const tab = () => threadMetadata({ params: Promise.resolve({ id: '12' }) })
  const member = { id: 4, roles: [] }

  beforeEach(() => {
    state.user = member
    state.forumEnabled = true
    state.topic = { id: 12, title: 'Are equilibrium moments in Newtons?', titleRedactedAt: null }
  })

  it("names the tab after the discussion's title", async () => {
    expect(await tab()).toEqual({ title: 'Are equilibrium moments in Newtons?' })
  })

  it('keeps the default title when signed out or the topic is not readable', async () => {
    state.user = null
    expect(await tab()).toEqual({})
    state.user = member
    state.topic = null
    expect(await tab()).toEqual({})
  })

  it('keeps the default title for a removed title', async () => {
    state.topic = { id: 12, title: 'Old title', titleRedactedAt: new Date().toISOString() }
    expect(await tab()).toEqual({})
  })

  it('keeps the default title while the forum is off, unless the viewer is a Site administrator', async () => {
    state.forumEnabled = false
    expect(await tab()).toEqual({})
    state.user = { id: 4, roles: ['siteAdmin'] }
    expect(await tab()).toEqual({ title: 'Are equilibrium moments in Newtons?' })
  })
})
