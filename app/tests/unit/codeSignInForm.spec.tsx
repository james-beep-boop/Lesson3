// @vitest-environment jsdom
/**
 * Issue 982: on the sign-in page, an email and a sign-in code start no session; the form becomes
 * "Choose your password", which redeems the same code through the first sign-in endpoint.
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
import { PASSWORDS_DIFFER } from '@/app/(frontend)/login/ChoosePasswordForm'
import { codeSignInName } from '@/app/(frontend)/login/LoginForm'
import { FirstSignInForm } from '@/app/(frontend)/first-sign-in/FirstSignInForm'
import {
  CODE_AS_PASSWORD,
  FIRST_SIGN_IN_FAILURE,
  passwordIsSignInCode,
} from '@/lib/teacherSignInContract'

let replace: ReturnType<typeof vi.fn>
const original = window.location

beforeEach(() => {
  replace = vi.fn()
  // jsdom's `location` is not writable; redefine just the method under test.
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...original, replace },
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'location', { configurable: true, value: original })
})

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } })

/** Signs in with a code; the server answers that it is a valid code for Pat Teacher. */
async function reachChoosePassword(fetchMock: ReturnType<typeof vi.fn>) {
  fetchMock.mockResolvedValueOnce(Response.json({ firstSignIn: { name: 'Pat Teacher' } }))
  vi.stubGlobal('fetch', fetchMock)
  render(<AuthPanel />)
  type('Email', 'pat@example.test')
  type('Password', 'abcd-2345')
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  await screen.findByRole('heading', { name: 'Choose your password' })
}

describe('Choose your password after a sign-in code', () => {
  it('fills in the name, checks the two passwords match, then redeems the code', async () => {
    const fetchMock = vi.fn()
    await reachChoosePassword(fetchMock)
    expect(field('Your name').value).toBe('Pat Teacher')
    expect(replace).not.toHaveBeenCalled()

    type('Your name', 'Pat Omondi')
    type('New password', 'my-own-password')
    type('Confirm password', 'my-own-passwordx')
    fireEvent.click(screen.getByRole('button', { name: 'Save and sign in' }))
    expect((await screen.findByRole('alert')).textContent).toBe(PASSWORDS_DIFFER)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockResolvedValueOnce(Response.json({ ok: true }))
    type('Confirm password', 'my-own-password')
    fireEvent.click(screen.getByRole('button', { name: 'Save and sign in' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/what-i-teach?first=1'))
    const [path, init] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(path).toBe('/api/users/first-sign-in')
    expect(JSON.parse(String(init.body))).toEqual({
      name: 'Pat Omondi',
      email: 'pat@example.test',
      code: 'abcd-2345',
      password: 'my-own-password',
    })
  })

  it('shows the first sign-in failure when the code no longer works', async () => {
    const fetchMock = vi.fn()
    await reachChoosePassword(fetchMock)
    fetchMock.mockResolvedValueOnce(
      Response.json({ errors: [{ message: FIRST_SIGN_IN_FAILURE }] }, { status: 400 }),
    )
    type('New password', 'my-own-password')
    type('Confirm password', 'my-own-password')
    fireEvent.click(screen.getByRole('button', { name: 'Save and sign in' }))
    expect((await screen.findByRole('alert')).textContent).toBe(FIRST_SIGN_IN_FAILURE)
    expect(replace).not.toHaveBeenCalled()
  })
})

describe('the sign-in code is never the new password', () => {
  it.each(['abcd-2345', 'ABCD-2345', 'abcd2345', 'ABCD 2345'])(
    'Choose your password refuses %s and sends nothing',
    async (password) => {
      const fetchMock = vi.fn()
      await reachChoosePassword(fetchMock)
      type('New password', password)
      type('Confirm password', password)
      fireEvent.click(screen.getByRole('button', { name: 'Save and sign in' }))
      expect((await screen.findByRole('alert')).textContent).toBe(CODE_AS_PASSWORD)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    },
  )

  it('the first sign-in page refuses it too and sends nothing', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    render(<FirstSignInForm />)
    type('Name', 'Pat Teacher')
    type('Email', 'pat@example.test')
    type('Code', 'ABCD-2345')
    type('Password', 'abcd2345')
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect((await screen.findByRole('alert')).textContent).toBe(CODE_AS_PASSWORD)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('passwordIsSignInCode forgives case, dashes and spaces, and nothing else', () => {
    expect(passwordIsSignInCode('abcd-2345', 'ABCD-2345')).toBe(true)
    expect(passwordIsSignInCode(' ABCD2345 ', 'abcd-2345')).toBe(true)
    expect(passwordIsSignInCode('ABCD-2345!', 'ABCD-2345')).toBe(false)
    expect(passwordIsSignInCode('ABCD-2346', 'ABCD-2345')).toBe(false)
    expect(passwordIsSignInCode('', '')).toBe(false)
  })
})

describe('codeSignInName', () => {
  it('reads the name only from a code answer, never from an ordinary session', () => {
    expect(codeSignInName({ firstSignIn: { name: 'Pat' } })).toBe('Pat')
    expect(codeSignInName({ firstSignIn: { name: '' } })).toBe('')
    expect(codeSignInName({ message: 'Auth Passed', user: { id: 1 }, token: 't' })).toBeNull()
    expect(codeSignInName(null)).toBeNull()
  })
})
