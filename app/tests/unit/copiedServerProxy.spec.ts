import 'next/dist/server/node-environment-baseline'
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server'
import { adapter } from 'next/dist/server/web/adapter'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import * as rest from '@/app/(payload)/api/[...slug]/route'
import { config, proxy } from '@/proxy'
import nextConfig from '../../next.config'

const { isCopiedServer, handleRest, startupCheck, authenticate } = vi.hoisted(() => ({
  isCopiedServer: vi.fn(),
  handleRest: vi.fn(),
  authenticate: vi.fn(),
  startupCheck: vi.fn((check: (payload: unknown) => Promise<void>): Promise<Response | void> =>
    check({}),
  ),
}))
vi.mock('@/lib/copiedServer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/copiedServer')>()),
  isCopiedServer,
}))
vi.mock('@/app/siteUnavailable', () => ({
  payloadStartupResponse: startupCheck,
}))
vi.mock('payload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('payload')>()),
  executeAuthStrategies: authenticate,
}))
vi.mock('@payload-config', () => ({
  default: {
    collections: [{ slug: 'discussion-topics', endpoints: [] }],
    globals: [],
    endpoints: [{ path: '/ares-upload', method: 'post', custom: { limitsOwnBody: true } }],
  },
}))
vi.mock('@payloadcms/next/css', () => ({}))
vi.mock('@payloadcms/next/routes', () => ({
  REST_DELETE: () => handleRest,
  REST_GET: () => handleRest,
  REST_OPTIONS: () => handleRest,
  REST_PATCH: () => handleRest,
  REST_POST: () => handleRest,
  REST_PUT: () => handleRest,
}))

const origin = 'http://school.example.test'
const request = (path: string, options?: ConstructorParameters<typeof NextRequest>[1]) =>
  new NextRequest(origin + path, options)
/** What a browser adds to a request from this site's own page. */
const BROWSER = { 'sec-fetch-site': 'same-origin' }

beforeEach(() => {
  isCopiedServer.mockResolvedValue(true)
  authenticate.mockReset().mockResolvedValue({ user: null })
  handleRest.mockReset().mockImplementation(() => new Response(null, { status: 204 }))
})

it('matches documents and prefetches while keeping REST bodies out of Next’s proxy buffer', () => {
  for (const url of [
    '/api',
    '/api-guide',
    '/guide',
    '/admin',
    '/unknown',
    '/_next/image',
    '/robots.txt/x',
  ]) {
    expect(unstable_doesMiddlewareMatch({ config, url, headers: { purpose: 'prefetch' } })).toBe(
      true,
    )
  }
  for (const url of [
    '/api/users',
    '/api/ares-upload',
    '/api/supporting-files',
    '/_next/static/test.js',
    '/favicon.ico',
    '/icon.svg',
    '/icon-32.png',
    // The copied-server page's own header shows it (issue 1305).
    '/logos/boresha-icon.svg',
    '/robots.txt',
  ]) {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false)
  }
})

it('redirects document navigations and rejects server actions while copied', async () => {
  const guide = await proxy(request('/guide?private=1', { headers: { purpose: 'prefetch' } }))
  expect(guide.status).toBe(307)
  expect(guide.headers.get('location')).toBe(origin + '/copied-server')
  expect(guide.headers.get('cache-control')).toBe('no-store')
  expect((await proxy(request('/admin', { method: 'POST' }))).status).toBe(409)
})

const restArgs = (url: string) => ({ params: Promise.resolve({ slug: url.slice(5).split('/') }) })

it('blocks Payload REST reads and writes before dispatch while copied', async () => {
  for (const [method, path] of [
    ['POST', '/api/users/first-register'],
    ['OPTIONS', '/api/copied-server/start-fresh'],
    ['GET', '/api/users/login'],
    ['GET', '/api/supporting-files/file/worksheet.pdf'],
    ['POST', '/api/ares-upload'],
    ['PUT', '/api/supporting-files/42'],
    ['PATCH', '/api/supporting-files/42'],
    ['DELETE', '/api/supporting-files/42'],
  ] as const) {
    const response = await rest[method](request(path, { method }), restArgs(path))
    expect(response.status).toBe(409)
    expect(response.headers.get('cache-control')).toBe('no-store')
  }
  expect(handleRest).not.toHaveBeenCalled()
})

