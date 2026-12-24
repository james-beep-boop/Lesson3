// @vitest-environment jsdom
/**
 * "Go to Classroom Navigator after signing in" on the sign-in page (issue 1088,
 * docs/CLASSROOM-MANAGER-API.md §4.1): shown only while the setting is on, ticked by
 * `?then=classroom`, remembered in this browser, greyed out on the "Choose your password" step, and
 * after a sign-in with it ticked the browser goes to the sign-in page's own Classroom Navigator
 * hop, never to an address from anywhere else.
 */
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))

import { AuthPanel } from '@/app/(frontend)/login/AuthPanel'
import { InitialPasswordForm } from '@/app/(password-change)/choose-password/InitialPasswordForm'
import { afterSignInHref } from '@/app/(frontend)/login/LoginForm'
import { CLASSROOM_TICK_LABEL, CLASSROOM_TICK_NOT_YET } from '@/app/(frontend)/login/ClassroomTick'
import { CLASSROOM_TICK_STORAGE_KEY } from '@/lib/classroomManager'

let replace: ReturnType<typeof vi.fn>
const original = window.location

beforeEach(() => {
  replace = vi.fn()
  // jsdom's `location` is not writable; redefine just the method under test.
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...original, replace },
  })
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'location', { configurable: true, value: original })
  window.localStorage.clear()
})

const tick = () =>
  screen.queryByRole('checkbox', { name: CLASSROOM_TICK_LABEL }) as HTMLInputElement
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })

/** Signs in; the server answers with a session (or with a sign-in code's name). */
async function signIn(answer: unknown = { user: { id: 1 }, token: 'x' }) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(answer)))
  type('Email', 'pat@example.test')
  type('Password', 'a-password')
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
}

describe('the tick box', () => {
  it('is not there when Classroom Navigator is not installed', () => {
    render(<AuthPanel classroomTick={null} />)
    expect(tick()).toBeNull()
    render(<AuthPanel />)
    expect(screen.queryByText(CLASSROOM_TICK_LABEL)).toBeNull()
  })

  it('sits below the password, unticked in a browser that has no choice yet', () => {
    render(<AuthPanel classroomTick={{ requested: false }} />)
    expect(tick().checked).toBe(false)
    expect(tick().disabled).toBe(false)
    const password = screen.getByLabelText('Password')
    expect(password.compareDocumentPosition(tick()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('is ticked by ?then=classroom', () => {
    render(<AuthPanel classroomTick={{ requested: true }} />)
    expect(tick().checked).toBe(true)
  })

  it('remembers the last choice in this browser', () => {
    const first = render(<AuthPanel classroomTick={{ requested: false }} />)
    fireEvent.click(tick())
    expect(tick().checked).toBe(true)
    expect(window.localStorage.getItem(CLASSROOM_TICK_STORAGE_KEY)).toBe('1')
    first.unmount()

    const second = render(<AuthPanel classroomTick={{ requested: false }} />)
    expect(tick().checked).toBe(true)
    fireEvent.click(tick())
    expect(window.localStorage.getItem(CLASSROOM_TICK_STORAGE_KEY)).toBe('0')
    second.unmount()

    render(<AuthPanel classroomTick={{ requested: false }} />)
    expect(tick().checked).toBe(false)
  })

  it('keeps the choice when switching to Create an account and back', () => {
    render(<AuthPanel classroomTick={{ requested: false }} />)
    fireEvent.click(tick())
    fireEvent.click(screen.getByRole('tab', { name: 'Create an account' }))
    expect(tick()).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Sign in' }))
    expect(tick().checked).toBe(true)
  })
})

describe('after signing in', () => {
  it('goes to the sign-in page’s Classroom Navigator hop when ticked', async () => {
    render(<AuthPanel classroomTick={{ requested: true }} next="/lessons/5" />)
    await signIn()
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login?then=classroom'))
  })

  it('goes back to the page it came from when not ticked, or when the setting is off', async () => {
    const off = render(<AuthPanel classroomTick={{ requested: false }} next="/lessons/5" />)
    await signIn()
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login?next=%2Flessons%2F5'))
    off.unmount()
    replace.mockClear()
    // A stored "ticked" from earlier means nothing while the setting is off.
    window.localStorage.setItem(CLASSROOM_TICK_STORAGE_KEY, '1')
    render(<AuthPanel classroomTick={null} next="/lessons/5" />)
    await signIn()
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login?next=%2Flessons%2F5'))
  })

  it('never takes the hop from anywhere but the fixed address', () => {
    expect(afterSignInHref('/lessons/5', true)).toBe('/login?then=classroom')
    expect(afterSignInHref('//evil.example', true)).toBe('/login?then=classroom')
    expect(afterSignInHref('//evil.example', false)).toBe('/login')
    expect(afterSignInHref('https://evil.example/cbe/', false)).toBe('/login')
  })

  it('is greyed out, with a line saying why, on the Choose your password step', async () => {
    render(<AuthPanel classroomTick={{ requested: true }} />)
    await signIn({ firstSignIn: { name: 'Pat Teacher' } })
    await screen.findByRole('heading', { name: 'Choose your password' })
    expect(tick().disabled).toBe(true)
    expect(tick().checked).toBe(false)
    const hint = document.getElementById(tick().getAttribute('aria-describedby')!)
    expect(hint?.textContent).toBe(CLASSROOM_TICK_NOT_YET)
    expect(replace).not.toHaveBeenCalled()
  })

  it('is not on the Choose your password step when the setting is off', async () => {
    render(<AuthPanel classroomTick={null} />)
    await signIn({ firstSignIn: { name: 'Pat Teacher' } })
    await screen.findByRole('heading', { name: 'Choose your password' })
    expect(screen.queryByText(CLASSROOM_TICK_LABEL)).toBeNull()
  })
})

describe('Choose your password, for an account that must change its imported password', () => {
  it('shows the tick box greyed out, with the line saying why, while the setting is on', () => {
    render(<InitialPasswordForm email="pat@example.test" classroomTick />)
    expect(tick().disabled).toBe(true)
    expect(tick().checked).toBe(false)
    const hint = document.getElementById(tick().getAttribute('aria-describedby')!)
    expect(hint?.textContent).toBe(CLASSROOM_TICK_NOT_YET)
  })

  it('leaves it out while the setting is off', () => {
    render(<InitialPasswordForm email="pat@example.test" classroomTick={false} />)
    expect(screen.queryByText(CLASSROOM_TICK_LABEL)).toBeNull()
  })
})
