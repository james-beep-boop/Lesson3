/**
 * One sign-in with ARES Classroom Manager (issue 1088, docs/CLASSROOM-MANAGER-API.md §3 and §4):
 * the address Maandalio sends people to, the `?then=` word, "set up yet?", and "who is this?".
 *
 * ⚑ THE LOAD-BEARING CASES ARE THE REFUSALS. Classroom Manager is always `/cbe/` on the scheme and
 * host name of the request: no input may change the path or bring in another site, and every kind of
 * "not signed in" must be the same 401.
 */
import { describe, expect, it } from 'vitest'
import type { PayloadRequest } from 'payload'

import {
  CLASSROOM_MANAGER_HOP,
  classroomManagerUrl,
  classroomManagerUrlFor,
  classroomServerCall,
  readyForClassroomManager,
  wantsClassroomManager,
} from '../../src/lib/classroomManager'
import { classroomMeEndpoint } from '../../src/endpoints/classroomMe'

describe('classroomManagerUrl: /cbe/ on the same scheme and host name, without the port', () => {
  it.each([
    ['http:', 'ares.local:3001', 'http://ares.local/cbe/'],
    ['http:', '10.42.0.1:3001', 'http://10.42.0.1/cbe/'],
    ['http:', 'localhost:3000', 'http://localhost/cbe/'],
    ['http:', 'ARES.Local:3001', 'http://ares.local/cbe/'],
    ['https:', 'school.example.org', 'https://school.example.org/cbe/'],
    ['https:', 'school.example.org:8443', 'https://school.example.org/cbe/'],
    ['http:', '[fd00::1]:3001', 'http://[fd00::1]/cbe/'],
  ])('%s//%s → %s', (protocol, host, expected) => {
    expect(classroomManagerUrl(protocol, host)).toBe(expected)
  })

  // Anything that is not a plain host could carry a path, a user name or another site: refused.
  it.each([
    ['http:', ''],
    ['http:', null],
    ['http:', undefined],
    ['http:', 'evil.example/path'],
    ['http:', 'ares.local:3001/../evil'],
    ['http:', 'user@evil.example'],
    ['http:', 'ares.local@evil.example'],
    ['http:', 'ares.local\\evil.example'],
    ['http:', 'ares.local?x=//evil.example'],
    ['http:', 'ares.local#evil'],
    ['http:', 'ares local'],
    ['http:', 'ares.local:notaport'],
    ['javascript:', 'ares.local'],
    ['ftp:', 'ares.local'],
    ['', 'ares.local'],
  ])('refuses %s with host %o', (protocol, host) => {
    expect(classroomManagerUrl(protocol, host)).toBeNull()
  })
})

