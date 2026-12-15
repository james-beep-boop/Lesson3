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
  usePathname: () => '/admin',
  useSearchParams: () => new URLSearchParams(),
}))

import UserGuidePage from '@/app/(frontend)/guide/page'
import { computeGuideAvailablePanels } from '@/components/Guide/availability'
import { guideSectionHref } from '@/components/Guide/GuideHelpLink'
import { resolveGuidePanelState, type GuidePanelId } from '@/components/Guide/panelState'
import { AccordionPanel, AccordionProvider } from '@/components/Manage/Accordion'
import { SystemUpdatePanel } from '@/components/Manage/SystemUpdatePanel'
import { manageStepHref } from '@/lib/gettingStarted'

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
      <AccordionProvider
        available={['system', 'system.update']}
        initialOpen={['system', 'system.update']}
      >
        <AccordionPanel id="system" title="System">
          <SystemUpdatePanel />
        </AccordionPanel>
      </AccordionProvider>,
    )
    const help = screen.getByRole('link', {
      name: 'Help with Update Maandalio, opens in a new tab',
    })
    expect(help.getAttribute('href')).toBe('/guide?open=manage&at=manage.update')
    expect(help.getAttribute('target')).toBe('_blank')
    expect(help.textContent).toMatch(/^Help\s↗$/)
  })

  it('a panel without a Guide section has no Help link', () => {
    render(
      <AccordionProvider available={['system', 'system.features']} initialOpen={['system']}>
        <AccordionPanel id="system" title="System">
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

  /** Each Guide section that has an Open in Manage link, and where it goes. */
  async function openInManageLinks(reader: User): Promise<Record<string, string>> {
    session.requireUser.mockResolvedValue({
      payload: { find: async () => ({ docs: [] }) },
      user: reader,
    })
    render(await UserGuidePage({ searchParams: Promise.resolve({}) }))
    const links = [...document.querySelectorAll('a')].filter(
      (a) => a.textContent === 'Open in Manage',
    )
    return Object.fromEntries(links.map((a) => [a.closest('section')!.id, a.getAttribute('href')!]))
  }

  const SITE_ADMIN_LINKS = {
    'manage.candidates': manageStepHref('plans'),
    'manage.access': manageStepHref('users.access'),
    'manage.accounts': manageStepHref('users.accounts'),
    'manage.import-teachers': manageStepHref('users.import-teachers'),
    'manage.passwords': manageStepHref('users.accounts'),
    'manage.roles': manageStepHref('users.access'),
    'manage.curriculum': manageStepHref('curriculum'),
    'manage.upload': manageStepHref('upload'),
    'manage.repair': manageStepHref('plans'),
    'manage.delete': manageStepHref('plans.delete'),
    'manage.recently-deleted': manageStepHref('recently-deleted'),
    'manage.usage': manageStepHref('usage'),
    'manage.system': manageStepHref('system'),
    'manage.backups': manageStepHref('system.backups'),
    'manage.update': manageStepHref('system.update'),
    'manage.discussions': manageStepHref('system.features'),
  }

  it('gives a Site administrator a link from each Manage section to its panel', async () => {
    expect(await openInManageLinks(siteAdmin)).toEqual(SITE_ADMIN_LINKS)
    expect(SITE_ADMIN_LINKS['manage.backups']).toBe(
      '/admin?open=system.backups&at=panel-system-backups',
    )
  })

  it('leaves out the Update link while browser updates are off, as Manage leaves out the panel', async () => {
    vi.stubEnv('UPDATE_BROWSER_CONTROL', '')
    const links = await openInManageLinks(siteAdmin)
    expect(links).not.toHaveProperty('manage.update')
    expect(links).toHaveProperty('manage.backups')
  })

  it('gives a Subject-grade administrator only the panels Manage shows them', async () => {
    expect(await openInManageLinks(subjectAdmin)).toEqual({
      'manage.candidates': manageStepHref('plans'),
      'manage.access': manageStepHref('users.access'),
      'manage.handover': manageStepHref('users.access'),
      'manage.upload': manageStepHref('upload'),
      'manage.recently-deleted': manageStepHref('recently-deleted'),
      'manage.usage': '/admin?open=usage&at=panel-usage',
    })
  })

  it.each([
    ['Teacher', user()],
    ['Teacher with editing access', teacherWithEditing],
  ])('gives a %s no Open in Manage link', async (_label, reader) => {
    expect(await openInManageLinks(reader)).toEqual({})
  })
})
