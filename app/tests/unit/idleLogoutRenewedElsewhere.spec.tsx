// @vitest-environment jsdom

/**
 * `IdleLogout` asks the server for the real deadline before it enforces the one this tab holds
 * (issue 1088). ARES Classroom Manager renews the shared sign-in cookie from its own server
 * (docs/CLASSROOM-MANAGER-API.md §4.4), which this tab cannot see. Logging out at the old deadline
 * would end the renewed sign-in in both apps, so a later deadline from Payload's `GET /api/users/me`
 * is handed to Payload (`setUser`) instead, and only an unchanged or unknown one is enforced.
 */
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'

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

import IdleLogout, {
  CHECK_INTERVAL_MS,
  FLUSH_LEAD_MS,
} from '../../src/components/IdleLogout/index.js'

const TWO_HOURS = 2 * 60 * 60 * 1000
/** Payload's `/api/users/me`, as each test has the server answer it. */
let fetchMock: ReturnType<typeof vi.fn>

const signedIn = (expMs: number) => async () =>
  Response.json({ user: { id: 1, collection: 'users' }, exp: Math.floor(expMs / 1000) })

const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })

/** Mount just inside the window, then step past the deadline one poll at a time. */
async function runPastDeadline() {
  mocks.tokenExpirationMs = Date.now() + FLUSH_LEAD_MS - 1_000
  render(<IdleLogout />)
  await settle()
  for (
    let elapsed = 0;
    elapsed <= FLUSH_LEAD_MS + CHECK_INTERVAL_MS;
    elapsed += CHECK_INTERVAL_MS
  ) {
    await act(async () => {
      vi.advanceTimersByTime(CHECK_INTERVAL_MS)
    })
    await settle()
  }
}

beforeEach(() => {
  mocks.logOut.mockClear()
  mocks.setUser.mockClear()
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, pathname: '/admin', replace: vi.fn() },
  })
  vi.useFakeTimers({ shouldAdvanceTime: true })
  fetchMock = vi.fn(() => signedIn(mocks.tokenExpirationMs)())
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a sign-in renewed elsewhere is not ended at the old deadline', () => {
  it('hands the later deadline to Payload and does not log out', async () => {
    const renewed = Date.now() + TWO_HOURS
    fetchMock.mockImplementation(signedIn(renewed))
    await runPastDeadline()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/users/me',
      expect.objectContaining({ credentials: 'include' }),
    )
    expect(mocks.setUser).toHaveBeenCalledWith(
      expect.objectContaining({ exp: Math.floor(renewed / 1000) }),
    )
    expect(mocks.logOut).not.toHaveBeenCalled()
  })

  it('checks afresh when a pre-expiry answer is still in flight and ignores that late answer', async () => {
    const deadline = Date.now() + 5_000
    mocks.tokenExpirationMs = deadline
    let resolvePoll!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
      resolvePoll = resolve
    })
    fetchMock.mockReturnValueOnce(pending).mockImplementation(signedIn(deadline + TWO_HOURS))
    render(<IdleLogout />)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.setSystemTime(deadline)
    window.dispatchEvent(new Event('focus'))
    await settle()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(mocks.setUser).toHaveBeenCalledWith(
      expect.objectContaining({ exp: Math.floor((deadline + TWO_HOURS) / 1000) }),
    )

    resolvePoll(await signedIn(deadline + 60_000)())
    await settle()
    expect(mocks.setUser).toHaveBeenCalledTimes(1)
    expect(mocks.logOut).not.toHaveBeenCalled()
  })

  it('asks again at the deadline: a renewal after the window opened still counts', async () => {
    let renewedAt = 0
    fetchMock.mockImplementation(async () => {
      // Unchanged until the deadline has passed, then renewed (Classroom Manager's keep-alive).
      const exp =
        Date.now() >= mocks.tokenExpirationMs ? Date.now() + TWO_HOURS : mocks.tokenExpirationMs
      if (exp !== mocks.tokenExpirationMs) renewedAt ||= Date.now()
      return signedIn(exp)()
    })
    await runPastDeadline()
    expect(renewedAt).toBeGreaterThan(0)
    expect(mocks.setUser).toHaveBeenCalled()
    expect(mocks.logOut).not.toHaveBeenCalled()
  })
})

describe('otherwise the deadline stands', () => {
  it.each([
    ['the same deadline', () => signedIn(mocks.tokenExpirationMs)()],
    ['an earlier deadline', () => signedIn(mocks.tokenExpirationMs - 60_000)()],
    ['signed out', async () => Response.json({ user: null })],
    ['an error answer', async () => new Response('busy', { status: 503 })],
    ['no exp', async () => Response.json({ user: { id: 1 } })],
    ['a non-number exp', async () => Response.json({ user: { id: 1 }, exp: '9999999999' })],
    ['not JSON', async () => new Response('<html>', { status: 200 })],
    [
      'no network',
      async () => {
        throw new TypeError('Failed to fetch')
      },
    ],
  ])('logs out at the deadline when the server answers %s', async (_label, answer) => {
    fetchMock.mockImplementation(answer)
    await runPastDeadline()
    expect(mocks.setUser).not.toHaveBeenCalled()
    expect(mocks.logOut).toHaveBeenCalledTimes(1)
  })

  it('asks nothing before the window opens', async () => {
    mocks.tokenExpirationMs = Date.now() + FLUSH_LEAD_MS + 10 * CHECK_INTERVAL_MS
    render(<IdleLogout />)
    await settle()
    await act(async () => {
      vi.advanceTimersByTime(5 * CHECK_INTERVAL_MS)
    })
    await settle()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.logOut).not.toHaveBeenCalled()
  })
})