describe("classroomManagerUrlFor: the request's own Host, HTTPS only with an https SERVER_URL", () => {
  const headers = (values: Record<string, string>) => new Headers(values)

  it('uses Host, without the port, over http when SERVER_URL is empty', () => {
    expect(classroomManagerUrlFor(headers({ host: 'ares.local:3001' }), '')).toBe(
      'http://ares.local/cbe/',
    )
    expect(classroomManagerUrlFor(headers({ host: '10.42.0.1:3001' }), undefined)).toBe(
      'http://10.42.0.1/cbe/',
    )
  })

  it('uses https exactly when SERVER_URL is https (the Secure-cookie switch)', () => {
    expect(
      classroomManagerUrlFor(headers({ host: 'school.example.org' }), 'https://school.example.org'),
    ).toBe('https://school.example.org/cbe/')
    expect(
      classroomManagerUrlFor(headers({ host: 'ares.local:3001' }), 'http://ares.local:3001'),
    ).toBe('http://ares.local/cbe/')
  })

  // ⚑ Next.js keeps forwarding headers a caller sent on a direct request, so none of them may
  // change the host or the scheme: only the request's own Host and the server's own setting count.
  it.each<Record<string, string>>([
    { 'x-forwarded-host': 'evil.example' },
    { 'x-forwarded-host': 'evil.example:3001', 'x-forwarded-proto': 'https' },
    { 'x-forwarded-proto': 'https' },
    { 'x-forwarded-proto': 'http' },
    { forwarded: 'host=evil.example;proto=https' },
    { 'x-forwarded-server': 'evil.example', 'x-original-host': 'evil.example' },
    { 'x-host': 'evil.example', 'x-forwarded-port': '443' },
  ])('ignores the forwarding headers %o', (forged) => {
    expect(classroomManagerUrlFor(headers({ host: 'ares.local:3001', ...forged }), '')).toBe(
      'http://ares.local/cbe/',
    )
    expect(
      classroomManagerUrlFor(
        headers({ host: 'school.example.org', ...forged }),
        'https://school.example.org',
      ),
    ).toBe('https://school.example.org/cbe/')
  })

  it('answers null for no Host (even with a forwarded one), or a Host carrying a path or a user', () => {
    expect(classroomManagerUrlFor(headers({}), '')).toBeNull()
    expect(classroomManagerUrlFor(headers({ 'x-forwarded-host': 'ares.local' }), '')).toBeNull()
    expect(classroomManagerUrlFor(headers({ host: 'evil.example/cbe' }), '')).toBeNull()
    expect(classroomManagerUrlFor(headers({ host: 'a@evil.example' }), '')).toBeNull()
  })
})

