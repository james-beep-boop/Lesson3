// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CLASSROOM_APP_NAME, PRODUCT_NAME } from '@/lib/productName'
import type { User } from '@/payload-types'

const session = vi.hoisted(() => ({ requireUser: vi.fn() }))
const flags = vi.hoisted(() => ({ forumEnabled: true, classroomManager: false }))
vi.mock('@/lib/session', () => ({ requireUser: session.requireUser }))
vi.mock('@/lib/systemFlags', () => ({ systemFlagsForRender: async () => flags }))

import UserGuidePage from '@/app/(frontend)/guide/page'

const user = (overrides: Partial<User> = {}): User =>
  ({ id: 1, roles: [], assignments: [], ...overrides }) as User

async function renderGuide(currentUser: User, query: Record<string, string> = {}) {
  session.requireUser.mockResolvedValue({
    payload: { find: async () => ({ docs: [] }) },
    user: currentUser,
  })
  const page = await UserGuidePage({ searchParams: Promise.resolve(query) })
  return render(page)
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  flags.forumEnabled = true
  flags.classroomManager = false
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

  /** The task cards' titles, in the order the rendered page shows them. */
  function renderedCardTitles() {
    const cards = within(screen.getByRole('navigation', { name: 'Tasks' }))
    return cards.getAllByRole('link').map((link) => link.querySelector('strong')?.textContent)
  }

  /** Renders the guide for one reader and returns the task cards' titles. */
  async function cardTitles(currentUser: User) {
    await renderGuide(currentUser)
    return renderedCardTitles()
  }

  // Manage leads the cards for administrators only; Working together always closes them (issue 767).
  it.each([
    [
      'Subject-grade administrator',
      user({ assignments: [{ subjectGrade: 10, role: 'subjectAdmin' }] as User['assignments'] }),
    ],
    ['Site administrator', user({ roles: ['siteAdmin'] })],
  ])('puts Manage first and Working together last for a %s', async (_label, currentUser) => {
    const titles = await cardTitles(currentUser)
    expect(titles[0]).toBe('Manage')
    expect(titles.at(-1)).toBe('Working together')
    expect(titles).toEqual([
      'Manage',
      'Find and read',
      'Open and download teaching materials',
      'Adapt a lesson',
      'Talk to colleagues',
      'Who can do what',
      'Working together',
    ])
  })

  it('shows a Teacher with editing access six cards, Adapt among them and no Manage', async () => {
    const titles = await cardTitles(
      user({ assignments: [{ subjectGrade: 10, role: 'editor' }] as User['assignments'] }),
    )
    expect(titles).toEqual([
      'Find and read',
      'Open and download teaching materials',
      'Adapt a lesson',
      'Talk to colleagues',
      'Who can do what',
      'Working together',
    ])
  })

  // School settings and accounts are for Site administrators only, so the intro names who uses what (issue 1309).
  it.each(roles.slice(1))('tells a %s who uses Manage for what', async (_label, currentUser) => {
    const { container } = await renderGuide(currentUser)
    expect(container.querySelector('.guide-intro')!.textContent).toContain(
      'Use Manage to find your drafts and saved versions. Administrators also use Manage for editing access and uploads. Only Site administrators use it for accounts and school settings.',
    )
  })

  it('opens the renamed section for ?at=role-notes', async () => {
    // jsdom has no layout, so no scrollIntoView; the page calls it to bring the heading into view.
    Element.prototype.scrollIntoView = vi.fn()
    await renderGuide(user({ roles: ['siteAdmin'] }), { at: 'role-notes' })
    const trigger = screen.getByRole('button', {
      name: 'How teachers and administrators work together',
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })

  /** Opens each named section the page shows; a section the reader cannot use is not there. */
  function openSections(...titles: string[]) {
    for (const title of titles) {
      const trigger = screen.queryByRole('button', { name: title })
      if (trigger) fireEvent.click(trigger)
    }
  }

  it('renders the product name with a space in the curation approval instructions', async () => {
    await renderGuide(user({ roles: ['siteAdmin'] }))
    openSections('Manage', 'Review a saved version and make it Official')
    expect(
      screen.getByText(`changes what teachers see in ${PRODUCT_NAME} only.`, { exact: false }),
    ).toBeTruthy()
  })

  it.each([
    [true, ['Sign in and go to', CLASSROOM_APP_NAME, PRODUCT_NAME], ['Confirm and go to']],
    [false, ['Sign in'], ['Save and sign in']],
  ])(
    'names the first sign-in controls when Classroom Navigator is %s',
    async (enabled, signIn, confirm) => {
      flags.classroomManager = enabled
      await renderGuide(user())
      openSections('Find and read', 'Sign in or manage your account')
      const panel = screen.getByRole('region', { name: 'Sign in or manage your account' })
      const codeSteps = panel.querySelector('ol')!
      const labels = (step: number) =>
        Array.from(codeSteps.children[step - 1].querySelectorAll('em'), (el) => el.textContent)
      expect(labels(3)).toEqual(signIn)
      expect(labels(4)).toEqual(['Choose your password', ...confirm, 'What do you teach?'])
    },
  )

  it.each(roles)('shows the forum tasks to a %s while on', async (_label, currentUser) => {
    await renderGuide(currentUser)
    openSections('Talk to colleagues', 'Adapt a lesson', 'Manage')
    expect(screen.getByRole('button', { name: 'Start a discussion and reply' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add a lesson reference' })).toBeTruthy()
    expect(screen.queryByText(/Discussions are switched off at this school/)).toBeNull()
    expect(!!screen.queryByRole('button', { name: 'Discuss your saved changes' })).toBe(
      !!currentUser.roles?.length || !!currentUser.assignments?.length,
    )
    expect(!!screen.queryByRole('button', { name: 'Switch and moderate Discussions' })).toBe(
      currentUser.roles?.includes('siteAdmin') === true,
    )
  })

  it.each(roles)(
    'shows a %s one line instead of the forum tasks while off, and retains only administrator moderation',
    async (_label, currentUser) => {
      flags.forumEnabled = false
      await renderGuide(currentUser)
      openSections('Talk to colleagues', 'Adapt a lesson', 'Manage')
      expect(screen.queryByRole('button', { name: 'Start a discussion and reply' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Add a lesson reference' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'See what teachers discuss most' })).toBeNull()
      expect(screen.getByRole('button', { name: 'See what teachers change most' })).toBeTruthy()
      expect(screen.getByText(/Discussions are switched off at this school/).textContent).toBe(
        'Discussions are switched off at this school. Discuss opens Most edited.',
      )
      expect(screen.queryByRole('button', { name: 'Discuss your saved changes' })).toBeNull()
      expect(!!screen.queryByRole('button', { name: 'Switch and moderate Discussions' })).toBe(
        currentUser.roles?.includes('siteAdmin') === true,
      )
    },
  )

  it('shows a plain Teacher three task cards, no role labels, and the What I teach link', async () => {
    const { container } = await renderGuide(user())
    const titles = ['Find and read', 'Open and download teaching materials', 'Talk to colleagues']
    expect(renderedCardTitles()).toEqual(titles)
    openSections(...titles, 'Find and read a lesson')
    for (const title of [
      'Who can do what',
      'Adapt a lesson',
      'Manage',
      'How teachers and administrators work together',
      'Edit a lesson plan',
      'Approve an account',
      'Backups and recovery',
      `Update ${PRODUCT_NAME}`,
    ]) {
      expect(screen.queryByRole('button', { name: title })).toBeNull()
    }
    expect(container.querySelector('.guide-chip')).toBeNull()
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('My subjects', { exact: true })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Want to help improve lesson plans?' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'What I teach' }).getAttribute('href')).toBe(
      '/what-i-teach',
    )
  })

  it('opens Who can do what on arrival, with three account types and the editing access label', async () => {
    await renderGuide(user({ assignments: [{ subjectGrade: 10, role: 'editor' }] }))

    expect(
      screen.getByRole('button', { name: 'Who can do what' }).getAttribute('aria-expanded'),
    ).toBe('true')
    const panel = screen.getByRole('region', { name: 'Who can do what' })
    const accounts = panel.querySelectorAll('.guide-role')
    expect(accounts).toHaveLength(3)
    expect(accounts[0].textContent).toContain('With editing access, you can edit lesson plans')
    expect(
      [...panel.querySelectorAll('.guide-role .guide-chip')].map((chip) => chip.textContent),
    ).toEqual(['Everyone', 'Editing access', 'Subject-grade admin', 'Site admin'])
  })

  it('reads as two sentences when explaining pinned favorites', async () => {
    await renderGuide(user({ assignments: [{ subjectGrade: 10, role: 'editor' }] }))
    fireEvent.click(screen.getByRole('button', { name: 'Find and read' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save a favourite' }))
    expect(screen.getByRole('region', { name: 'Save a favourite' }).textContent).toContain(
      `stays on the version you chose. ${PRODUCT_NAME} marks it`,
    )
  })

  it('shows each task’s role labels at the top of its panel', async () => {
    await renderGuide(
      user({ assignments: [{ subjectGrade: 10, role: 'editor' }] as User['assignments'] }),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Adapt a lesson' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit a presentation' }))
    const panel = screen.getByRole('region', { name: 'Edit a presentation' })
    expect(
      [...panel.querySelectorAll(':scope > .guide-who .guide-chip')].map((c) => c.textContent),
    ).toEqual(['Editing access', 'Subject-grade admin', 'Site admin'])
  })

  it('a task card opens its section in place', async () => {
    // jsdom has no layout, so no scrollIntoView; the page calls it to bring the heading into view.
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    await renderGuide(user())
    const trigger = screen.getByRole('button', { name: 'Open and download teaching materials' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    const card = within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('link', {
      name: /Open and download teaching materials/,
    })
    expect(card.getAttribute('href')).toBe('/guide?at=materials')
    fireEvent.click(card)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'What comes with a lesson' })).not.toBeNull()
    expect(scroll).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(trigger)
  })

  it('shows editing and subject-grade administration walkthroughs to a Subject-grade admin', async () => {
    await renderGuide(
      user({ assignments: [{ subjectGrade: 10, role: 'subjectAdmin' }] as User['assignments'] }),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Adapt a lesson' }))
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }))
    expect(screen.getByRole('button', { name: 'Edit a lesson plan' })).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Grant or remove editing access' })).not.toBeNull()
    expect(
      screen.getByRole('button', { name: 'Hand administration to another person' }),
    ).not.toBeNull()
    expect(
      screen.getByRole('button', { name: 'Upload lesson plans, presentations and documents' }),
    ).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Approve an account' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Backups and recovery' })).toBeNull()
  })

  // Links published before issue 742 point at the role sections' fragments (review R2).
  it.each([
    ['teachers', 'find'],
    ['editors', 'adapt'],
    ['teach', 'materials'],
    ['teach.kit', 'materials.kit'],
    ['teach.present', 'materials.present'],
    ['teach.share', 'materials.share'],
    ['subject-admins', 'manage'],
    ['site-admins', 'manage'],
    ['site-admins.first-admin', 'manage.setup'],
    ['manage.first-admin', 'manage.setup'],
    ['writing', 'writing'],
  ])('keeps the old #%s fragment, inside the %s section', async (fragment, section) => {
    const { container } = await renderGuide(user({ roles: ['siteAdmin'] }))
    const target = container.querySelector(`[id="${fragment}"]`)
    expect(target, `#${fragment}`).not.toBeNull()
    expect(target!.closest('section.guide-accordion__item')?.id).toBe(section)
  })

  it('shows Adapt to a Teacher with a scoped editing grant, without Manage', async () => {
    await renderGuide(
      user({ assignments: [{ subjectGrade: 10, role: 'editor' }] as User['assignments'] }),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Adapt a lesson' }))
    expect(screen.getByRole('button', { name: 'Edit a lesson plan' })).not.toBeNull()
    expect(
      screen.getByRole('button', { name: 'Versions and Official presentations' }),
    ).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Manage' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Grant or remove editing access' })).toBeNull()
  })

  it.each([
    ['Edit a lesson plan', '/guide/edit-lesson-plan'],
    ['Edit a presentation', '/guide/edit-presentation'],
  ])('links "%s" to its step-by-step page, at the top of its panel', async (title, href) => {
    await renderGuide(
      user({ assignments: [{ subjectGrade: 10, role: 'editor' }] as User['assignments'] }),
    )
    openSections('Adapt a lesson', title)
    const panel = screen.getByRole('region', { name: title })
    const link = within(panel).getByRole('link', { name: `Step by step: ${title}` })
    expect(link.getAttribute('href')).toBe(href)
    // Before the panel's own steps.
    const steps = panel.querySelector('ol')!
    expect(link.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it.each([
    [...roles[0], []],
    [...roles[1], []],
    [...roles[2], ['manage.access', 'manage.handover']],
    [
      ...roles[3],
      [
        'manage.access',
        'manage.accounts',
        'manage.import-teachers',
        'manage.passwords',
        'manage.roles',
      ],
    ],
  ] as const)('links the matching Overview panels for a %s', async (_label, who, panels) => {
    const { container } = await renderGuide(who)
    const links = [...container.querySelectorAll('a[href="/guide/manage-colleagues"]')]
    expect(links.map((link) => link.closest('section')?.id)).toEqual(panels)
    for (const link of links) {
      expect(link.textContent).toBe('Step by step: Manage colleagues')
      expect(link.parentElement?.previousElementSibling?.className).toBe('guide-who')
    }
  })

  it('shows Site Admin workflows without the Subject Admin self-demotion handover', async () => {
    await renderGuide(user({ roles: ['siteAdmin'] }))

    fireEvent.click(screen.getByRole('button', { name: 'Adapt a lesson' }))
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }))
    expect(screen.getByRole('button', { name: 'Edit a lesson plan' })).not.toBeNull()
    expect(
      screen.queryByRole('button', { name: 'Hand administration to another person' }),
    ).toBeNull()
    expect(screen.getByRole('button', { name: 'Manage user roles' })).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Approve an account' })).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Set up this school' })).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Backups and recovery' })).not.toBeNull()
    expect(screen.getByRole('button', { name: `Update ${PRODUCT_NAME}` })).not.toBeNull()
  })

  // The tour is replayed from the Guide menu now (issue 1448): `guideMenu.spec.tsx`.
  it('has no tour button beside its title, and says where the tour is', async () => {
    const { container } = await renderGuide(user())
    expect(screen.queryByRole('button', { name: /guided tour/i })).toBeNull()
    expect(container.querySelector('.page-heading__actions')).toBeNull()
    expect(container.querySelector('.guide-intro')!.textContent).toContain(
      'Open the Guide menu and choose Take the guided tour again.',
    )
    expect(screen.queryByRole('link', { name: 'Back to lesson plans' })).toBeNull()
    expect(screen.queryByText('User guide', { exact: true })).toBeNull()
  })
})
