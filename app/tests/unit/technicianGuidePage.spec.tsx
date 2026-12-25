/**
 * Who sees the Technician guide, and where it is linked from (issue 867). The page decides on the
 * server: signed out → sign in, signed in but not a Site administrator → 404. The real page is also
 * requested as each user in `tests/e2e/technicianGuide.e2e.spec.ts`.
 */
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'

import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { User } from '@/payload-types'

const state = vi.hoisted(() => ({ user: null as unknown, online: true }))
vi.mock('../../src/lib/session', () => ({
  getSession: async () => ({ payload: {}, user: state.user }),
}))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`)
  },
  notFound: () => {
    throw new Error('not found')
  },
}))
vi.mock('../../src/lib/systemFlags', () => ({
  systemFlagsForRender: async () => ({ onlineSchool: state.online }),
}))
vi.mock('../../src/lib/updateJobs', () => ({ updateBrowserEnabled: () => true }))
vi.mock('../../src/app/(frontend)/update/UpdateLesson3', () => ({
  UpdateLesson3: ({ online }: { online: boolean }) => (
    <span>{online ? 'Update controls with the internet' : 'Update controls'}</span>
  ),
}))

import { TECHNICIAN_GUIDE_HTML } from '../../src/app/(frontend)/guide/technician/content.generated'
import TechnicianGuidePage from '../../src/app/(frontend)/guide/technician/page'
import UpdateLesson3Page from '../../src/app/(frontend)/update/page'
import { BackupStatusPanel } from '../../src/components/Manage/BackupStatusPanel'
import { deriveBackupStatus } from '../../src/lib/backupStatus'
import { UPDATE_GUIDE_SECTION } from '../../src/lib/productName'

const users: Record<string, Partial<User>> = {
  siteAdmin: { id: 1, roles: ['siteAdmin'], assignments: [] },
  subjectAdmin: { id: 2, roles: [], assignments: [{ subjectGrade: 7, role: 'subjectAdmin' }] },
  teacherWithEditing: { id: 3, roles: [], assignments: [{ subjectGrade: 7, role: 'editor' }] },
  teacher: { id: 4, roles: [], assignments: [] },
}

beforeEach(() => {
  state.user = null
  state.online = true
})

describe('/guide/technician', () => {
  it('sends a signed-out visitor to sign in, and back here afterwards', async () => {
    await expect(TechnicianGuidePage()).rejects.toThrow(
      'redirect /login?next=%2Fguide%2Ftechnician',
    )
  })

  for (const [role, label] of [
    ['subjectAdmin', 'Subject-grade administrator'],
    ['teacherWithEditing', 'Teacher with editing access'],
    ['teacher', 'Teacher'],
  ]) {
    it(`is not found for a ${label}`, async () => {
      state.user = users[role]
      await expect(TechnicianGuidePage()).rejects.toThrow('not found')
    })
  }

  it('shows a Site administrator OPS.md Part 1 with a way back to the Guide', async () => {
    state.user = users.siteAdmin
    const html = renderToStaticMarkup(await TechnicianGuidePage())
    expect(html).toContain('<h1 class="title-accent">Technician guide</h1>')
    expect(html).toContain('href="/guide"')
    expect(html).toContain('Prepare a machine for another school')
    expect(html).toContain('<div class="guide-manual">')
  })

  // Issue 897: the manual on GitHub needs the internet. The sentence already names the section.
  it('links to the manual online only on an Online school', async () => {
    state.user = users.siteAdmin
    const online = renderToStaticMarkup(await TechnicianGuidePage())
    expect(online).toContain('href="https://github.com/')
    state.online = false
    const offline = renderToStaticMarkup(await TechnicianGuidePage())
    // No clickable GitHub link. The release address stays as plain text, so a technician can type
    // it into a computer that has internet (the Offline school has none).
    expect(offline).not.toContain('href="https://github.com/')
    expect(offline).toContain('https://github.com/james-beep-boop/Lesson3/releases/latest')
    expect(offline).not.toContain('online copy</a>')
    expect(offline).toMatch(
      /follow <strong>Update from the terminal<\/strong> in\s+<strong>DEPLOYMENT\.md<\/strong> in the installation folder\./,
    )
  })

  // Issue 897: the Offline Update page has no Internet source, so the guide does not send the
  // technician there. The phone and USB key steps stay.
  it('describes the Internet update source only on an Online school', async () => {
    state.user = users.siteAdmin
    const online = renderToStaticMarkup(await TechnicianGuidePage())
    expect(online).toContain('<li><strong>Internet</strong>')
    expect(online).toContain('Check the internet')
    state.online = false
    const offline = renderToStaticMarkup(await TechnicianGuidePage())
    expect(offline).not.toContain('<strong>Internet</strong>')
    expect(offline).not.toContain('Check the internet')
    expect(offline).not.toContain('Download version')
    expect(offline).toContain('<strong>USB key</strong>')
    expect(offline).toContain('Send files')
  })
})

describe('links to the Technician guide', () => {
  it('the Update page links to its update steps', async () => {
    state.user = users.siteAdmin
    const html = renderToStaticMarkup(await UpdateLesson3Page())
    expect(html).toContain('href="/guide/technician#update-content-manager"')
    // The link is made from the app's name and the section from docs/OPS.md: a rename moves both.
    expect(TECHNICIAN_GUIDE_HTML).toContain(`<h2 id="${UPDATE_GUIDE_SECTION}">`)
  })

  it('the Update page offers the internet only on an Online school (issue 897)', async () => {
    state.user = users.siteAdmin
    expect(renderToStaticMarkup(await UpdateLesson3Page())).toContain(
      'Update controls with the internet',
    )
    state.online = false
    expect(renderToStaticMarkup(await UpdateLesson3Page())).not.toContain('with the internet')
  })

  it('the Backups box links to the recovery steps', () => {
    const status = deriveBackupStatus({
      records: [],
      legacy: null,
      journal: null,
      settings: {},
      now: new Date('2026-12-14T08:00:00Z'),
    })
    const html = renderToStaticMarkup(<BackupStatusPanel status={status} />)
    expect(html).toContain('href="/guide/technician#recover-lost-data"')
  })

  /**
   * Each of these places is shown only to Site administrators: the Guide's setup, update and
   * backups panels, Manage → System and its Backups box, the Update page and Set up this
   * school. A link anywhere else could show a Teacher a link to a page they cannot open.
   */
  it('appears only in the five Site-administrator places', () => {
    const src = join(__dirname, '..', '..', 'src')
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name)
        return statSync(path).isDirectory() ? files(path) : [path]
      })
    const linking = files(src)
      .filter((path) => /\.tsx?$/.test(path))
      .filter((path) =>
        /<TechnicianGuideLink\b|['"`]\/guide\/technician/.test(readFileSync(path, 'utf8')),
      )
      .map((path) => relative(src, path))
      .sort()
    expect(linking).toEqual([
      'app/(frontend)/guide/page.tsx',
      'app/(frontend)/setup/SetupSteps.tsx',
      'app/(frontend)/update/page.tsx',
      'components/AdminDashboard/index.tsx',
      'components/Guide/TechnicianGuideLink.tsx',
      'components/Manage/BackupStatusPanel.tsx',
    ])
  })

  it('in the Guide, sits inside the Site-administrator setup, backups and update panels', () => {
    const page = readFileSync(
      join(__dirname, '..', '..', 'src', 'app', '(frontend)', 'guide', 'page.tsx'),
      'utf8',
    )
    const links = [...page.matchAll(/<TechnicianGuideLink\b/g)]
    expect(
      links.map(({ index }) => {
        const panelStart = page.lastIndexOf('{can(', index)
        return page.slice(panelStart).match(/^\{can\('([^']+)'\)/)?.[1]
      }),
    ).toEqual(['manage.setup', 'manage.backups', 'manage.update', 'manage.update'])
  })
})
