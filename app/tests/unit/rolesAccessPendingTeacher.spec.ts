/**
 * Roles & Access offers only people who can be given a role. A teacher whose first sign-in is still
 * pending cannot be given editing access or administration (`guardPendingTeacherGrants` refuses it),
 * so `buildRolesAccess` must not put them in `grantableIds`. This pins the projection without a
 * database; `tests/int/editorGroupsAccess.int.spec.ts` pins the same rule against the real `select`.
 */
import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { buildRolesAccess } from '@/lib/editorGroups'
import type { User } from '@/payload-types'

const user = (
  id: number,
  name: string,
  assignments: [number, string][],
  extra: { roles?: string[]; firstSignInPending?: boolean | null } = {},
) => ({
  id,
  name,
  email: `person${id}@school.test`,
  roles: extra.roles ?? [],
  firstSignInPending: extra.firstSignInPending ?? null,
  assignments: assignments.map(([subjectGrade, role]) => ({ subjectGrade, role })),
  updatedAt: 'T',
  collection: 'users',
})

const admin = user(1, 'Ruth Njeri', [[10, 'subjectAdmin']])
const signedIn = user(2, 'Peter Kamau', [])
const pending = user(3, 'Mary Wambui', [], { firstSignInPending: true })
const pendingEditor = user(4, 'Joseph Otieno', [[10, 'editor']], { firstSignInPending: true })
const other = {
  subjects: [{ id: 1, name: 'Biology' }],
  'subject-grades': [{ id: 10, subject: 1, grade: 10, displayName: 'Biology — Grade 10' }],
  'lesson-plans': [],
}
const payloadWith = (users: object[]) =>
  ({
    find: async ({ collection }: { collection: string }) => ({
      docs: collection === 'users' ? users : other[collection as keyof typeof other],
    }),
  }) as unknown as Payload

const build = (caller: object) =>
  buildRolesAccess({
    payload: payloadWith([admin, signedIn, pending, pendingEditor]),
    user: caller as User,
  })

describe('Roles & Access: people who have not finished their first sign-in', () => {
  it('does not offer a pending teacher as a grant candidate, or list them', async () => {
    const access = await build(admin)
    expect(access.grantableIds).toContain(signedIn.id)
    expect(access.grantableIds).not.toContain(pending.id)
    expect(access.roster.map(({ id }) => id)).not.toContain(pending.id)
  })

  it('offers a teacher again once their first sign-in is done (false, or never set)', async () => {
    const finished = user(5, 'Grace Atieno', [], { firstSignInPending: false })
    const legacy = user(6, 'Hassan Ali', [])
    const access = await buildRolesAccess({
      payload: payloadWith([admin, finished, legacy]),
      user: admin as unknown as User,
    })
    expect(access.grantableIds).toEqual(expect.arrayContaining([finished.id, legacy.id]))
  })

  it('lists the pending people who hold a role here as awaiting, but never a Site Administrator', async () => {
    // The panel cannot tell a pending holder from a Site Administrator by `grantableIds` alone, so the
    // server says which holders are awaiting a sign-in. A pending Site Administrator is not one of them.
    const pendingAdminOnly = user(7, 'Esther Wanjiru', [[10, 'subjectAdmin']], {
      firstSignInPending: true,
    })
    const pendingSiteAdmin = user(8, 'Sam Otieno', [[10, 'subjectAdmin']], {
      roles: ['siteAdmin'],
      firstSignInPending: true,
    })
    const access = await buildRolesAccess({
      payload: payloadWith([admin, pendingEditor, pendingAdminOnly, pendingSiteAdmin]),
      user: admin as unknown as User,
    })
    expect(access.awaitingSignInIds.sort((a, b) => a - b)).toEqual([
      pendingEditor.id,
      pendingAdminOnly.id,
    ])
    expect(access.grantableIds).not.toContain(pendingSiteAdmin.id)
  })

  it('keeps a pending teacher who already holds a role in the roster, but not as a candidate', async () => {
    // A pending teacher with a role is not offered anywhere new, yet the group's editor must still
    // resolve against the roster, or the panel would render a blank row for them.
    const access = await build(admin)
    const group = access.groups.find(({ sgId }) => sgId === 10)!
    expect(group.editorIds).toEqual([pendingEditor.id])
    expect(access.roster.map(({ id }) => id)).toContain(pendingEditor.id)
    expect(access.grantableIds).not.toContain(pendingEditor.id)
    expect(access.awaitingSignInIds).toEqual([pendingEditor.id])
  })
})
