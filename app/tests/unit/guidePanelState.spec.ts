import { describe, expect, it } from 'vitest'

import { computeGuideAvailablePanels } from '@/components/Guide/availability'
import {
  GUIDE_PANEL_IDS,
  LEGACY_PANEL_IDS,
  resolveGuidePanelState,
} from '@/components/Guide/panelState'
import type { User } from '@/payload-types'

const teacherPanels = ['who', 'find', 'find.read', 'adapt', 'role-notes'] as const

const user = (overrides: Partial<User> = {}): User =>
  ({ id: 1, roles: [], assignments: [], ...overrides }) as User

const everything = computeGuideAvailablePanels(user({ roles: ['siteAdmin'] }), {
  forumEnabled: true,
})

describe('guide deep links', () => {
  it('opens an available task and its parent, then focuses the requested task', () => {
    expect(
      resolveGuidePanelState({ open: 'adapt', at: 'adapt.writing' }, [
        ...teacherPanels,
        'adapt.writing',
      ]),
    ).toEqual({
      open: ['adapt', 'adapt.writing'],
      focusTarget: 'adapt.writing',
    })
  })

  it('ignores unknown panels and tasks a user cannot access', () => {
    expect(
      resolveGuidePanelState(
        { open: ['manage.accounts', 'not-a-panel'], at: 'adapt.writing' },
        teacherPanels,
      ),
    ).toEqual({ open: [], focusTarget: null })
  })

  it('accepts multiple and comma-separated open panels', () => {
    expect(
      resolveGuidePanelState({ open: ['find.read,role-notes', 'adapt'] }, teacherPanels).open,
    ).toEqual(['find', 'find.read', 'adapt', 'role-notes'])
  })
})

/**
 * Issue 742: the sections were renamed from roles to tasks. Bookmarks, emails and other pages still
 * carry the old ids, so each must land on the panel that now holds its content.
 */
describe('the ids from before the guide was arranged by task', () => {
  it.each([
    ['editing.writing', 'adapt.writing', ['adapt', 'adapt.writing']],
    ['site-admins.backups', 'manage.backups', ['manage', 'manage.backups']],
    ['site-admins.first-admin', 'manage.setup', ['manage', 'manage.setup']],
    ['manage.first-admin', 'manage.setup', ['manage', 'manage.setup']],
    ['manage.update', 'manage.update', ['manage', 'manage.update']],
    ['role-notes', 'role-notes', ['role-notes']],
    ['teachers.discussions', 'talk.discussions', ['talk', 'talk.discussions']],
    ['subject-admins.promote', 'manage.make-official', ['manage', 'manage.make-official']],
    ['editing.recovery', 'adapt.drafts', ['adapt', 'adapt.drafts']],
    ['teach', 'materials', ['materials']],
    ['teach.kit', 'materials.kit', ['materials', 'materials.kit']],
    ['teach.present', 'materials.present', ['materials', 'materials.present']],
    ['teach.share', 'materials.share', ['materials', 'materials.share']],
  ])('?at=%s focuses %s', (at, target, open) => {
    expect(resolveGuidePanelState({ at }, everything)).toEqual({ open, focusTarget: target })
  })

  // A task whose text was split across panels opens all of them, whether the link used ?at= or
  // ?open=, and ?at= focuses the first (issue 742 review R1).
  it.each([
    [
      'teachers.documents',
      ['materials', 'materials.present', 'materials.share'],
      'materials.share',
    ],
    [
      'editing.save',
      [
        'adapt',
        'adapt.edit-plan',
        'adapt.edit-presentation',
        'adapt.drafts',
        'manage',
        'manage.recently-deleted',
      ],
      'adapt.edit-plan',
    ],
  ])('an old task split in parts, %s, opens every part', (old, open, target) => {
    expect(resolveGuidePanelState({ at: old }, everything)).toEqual({ open, focusTarget: target })
    expect(resolveGuidePanelState({ open: old }, everything)).toEqual({ open, focusTarget: null })
  })

  it('opens only the parts of a split task that the reader can see', () => {
    const editing = computeGuideAvailablePanels(
      user({ assignments: [{ subjectGrade: 10, role: 'editor' }] as User['assignments'] }),
      { forumEnabled: true },
    )
    expect(resolveGuidePanelState({ at: 'editing.save' }, editing)).toEqual({
      open: ['adapt', 'adapt.edit-plan', 'adapt.edit-presentation', 'adapt.drafts'],
      focusTarget: 'adapt.edit-plan',
    })
  })

  it('opens every section an old role heading was split into', () => {
    expect(
      resolveGuidePanelState({ open: 'teachers,editing,site-admins' }, everything).open,
    ).toEqual(['find', 'materials', 'adapt', 'talk', 'manage'])
    expect(resolveGuidePanelState({ at: 'teachers' }, everything).focusTarget).toBe('find')
  })

  it('keeps the link from Manage to the backups panel working', () => {
    expect(
      resolveGuidePanelState({ open: 'site-admins', at: 'site-admins.backups' }, everything),
    ).toEqual({ open: ['manage', 'manage.backups'], focusTarget: 'manage.backups' })
  })

  it('still refuses an old id for a task the reader cannot do', () => {
    const teacher = computeGuideAvailablePanels(user(), { forumEnabled: true })
    expect(resolveGuidePanelState({ at: 'site-admins.backups' }, teacher)).toEqual({
      open: [],
      focusTarget: null,
    })
  })

  it('maps every old id to current ones, and no current id is also an old one', () => {
    for (const [old, now] of Object.entries(LEGACY_PANEL_IDS)) {
      expect(now.length, old).toBeGreaterThan(0)
      for (const id of now) expect(GUIDE_PANEL_IDS, `${old} → ${id}`).toContain(id)
      expect(GUIDE_PANEL_IDS as readonly string[]).not.toContain(old)
    }
  })
})

describe('which guide sections a reader sees', () => {
  const sections = (u: User) =>
    computeGuideAvailablePanels(u, { forumEnabled: true }).filter((id) => !id.includes('.'))
  const tasks = (u: User, section: string) =>
    computeGuideAvailablePanels(u, { forumEnabled: true }).filter((id) =>
      id.startsWith(`${section}.`),
    )

  it('a Teacher without editing access sees no Adapt or Manage steps', () => {
    const teacher = user()
    expect(sections(teacher)).toEqual(['find', 'materials', 'talk'])
    expect(tasks(teacher, 'adapt')).toEqual([])
    expect(tasks(teacher, 'manage')).toEqual([])
  })

  it('a Teacher with editing access sees Adapt but not Manage', () => {
    const editing = user({
      assignments: [{ subjectGrade: 10, role: 'editor' }] as User['assignments'],
    })
    expect(sections(editing)).toEqual(['who', 'find', 'materials', 'adapt', 'talk', 'role-notes'])
    expect(tasks(editing, 'adapt')).toContain('adapt.edit-presentation')
    expect(tasks(editing, 'manage')).toEqual([])
  })

  it('a Subject-grade administrator sees Upload lesson plans, presentations and documents, as Manage offers them the screen', () => {
    const admin = user({
      assignments: [{ subjectGrade: 10, role: 'subjectAdmin' }] as User['assignments'],
    })
    expect(tasks(admin, 'manage')).toContain('manage.upload')
    expect(
      tasks(
        user({ assignments: [{ subjectGrade: 10, role: 'editor' }] as User['assignments'] }),
        'manage',
      ),
    ).toEqual([])
  })

  it('a Site administrator sees every section and every task', () => {
    expect(everything).toEqual(GUIDE_PANEL_IDS.filter((id) => id !== 'manage.handover'))
  })
})
