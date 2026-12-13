/**
 * A login from any auth collection other than `users` counts as signed out (issue 834), against the
 * real database. The principal is a "student" that shares a Teacher's id (ids are per collection) and
 * carries staff authority, so any gate that still reads `Boolean(req.user)`, `req.user as User` or
 * compares `user.id` with a document id would let it through.
 *
 * The DB-free sweep of every access function and endpoint lives in
 * `tests/unit/nonStaffLoginSignedOut.spec.ts`; this file proves the same on the real Local API.
 */
import { createLocalReq } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { authenticated, usersCollectionUpdate } from '../../src/access'
import { tourSeenEndpoint } from '../../src/endpoints/tourSeen'
import type { User } from '../../src/payload-types'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
let student: User

beforeAll(async () => {
  fx = await setupRoleFixture()
  student = {
    ...fx.users.teacher,
    collection: 'students',
    roles: ['siteAdmin'],
  } as unknown as User
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

const statusOf = async (run: () => Promise<unknown>) => {
  try {
    await run()
    return 'resolved'
  } catch (error) {
    return (error as { status?: number }).status
  }
}

describe('a non-staff login is signed out', () => {
  it('fails `authenticated`, and so cannot read subjects', async () => {
    const studentReq = await createLocalReq({ user: student }, fx.payload)
    const teacherReq = await createLocalReq({ user: fx.users.teacher }, fx.payload)
    expect(studentReq.user?.collection).toBe('students')
    expect(authenticated({ req: studentReq })).toBe(false)
    expect(authenticated({ req: teacherReq })).toBe(true)

    expect(
      await statusOf(() =>
        fx.payload.find({ collection: 'subjects', user: student, overrideAccess: false }),
      ),
    ).toBe(403)
    expect(
      await statusOf(() =>
        fx.payload.find({ collection: 'subjects', user: fx.users.teacher, overrideAccess: false }),
      ),
    ).toBe('resolved')
  })

  it('cannot update the teacher whose id it shares', async () => {
    const studentReq = await createLocalReq({ user: student }, fx.payload)
    const teacherReq = await createLocalReq({ user: fx.users.teacher }, fx.payload)
    const id = fx.users.teacher.id
    expect(usersCollectionUpdate({ req: studentReq, id })).toBe(false)
    expect(usersCollectionUpdate({ req: teacherReq, id })).toBe(true)

    const before = await fx.payload.findByID({ collection: 'users', id, depth: 0 })
    expect(
      await statusOf(() =>
        fx.payload.update({
          collection: 'users',
          id,
          data: { name: 'Renamed by a student' },
          user: student,
          overrideAccess: false,
        }),
      ),
    ).toBe(403)
    const after = await fx.payload.findByID({ collection: 'users', id, depth: 0 })
    expect(after.name).toBe(before.name)
  })

  it("gets 401 from an endpoint's sign-in check, and writes nothing", async () => {
    const id = fx.users.teacher.id
    const call = async (user: User) => {
      const req = await createLocalReq({ user }, fx.payload)
      req.routeParams = { id: String(id) }
      req.json = async () => ({ teacher: true })
      return tourSeenEndpoint.handler(req)
    }

    expect(await statusOf(() => call(student))).toBe(401)
    const untouched = await fx.payload.findByID({ collection: 'users', id, depth: 0 })
    expect(untouched.tourSeenAt ?? null).toBeNull()

    // Control: the teacher themself gets through the same gate.
    expect((await call(fx.users.teacher)).status).toBe(200)
  })
})
