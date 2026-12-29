// @vitest-environment jsdom
/**
 * Help links from Manage to the Guide, and Open in Manage links from the Guide back (issue 885).
 *
 * Each Help link names a Guide section; following it must open and focus that section for the
 * people who see the Manage panel. Each Open in Manage link must name the Manage panel its Guide
 * section describes, and show only to people who can see that panel. The browser walk through both
 * directions is `tests/e2e/helpLinks.e2e.spec.ts`.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { User } from '@/payload-types'

const session = vi.hoisted(() => ({ requireUser: vi.fn() }))
vi.mock('@/lib/session', () => ({ requireUser: session.requireUser }))
vi.mock('@/lib/systemFlags', () => ({ systemFlagsForRender: async () => ({ forumEnabled: true }) }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/manage',
  useSearchParams: () => new URLSearchParams(),
}))

import UserGuidePage from '@/app/(frontend)/guide/page'
import { computeGuideAvailablePanels } from '@/components/Guide/availability'
import { guideSectionHref } from '@/components/Guide/GuideHelpLink'
import { resolveGuidePanelState, type GuidePanelId } from '@/components/Guide/panelState'
import { AccordionPanel, AccordionProvider } from '@/components/Manage/Accordion'
import { SystemUpdatePanel } from '@/components/Manage/SystemUpdatePanel'
import { manageStepHref } from '@/lib/gettingStarted'
import { openInManageHref } from '@/components/Guide/OpenInManage'
import { resolveServerPanelState, type PanelId } from '@/components/Manage/panelState'

const user = (overrides: Partial<User> = {}): User =>
  ({ id: 1, roles: [], assignments: [], ...overrides }) as User
const siteAdmin = user({ roles: ['siteAdmin'] })
const subjectAdmin = user({
  assignments: [{ subjectGrade: 10, role: 'subjectAdmin' }] as User['assignments'],
})
const teacherWithEditing = user({
  assignments: [{ subjectGrade: 10, role: 'editor' }] as User['assignments'],
})

const SRC = join(__dirname, '..', '..', 'src')

/** Each Help link: the Manage panel or page it is on, the Guide section, who sees the panel. */
const HELP_LINKS: { on: string; section: GuidePanelId; readers: User[] }[] = [
  { on: 'system.backups', section: 'manage.backups', readers: [siteAdmin] },
  { on: 'system.update', section: 'manage.update', readers: [siteAdmin] },
  { on: 'usage', section: 'manage.usage', readers: [siteAdmin, subjectAdmin] },
  { on: 'users.access', section: 'manage.access', readers: [siteAdmin, subjectAdmin] },
  { on: 'system.term-dates', section: 'manage.system', readers: [siteAdmin] },
  { on: 'upload', section: 'manage.upload', readers: [siteAdmin, subjectAdmin] },
  { on: '/setup', section: 'manage.setup', readers: [siteAdmin] },
]

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

describe('Help links from Manage', () => {
  it.each(HELP_LINKS)(
    'the Help link on $on opens and focuses the Guide section $section',
    ({ section, readers }) => {
      const href = guideSectionHref(section)
      expect(href).toBe(`/guide?open=manage&at=${section}`)
      const query = Object.fromEntries(new URL(href, 'http://school').searchParams)
      for (const reader of readers) {
        const state = resolveGuidePanelState(
          query,
          computeGuideAvailablePanels(reader, { forumEnabled: true }),
        )
        expect(state.focusTarget).toBe(section)
        expect(state.open).toContain(section)
      }
    },
  )

  it('each Manage panel passes its Guide section to the panel', () => {
    const dashboard = readFileSync(join(SRC, 'components', 'AdminDashboard', 'index.tsx'), 'utf8')
    const update = readFileSync(join(SRC, 'components', 'Manage', 'SystemUpdatePanel.tsx'), 'utf8')
    const setup = readFileSync(join(SRC, 'app', '(frontend)', 'setup', 'SetupSteps.tsx'), 'utf8')
    for (const { on, section } of HELP_LINKS) {
      const source = on === 'system.update' ? update : on === '/setup' ? setup : dashboard
      const pattern =
        on === '/setup'
          ? new RegExp(`<GuideHelpLink section="${section}"`)
          : new RegExp(`<AccordionPanel\\s+id="${on}"[^>]*?help="${section}"`)
      expect(source, `${on} → ${section}`).toMatch(pattern)
    }
  })

  it('shows Help at the top of the Update panel, opening the Guide in a new tab', () => {
    render(
      <AccordionProvider available={['system.update']} initialOpen={['system.update']}>
        <SystemUpdatePanel />
      </AccordionProvider>,
    )
    const help = screen.getByRole('link', {
      name: 'Help with Update Content Manager, opens in a new tab',
    })
    expect(help.getAttribute('href')).toBe('/guide?open=manage&at=manage.update')
    expect(help.getAttribute('target')).toBe('_blank')
    expect(help.textContent).toMatch(/^Help\s↗$/)
  })

  it('a panel without a Guide section has no Help link', () => {
    render(
      <AccordionProvider available={['system.features']} initialOpen={['system.features']}>
        <AccordionPanel id="system.features" title="School name and features">
          Body
        </AccordionPanel>
      </AccordionProvider>,
    )
    expect(screen.queryByRole('link')).toBeNull()
  })
})

