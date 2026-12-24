import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  enabled: true,
  admin: true,
  handled: false,
  search: vi.fn(),
  loadThread: vi.fn(),
}))
vi.mock('../../src/lib/session', () => {
  const session = async () => ({
    payload: {},
    user: { id: 4, roles: state.admin ? ['siteAdmin'] : [] },
  })
  // The thread page uses the second: signed out, it is the not-found page (issue 631).
  return { requireUser: session, requireUserOrNotFound: session }
})
vi.mock('../../src/lib/discussionPages', () => ({
  requireForum: async () => state.enabled,
  listPageParam: () => 1,
  listTopics: async () => ({ pinned: [], rows: [], page: 1, totalPages: 1 }),
  searchTopics: state.search,
  loadThread: state.loadThread,
}))
vi.mock('../../src/lib/feedbackNotePages', () => ({
  listNotes: async () => ({ waiting: [], posted: [] }),
}))
vi.mock('../../src/lib/systemFlags', () => ({
  schoolNameForRender: async () => null,
  systemFlagsForRender: async () => ({ onlineSchool: true }),
}))
vi.mock('../../src/components/Discussions/ReplyComposer', () => ({
  default: () => <span>Reply composer</span>,
}))
vi.mock('../../src/components/Discussions/MarkThreadRead', () => ({
  default: () => <span>Mark read</span>,
}))
vi.mock('../../src/components/Discussions/ModerationControls', () => ({
  default: () => <span>Moderation controls</span>,
}))

import DiscussionsPage from '../../src/app/(frontend)/discuss/page'
import ReplyArea from '../../src/components/Discussions/ReplyArea'
import ThreadPage from '../../src/app/(frontend)/discuss/[id]/page'

beforeEach(() => {
  state.enabled = true
  state.admin = true
  state.handled = false
  vi.clearAllMocks()
  state.loadThread.mockImplementation(async (_payload, _user, _id, _page, enabled) => ({
    id: 12,
    title: 'Topic',
    pinned: false,
    handled: state.handled,
    lastSeq: 0,
    page: 1,
    totalPages: 1,
    lastReadSeq: enabled ? -1 : null,
    opening: {
      id: 12,
      seq: 0,
      authorName: 'Colleague',
      createdAt: '2026-10-11T01:00:00Z',
      body: 'Text',
      reference: null,
    },
    replies: [],
  }))
})

describe('moderation page boundaries', () => {
  it('ignores repeated search parameters without crashing the page', async () => {
    const html = renderToStaticMarkup(
      await DiscussionsPage({ searchParams: Promise.resolve({ q: ['one', 'two'] }) }),
    )
    expect(state.search).not.toHaveBeenCalled()
    expect(html).toContain('Discussions')
  })
  it('ignores search parameters while off and does not invite a first post in the empty state', async () => {
    state.enabled = false
    const html = renderToStaticMarkup(
      await DiscussionsPage({ searchParams: Promise.resolve({ q: 'private search' }) }),
    )
    expect(state.search).not.toHaveBeenCalled()
    expect(html).toContain('Discussions are switched off.')
    expect(html).not.toContain('role="search"')
    expect(html).not.toContain('/discuss/new')
  })

  it('passes the off state to the loader and renders neither a reply composer nor mark-read', async () => {
    state.enabled = false
    const html = renderToStaticMarkup(
      await ThreadPage({
        params: Promise.resolve({ id: '12' }),
        searchParams: Promise.resolve({}),
      }),
    )
    expect(state.loadThread.mock.calls[0][4]).toBe(false)
    expect(html).toContain('Moderation controls')
    expect(html).not.toContain('Reply composer')
    expect(html).not.toContain('Mark read')
  })

  it('does not offer moderation to a teacher in the ordinary forum', async () => {
    state.admin = false
    const html = renderToStaticMarkup(
      await ThreadPage({
        params: Promise.resolve({ id: '12' }),
        searchParams: Promise.resolve({}),
      }),
    )
    expect(html).toContain('Reply composer')
    expect(html).toContain('Mark read')
    expect(html).not.toContain('Moderation controls')
  })

  it('shows Handled to a teacher on a handled discussion, and on no other', async () => {
    state.admin = false
    const html = async () =>
      renderToStaticMarkup(
        await ThreadPage({
          params: Promise.resolve({ id: '12' }),
          searchParams: Promise.resolve({}),
        }),
      )
    expect(await html()).not.toContain('Handled')
    state.handled = true
    expect(await html()).toContain('<strong>Handled</strong>')
  })

  it('just after posting shows the confirmation instead of the reply box (issue 755)', async () => {
    state.admin = false
    const html = renderToStaticMarkup(
      await ThreadPage({
        params: Promise.resolve({ id: '12' }),
        searchParams: Promise.resolve({ posted: 'k3x9' }),
      }),
    )
    expect(html).toContain('Your post is up.')
    expect(html).toContain('Add a reply')
    expect(html).not.toContain('Reply composer')
  })

  it('without the just-posted flag shows the reply box and no confirmation', async () => {
    for (const searchParams of [{}, { page: '1' }, { posted: '' }, { posted: ['a', 'b'] }]) {
      const html = renderToStaticMarkup(
        await ThreadPage({
          params: Promise.resolve({ id: '12' }),
          searchParams: Promise.resolve(searchParams),
        }),
      )
      expect(html).toContain('Reply composer')
      expect(html).not.toContain('Your post is up.')
    }
  })

  // ⚑ Review of #755 (R2): a key on the thread's lastSeq remounted the reply box whenever a refresh
  // brought in anyone's reply, losing an unfinished draft. The reply area must stay one element.
  it('renders the reply area unkeyed, so a refresh with new replies keeps the draft', async () => {
    state.admin = false
    const findReplyArea = (node: unknown): React.ReactElement | null => {
      if (Array.isArray(node)) {
        for (const child of node) {
          const found = findReplyArea(child)
          if (found) return found
        }
        return null
      }
      if (!React.isValidElement(node)) return null
      if (node.type === ReplyArea) return node
      return findReplyArea((node.props as { children?: unknown }).children)
    }
    for (const posted of [undefined, 'k3x9']) {
      const page = await ThreadPage({
        params: Promise.resolve({ id: '12' }),
        searchParams: Promise.resolve(posted ? { posted } : {}),
      })
      const area = findReplyArea(page)
      expect(area).not.toBeNull()
      expect(area!.key).toBeNull()
      expect((area!.props as { postedId: string | null }).postedId).toBe(posted ?? null)
    }
  })
})
