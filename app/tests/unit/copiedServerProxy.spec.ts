import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server'
import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'

import { config, proxy } from '@/proxy'

const { isCopiedServer } = vi.hoisted(() => ({ isCopiedServer: vi.fn() }))
vi.mock('@/lib/copiedServer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/copiedServer')>()),
  isCopiedServer,
}))
vi.mock('@/app/siteUnavailable', () => ({
  payloadStartupResponse: (check: (payload: unknown) => Promise<void>) => check({}),
}))

const origin = 'http://school.example.test'
const request = (path: string, options?: ConstructorParameters<typeof NextRequest>[1]) =>
  new NextRequest(origin + path, options)

beforeEach(() => {
  isCopiedServer.mockResolvedValue(true)
})

it('matches REST, documents and prefetches while allowing the browser to load static assets', () => {
  for (const url of ['/api/users', '/guide', '/admin', '/unknown', '/_next/image']) {
    expect(unstable_doesMiddlewareMatch({ config, url, headers: { purpose: 'prefetch' } })).toBe(
      true,
    )
  }
  for (const url of ['/_next/static/test.js', '/favicon.ico', '/icon.svg', '/icon-32.png']) {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false)
  }
})

it('covers document navigations and rejects data routes and server actions while copied', async () => {
  const guide = await proxy(request('/guide?private=1', { headers: { purpose: 'prefetch' } }))
  expect(guide.status).toBe(307)
  expect(guide.headers.get('location')).toBe(origin + '/copied-server')
  expect(guide.headers.get('cache-control')).toBe('no-store')
  for (const [path, method] of [
    ['/admin', 'POST'],
    ['/api/users/first-register', 'POST'],
    ['/api/copied-server/start-fresh', 'OPTIONS'],
    ['/api/users/login', 'GET'],
    ['/api/supporting-files/file/worksheet.pdf', 'GET'],
  ]) {
    expect((await proxy(request(path!, { method }))).status).toBe(409)
  }
})

it('passes sign-in and resolution through, while keeping the normal CSP policy for documents', async () => {
  for (const path of [
    '/api/users/login',
    '/api/users/logout',
    '/api/copied-server/keep',
    '/api/copied-server/start-fresh',
  ]) {
    const response = await proxy(request(path, { method: 'POST' }))
    expect(response.headers.get('x-middleware-next')).toBe('1')
    expect(response.headers.get('content-security-policy')).toBeNull()
  }
  const page = await proxy(request('/copied-server'))
  expect(page.headers.get('content-security-policy')).toContain("'strict-dynamic'")
  isCopiedServer.mockResolvedValue(false)
  expect((await proxy(request('/admin'))).headers.get('x-middleware-next')).toBe('1')
})