it('returns a generic API error without dispatch when the copied flag cannot be checked', async () => {
  startupCheck.mockResolvedValueOnce(new Response(null, { status: 503 }))
  const path = '/api/ares-upload'
  const response = await rest.POST(request(path, { method: 'POST' }), restArgs(path))
  expect(response.status).toBe(500)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual({ message: 'There was an error initializing Payload' })
  expect(handleRest).not.toHaveBeenCalled()
})

it.each([
  ['next-router-prefetch', '1'],
  ['next-router-prefetch', '2'],
  ['purpose', 'prefetch'],
])('gates %s: %s before skipping nonce CSP for a prefetch', async (header, value) => {
  const prefetch = async () =>
    (
      await adapter({
        page: '/proxy',
        handler: proxy,
        skipProxyUrlNormalize: nextConfig.skipProxyUrlNormalize ?? false,
        request: {
          url: `${origin}/guide`,
          method: 'GET',
          headers: { [header]: value },
          signal: new AbortController().signal,
        },
      })
    ).response

  const redirect = await prefetch()
  expect(redirect.status).toBe(307)
  expect(new URL(redirect.headers.get('location')!, origin).pathname).toBe('/copied-server')

  isCopiedServer.mockResolvedValue(false)
  const response = await prefetch()
  expect(response.headers.get('x-middleware-next')).toBe('1')
  expect(response.headers.get('content-security-policy')).toBeNull()
})

it('dispatches sign-in, sign-out and both decisions while copied', async () => {
  for (const path of [
    '/api/users/login',
    '/api/users/logout',
    '/api/copied-server/keep',
    '/api/copied-server/start-fresh',
  ]) {
    // As a browser sends it: a sign-out with no browser headers is Classroom Navigator's (below).
    const req = request(path, { method: 'POST', headers: BROWSER })
    const args = restArgs(path)
    expect((await rest.POST(req, args)).status).toBe(204)
    expect(handleRest).toHaveBeenLastCalledWith(req, args)
  }
})

it('dispatches a normal upload with its original unread request body', async () => {
  isCopiedServer.mockResolvedValue(false)
  const path = '/api/ares-upload'
  const body = new FormData()
  body.set('files', new File(['lesson contents'], 'plan.json'))
  const req = request(path, { method: 'POST', body })
  const args = restArgs(path)
  handleRest.mockImplementationOnce(async (forwarded: Request) => {
    expect(forwarded.bodyUsed).toBe(false)
    const file = (await forwarded.formData()).get('files') as File
    expect(await file.text()).toBe('lesson contents')
    return new Response(null, { status: 204 })
  })
  expect((await rest.POST(req, args)).status).toBe(204)
  expect(handleRest).toHaveBeenCalledWith(req, args)
})

it('limits a body for one of Payload’s own routes, found from the route parameters', async () => {
  isCopiedServer.mockResolvedValue(false)
  handleRest.mockImplementation(async (forwarded: Request) =>
    Response.json({ bytes: (await forwarded.text()).length }),
  )
  const post = (size: number, address: string) =>
    rest.POST(
      request(address, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'x'.repeat(size),
      }),
      { params: Promise.resolve({ slug: ['discussion-topics'] }) },
    )
  // Next.js decodes the parameters, so an encoded address reaches the same collection.
  for (const address of ['/api/discussion-topics', '/api/%64iscussion-topics']) {
    expect((await post(4_000_001, address)).status).toBe(413)
    expect(await (await post(4_000_000, address)).json()).toEqual({ bytes: 4_000_000 })
  }
})

