// @vitest-environment jsdom
/**
 * Manage leaves the screen when the sign-in ends (SPEC §13: shared school computers). Only the server
 * saying "this same person is still signed in" keeps it; every other answer clears it. A minute before,
 * it offers to stay signed in.
 */
import React, { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ClearAtSessionEnd, {
  CHECK_INTERVAL_MS,
  REMINDER_MS,
} from '../../src/components/Manage/ClearAtSessionEnd'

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

const open = (expiresAt: string | null = new Date(NOW + HOUR).toISOString(), serverNow = NOW) =>
  render(
    <ClearAtSessionEnd userId={1} expiresAt={expiresAt} serverNow={serverNow}>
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
const hidden = () => document.body.style.visibility === 'hidden'
const reminder = () => screen.queryByRole('dialog', { name: 'Are you still there?' })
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

  it('hides the page at the deadline, while the server is still being asked', async () => {
    let reply!: (response: Response) => void
    answer(() => new Promise((resolve) => (reply = resolve)))
    open()
    await wait(HOUR - 1)
    expect(hidden()).toBe(false)
    await wait(1)
    // `<body>`, so an open dialog, which is drawn outside the panels, is hidden as well.
    expect(hidden()).toBe(true)

    // Still signed in: the same panels come back, never removed, so typed text is kept.
    reply(await signedIn(1, NOW + 3 * HOUR)())
    await wait(0)
    expect(hidden()).toBe(false)
    expect(screen.getByText(SECRET)).toBeTruthy()
    expect(events).toEqual([])
  })

  it('hides the page at the deadline itself, not on the next poll', async () => {
    // Half a second off the poll's tick, so the poll alone would hide it a second late.
    answer(() => new Promise(() => {}))
    open(new Date(NOW + HOUR + 500).toISOString())
    await wait(HOUR + 499)
    expect(hidden()).toBe(false)
    await wait(1)
    expect(hidden()).toBe(true)
  })

  it.each([-3 * HOUR, 3 * HOUR])(
    'keeps the server’s time on a device whose clock is %i ms out',
    async (gap) => {
      vi.setSystemTime(NOW + gap)
      const fetchMock = answer(async () => Response.json({ user: null }))
      open()
      await wait(HOUR - 1)
      expect(fetchMock).not.toHaveBeenCalled()
      await wait(1)
      expect(screen.queryByText(SECRET)).toBeNull()
    },
  )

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
    await wait(CHECK_INTERVAL_MS)
    expect(screen.queryByText(SECRET)).toBeNull()
  })

  it('asks the server straight away when the end is not known', async () => {
    answer(async () => Response.json({ user: null }))
    open(null)
    await wait(0)
    expect(screen.queryByText(SECRET)).toBeNull()
  })
})

describe('the "Stay signed in" reminder', () => {
  const stay = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }))
    await wait(0)
  }

  it('appears one minute before the end, and renews the sign-in', async () => {
    const fetchMock = answer(signedIn(1, NOW + 3 * HOUR))
    open()
    await wait(HOUR - REMINDER_MS - 1)
    expect(reminder()).toBeNull()
    await wait(1)
    expect(reminder()).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()

    await stay()
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      '/api/users/refresh-token',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(reminder()).toBeNull()
    await wait(2 * HOUR - REMINDER_MS)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(screen.getByText(SECRET)).toBeTruthy()
    await wait(REMINDER_MS)
    expect(reminder()).toBeTruthy()
  })

  it('appears at the minute before the end itself, not on the next poll', async () => {
    answer(signedIn(1, NOW + 3 * HOUR))
    open(new Date(NOW + HOUR + 500).toISOString())
    await wait(HOUR + 500 - REMINDER_MS - 1)
    expect(reminder()).toBeNull()
    await wait(1)
    expect(reminder()).toBeTruthy()
  })

  it('can be closed, stays closed, and does not stop the page clearing', async () => {
    answer(async () => Response.json({ user: null }))
    open()
    await wait(HOUR - REMINDER_MS)
    fireEvent.keyDown(document, { key: 'Escape' })
    await wait(10 * CHECK_INTERVAL_MS)
    expect(reminder()).toBeNull()
    await wait(REMINDER_MS)
    expect(screen.queryByText(SECRET)).toBeNull()
  })

  it('says when renewing failed, and clears at the end if nobody gets through', async () => {
    answer(async () => new Response('', { status: 500 }))
    open()
    await wait(HOUR - REMINDER_MS)
    await stay()
    expect(screen.getByRole('alert').textContent).toBe('That did not work. Please try again.')
    expect(screen.getByRole('button', { name: 'Stay signed in' })).toHaveProperty('disabled', false)
    await wait(REMINDER_MS)
    expect(screen.queryByText(SECRET)).toBeNull()
    expect(reminder()).toBeNull()
  })

  it('clears the page when the renewed sign-in belongs to someone else', async () => {
    answer(signedIn(2, NOW + 3 * HOUR))
    open()
    await wait(HOUR - REMINDER_MS)
    await stay()
    expect(screen.queryByText(SECRET)).toBeNull()
  })
})