describe('Open in Manage links in the Guide', { timeout: 15000 }, () => {
  beforeEach(() => {
    vi.stubEnv('UPDATE_BROWSER_CONTROL', '1')
  })

  /**
   * Each Guide section that has an Open in Manage link, and where it goes. `subjectGrades` is how
   * many subject-grades the reader's Roles & Access would show.
   */
  async function openInManageLinks(
    reader: User,
    { subjectGrades = 1 } = {},
  ): Promise<Record<string, string>> {
    const find = vi.fn(async ({ collection }: { collection: string }) => ({
      docs:
        collection === 'subject-grades'
          ? Array.from({ length: subjectGrades }, (_, id) => ({ id }))
          : [],
    }))
    session.requireUser.mockResolvedValue({ payload: { find }, user: reader })
    render(await UserGuidePage({ searchParams: Promise.resolve({}) }))
    const links = [...document.querySelectorAll('a')].filter(
      (a) => a.textContent === 'Open in Manage',
    )
    return Object.fromEntries(links.map((a) => [a.closest('section')!.id, a.getAttribute('href')!]))
  }

  const SITE_ADMIN_LINKS = {
    'manage.make-official': openInManageHref('presentations'),
    'manage.candidates': openInManageHref('plans.versions'),
    'manage.access': openInManageHref('users.access'),
    'manage.accounts': openInManageHref('users'),
    'manage.import-teachers': openInManageHref('users.import-teachers'),
    'manage.passwords': openInManageHref('users.accounts'),
    'manage.roles': openInManageHref('users.accounts'),
    'manage.curriculum': openInManageHref('curriculum'),
    'manage.upload': openInManageHref('upload'),
    'manage.repair': openInManageHref('plans.repair'),
    'manage.delete': openInManageHref('plans.delete'),
    'manage.document-cleanup': openInManageHref('other-files'),
    'manage.recently-deleted': openInManageHref('recently-deleted'),
    'manage.replaced': openInManageHref('replaced'),
    'manage.usage': openInManageHref('usage'),
    'manage.system': openInManageHref('system.deployment'),
    'manage.backups': openInManageHref('system.backups'),
    'manage.update': openInManageHref('system.update'),
    'manage.discussions': openInManageHref('system.features'),
  }

  it('gives a Site administrator a link from each Manage section to its panel', async () => {
    expect(await openInManageLinks(siteAdmin)).toEqual(SITE_ADMIN_LINKS)
    expect(SITE_ADMIN_LINKS['manage.backups']).toBe(
      '/manage?open=system.backups&at=panel-system-backups',
    )
    expect(SITE_ADMIN_LINKS['manage.usage']).toBe(manageStepHref('usage'))
  })

  it('leaves out the Update link while browser updates are off, as Manage leaves out the panel', async () => {
    vi.stubEnv('UPDATE_BROWSER_CONTROL', '')
    const links = await openInManageLinks(siteAdmin)
    expect(links).not.toHaveProperty('manage.update')
    expect(links).toHaveProperty('manage.backups')
  })

  it.each([
    ['Site administrator', siteAdmin, ['manage.access']],
    ['Subject-grade administrator', subjectAdmin, ['manage.access', 'manage.handover']],
  ])(
    'leaves out the Roles & Access links for a %s with no subject-grade, as Manage leaves out the panel',
    async (_label, reader, sections) => {
      const links = await openInManageLinks(reader, { subjectGrades: 0 })
      for (const section of sections) expect(links).not.toHaveProperty(section)
      expect(links).toHaveProperty('manage.usage')
    },
  )

  it('gives a Subject-grade administrator only the panels Manage shows them', async () => {
    expect(await openInManageLinks(subjectAdmin)).toEqual({
      'manage.make-official': openInManageHref('presentations'),
      'manage.candidates': openInManageHref('plans.versions'),
      'manage.access': openInManageHref('users.access'),
      'manage.handover': openInManageHref('users.access'),
      'manage.upload': openInManageHref('upload'),
      'manage.document-cleanup': openInManageHref('other-files'),
      'manage.recently-deleted': openInManageHref('recently-deleted'),
      'manage.usage': '/manage?open=usage&at=panel-usage',
    })
  })

  it.each([
    ['Teacher', user()],
    ['Teacher with editing access', teacherWithEditing],
  ])('gives a %s no Open in Manage link', async (_label, reader) => {
    expect(await openInManageLinks(reader)).toEqual({})
  })

  /** What Manage opens for a link, given the panels it renders for this caller. */
  function manageOpens(href: string, available: PanelId[]) {
    const query = Object.fromEntries(new URL(href, 'http://school').searchParams)
    return resolveServerPanelState(query, available).open
  }

  it('Approve an account opens Waiting for you, or People when nobody is waiting', () => {
    const href = openInManageHref('users')
    expect(manageOpens(href, ['users.waiting', 'users.accounts'])).toEqual(['users.waiting'])
    expect(manageOpens(href, ['users.accounts', 'users.access'])).toEqual(['users.accounts'])
  })

  it.each([
    ['plans.versions', 'plans', ['plans.mine', 'plans.delete']],
    ['plans.repair', 'plans', ['plans.mine', 'plans.delete']],
  ] as const)(
    'opens %s inside %s when Manage shows it, and the box alone when it does not',
    (panel, box, siblings) => {
      const href = openInManageHref(panel)
      expect(manageOpens(href, [box, ...siblings, panel])).toEqual(
        expect.arrayContaining([box, panel]),
      )
      const without = manageOpens(href, [box, ...siblings])
      expect(without).toContain(box)
      expect(without).not.toContain(panel)
    },
  )
})
