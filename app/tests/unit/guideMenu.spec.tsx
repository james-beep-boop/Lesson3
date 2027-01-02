// @vitest-environment jsdom
/**
 * The Guide menu in the top navigation (issue 1448): what each user type finds in it on each surface,
 * that its pages open in a new tab, and that it opens and closes like the account menu.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { User } from '@/payload-types'

const route = vi.hoisted(() => ({ path: '/', refresh: vi.fn() }))
const find = vi.hoisted(() => vi.fn())
vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('payload', async (original) => ({
  ...(await original<typeof import('payload')>()),
  getPayload: async () => ({ count: async () => ({ totalDocs: 0 }), find }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: route.refresh }),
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
const STEPS = [
  'Step by step',
  'Edit a lesson plan ↗',
  'Edit a presentation ↗',
  'Discuss with colleagues ↗',
]
const NOTE = '↗ Opens in a new tab, so you can keep working here.'

beforeEach(() => {
  route.path = '/'
  route.refresh.mockReset()
  find.mockReset()
  find.mockResolvedValue({ docs: [{ id: 10, subject: { name: 'Biology' }, grade: 10 }] })
})
afterEach(cleanup)

describe('Guide menu items', () => {
  it.each([
    ['Teacher', teacher, []],
    ['Teacher with editing access', editing, []],
    [
      'Subject-grade administrator',
      assigned('subjectAdmin'),
      ['Manage colleagues ↗', 'Manage lessons and the school server ↗'],
    ],
    [
      'Site administrator',
      siteAdmin,
      [
        'Add teachers ↗',
        'Manage colleagues ↗',
        'Manage lessons and the school server ↗',
        'Technician guide ↗',
      ],
    ],
  ])('for a %s, with the tour on frontend pages only', async (_label, user, extra) => {
    await openMenu(user)
    expect(rows()).toEqual(['Overview ↗', ...STEPS, ...extra, TOUR, NOTE])
    cleanup()
    find.mockClear()
    await openMenu(user, false)
    expect(rows()).toEqual(['Overview ↗', ...STEPS, ...extra, NOTE])
    // The admin header does not read what only the tour needs.
    expect(find).not.toHaveBeenCalled()
  })

  it('opens its pages in a new tab', async () => {
    await openMenu(siteAdmin)
    const links = within(dropdown()!).getAllByRole('link')
    expect(links.map((a) => [a.getAttribute('aria-label'), a.getAttribute('href')])).toEqual([
      ['Overview, opens in a new tab', '/guide'],
      ['Edit a lesson plan, opens in a new tab', '/guide/edit-lesson-plan'],
      ['Edit a presentation, opens in a new tab', '/guide/edit-presentation'],
      ['Discuss with colleagues, opens in a new tab', '/guide/discuss'],
      ['Add teachers, opens in a new tab', '/guide/add-teachers'],
      ['Manage colleagues, opens in a new tab', '/guide/manage-colleagues'],
      ['Manage lessons and the school server, opens in a new tab', '/guide/manage-server'],
      ['Technician guide, opens in a new tab', '/guide/technician'],
    ])
    for (const link of links) {
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    }
  })

  it('lists the update page for a Site administrator only, where browser updates are switched on', async () => {
    vi.stubEnv('UPDATE_BROWSER_CONTROL', '1')
    try {
      await openMenu(siteAdmin)
      expect(rows()).toContain('Update Content Manager ↗')
      cleanup()
      await openMenu(assigned('subjectAdmin'))
      expect(rows()).not.toContain('Update Content Manager ↗')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('lists a step page only for the people who may see it', async () => {
    STEP_PAGES.push({
      label: 'Upload lesson plans',
      href: '/guide/upload-lesson-plans',
      visibleTo: (user) => (user.assignments ?? []).length > 0,
    })
    try {
      await openMenu(editing)
      expect(rows()).toEqual(['Overview ↗', ...STEPS, 'Upload lesson plans ↗', TOUR, NOTE])
      cleanup()
      await openMenu(teacher)
      expect(rows()).toEqual(['Overview ↗', ...STEPS, TOUR, NOTE])
    } finally {
      STEP_PAGES.pop()
    }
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

  // Tabbing from one menu to the other used to leave both open, and Escape then focused the wrong button.
  it.each([
    ['Guide', 'Account menu'],
    ['Account menu', 'Guide'],
  ])('closes %s when focus moves to %s, so Escape acts on one menu', async (first, second) => {
    render(await AppNav({ user: teacher, frontend: true }))
    const button = (name: string) => screen.getByRole('button', { name })
    const expanded = (name: string) => button(name).getAttribute('aria-expanded')
    const focus = (el: HTMLElement) => act(() => el.focus())
    focus(button(first))
    fireEvent.click(button(first))
    // Moving within the menu keeps it open.
    focus(document.querySelector<HTMLElement>('.user-menu__dropdown :is(a, button)')!)
    expect(expanded(first)).toBe('true')
    focus(button(second))
    expect(expanded(first)).toBe('false')
    fireEvent.click(button(second))
    expect(expanded(second)).toBe('true')
    focus(button(first))
    expect(expanded(second)).toBe('false')
    fireEvent.click(button(first))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(expanded(first)).toBe('false')
    expect(document.activeElement).toBe(button(first))
  })

  // The layout, and so this header, is kept across client navigation.
  it.each([
    ['was given editing access', teacher, editing, 10],
    ['was made a Subject administrator', teacher, assigned('subjectAdmin'), 10],
    ['lost editing access', editing, teacher, 6],
  ])('plays the tour for someone who %s since the header was drawn', async (_, was, now, steps) => {
    const { rerender } = await openMenu(was)
    const refreshed = await AppNav({ user: now, frontend: true })
    route.refresh.mockImplementation(() => rerender(refreshed))
    fireEvent.click(screen.getByRole('button', { name: TOUR }))
    expect(screen.getByRole('dialog', { name: new RegExp(`· Step 1 of ${steps}$`) })).toBeTruthy()
    expect(route.refresh).toHaveBeenCalledTimes(1)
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
