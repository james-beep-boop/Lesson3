import { describe, expect, it } from 'vitest'
import { emailReadAccess } from '@/access'
import { Users } from '@/collections/Users'
import { PANEL_IDS, resolveServerPanelState } from '@/components/Manage/panelState'
import { manageStepHref, nextSiteStep } from '@/lib/gettingStarted'
import { unreadSubjectGrants, welcomeDeferred } from '@/lib/adminWelcome'

const OLD = '2026-12-01T08:00:00.000Z'
const READ = '2026-12-01T09:00:00.000Z'
const NEW = '2026-12-02T08:00:00.000Z'

it.each(['siteWelcomeRead', 'adminWelcomeDeferredAt', 'adminGrantReads'])(
  'protects the %s field with the self-or-Site-administrator read guard',
  (name) => {
    const field = Users.fields.find((field) => 'name' in field && field.name === name)
    expect(field).toHaveProperty('access.read', emailReadAccess)
  },
)

describe('administrator welcome eligibility', () => {
  it('shows a known new subject-grade grant, including a reappointment', () => {
    expect(
      unreadSubjectGrants({
        assignments: [
          { subjectGrade: 1, role: 'subjectAdmin', grantedAt: READ },
          { subjectGrade: 2, role: 'subjectAdmin', grantedAt: NEW },
          { subjectGrade: 3, role: 'subjectAdmin', grantedAt: null },
          { subjectGrade: 4, role: 'editor', grantedAt: NEW },
          { subjectGrade: 5, role: 'subjectAdmin', grantedAt: NEW },
          { subjectGrade: 6, role: 'subjectAdmin', grantedAt: OLD },
        ],
        adminGrantReads: [
          { subjectGradeId: 1, grantedAt: READ },
          { subjectGradeId: 2, grantedAt: OLD },
          { subjectGradeId: 6, grantedAt: READ },
        ],
      }),
    ).toEqual([
      { subjectGradeId: 2, grantedAt: NEW },
      { subjectGradeId: 5, grantedAt: NEW },
    ])
  })

  it('reminds the administrator after a new sign-in', () => {
    const user = {
      adminWelcomeDeferredAt: READ,
      sessions: [
        { id: 'before', createdAt: OLD, expiresAt: NEW },
        { id: 'after', createdAt: NEW, expiresAt: NEW },
      ],
    }
    expect(welcomeDeferred({ ...user, _sid: 'before' })).toBe(true)
    expect(welcomeDeferred({ ...user, _sid: 'after' })).toBe(false)
    expect(welcomeDeferred(user)).toBe(false)
  })
})

describe('getting-started links', () => {
  it('opens both the first unfinished section and its parent and targets the section heading', () => {
    const next = nextSiteStep({ secondAdmin: '2 Site administrators', backups: { backupAt: NEW } })
    expect(next?.id).toBe('schoolName')
    const link = new URL(manageStepHref(next?.panel), 'https://example.test')
    expect(resolveServerPanelState(Object.fromEntries(link.searchParams), PANEL_IDS)).toEqual({
      open: ['system', 'system.features'],
      at: 'panel-system-features',
    })
  })
})
