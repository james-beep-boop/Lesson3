/**
 * A login from any auth collection other than `users` counts as signed out (issue 834), against the
 * real database. The principal is a "student" that shares a Teacher's id (ids are per collection) and
 * carries staff authority, so any gate that still reads `Boolean(req.user)`, `req.user as User` or
 * compares `user.id` with a document id would let it through.
 *
 * The DB-free sweep of every access function and endpoint lives in
 * `tests/unit/nonStaffLoginSignedOut.spec.ts`; this file proves the same on the real Local API and,
 * at the end, through Payload's REST router with a request that really authenticates as the student.
 */
import { randomUUID } from 'node:crypto'
import { createLocalReq, handleEndpoints, type AuthStrategy } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { authenticated, usersCollectionUpdate } from '../../src/access'
import { tourSeenEndpoint } from '../../src/endpoints/tourSeen'
import config from '../../src/payload.config.js'
import type { User } from '../../src/payload-types'
import { jsonBody } from '../helpers/fakeReq'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
let student: User

/**
 * A TEST-ONLY sign-in for the student, added to this process's Payload for this file and removed
 * after it. Payload has no student collection to sign a JWT for (its JWT strategy refuses a token for
 * a collection without `auth`), so this stands in for the custom auth strategy a student collection
 * would bring: Payload's own `executeAuthStrategies` runs it inside `createPayloadRequest`, exactly
 * where the JWT strategy runs, and it hands back the principal the way Payload's JWT strategy does
 * (the document plus `collection` and `_strategy`).
 */
const STUDENT_SCHEME = 'TestStudent'
const studentSecret = randomUUID()
const studentStrategy: AuthStrategy = {
  name: 'test-only-student',
  authenticate: async ({ headers }) =>
    headers.get('authorization') === `${STUDENT_SCHEME} ${studentSecret}`
      ? { user: { ...student, _strategy: 'test-only-student' } as never }
      : { user: null },
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  student = {
    ...fx.users.teacher,
    collection: 'students',
    roles: ['siteAdmin'],
  } as unknown as User
  fx.payload.authStrategies.unshift(studentStrategy)
}, 60_000)

afterAll(async () => {
  const at = fx?.payload.authStrategies.indexOf(studentStrategy) ?? -1
  if (at >= 0) fx.payload.authStrategies.splice(at, 1)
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
      Object.assign(req, jsonBody({ teacher: true }))
      return tourSeenEndpoint.handler(req)
    }

    const before = await fx.payload.findByID({ collection: 'users', id, depth: 0 })
    expect(await statusOf(() => call(student))).toBe(401)
    const untouched = await fx.payload.findByID({ collection: 'users', id, depth: 0 })
    expect(untouched.tourSeenAt ?? null).toBe(before.tourSeenAt ?? null)
    expect(untouched.updatedAt).toBe(before.updatedAt)

    // Control: the teacher themself gets through the same gate.
    expect((await call(fx.users.teacher)).status).toBe(200)
  })
})

/**
 * Payload's permission map grants these to ANY login (its default access is `Boolean(user)`), but
 * Payload gives them `endpoints: false` and `graphQL: false`, so no request reaches them. The unit
 * sweep exempts the same list; the REST test below proves no route answers for them.
 */
const UNREACHABLE_COLLECTIONS = ['payload-migrations'] as const

type Caller = 'signedOut' | 'student' | 'teacher'

let teacherToken: string | undefined

/** `Authorization` for each caller: none, the test-only student sign-in, a real teacher JWT. */
async function authHeader(caller: Caller): Promise<string | null> {
  if (caller === 'signedOut') return null
  if (caller === 'student') return `${STUDENT_SCHEME} ${studentSecret}`
  teacherToken ??= (
    await fx.payload.login({
      collection: 'users',
      data: { email: fx.users.teacher.email, password: fx.password },
    })
  ).token
  return `JWT ${teacherToken}`
}

/**
 * Send `method path` through Payload's REST router (what the app's `/api/[...slug]` route calls), so
 * authentication, routing, hooks and access all run as in production. Returns status and body.
 */
