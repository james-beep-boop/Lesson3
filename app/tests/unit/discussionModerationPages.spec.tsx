// @vitest-environment jsdom
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { TopicRow } from '../../src/lib/discussionPages'

const state = vi.hoisted(() => ({
  enabled: true,
  admin: true,
  handled: false,
  rows: [] as TopicRow[],
  search: vi.fn(),
  loadThread: vi.fn(),
}))
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: vi.fn() }),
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
  listTopics: async () => ({ pinned: [], rows: state.rows, page: 1, totalPages: 1 }),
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
  state.rows = []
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
      tags: [],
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
    expect(await html()).toContain('>Handled</span>')
  })

  describe("an author's own post (issue 1235)", () => {
    const reply = {
      id: 31,
      seq: 1,
      authorName: 'Colleague',
      createdAt: '2026-10-11T02:00:00Z',
      body: 'A reply',
      withdrawn: false,
      edited: false,
      own: null,
      reference: null,
      tags: [],
    }
    const thread = async (change: { opening?: object; reply?: object; title?: null }) => {
      const base = await state.loadThread(null, null, 12, undefined, true)
      state.loadThread.mockResolvedValue({
        ...base,
        ...('title' in change ? { title: null, titleWithdrawn: true } : {}),
        lastSeq: 1,
        opening: { ...base.opening, ...change.opening },
        replies: [{ ...reply, ...change.reply }],
      })
      return renderToStaticMarkup(
        await ThreadPage({
          params: Promise.resolve({ id: '12' }),
          searchParams: Promise.resolve({}),
        }),
      )
    }

    it("offers Edit and Withdraw on the viewer's own post only, a Site Administrator included", async () => {
      const others = await thread({})
      expect(others).toContain('Moderation controls')
      expect(others).not.toMatch(/Edit your|Withdraw your/)
      const own = await thread({ reply: { own: { editMsLeft: 60_000, editedAt: null } } })
      expect(own).toContain('Edit your reply')
      expect(own).toContain('Withdraw your reply')
      expect(own).not.toMatch(/Edit your post|Withdraw your post/)
      const late = await thread({ opening: { own: { editMsLeft: 0, editedAt: null } } })
      expect(late).toContain('Withdraw your post')
      expect(late).not.toContain('Edit your')
    })

    it('says a post was edited, and who removed one', async () => {
      expect(await thread({})).not.toContain('Edited')
      expect(await thread({ reply: { edited: true } })).toContain('· Edited')
      expect(await thread({ reply: { body: null } })).toContain('Removed by the administrator')
      const withdrawn = await thread({ title: null, opening: { body: null, withdrawn: true } })
      expect(withdrawn.match(/Withdrawn by the author/g)).toHaveLength(2)
      expect(withdrawn).not.toContain('removed by the administrator')
      expect(withdrawn).toContain('A reply')
    })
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

describe('a row of the list', () => {
  const row: TopicRow = {
    id: 12,
    title: 'Are these Newtons?',
    withdrawn: false,
    authorName: 'John Doe',
    lastActivityAt: '2025-12-20T09:05:00Z',
    replyCount: 1,
    about: 'Physics · Grade 10 · Moments of Equilibrium · Lesson 1',
    tags: ['Mistake'],
    unread: false,
    handled: true,
  }
  const rendered = async (rows: TopicRow[]) => {
    state.rows = rows
    const page = document.createElement('div')
    page.innerHTML = renderToStaticMarkup(
      await DiscussionsPage({ searchParams: Promise.resolve({}) }),
    )
    return [...page.querySelectorAll('.disc-row')]
  }

  it('links only to the discussion, and says who, about what, how many replies and when', async () => {
    const [li] = await rendered([row])
    expect([...li.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      '/discuss/12',
    ])
    expect(li.querySelector('.disc-row__meta')!.textContent).toBe(
      'John Doe · Physics · Grade 10 · Moments of Equilibrium · Lesson 1',
    )
    expect([...li.querySelectorAll('.tag')].map((tag) => tag.textContent)).toEqual([
      'Mistake',
      'Handled',
    ])
    // The grey fill is for the post's own tags; Handled has its green one.
    expect([...li.querySelectorAll('.tag--soft')].map((tag) => tag.textContent)).toEqual([
      'Mistake',
    ])
    const activity = li.querySelector('.disc-row__activity')!
    expect(activity.textContent).toMatch(/^1 reply · 20 Dec 2025/)
    const time = activity.querySelector('time')!
    expect(time.getAttribute('datetime')).toBe(row.lastActivityAt)
    expect(time.title).toBe('20 Dec 2025, 12:05 (Kenya time)')
    expect(time.querySelector('.visually-hidden')!.textContent).toContain(time.title)
  })

  it('says who removed a missing title', async () => {
    const [redacted, withdrawn] = await rendered([
      { ...row, title: null },
      { ...row, id: 13, title: null, withdrawn: true },
    ])
    expect(redacted.querySelector('a')!.textContent).toBe('Title removed by the administrator')
    expect(withdrawn.querySelector('a')!.textContent).toBe('Withdrawn by the author')
  })

  it('says General when it is about nothing in particular, and marks only unread rows', async () => {
    const [read, unread] = await rendered([
      { ...row, about: null, tags: [], handled: false, replyCount: 0 },
      { ...row, id: 13, unread: true },
    ])
    expect(read.querySelector('.disc-row__meta')!.textContent).toBe('John Doe · General')
    expect(read.querySelector('.disc-row__activity')!.textContent).toMatch(/^0 replies · /)
    expect(read.querySelector('.tag, .disc-dot')).toBeNull()
    expect(unread.className).toContain('disc-row--unread')
    expect(unread.querySelector('.disc-dot')).toBeTruthy()
  })
})
