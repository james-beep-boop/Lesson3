// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { User } from '@/payload-types'

const session = vi.hoisted(() => ({ requireUser: vi.fn() }))
const flags = vi.hoisted(() => ({ forumEnabled: true }))
vi.mock('@/lib/session', () => ({ requireUser: session.requireUser }))
vi.mock('@/lib/systemFlags', () => ({ systemFlagsForRender: async () => flags }))

import UserGuidePage from '@/app/(frontend)/guide/page'

const user = (overrides: Partial<User> = {}): User =>
  ({ id: 1, roles: [], assignments: [], ...overrides }) as User

async function renderGuide(currentUser: User) {
  session.requireUser.mockResolvedValue({
    payload: { find: async () => ({ docs: [] }) },
    user: currentUser,
  })
  const page = await UserGuidePage({ searchParams: Promise.resolve({}) })
  return render(page)
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  flags.forumEnabled = true
})

// Each test renders the whole guide: 1 to 2 seconds alone, so the default 5 seconds can time out under suite load.
describe('role-aware guide content', { timeout: 15000 }, () => {
  const roles = [
    ['Teacher', user()],
    ['Teacher with editing access', user({ assignments: [{ subjectGrade: 10, role: 'editor' }] })],
    [
      'Subject-grade administrator',
      user({ assignments: [{ subjectGrade: 10, role: 'subjectAdmin' }] }),
    ],
    ['Site administrator', user({ roles: ['siteAdmin'] })],
  ] as const

  it.each(roles)('shows the forum tasks to a %s while on', async (_label, currentUser) => {
    await renderGuide(currentUser)
    fireEvent.click(screen.getByRole('button', { name: 'Teachers' }))
    fireEvent.click(screen.getByRole('button', { name: 'Editing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Site administrators' }))
    expect(screen.getByRole('button', { name: 'Start a discussion and reply' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add a lesson reference' })).toBeTruthy()
    expect(!!screen.queryByRole('button', { name: 'Discuss your saved changes' })).toBe(
      !!currentUser.roles?.length || !!currentUser.assignments?.length,
    )
    expect(!!screen.queryByRole('button', { name: 'Switch and moderate Discussions' })).toBe(
      currentUser.roles?.includes('siteAdmin') === true,
    )
  })

  it.each(roles)(
    'hides posting tasks from a %s while off and retains only administrator moderation',
    async (_label, currentUser) => {
      flags.forumEnabled = false
      await renderGuide(currentUser)
      fireEvent.click(screen.getByRole('button', { name: 'Teachers' }))
      fireEvent.click(screen.getByRole('button', { name: 'Editing' }))
      fireEvent.click(screen.getByRole('button', { name: 'Site administrators' }))
      expect(screen.queryByRole('button', { name: 'Start a discussion and reply' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Add a lesson reference' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Discuss your saved changes' })).toBeNull()
      expect(!!screen.queryByRole('button', { name: 'Switch and moderate Discussions' })).toBe(
        currentUser.roles?.includes('siteAdmin') === true,
      )
    },
  )

  it('renders all five overviews and teacher tasks for a Teacher without admin walkthroughs', async () => {
    await renderGuide(user())

    for (const title of [
      'Teachers',
      'Editing',
      'Subject-grade administrators',
      'Site administrators',
      'Role notes',
    ]) {
      expect(screen.getByRole('button', { name: title })).not.toBeNull()
    }
    fireEvent.click(screen.getByRole('button', { name: 'Teachers' }))
    fireEvent.click(screen.getByRole('button', { name: 'Subject-grade administrators' }))
    fireEvent.click(screen.getByRole('button', { name: 'Site administrators' }))
    expect(screen.getByRole('button', { name: 'Find and read a lesson' })).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Find and read a lesson' }))
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open a lesson for editing' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Create and verify an account' })).toBeNull()
    expect(
      screen.queryByRole('button', { name: 'Backups and recovery for server operators' }),
    ).toBeNull()
    expect(screen.getByText(/Review lesson changes, manage editing access/)).not.toBeNull()
  })

  it('shows editing and subject-grade administration walkthroughs to a Subject-grade admin', async () => {
    await renderGuide(
      user({ assignments: [{ subjectGrade: 10, role: 'subjectAdmin' }] as User['assignments'] }),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Editing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Subject-grade administrators' }))
    fireEvent.click(screen.getByRole('button', { name: 'Site administrators' }))
    expect(screen.getByRole('button', { name: 'Open a lesson for editing' })).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Grant or remove editing access' })).not.toBeNull()
    expect(
      screen.getByRole('button', { name: 'Hand administration to another person' }),
    ).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Create and verify an account' })).toBeNull()
    expect(
      screen.queryByRole('button', { name: 'Backups and recovery for server operators' }),
    ).toBeNull()
  })

  it('shows Editing to a Teacher with a scoped editing grant, without admin walkthroughs', async () => {
    await renderGuide(
      user({ assignments: [{ subjectGrade: 10, role: 'editor' }] as User['assignments'] }),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Editing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Subject-grade administrators' }))
    expect(screen.getByRole('button', { name: 'Open a lesson for editing' })).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Grant or remove editing access' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Create and verify an account' })).toBeNull()
  })

  it('shows Site Admin workflows without the Subject Admin self-demotion handover', async () => {
    await renderGuide(user({ roles: ['siteAdmin'] }))

    fireEvent.click(screen.getByRole('button', { name: 'Editing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Subject-grade administrators' }))
    fireEvent.click(screen.getByRole('button', { name: 'Site administrators' }))
    expect(screen.getByRole('button', { name: 'Open a lesson for editing' })).not.toBeNull()
    expect(
      screen.queryByRole('button', { name: 'Hand administration to another person' }),
    ).toBeNull()
    expect(screen.getByRole('button', { name: 'Manage user roles' })).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Approve or create an account' })).not.toBeNull()
    expect(
      screen.getByRole('button', { name: 'Set up the first Site administrator' }),
    ).not.toBeNull()
    expect(
      screen.getByRole('button', { name: 'Backups and recovery for server operators' }),
    ).not.toBeNull()
  })

  it('offers Take the tour again, adding the editing-access steps where the user may edit', async () => {
    const find = vi.fn(async () => ({
      docs: [{ id: 10, subject: { name: 'Biology' }, grade: 10 }],
    }))
    session.requireUser.mockResolvedValue({
      payload: { find },
      user: user({ name: 'Amina', assignments: [{ subjectGrade: 10, role: 'editor' }] }),
    })
    render(await UserGuidePage({ searchParams: Promise.resolve({}) }))

    fireEvent.click(screen.getByRole('button', { name: 'Take the tour again' }))
    // Someone who can edit has no "Want to adapt a lesson?" step: six teacher steps, then four editing ones.
    expect(screen.getByRole('dialog', { name: 'Welcome, Amina! · Step 1 of 10' })).not.toBeNull()
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({ collection: 'subject-grades', where: { id: { in: [10] } } }),
    )
  })
})