it('keeps a staff session that needs a new password out of REST until it changes', async () => {
  isCopiedServer.mockResolvedValue(false)
  authenticate.mockResolvedValue({ user: { collection: 'users', mustChangePassword: true } })
  const path = '/api/users/me'
  const read = await rest.GET(request(path), restArgs(path))
  expect(read.status).toBe(307)
  expect(read.headers.get('location')).toBe('/choose-password')
  expect(read.headers.get('cache-control')).toBe('no-store')
  const write = '/api/users/42'
  expect((await rest.PATCH(request(write, { method: 'PATCH' }), restArgs(write))).status).toBe(403)
  expect(handleRest).not.toHaveBeenCalled()

  for (const allowed of [
    '/api/users/choose-password',
    '/api/users/logout',
    // Answers the contract's own 401 (docs/CLASSROOM-MANAGER-API.md §6a).
    '/api/v1/classroom/lessons/ARES-L-ABCDEFGH/feedback-notes',
  ]) {
    const req = request(allowed, { method: 'POST', headers: BROWSER })
    const args = restArgs(allowed)
    expect((await rest.POST(req, args)).status).toBe(204)
    expect(handleRest).toHaveBeenLastCalledWith(req, args)
  }

  authenticate.mockResolvedValue({ user: { collection: 'users', mustChangePassword: false } })
  expect((await rest.GET(request(path), restArgs(path))).status).toBe(204)
})

it('lets pages fetch only this server and the Kenya Lessons version list (issue 900)', async () => {
  isCopiedServer.mockResolvedValue(false)
  for (const path of ['/setup', '/admin']) {
    const policy = (await proxy(request(path))).headers.get('content-security-policy') ?? ''
    const connect = policy.split('; ').find((part) => part.startsWith('connect-src '))
    expect(connect?.replace(/ ws: wss:$/, '')).toBe(
      "connect-src 'self' https://kenyalessons.org/versions.json",
    )
  }
})

it('keeps the normal CSP policy for documents', async () => {
  const page = await proxy(request('/copied-server'))
  expect(page.headers.get('content-security-policy')).toContain("'strict-dynamic'")
  isCopiedServer.mockResolvedValue(false)
  expect((await proxy(request('/admin'))).headers.get('x-middleware-next')).toBe('1')
})

describe("Classroom Navigator's cookie-only server calls (issue 1088)", () => {
  const COOKIE = { cookie: 'payload-token=abc' }
  /** As Next.js hands a route handler its request: a Proxy that cannot be copied into a new one. */
  const asNextHandsIt = (req: NextRequest): NextRequest =>
    new Proxy(req, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })

  it.each([
    ['GET', '/api/v1/classroom/me'],
    ['POST', '/api/users/refresh-token'],
    ['POST', '/api/users/logout'],
  ] as const)(
    'hands %s %s to Payload, and to the password check, as same-origin',
    async (method, path) => {
      isCopiedServer.mockResolvedValue(false)
      const req = asNextHandsIt(request(path, { method, headers: COOKIE }))
      const args = restArgs(path)
      expect((await rest[method](req, args)).status).toBe(204)
      // The same request object, with the header set on it (Next.js's request cannot be copied).
      expect(handleRest).toHaveBeenLastCalledWith(req, args)
      const forwarded: Request = handleRest.mock.lastCall![0]
      expect(forwarded).toBe(req)
      expect(forwarded.headers.get('sec-fetch-site')).toBe('same-origin')
      expect(forwarded.headers.get('cookie')).toBe(COOKIE.cookie)
      // The choose-password check signs the same request in (`allowedWhileChoosing` skips it for
      // logout and "who is this?").
      if (path === '/api/users/refresh-token') {
        expect(authenticate.mock.lastCall![0].headers.get('sec-fetch-site')).toBe('same-origin')
      }
    },
  )

  it('hands a browser request, and every other address, to Payload as it came', async () => {
    isCopiedServer.mockResolvedValue(false)
    for (const [method, path, headers, sent] of [
      ['GET', '/api/v1/classroom/me', { ...COOKIE, origin: 'https://evil.example' }, null],
      ['POST', '/api/users/logout', { ...COOKIE, 'sec-fetch-site': 'cross-site' }, 'cross-site'],
      ['GET', '/api/users/me', COOKIE, null],
      ['POST', '/api/users/login', COOKIE, null],
    ] as const) {
      const req = request(path, { method, headers })
      const args = restArgs(path)
      expect((await rest[method](req, args)).status).toBe(204)
      expect(handleRest).toHaveBeenLastCalledWith(req, args)
      expect(handleRest.mock.lastCall![0]).toBe(req)
      expect(req.headers.get('sec-fetch-site'), `${method} ${path}`).toBe(sent)
    }
  })
})

