/**
 * The Discuss menu item (issue 1295): it opens the forum, and Most edited while the forum is off.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const forum = vi.hoisted(() => ({ on: true }))
vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('payload', async (original) => ({
  ...(await original<typeof import('payload')>()),
  getPayload: async () => ({ count: async () => ({ totalDocs: 0 }) }),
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

const teacher = { id: 7, collection: 'users', email: 'pat@example.com', roles: [] } as never

/** The Discuss item's address and text, in the frontend header or the admin one. */
async function discuss(watchNavigation: boolean) {
  const html = renderToStaticMarkup(await AppNav({ user: teacher, watchNavigation }))
  const [, href, content] = html.match(/href="([^"]*)">(Discuss.*?)<\/a>/) ?? []
  return { href, unread: content?.includes('unread discussions') }
}

describe.each([
  ['frontend', true],
  ['admin', false],
])('Discuss in the %s header', (_where, watchNavigation) => {
  it('opens the forum, with its unread dot', async () => {
    forum.on = true
    expect(await discuss(watchNavigation)).toEqual({ href: '/discuss', unread: true })
  })

  it('opens Most edited while the forum is off, without a dot', async () => {
    forum.on = false
    expect(await discuss(watchNavigation)).toEqual({ href: '/discuss/most-edited', unread: false })
  })
})
