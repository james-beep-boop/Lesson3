/**
 * Manage shows Your saved versions and Your drafts only to someone who can edit somewhere, or who has
 * their own work in that list (issue 756). Lesson plans and Presentations share this one decision.
 */
import { describe, expect, it } from 'vitest'

import { personalPanelsShown } from '@/components/AdminDashboard/personalPanels'
import type { User } from '@/payload-types'

const user = (fields: Partial<User>): User =>
  ({ id: 1, email: 'x@example.test', roles: [], assignments: [], ...fields }) as unknown as User
const grant = (role: 'editor' | 'subjectAdmin', subjectGrade = 7) => ({ role, subjectGrade })

const none = { saved: 0, drafts: 0 }

describe('personalPanelsShown', () => {
  it('hides both lists from a Teacher with no editing access and no saved work', () => {
    expect(personalPanelsShown(user({}), none)).toEqual({ saved: false, drafts: false })
    expect(personalPanelsShown(user({ assignments: null }), none)).toEqual({
      saved: false,
      drafts: false,
    })
  })

  it('hides both lists when signed out', () => {
    expect(personalPanelsShown(null, { saved: 2, drafts: 1 })).toEqual({
      saved: false,
      drafts: false,
    })
  })

  it('shows a Teacher whose editing access was removed the list that still holds their work', () => {
    expect(personalPanelsShown(user({}), { saved: 1, drafts: 0 })).toEqual({
      saved: true,
      drafts: false,
    })
    expect(personalPanelsShown(user({}), { saved: 0, drafts: 2 })).toEqual({
      saved: false,
      drafts: true,
    })
    expect(personalPanelsShown(user({}), { saved: 3, drafts: 1 })).toEqual({
      saved: true,
      drafts: true,
    })
  })

  it.each([
    [
      'a Teacher with editing access',
      user({ assignments: [grant('editor')] as User['assignments'] }),
    ],
    [
      'a Subject-grade administrator',
      user({ assignments: [grant('subjectAdmin')] as User['assignments'] }),
    ],
    ['a Site administrator', user({ roles: ['siteAdmin'] })],
    [
      'a Teacher with editing access given as a populated subject-grade',
      user({
        assignments: [grant('editor', { id: 9 } as unknown as number)] as User['assignments'],
      }),
    ],
  ])('shows both lists to %s, even when empty', (_label, who) => {
    expect(personalPanelsShown(who, none)).toEqual({ saved: true, drafts: true })
  })
})
