import { findByIDOperation, flattenAllFields, type PayloadRequest } from 'payload'
import { describe, expect, it } from 'vitest'
import { emailReadAccess } from '@/access'
import { Users } from '@/collections/Users'
import { PANEL_IDS, resolveServerPanelState } from '@/components/Manage/panelState'
import { manageStepHref, SITE_STEPS, siteSteps, siteStepsComplete } from '@/lib/gettingStarted'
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

it.each([
  { viewer: 'another teacher', user: { id: 2, collection: 'users' }, visible: false },
  {
    viewer: 'another subject-grade administrator',
    user: { id: 3, collection: 'users', assignments: [{ subjectGrade: 5, role: 'subjectAdmin' }] },
    visible: false,
  },
  { viewer: 'the account owner', user: { id: 1, collection: 'users' }, visible: true },
  {
    viewer: 'a Site administrator',
    user: { id: 4, collection: 'users', roles: ['siteAdmin'] },
    visible: true,
  },
  { viewer: 'a trusted server read', user: null, overrideAccess: true, visible: true },
])(
  'applies grant acknowledgement privacy for $viewer',
  async ({ user, overrideAccess, visible }) => {
    const collection = {
      config: {
        ...Users,
        flattenedFields: flattenAllFields({ fields: Users.fields }),
        joins: {},
        polymorphicJoins: [],
      },
    }
    const adminGrantReads = [{ subjectGradeId: 5, grantedAt: READ }]
    const req = {
      user,
      context: {},
      payload: {
        config: { maxDepth: 0 },
        collections: { users: collection },
        db: { findOne: async () => ({ id: 1, adminGrantReads }) },
      },
    } as unknown as PayloadRequest

    const account = await findByIDOperation({
      collection: req.payload.collections.users,
      id: 1,
      req,
      depth: 0,
      overrideAccess,
    })
    if (visible) expect(account).toHaveProperty('adminGrantReads', adminGrantReads)
    else expect(account).not.toHaveProperty('adminGrantReads')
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
  it('lists seven steps before setup and three after setup, in order', () => {
    expect(siteSteps(false).map(({ label }) => label)).toEqual([
      'Add a second Site administrator: add them with Add people, let them sign in once, then tick Site administrator on their row.',
      'Check that backups are running',
      'Set the school name',
      'Upload lesson plans, presentations and documents',
      'Test Word and PDF downloads',
      'Add your teachers',
      'Assign subject-grade admins',
    ])
    expect(siteSteps(true).map(({ label }) => label)).toEqual([
      'Add a second Site administrator: add them with Add people, let them sign in once, then tick Site administrator on their row.',
      'Test Word and PDF downloads',
      'Assign subject-grade admins',
    ])
    expect(SITE_STEPS.map(({ id }) => id)).not.toContain('discussions')
  })

  it('considers the site setup complete only when every checklist step has a fact', () => {
    expect(siteStepsComplete({ secondAdmin: '2 Site administrators' })).toBe(false)
    expect(
      siteStepsComplete({
        secondAdmin: '2 Site administrators',
        backups: { backupAt: NEW },
        schoolName: 'Kifaru School',
        upload: '1 lesson plan on this site',
        download: 'Marked done',
        teachers: '1 other account',
        subjectAdmins: 'Marked done',
      }),
    ).toBe(true)
    expect(
      siteStepsComplete({ secondAdmin: '2 Site administrators', download: 'Marked done' }, true),
    ).toBe(false)
    expect(
      siteStepsComplete(
        {
          secondAdmin: '2 Site administrators',
          download: 'Marked done',
          subjectAdmins: 'Marked done',
        },
        true,
      ),
    ).toBe(true)
  })

  it('links each step to its Manage section and targets the section heading', () => {
    const link = new URL(manageStepHref(SITE_STEPS[2].panel), 'https://example.test')
    expect(resolveServerPanelState(Object.fromEntries(link.searchParams), PANEL_IDS)).toEqual({
      open: ['system', 'system.features'],
      at: 'panel-system-features',
    })
    expect(manageStepHref()).toBe('/admin')
  })
})