async function api(caller: Caller, method: string, path: string, body?: unknown) {
  const headers = new Headers()
  const auth = await authHeader(caller)
  if (auth) headers.set('Authorization', auth)
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  const request = new Request(`http://localhost/api${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const response = await handleEndpoints({ config, request })
  const text = await response.text()
  let parsed: unknown = text
  try {
    parsed = JSON.parse(text)
  } catch {
    // Not JSON: compare the raw text.
  }
  return { status: response.status, body: parsed }
}

/**
 * Every grant in a sanitized Payload permission map, as `path` → `'true'` or the JSON of its `where`
 * (Payload keeps `{ permission: true, where }` when access returns a query). False grants are
 * dropped by Payload's sanitizer, and so are left out here too.
 */
function grantsOf(node: unknown, path = '', out = new Map<string, string>()) {
  if (node === true) out.set(path, 'true')
  else if (node && typeof node === 'object') {
    if ('permission' in node) {
      const { permission, where } = node as { permission: unknown; where?: unknown }
      if (permission === true) out.set(path, where === undefined ? 'true' : JSON.stringify(where))
    } else {
      for (const [key, child] of Object.entries(node)) {
        grantsOf(child, path ? `${path}.${key}` : key, out)
      }
    }
  }
  return out
}

/**
 * The reachable grants in `map` that `baseline` does not give: neither the same grant at the same
 * path, nor a plain `true` at a parent path (Payload folds an all-true subtree into one `true`).
 */
function grantsBeyond(map: unknown, baseline: unknown): string[] {
  const base = grantsOf(baseline)
  const unreachable = UNREACHABLE_COLLECTIONS.map((slug) => `collections.${slug}`)
  return [...grantsOf(map)]
    .filter(
      ([path]) => !unreachable.some((prefix) => path === prefix || path.startsWith(`${prefix}.`)),
    )
    .filter(([path, grant]) => {
      if (base.get(path) === grant) return false
      const parts = path.split('.')
      for (let end = parts.length - 1; end > 0; end--) {
        if (base.get(parts.slice(0, end).join('.')) === 'true') return false
      }
      return true
    })
    .map(([path, grant]) => (grant === 'true' ? path : `${path} where ${grant}`))
}

describe('a signed request from a non-staff login, through the REST router', () => {
  it('authenticates as the student (collection `students`) with no more permission than signed out', async () => {
    const headers = new Headers({ Authorization: `${STUDENT_SCHEME} ${studentSecret}` })
    const { user, permissions } = await fx.payload.auth({ headers })
    expect(user?.collection).toBe('students')
    expect(user?.id).toBe(fx.users.teacher.id)
    expect((user as { _strategy?: string } | null)?._strategy).toBe('test-only-student')

    // Payload's own permission map over every reachable collection, global and field: nothing the
    // student is granted that signed out is not. Unreachable surfaces are left out and proven
    // unreachable below. A subset, not equality: the student may get LESS, e.g. Payload's `sessions`
    // field on `users` reads `user?.id === doc?.id`, and the map is built with no doc, so signed out
    // (`undefined === undefined`) gets `read` there and any real login, staff or student, does not.
    const signedOut = await fx.payload.auth({ headers: new Headers() })
    expect(signedOut.user).toBeNull()
    expect(grantsBeyond(permissions, signedOut.permissions)).toEqual([])

    // Control: the same check does catch a login with more than signed out.
    const teacher = await fx.payload.auth({
      headers: new Headers({ Authorization: (await authHeader('teacher'))! }),
    })
    expect(teacher.user?.collection).toBe('users')
    expect(grantsBeyond(teacher.permissions, signedOut.permissions)).toContain(
      'collections.subjects.read',
    )
  })

  it('cannot reach the collections left out of the permission map, signed in or not', async () => {
    for (const slug of UNREACHABLE_COLLECTIONS) {
      for (const [method, path, body] of [
        ['GET', `/${slug}?depth=0`, undefined],
        ['POST', `/${slug}`, { name: 'by a student', batch: 1 }],
        ['DELETE', `/${slug}?where[name][equals]=x`, undefined],
      ] as const) {
        const signedOut = await api('signedOut', method, path, body)
        expect(signedOut.status, `${method} ${path}`).toBe(501)
        expect(await api('student', method, path, body), `${method} ${path}`).toEqual(signedOut)
        expect((await api('teacher', method, path, body)).status, `${method} ${path}`).toBe(501)
      }
    }
  })

  it('gets the signed-out answer from `authenticated` (reading subjects)', async () => {
    const signedOut = await api('signedOut', 'GET', '/subjects?depth=0')
    expect(signedOut.status).toBe(403)
    expect(await api('student', 'GET', '/subjects?depth=0')).toEqual(signedOut)
    expect((await api('teacher', 'GET', '/subjects?depth=0')).status).toBe(200)
  })

  it('gets the signed-out answer from users update, on the teacher whose id it shares', async () => {
    const id = fx.users.teacher.id
    const before = await fx.payload.findByID({ collection: 'users', id, depth: 0 })
    const signedOut = await api('signedOut', 'PATCH', `/users/${id}`, { name: 'Renamed' })
    expect(signedOut.status).toBe(403)
    expect(await api('student', 'PATCH', `/users/${id}`, { name: 'Renamed' })).toEqual(signedOut)
    const after = await fx.payload.findByID({ collection: 'users', id, depth: 0 })
    expect(after.name).toBe(before.name)

    // Control: the teacher themself may rename their own account through the same route.
    const renamed = `${before.name} (renamed)`
    expect((await api('teacher', 'PATCH', `/users/${id}`, { name: renamed })).status).toBe(200)
    expect((await fx.payload.findByID({ collection: 'users', id, depth: 0 })).name).toBe(renamed)
  })

  it("gets the signed-out answer from custom endpoints' sign-in checks", async () => {
    const id = fx.users.teacher.id
    // The teacher control above already stamped the tour, so compare with the stored value now.
    const before = await fx.payload.findByID({ collection: 'users', id, depth: 0 })
    for (const [method, path, body] of [
      ['POST', `/users/${id}/tour-seen`, { teacher: true }],
      ['GET', '/resource-library', undefined],
    ] as const) {
      const signedOut = await api('signedOut', method, path, body)
      expect(signedOut.status, path).toBe(401)
      expect(await api('student', method, path, body), path).toEqual(signedOut)
    }
    const untouched = await fx.payload.findByID({ collection: 'users', id, depth: 0 })
    expect(untouched.tourSeenAt ?? null).toBe(before.tourSeenAt ?? null)
    expect(untouched.updatedAt).toBe(before.updatedAt)
  })

  it("gets the signed-out answer from Payload's preference routes, and stores nothing", async () => {
    const key = `nonstaff-${studentSecret}`
    for (const [method, body] of [
      ['POST', { value: { open: true } }],
      ['GET', undefined],
      ['DELETE', undefined],
    ] as const) {
      const signedOut = await api('signedOut', method, `/payload-preferences/${key}`, body)
      expect(await api('student', method, `/payload-preferences/${key}`, body), method).toEqual(
        signedOut,
      )
    }
    for (const [method, path, body] of [
      ['POST', '/payload-preferences', { key, value: { open: true } }],
      ['GET', '/payload-preferences?depth=0', undefined],
    ] as const) {
      const signedOut = await api('signedOut', method, path, body)
      expect(signedOut.status, `${method} ${path}`).toBe(403)
      expect(await api('student', method, path, body), `${method} ${path}`).toEqual(signedOut)
    }
    const stored = await fx.payload.find({
      collection: 'payload-preferences',
      where: { key: { equals: key } },
      overrideAccess: true,
    })
    expect(stored.totalDocs).toBe(0)

    // Control: a teacher still saves and reads their own preference over the same routes.
    expect(
      (await api('teacher', 'POST', `/payload-preferences/${key}`, { value: { open: true } }))
        .status,
    ).toBe(200)
    const read = await api('teacher', 'GET', `/payload-preferences/${key}`)
    expect(read.status).toBe(200)
    expect((read.body as { value?: unknown }).value).toEqual({ open: true })
    expect((await api('teacher', 'DELETE', `/payload-preferences/${key}`)).status).toBe(200)
  })
})
