// @vitest-environment jsdom

/**
 * A Manage tab's OLD deadline does not end a sign-in that ARES Classroom Manager renewed (issue 1088;
 * `src/components/IdleLogout/expiryLogoutGuard.ts`).
 *
 * The case that matters is Payload's own AuthProvider timer, which this repo cannot change: a tab that
 * wakes after its deadline has Payload post `<api>/users/logout` at once. Here that request is sent
 * the way Payload sends it, with Payload's own request helper (`@payloadcms/ui/utilities/api`) from a
 * timer at the old deadline, while the real `IdleLogout` is mounted. The pins at the end fail if a
 * Payload upgrade stops sending its logout that way, which would quietly bypass the guard.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requests } from '@payloadcms/ui/utilities/api'

const mocks = vi.hoisted(() => ({
  tokenExpirationMs: 0,
  logOut: vi.fn(async () => true),
  setUser: vi.fn(),
}))

vi.mock('@payloadcms/ui', () => ({
  useAuth: () => ({
    user: { id: 1, collection: 'users' },
    tokenExpirationMs: mocks.tokenExpirationMs,
    logOut: mocks.logOut,
    setUser: mocks.setUser,
  }),
  useConfig: () => ({
    config: {
      routes: { admin: '/admin', api: '/api' },
      admin: { routes: { inactivity: '/logout-inactivity' }, user: 'users' },
    },
  }),
}))

import IdleLogout from '../../src/components/IdleLogout/index.js'

const TWO_HOURS = 2 * 60 * 60 * 1000
const LOGOUT = '/api/users/logout'

/** What the server says the cookie's end is (ms), or how `/me` fails. */
let me: () => Promise<Response>
/** The network: every request that actually left the tab. */
let network: ReturnType<typeof vi.fn>

/** The full address a request went to, so another site's `/api/users/logout` is not ours. */
const urlOf = (input: RequestInfo | URL) =>
  new URL(input instanceof Request ? input.url : String(input), window.location.href).href
const sent = (path: string) => network.mock.calls.filter(([input]) => urlOf(input) === urlOf(path))
const endsAt = (ms: number) => async () =>
  Response.json({ user: { id: 1 }, exp: Math.floor(ms / 1000) })

const settle = () =>
  act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })

/** Mount with a deadline, then have Payload's timer post its logout at that deadline. */
async function payloadTimerAt(deadline: number) {
  mocks.tokenExpirationMs = deadline
  render(<IdleLogout />)
  await settle()
  const done = new Promise<Response>((resolve) => {
    setTimeout(() => resolve(requests.post(LOGOUT)), Math.max(deadline - Date.now(), 0))
  })
  await act(async () => {
    vi.advanceTimersByTime(Math.max(deadline - Date.now(), 0) + 1)
  })
  await settle()
  return done
}

beforeEach(() => {
  mocks.logOut.mockClear()
  mocks.setUser.mockClear()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  me = endsAt(0)
  network = vi.fn(async (input: RequestInfo | URL) =>
    urlOf(input) === urlOf('/api/users/me') ? me() : new Response(null, { status: 200 }),
  )
  vi.stubGlobal('fetch', network)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("Payload's own timer at the old deadline", () => {
  it('does not send the logout while the cookie ends later (renewed by Classroom Manager)', async () => {
    const deadline = Date.now() + 5_000
    me = endsAt(deadline + TWO_HOURS)
    const answer = await payloadTimerAt(deadline)
    expect(sent(LOGOUT)).toEqual([])
    expect(answer.status).toBe(204)
    expect(sent('/api/users/me').length).toBeGreaterThan(0)
  })

  it('also holds it back for a tab that wakes long after its deadline', async () => {
    const deadline = Date.now() - 30 * 60_000
    me = endsAt(Date.now() + TWO_HOURS)
    await payloadTimerAt(deadline)
    expect(sent(LOGOUT)).toEqual([])
  })

  it.each([
    ['the same end', (d: number) => endsAt(d)],
    ['an earlier end', (d: number) => endsAt(d - 60_000)],
    ['signed out', () => async () => Response.json({ user: null })],
    ['an error', () => async () => new Response('busy', { status: 503 })],
    ['not JSON', () => async () => new Response('<html>', { status: 200 })],
    [
      'no network',
      () => async () => {
        throw new TypeError('Failed to fetch')
      },
    ],
  ])('sends the logout when the server answers %s', async (_label, answer) => {
    const deadline = Date.now() + 5_000
    me = answer(deadline)
    await payloadTimerAt(deadline)
    expect(sent(LOGOUT)).toHaveLength(1)
  })
})

describe('everything else passes straight through', () => {
  it('sends an explicit Log out before the deadline without asking', async () => {
    mocks.tokenExpirationMs = Date.now() + TWO_HOURS
    me = endsAt(Date.now() + 2 * TWO_HOURS)
    render(<IdleLogout />)
    await settle()
    await act(async () => {
      await requests.post(LOGOUT)
      await fetch(LOGOUT, { method: 'POST', credentials: 'include' })
    })
    expect(sent(LOGOUT)).toHaveLength(2)
    expect(sent('/api/users/me')).toEqual([])
  })

  it('guards a logout sent as a Request object too, and leaves other requests alone', async () => {
    const deadline = Date.now() - 1_000
    mocks.tokenExpirationMs = deadline
    me = endsAt(Date.now() + TWO_HOURS)
    render(<IdleLogout />)
    await settle()
    await act(async () => {
      await fetch(new Request(new URL(LOGOUT, window.location.href), { method: 'POST' }))
      await fetch(`${LOGOUT}/`, { method: 'post' })
      await fetch('/api/users/refresh-token', { method: 'POST' })
      await fetch(LOGOUT) // a GET is not a logout
      await fetch('https://other.example/api/users/logout', { method: 'POST' })
    })
    expect(sent(LOGOUT)).toHaveLength(1) // only the GET
    expect(sent(`${LOGOUT}/`)).toEqual([])
    expect(sent('/api/users/refresh-token')).toHaveLength(1)
    expect(network.mock.calls.some(([input]) => String(input).startsWith('https://other'))).toBe(
      true,
    )
  })

  it('takes the guard off when the admin closes', async () => {
    mocks.tokenExpirationMs = Date.now() + TWO_HOURS
    const { unmount } = render(<IdleLogout />)
    await settle()
    expect(globalThis.fetch).not.toBe(network)
    unmount()
    expect(globalThis.fetch).toBe(network)
  })
})

describe("pins on Payload's logout transport (installed @payloadcms/ui)", () => {
  const ui = dirname(createRequire(import.meta.url).resolve('@payloadcms/ui/utilities/api'))
  const read = (file: string) => readFileSync(join(ui, file), 'utf8')

  it("AuthProvider's expiry and logout post <api>/<collection>/logout with the request helper", () => {
    const provider = read('../providers/Auth/index.js')
    expect(provider).toMatch(/onExpire:\s*onSessionExpiration/)
    expect(provider).toMatch(
      /requests\.post\(formatAdminURL\(\{\s*apiRoute,\s*path: `\/\$\{collection(_\d+)?\}\/logout`/,
    )
  })

  it('the request helper calls the global fetch when it is called', () => {
    expect(read('api.js')).toMatch(/post:[\s\S]*?return fetch\(url, formattedOptions\)/)
  })
})
