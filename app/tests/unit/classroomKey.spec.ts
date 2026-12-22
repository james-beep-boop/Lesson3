/**
 * Classroom Manager's school key (issue 1090; contract docs/CLASSROOM-MANAGER-API.md §7): the shared
 * access helper, the "make a key" refusals, and the closed doors of the key's collection. The database
 * side is in `tests/int/classroomKey.int.spec.ts`, the wire in `tests/http/classroomKey.http.spec.ts`.
 */
import type { PayloadRequest, SanitizedConfig } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { isSiteAdmin, isStaffUser, staffUser } from '../../src/access'
import { classroomRead, siteAdministratorRule } from '../../src/endpoints/classroomAccess'
import { classroomKeyEndpoints } from '../../src/endpoints/classroomKey'

const clients = new Map<string, string>()
;(globalThis as unknown as Record<symbol, unknown>)[Symbol.for('lesson3.loginClients')] = {
  clients,
}
afterEach(() => clients.clear())

const SECRET = 'not-a-real-secret'
/** What Payload puts in `req.user` for a key, with every staff authority added: none may count. */
const KEY = {
  id: 3,
  collection: 'classroom-keys',
  roles: ['siteAdmin'],
  assignments: [{ role: 'subjectAdmin', subjectGrade: 1 }],
  _verified: true,
}
const ADMIN = { id: 7, collection: 'users', roles: ['siteAdmin'], assignments: [], _verified: true }
const TEACHER = { ...ADMIN, id: 8, roles: [] }

const findByID = vi.fn()
const create = vi.fn()

/** A request from the server itself unless `client` says otherwise. */
function makeReq(
  user: unknown,
  { key = false, client = '127.0.0.1', headers = {} as Record<string, string> } = {},
): PayloadRequest {
  clients.set('token', client)
  return {
    user,
    headers: new Headers({
      host: 'localhost:3001',
      'x-lesson3-login-request': 'token',
      ...(key ? { authorization: `classroom-keys API-Key ${SECRET}` } : {}),
      ...headers,
    }),
    payload: { findByID, create, config: { serverURL: '', csrf: [] } },
  } as never
}

describe('the key is a program, not a person', () => {
  it('staffUser, isStaffUser and the Site Administrator rule all refuse it', async () => {
    expect(staffUser(KEY)).toBeNull()
    expect(isStaffUser(KEY)).toBe(false)
    expect(isSiteAdmin(staffUser(KEY))).toBe(false)
    expect(siteAdministratorRule(makeReq(KEY))?.status).toBe(401)
  })

  it('its collection has every door shut', { timeout: 60_000 }, async () => {
    const config: SanitizedConfig = await (await import('../../src/payload.config')).default
    const keys = config.collections.find(({ slug }) => slug === 'classroom-keys')!
    expect(keys.auth).toMatchObject({ useAPIKey: true, disableLocalStrategy: true })
    expect(keys.admin.hidden).toBe(true)
    expect(keys.endpoints).toBe(false)
    expect(keys.graphQL).toBe(false)
    expect(keys.lockDocuments).toBe(false)
    // `admin` among them: only this and `users` could open the admin panel, and only `users` may.
    for (const gate of ['admin', 'create', 'read', 'update', 'delete', 'unlock'] as const) {
      for (const user of [null, KEY, ADMIN]) {
        const allowed = await keys.access[gate]!({ req: makeReq(user) } as never)
        expect(allowed, `${gate} for ${user?.collection}`).toBe(false)
      }
    }
    expect(config.admin.user).toBe('users')
    expect(
      config.collections.filter(({ auth }) => auth?.useAPIKey).map(({ slug }) => slug),
      'a school key is the only API key',
    ).toEqual(['classroom-keys'])
  })
})

describe('classroomRead', () => {
  const handler = vi.fn(async () => Response.json({ staff: [] }))
  const read = classroomRead(siteAdministratorRule, handler)
  afterEach(() => vi.clearAllMocks())

  const refused = async (res: Response, status: number, error: string) => {
    expect(res.status).toBe(status)
    expect(await res.json()).toEqual({ error })
    expect(res.headers.get('cache-control')).toBe('no-store')
  }

  it('lets a working key in from the server itself, and checks it again after the answer', async () => {
    findByID.mockResolvedValue({ id: KEY.id })
    expect((await read(makeReq(KEY, { key: true }))).status).toBe(200)
    expect(findByID).toHaveBeenCalledWith(
      expect.objectContaining({ collection: 'classroom-keys', id: KEY.id }),
    )
    expect(handler.mock.invocationCallOrder[0]).toBeLessThan(findByID.mock.invocationCallOrder[0]!)
  })

  it('refuses a key from anywhere else, and does not say whether it is a good one', async () => {
    for (const user of [KEY, null, ADMIN]) {
      const res = await read(makeReq(user, { key: true, client: '192.168.1.20' }))
      await refused(res, 403, 'not_from_server')
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('refuses a wrong key, and never falls back to the cookie beside it', async () => {
    for (const user of [null, ADMIN, TEACHER]) {
      await refused(await read(makeReq(user, { key: true })), 401, 'not_signed_in')
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('drops the answer when the key was revoked or replaced while it was prepared', async () => {
    findByID.mockResolvedValue(null)
    await refused(await read(makeReq(KEY, { key: true })), 401, 'not_signed_in')
    expect(handler).toHaveBeenCalledOnce()
  })

  it('gives no answer when the second check cannot be made', async () => {
    findByID.mockRejectedValue(new Error('database down'))
    await expect(read(makeReq(KEY, { key: true }))).rejects.toThrow('database down')
  })

  it('judges a person by the endpoint’s own rule, from anywhere', async () => {
    const client = '192.168.1.20'
    expect((await read(makeReq(ADMIN, { client }))).status).toBe(200)
    await refused(await read(makeReq(TEACHER, { client })), 403, 'forbidden')
    await refused(await read(makeReq(null, { client })), 401, 'not_signed_in')
    expect(findByID).not.toHaveBeenCalled()
  })
})

describe('POST /v1/classroom/key refusals', () => {
  const make = classroomKeyEndpoints.find(({ path }) => path === '/v1/classroom/key')!.handler

  it.each([
    ['signed out', null, {}, 401, 'not_signed_in'],
    ['the key itself', KEY, {}, 401, 'not_signed_in'],
    ['an unverified account', { ...ADMIN, _verified: false }, {}, 401, 'not_signed_in'],
    [
      'an account that may not sign in',
      { ...ADMIN, signInDisabled: true },
      {},
      401,
      'not_signed_in',
    ],
    ['a teacher', TEACHER, {}, 403, 'forbidden'],
    ['a first sign-in code', { ...ADMIN, firstSignInPending: true }, {}, 403, 'forbidden'],
    ['another machine', ADMIN, { client: '192.168.1.20' }, 403, 'not_from_server'],
    [
      'the server’s network address',
      ADMIN,
      { headers: { host: '192.168.1.10:3001' } },
      403,
      'not_from_server',
    ],
    [
      'another website',
      ADMIN,
      { headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } },
      403,
      'not_from_server',
    ],
  ] as const)('%s', async (_label, user, options, status, error) => {
    const res = await make(makeReq(user, options as never))
    expect(res.status).toBe(status)
    expect(await res.json()).toEqual({ error })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(create).not.toHaveBeenCalled()
  })
})
