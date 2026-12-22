// @vitest-environment jsdom
/**
 * Manage leaves the screen when the sign-in ends (SPEC §13: shared school computers). Only the server
 * saying "this same person is still signed in" keeps it; every other answer clears it.
 */
import React, { useEffect } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ClearAtSessionEnd, { CHECK_INTERVAL_MS } from '../../src/components/Manage/ClearAtSessionEnd'

const NOW = Date.parse('2026-12-22T08:00:00.000Z')
const HOUR = 3_600_000
const SECRET = 'https://school.example/reset-password?token=abc'
const replace = vi.fn()
let events: string[]

/** Stands for backup setup, which asks before the page is left while its sheet is open. */
function Panel() {
  useEffect(() => () => void events.push('panel removed'), [])
  return <p>{SECRET}</p>
}

const open = (expiresAt: string | null = new Date(NOW + HOUR).toISOString()) =>
  render(
    <ClearAtSessionEnd userId={1} expiresAt={expiresAt}>
      <Panel />
    </ClearAtSessionEnd>,
  )
const answer = (reply: () => Promise<Response>) => {
  const fetchMock = vi.fn(reply)
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}
const signedIn = (id: number, endsAt: number) => async () =>
  Response.json({ user: { id }, exp: endsAt / 1000 })
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  events = []
  replace.mockReset()
  replace.mockImplementation(() => void events.push('page left'))
  vi.stubGlobal('location', { pathname: '/manage', search: '?open=users', replace })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Manage at the end of the sign-in', () => {
  it('asks nothing and stays before the deadline', async () => {
    const fetchMock = answer(async () => Response.json({ user: null }))
    open()
    await wait(HOUR - 1)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByText(SECRET)).toBeTruthy()
  })

  it.each<[string, () => Promise<Response>]>([
    ['the sign-in ended', async () => Response.json({ user: null })],
    ['the server fails', async () => new Response('', { status: 500 })],
    ['there is no network', async () => Promise.reject(new TypeError('network'))],
    ['someone else signed in from another tab', signedIn(2, NOW + 3 * HOUR)],
  ])('removes the panels, then goes to sign in, when %s', async (_name, reply) => {
    answer(reply)
    open()
    await wait(HOUR + CHECK_INTERVAL_MS)
    expect(screen.queryByText(SECRET)).toBeNull()
    expect(replace).toHaveBeenCalledExactlyOnceWith('/login?next=%2Fmanage%3Fopen%3Dusers')
    // In this order, or the panel's own "Leave site?" question could hold it on screen.
    expect(events).toEqual(['panel removed', 'page left'])
  })

  it('checks at once when a sleeping tab is looked at again', async () => {
    answer(async () => Response.json({ user: null }))
    open()
    vi.setSystemTime(NOW + 5 * HOUR)
    await act(async () => void window.dispatchEvent(new Event('focus')))
    expect(screen.queryByText(SECRET)).toBeNull()
  })

  it('stays when the sign-in was renewed elsewhere, until the new end', async () => {
    const fetchMock = answer(signedIn(1, NOW + 2 * HOUR))
    open()
    await wait(HOUR + CHECK_INTERVAL_MS)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(screen.getByText(SECRET)).toBeTruthy()

    const ended = answer(async () => Response.json({ user: null }))
    await wait(HOUR - 2 * CHECK_INTERVAL_MS)
    expect(ended).not.toHaveBeenCalled()
    await wait(2 * CHECK_INTERVAL_MS)
    expect(screen.queryByText(SECRET)).toBeNull()
  })

  it('asks the server straight away when the end is not known', async () => {
    answer(async () => Response.json({ user: null }))
    open(null)
    await wait(0)
    expect(screen.queryByText(SECRET)).toBeNull()
  })
})
