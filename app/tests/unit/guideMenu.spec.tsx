// @vitest-environment jsdom
/**
 * The Guide menu in the top navigation (issue 1448): what each user type finds in it on each surface,
 * that its pages open in a new tab, and that it opens and closes like the account menu.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { User } from '@/payload-types'

const route = vi.hoisted(() => ({ path: '/' }))
const find = vi.hoisted(() => vi.fn())
vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('payload', async (original) => ({
  ...(await original<typeof import('payload')>()),
  getPayload: async () => ({ count: async () => ({ totalDocs: 0 }), find }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {} }),
  usePathname: () => route.path,
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/lib/systemFlags', () => ({
  systemFlagsForRender: async () => ({ forumEnabled: true, classroomManager: false }),
  schoolNameForRender: async () => 'Test School',
}))
vi.mock('@/lib/discussions', () => ({ hasUnread: async () => false }))
vi.mock('@/lib/awaitingApproval', () => ({ countWaitingForApproval: async () => 0 }))
vi.mock('@/lib/accessScopes', async (original) => ({
  ...(await original<typeof import('@/lib/accessScopes')>()),
  resolveAccessSummary: async () => ({ typeLabel: 'Teacher', lines: [] }),
}))

import { AppNav } from '@/components/AppNav'
import { STEP_PAGES } from '@/components/GuideMenu/stepPages'

const person = (overrides: Partial<User> = {}) =>
  ({
    id: 7,
    collection: 'users',
    name: 'Amina',
    email: 'amina@example.com',
    roles: [],
    assignments: [],
    ...overrides,
  }) as unknown as User
const assigned = (role: 'editor' | 'subjectAdmin') =>
  person({ assignments: [{ subjectGrade: 10, role }] as User['assignments'] })
const teacher = person()
const editing = assigned('editor')
const siteAdmin = person({ roles: ['siteAdmin'] })

const TOUR = 'Take the guided tour again'

const trigger = () => screen.getByRole('button', { name: 'Guide' })
const dropdown = () => document.querySelector<HTMLElement>('.guide-menu__dropdown')
/** Renders the top navigation for one person and opens the Guide menu. */
async function openMenu(user: User, frontend = true) {
  const view = render(await AppNav({ user, frontend }))
  expect(dropdown()).toBeNull()
  fireEvent.click(trigger())
  return view
}
/** Every row of the open menu, top to bottom, with its arrow. */
const rows = () => Array.from(dropdown()!.children, (el) => el.textContent!.replace(/\s+/g, ' '))
const NOTE = '↗ Opens in a new tab, so you can keep working here.'

beforeEach(() => {
  route.path = '/'
  find.mockReset()
  find.mockResolvedValue({ docs: [{ id: 10, subject: { name: 'Biology' }, grade: 10 }] })
})
afterEach(() => {
  cleanup()
  STEP_PAGES.length = 0
})

describe('Guide menu items', () => {
  it.each([
    ['Teacher', teacher, []],
    ['Teacher with editing access', editing, []],
    ['Subject administrator', assigned('subjectAdmin'), []],
    ['Site administrator', siteAdmin, ['Technician guide ↗']],
  ])('for a %s, with the tour on frontend pages only', async (_label, user, extra) => {
    await openMenu(user)
    expect(rows()).toEqual(['Overview ↗', ...extra, TOUR, NOTE])
    cleanup()
    find.mockClear()
    await openMenu(user, false)
    expect(rows()).toEqual(['Overview ↗', ...extra, NOTE])
    // The admin header does not read what only the tour needs.
    expect(find).not.toHaveBeenCalled()
  })

  it('opens its pages in a new tab', async () => {
    await openMenu(siteAdmin)
    const links = within(dropdown()!).getAllByRole('link')
    expect(links.map((a) => [a.getAttribute('aria-label'), a.getAttribute('href')])).toEqual([
      ['Overview, opens in a new tab', '/guide'],
      ['Technician guide, opens in a new tab', '/guide/technician'],
    ])
    for (const link of links) {
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    }
  })

  it('lists a step page under Step by step, only for the people who may see it', async () => {
    STEP_PAGES.push({
      label: 'Edit a lesson plan',
      href: '/guide/edit-a-lesson-plan',
      visibleTo: (user) => (user.assignments ?? []).length > 0,
    })
    await openMenu(editing)
    expect(rows()).toEqual(['Overview ↗', 'Step by step', 'Edit a lesson plan ↗', TOUR, NOTE])
    const link = screen.getByRole('link', { name: 'Edit a lesson plan, opens in a new tab' })
    expect(link.getAttribute('target')).toBe('_blank')
    cleanup()
    await openMenu(teacher)
    expect(rows()).toEqual(['Overview ↗', TOUR, NOTE])
  })
})

describe('Guide menu behaviour', () => {
  it('sits between Manage and the account menu', async () => {
    render(await AppNav({ user: siteAdmin, frontend: true }))
    const nav = screen.getByRole('navigation', { name: 'Primary' })
    expect(
      Array.from(nav.querySelectorAll('a, button'), (el) =>
        (el.getAttribute('aria-label') ?? el.textContent)!.trim(),
      ),
    ).toEqual(['Lessons', 'Discuss', 'Manage', 'Guide ▾', 'Account menu'])
  })

  it('is a disclosure that Escape and a click outside close', async () => {
    await openMenu(teacher)
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('[role="menu"], [aria-haspopup]')).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dropdown()).toBeNull()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger())
    fireEvent.click(trigger())
    fireEvent.mouseDown(document.body)
    expect(dropdown()).toBeNull()
  })

  it('plays both tours for a Teacher with editing access, then returns focus to Guide', async () => {
    await openMenu(editing)
    fireEvent.click(screen.getByRole('button', { name: TOUR }))
    expect(dropdown()).toBeNull()
    // Six teacher steps, then four editing ones.
    expect(
      screen.getByRole('dialog', { name: 'Welcome to Content Manager, Amina! · Step 1 of 10' }),
    ).toBeTruthy()
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({ collection: 'subject-grades', where: { id: { in: [10] } } }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('does not carry an open tour to another page', async () => {
    const { rerender } = await openMenu(teacher)
    fireEvent.click(screen.getByRole('button', { name: TOUR }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    route.path = '/messages'
    rerender(await AppNav({ user: teacher, frontend: true }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