describe("Classroom Navigator's school key (issue 1090)", () => {
  const KEY = { authorization: 'classroom-keys API-Key not-a-real-secret' }
  const REFUSED = { error: 'not_signed_in' }

  beforeEach(() => isCopiedServer.mockResolvedValue(false))

  it.each([
    ['GET', '/api/v1/classroom/staff'],
    ['GET', '/api/v1/classroom/staff/1a821d15-0b28-4663-8128-3cdaeb48462d'],
    // Only to be told `teacher_only` (contract §6a).
    ['POST', '/api/v1/classroom/lessons/ARES-L-ABCDEFGH/feedback-notes'],
  ] as const)('reaches %s %s', async (method, path) => {
    const req = request(path, { method, headers: KEY })
    expect((await rest[method](req, restArgs(path))).status).toBe(204)
    expect(handleRest).toHaveBeenCalledOnce()
  })

  // Every kind of address, not each one: the gate names what is allowed and refuses the rest.
  it.each([
    ['GET', '/api/v1/classroom/me'],
    ['POST', '/api/v1/classroom/key'],
    ['POST', '/api/v1/classroom/staff'],
    ['GET', '/api/v1/classroom/lessons/ARES-L-ABCDEFGH/feedback-notes'],
    ['POST', '/api/feedback-notes'],
    ['POST', '/api/manage/classroom-key/revoke'],
    ['GET', '/api/classroom-keys'],
    ['GET', '/api/classroom-keys/me'],
    ['POST', '/api/classroom-keys/refresh-token'],
    ['GET', '/api/users'],
    ['GET', '/api/lesson-plans'],
    ['GET', '/api/lesson-bundle-versions'],
    ['GET', '/api/health'],
    ['GET', '/api/v1/classroom/staff/id/extra'],
    ['POST', '/api/users/login'],
    ['PATCH', '/api/users/1'],
    ['PUT', '/api/users/1'],
    ['DELETE', '/api/users/1'],
    ['OPTIONS', '/api/v1/classroom/staff'],
  ] as const)('stops at %s %s, even beside a cookie', async (method, path) => {
    // Payload would otherwise sign the request in with the cookie once the key fails.
    const headers = { ...KEY, ...BROWSER, cookie: 'payload-token=abc' }
    const res = await rest[method](request(path, { method, headers }), restArgs(path))
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual(REFUSED)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(handleRest).not.toHaveBeenCalled()
    expect(authenticate).not.toHaveBeenCalled()
  })

  // Payload runs a POST as a GET when this header says so; the address list must see the POST.
  it('stops a write that asks to be treated as a read', async () => {
    const path = '/api/v1/classroom/staff'
    const headers = { ...KEY, 'x-payload-http-method-override': 'GET' }
    const res = await rest.POST(request(path, { method: 'POST', headers }), restArgs(path))
    expect(res.status).toBe(401)
    expect(handleRest).not.toHaveBeenCalled()
  })

  it('opens no page and runs no server action', async () => {
    for (const [method, path] of [
      ['GET', '/admin'],
      ['GET', '/'],
      ['GET', '/guide'],
      ['POST', '/admin'],
    ] as const) {
      const res = await proxy(request(path, { method, headers: KEY }))
      expect(res.status, `${method} ${path}`).toBe(401)
      expect(await res.json()).toEqual(REFUSED)
    }
    expect((await proxy(request('/admin'))).status).toBe(200)
  })
})