describe('classroomServerCall: the cookie-only calls under strict CSRF (SERVER_URL set)', () => {
  const COOKIE = { cookie: 'payload-token=abc' }
  const call = (method: string, path: string, headers: Record<string, string> = COOKIE) =>
    classroomServerCall(new Request(`http://localhost:3001${path}`, { method, headers }), path)

  it.each([
    ['GET', '/api/v1/classroom/me'],
    ['POST', '/api/users/refresh-token'],
    ['POST', '/api/users/logout'],
  ])('passes %s %s with neither Origin nor Sec-Fetch-Site on as same-origin', (method, path) => {
    const out = call(method, path)
    expect(out.headers.get('sec-fetch-site')).toBe('same-origin')
    // Everything else is the request as it came.
    expect(out.method).toBe(method)
    expect(out.url).toBe(`http://localhost:3001${path}`)
    expect(out.headers.get('cookie')).toBe(COOKIE.cookie)
  })

  // A browser always sends one of the two: those meet Payload's check exactly as before.
  it.each<Record<string, string>>([
    { origin: 'https://evil.example' },
    { origin: 'null' },
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
    { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
  ])('leaves a request carrying %o untouched', (browser) => {
    for (const [method, path] of [
      ['GET', '/api/v1/classroom/me'],
      ['POST', '/api/users/refresh-token'],
      ['POST', '/api/users/logout'],
    ]) {
      const request = new Request(`http://localhost:3001${path}`, {
        method,
        headers: { ...COOKIE, ...browser },
      })
      expect(classroomServerCall(request, path)).toBe(request)
    }
  })

  // Every other address, and the right address with another method, keeps Payload's check.
  it.each([
    ['GET', '/api/users/me'],
    ['POST', '/api/users/login'],
    ['PATCH', '/api/users/1'],
    ['POST', '/api/v1/classroom/me'],
    ['GET', '/api/users/logout'],
    ['GET', '/api/users/refresh-token'],
    ['DELETE', '/api/users/logout'],
    ['POST', '/api/users/refresh-token/x'],
    ['GET', '/api/v1/classroom/current'],
    ['POST', '/api/system-settings'],
  ])('leaves %s %s untouched', (method, path) => {
    const request = new Request(`http://localhost:3001${path}`, { method, headers: COOKIE })
    expect(classroomServerCall(request, path)).toBe(request)
  })
})

describe('?then=classroom is a word, never an address', () => {
  it('accepts exactly "classroom"', () => {
    expect(wantsClassroomManager('classroom')).toBe(true)
    expect(CLASSROOM_MANAGER_HOP).toBe('/login?then=classroom')
  })

  it.each([
    undefined,
    '',
    'Classroom',
    'classroom ',
    'classroom/',
    '/cbe/',
    'http://evil.example/cbe/',
    '//evil.example',
    '/admin',
    ['classroom', 'classroom'],
    ['classroom', '//evil.example'],
  ])('ignores %o', (then) => {
    expect(wantsClassroomManager(then)).toBe(false)
  })
})

describe('readyForClassroomManager: finished setting up the account', () => {
  it('is ready unless a password must still be chosen or a sign-in code is still pending', () => {
    expect(readyForClassroomManager({})).toBe(true)
    expect(readyForClassroomManager({ mustChangePassword: false, firstSignInPending: null })).toBe(
      true,
    )
    expect(readyForClassroomManager({ mustChangePassword: true })).toBe(false)
    expect(readyForClassroomManager({ firstSignInPending: true })).toBe(false)
  })
})

describe('GET /api/v1/classroom/me', () => {
  const EXPIRES = '2026-12-21T14:05:00.000Z'
  const signedIn = (extra: Record<string, unknown> = {}) => ({
    collection: 'users',
    id: 12,
    uid: '6f1c2a8e-3b0d-4c1e-9a77-0d2b5c3e4f10',
    name: 'Jane Wanjiku',
    email: 'jane.wanjiku@example.org',
    roles: [],
    assignments: [{ subjectGrade: 3, role: 'editor' }],
    _verified: true,
    _sid: 'session-a',
    sessions: [
      { id: 'session-old', expiresAt: '2026-12-21T10:00:00.000Z' },
      { id: 'session-a', expiresAt: EXPIRES },
    ],
    teaches: [3],
    ...extra,
  })
  const ask = async (user: unknown) => {
    const res = await classroomMeEndpoint.handler({ user } as unknown as PayloadRequest)
    return { status: res.status, body: await res.json(), cache: res.headers.get('cache-control') }
  }

  it('is mounted at the contract path for GET', () => {
    expect(classroomMeEndpoint.path).toBe('/v1/classroom/me')
    expect(classroomMeEndpoint.method).toBe('get')
  })

  it('answers exactly the five contract fields, with the permanent uid as id', async () => {
    const { status, body, cache } = await ask(signedIn())
    expect(status).toBe(200)
    expect(body).toEqual({
      id: '6f1c2a8e-3b0d-4c1e-9a77-0d2b5c3e4f10',
      name: 'Jane Wanjiku',
      email: 'jane.wanjiku@example.org',
      siteAdministrator: false,
      sessionExpiresAt: EXPIRES,
    })
    expect(cache).toBe('no-store')
  })

  it('says siteAdministrator only for a Site Administrator', async () => {
    expect((await ask(signedIn({ roles: ['siteAdmin'] }))).body.siteAdministrator).toBe(true)
  })

  it.each([
    ['nobody signed in', null],
    ['a login from another auth collection', { ...signedIn(), collection: 'students' }],
    ['a principal with no collection', { ...signedIn(), collection: undefined }],
    ['a disabled account', signedIn({ signInDisabled: true })],
    ['an unconfirmed account', signedIn({ _verified: false })],
    ['an account that must choose a password', signedIn({ mustChangePassword: true })],
    ['an account still on a sign-in code', signedIn({ firstSignInPending: true })],
    ['a sign-in that is not one of its sessions', signedIn({ _sid: 'gone' })],
    ['a sign-in with no session at all', signedIn({ _sid: undefined, sessions: [] })],
  ])('answers 401 not_signed_in for %s', async (_label, user) => {
    const { status, body, cache } = await ask(user)
    expect(status).toBe(401)
    expect(body).toEqual({ error: 'not_signed_in' })
    expect(cache).toBe('no-store')
  })

  it('fails loudly, not as "not signed in", for a signed-in account without a uid', async () => {
    await expect(ask(signedIn({ uid: null }))).rejects.toThrow('no uid')
  })
})
