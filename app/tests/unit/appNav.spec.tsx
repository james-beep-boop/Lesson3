/**
 * The Discuss menu item (issue 1295): it opens the forum, and Most edited while the forum is off. Beside
 * it, the number of the signed-in person's own notes waiting (issue 1477).
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const forum = vi.hoisted(() => ({ on: true }))
const count = vi.hoisted(() => vi.fn())
vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('payload', async (original) => ({
  ...(await original<typeof import('payload')>()),
  getPayload: async () => ({ count }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('../../src/lib/systemFlags', () => ({
  systemFlagsForRender: async () => ({ forumEnabled: forum.on, classroomManager: false }),
  schoolNameForRender: async () => 'Test School',
}))
vi.mock('../../src/lib/discussions', () => ({ hasUnread: async () => true }))
vi.mock('../../src/lib/awaitingApproval', () => ({ countWaitingForApproval: async () => 0 }))
vi.mock('../../src/components/UserMenu', () => ({ UserMenu: () => null }))

import { AppNav } from '../../src/components/AppNav'
import { waitingNotes } from '../../src/lib/feedbackNotes'

const teacher = { id: 7, collection: 'users', email: 'pat@example.com', roles: [] } as never

const notesWaiting = async ({ collection }: { collection: string }) => ({
  totalDocs: collection === 'feedback-notes' ? 3 : 0,
})
beforeEach(() => {
  count.mockReset().mockImplementation(notesWaiting)
})

/** The Discuss item's address and text, in the frontend header or the admin one. */
async function discuss(frontend: boolean) {
  const html = renderToStaticMarkup(await AppNav({ user: teacher, frontend }))
  const [, href, content] = html.match(/href="([^"]*)">(Discuss.*?)<\/a>/) ?? []
  return {
    href,
    unread: content?.includes('unread discussions'),
    notes: content?.match(/\((\d+ notes? to review)\)/)?.[1],
  }
}

describe.each([
  ['frontend', true],
  ['admin', false],
])('Discuss in the %s header', (_where, frontend) => {
  it('opens the forum, with its unread dot and the number of their own notes waiting', async () => {
    forum.on = true
    expect(await discuss(frontend)).toEqual({
      href: '/discuss',
      unread: true,
      notes: '3 notes to review',
    })
    expect(count).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'feedback-notes',
        where: { and: [{ owner: { equals: 7 } }, waitingNotes] },
      }),
    )
  })

  it('shows no number when the notes cannot be counted', async () => {
    forum.on = true
    count.mockImplementation(async (args: { collection: string }) => {
      if (args.collection === 'feedback-notes') throw new Error('database')
      return notesWaiting(args)
    })
    expect(await discuss(frontend)).toEqual({ href: '/discuss', unread: true, notes: undefined })
  })

  it('opens Most edited while the forum is off, without a dot or a number', async () => {
    forum.on = false
    expect(await discuss(frontend)).toEqual({
      href: '/discuss/most-edited',
      unread: false,
      notes: undefined,
    })
  })
})
