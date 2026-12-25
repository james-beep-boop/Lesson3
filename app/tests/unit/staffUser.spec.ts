/**
 * `staffUser` / `isStaffUser` (issue 834): a login from any auth collection other than `users` is
 * signed out. A future student login arrives as `req.user` too, stamped with its own `collection`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  authenticated,
  emailReadAccess,
  isStaffUser,
  siteAdminOnly,
  staffUser,
  usersCollectionRead,
  usersCollectionUpdate,
} from '../../src/access'
import { lessonPlanRead } from '../../src/access/versioning'

const teacher = { id: 7, collection: 'users', roles: [], assignments: [] }
// Ids are per collection, so a student can share a teacher's id. Give it every staff authority too:
// none of it may count.
const student = {
  id: 7,
  collection: 'students',
  roles: ['siteAdmin'],
  assignments: [{ role: 'subjectAdmin', subjectGrade: 1 }],
}

describe('staffUser', () => {
  it('returns the user for a `users` principal', () => {
    expect(staffUser(teacher)).toBe(teacher)
    expect(isStaffUser(teacher)).toBe(true)
  })

  it.each([
    ['another auth collection', student],
    ['a Classroom Navigator school key', { ...student, collection: 'classroom-keys' }],
    ['no collection', { id: 7, roles: ['siteAdmin'] }],
    ['an empty collection', { id: 7, collection: '' }],
    ['a collection that only looks like users', { id: 7, collection: 'Users' }],
    ['null', null],
    ['undefined', undefined],
    ['a string', 'users'],
  ])('returns null for %s', (_label, principal) => {
    expect(staffUser(principal)).toBeNull()
    expect(isStaffUser(principal)).toBe(false)
  })
})

describe('access functions see a non-staff login as signed out', () => {
  const as = (user: unknown, id?: number) => ({ req: { user }, id }) as never

  it('authenticated', () => {
    expect(authenticated(as(teacher))).toBe(true)
    expect(authenticated(as(student))).toBe(false)
  })

  it('usersCollectionRead and lessonPlanRead', () => {
    expect(usersCollectionRead(as(teacher))).toBe(true)
    expect(usersCollectionRead(as(student))).toBe(false)
    expect(lessonPlanRead(as(teacher))).toBe(true)
    expect(lessonPlanRead(as(student))).toBe(false)
  })

  it('self checks never match a student whose id equals a teacher id', () => {
    expect(usersCollectionUpdate(as(teacher, 7))).toBe(true)
    expect(usersCollectionUpdate(as(student, 7))).toBe(false)
    expect(emailReadAccess(as(teacher, 7))).toBe(true)
    expect(emailReadAccess(as(student, 7))).toBe(false)
  })

  it('staff roles carried by another collection grant nothing', () => {
    expect(siteAdminOnly(as({ ...teacher, roles: ['siteAdmin'] }))).toBe(true)
    expect(siteAdminOnly(as(student))).toBe(false)
  })
})

const auth = vi.fn()
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('payload', async (original) => ({
  ...(await original<typeof import('payload')>()),
  getPayload: async () => ({ auth }),
}))

describe('getSession', () => {
  beforeEach(() => auth.mockReset())

  it('keeps a staff login', async () => {
    auth.mockResolvedValue({ user: teacher })
    const { getSession } = await import('../../src/lib/session')
    expect((await getSession()).user).toBe(teacher)
  })

  it('returns no user for a non-staff login', async () => {
    auth.mockResolvedValue({ user: student })
    const { getSession } = await import('../../src/lib/session')
    expect((await getSession()).user).toBeNull()
  })
})
