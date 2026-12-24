/**
 * Classroom Navigator's school key (issue 1090; contract docs/CLASSROOM-MANAGER-API.md §7): the
 * shared access helper, the "make a key" refusals, and the closed doors of the key's collection.
 * The database side is in `tests/int/classroomKey.int.spec.ts`, the wire in
 * `tests/http/classroomKey.http.spec.ts`.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { PayloadRequest, SanitizedConfig } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { isSiteAdmin, isStaffUser, staffUser } from '../../src/access'
import { classroomRead, siteAdministratorRule } from '../../src/endpoints/classroomAccess'
import { classroomKeyEndpoints } from '../../src/endpoints/classroomKey'
import { recordCurrentClassroomKey } from '../../src/lib/currentClassroomKey'

/** The pass the server-only port adds (`lib/serverOnlyPort.ts`). */
const PASS = 'this-process-made-it-up'
const globals = globalThis as unknown as Record<symbol, unknown>
const passKey = Symbol.for('lesson3.serverOnlyPass')

let cacheDir: string
beforeAll(async () => {
  globals[passKey] = PASS
  cacheDir = await mkdtemp(join(tmpdir(), 'lesson3-classroom-key-'))
  vi.stubEnv('ARTIFACT_CACHE_DIR', cacheDir)
})
afterAll(async () => {
  delete globals[passKey]
  vi.unstubAllEnvs()
  await rm(cacheDir, { recursive: true, force: true })
})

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

const find = vi.fn()
const create = vi.fn()

/** A request that came by the server-only port unless `pass` says otherwise. */
function makeReq(
  user: unknown,
  { key = false, pass = PASS as string | null, headers = {} as Record<string, string> } = {},
): PayloadRequest {
  return {
    user,
    headers: new Headers({
      host: '127.0.0.1:13001',
      ...(pass ? { 'x-lesson3-server-only': pass } : {}),
      ...(key ? { authorization: `classroom-keys API-Key ${SECRET}` } : {}),
      ...headers,
    }),
    payload: { find, create, config: { serverURL: '', csrf: [] } },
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

  /** What the database answers for the row the record outside it names. */
  const currentKeys = (...ids: (number | null)[]) => {
    for (const id of ids) find.mockResolvedValueOnce({ docs: id === null ? [] : [{ id }] })
  }
  beforeEach(async () => {
    find.mockReset()
    await recordCurrentClassroomKey('hmac-of-the-key')
  })

  it('lets the current key in, and checks it again after the answer', async () => {
    currentKeys(KEY.id, KEY.id)
    expect((await read(makeReq(KEY, { key: true }))).status).toBe(200)
    expect(find).toHaveBeenCalledTimes(2)
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'classroom-keys',
        where: { apiKeyIndex: { equals: 'hmac-of-the-key' } },
      }),
    )
    expect(handler.mock.invocationCallOrder[0]).toBeLessThan(find.mock.invocationCallOrder[1]!)
  })

  // The main port: whatever its address, Host or guess at the pass, it is not the server-only port.
  it.each([null, '', 'a guess', 'undefined'])(
    'refuses a key that came by the main port (pass %j), and does not say whether it is a good one',
    async (pass) => {
      for (const user of [KEY, null, ADMIN]) {
        const headers = { host: 'localhost:3001', 'x-forwarded-for': '127.0.0.1' }
        const res = await read(makeReq(user, { key: true, pass, headers }))
        await refused(res, 403, 'not_from_server')
      }
      expect(handler).not.toHaveBeenCalled()
      expect(find).not.toHaveBeenCalled()
    },
  )

  it('refuses every key while the server-only port has not opened', async () => {
    delete globals[passKey]
    try {
      const res = await read(makeReq(KEY, { key: true, pass: 'undefined' }))
      await refused(res, 403, 'not_from_server')
    } finally {
      globals[passKey] = PASS
    }
  })

  it('refuses a wrong key, and never falls back to the cookie beside it', async () => {
    for (const user of [null, ADMIN, TEACHER]) {
      await refused(await read(makeReq(user, { key: true })), 401, 'not_signed_in')
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('refuses a key whose row came back with an older database', async () => {
    // Its row is there (Payload signed the request in), but the record outside the database names
    // another key, one the older database does not hold, or none after a revoke, or is gone.
    currentKeys(KEY.id + 1)
    await refused(await read(makeReq(KEY, { key: true })), 401, 'not_signed_in')
    currentKeys(null)
    await refused(await read(makeReq(KEY, { key: true })), 401, 'not_signed_in')
    find.mockResolvedValue({ docs: [{ id: KEY.id }] })
    await recordCurrentClassroomKey(null)
    await refused(await read(makeReq(KEY, { key: true })), 401, 'not_signed_in')
    await rm(join(cacheDir, 'classroom-key'), { recursive: true })
    await refused(await read(makeReq(KEY, { key: true })), 401, 'not_signed_in')
    expect(handler).not.toHaveBeenCalled()
  })

  it('drops the answer when the key was revoked or replaced while it was prepared', async () => {
    for (const later of [null, KEY.id + 1]) {
      handler.mockClear()
      currentKeys(KEY.id, later)
      await refused(await read(makeReq(KEY, { key: true })), 401, 'not_signed_in')
      expect(handler).toHaveBeenCalledOnce()
    }
  })

  it('gives no answer when the second check cannot be made', async () => {
    currentKeys(KEY.id)
    find.mockRejectedValueOnce(new Error('database down'))
    await expect(read(makeReq(KEY, { key: true }))).rejects.toThrow('database down')
  })

  it('judges a person by the endpoint’s own rule, by either port', async () => {
    for (const pass of [PASS, null]) {
      expect((await read(makeReq(ADMIN, { pass }))).status).toBe(200)
      await refused(await read(makeReq(TEACHER, { pass })), 403, 'forbidden')
      await refused(await read(makeReq(null, { pass })), 401, 'not_signed_in')
    }
    expect(find).not.toHaveBeenCalled()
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
    ['the main port', ADMIN, { pass: null }, 403, 'not_from_server'],
    ['a guess at the pass', ADMIN, { pass: 'a guess' }, 403, 'not_from_server'],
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
