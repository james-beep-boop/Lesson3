// @vitest-environment jsdom
/**
 * The sign-in box's two tabs, Sign in | Create an account (issue 672). A new teacher tried to sign
 * in before having an account and was told only "Invalid email or password"; now both choices are
 * tabs, and a failed sign-in points to Create an account without saying whether the email has one.
 */
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))

import { AuthPanel } from '@/app/(frontend)/login/AuthPanel'
import { SIGN_IN_FAILED } from '@/app/(frontend)/login/LoginForm'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const tab = (name: string) => screen.getByRole('tab', { name })
const selected = (name: string) => tab(name).getAttribute('aria-selected') === 'true'
const emailField = () => screen.getByLabelText('Email') as HTMLInputElement
const passwordField = () => screen.getByLabelText('Password') as HTMLInputElement

/** Payload's login answers a wrong password and an unknown email with the same 401 body. */
const refuse = () =>
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { errors: [{ message: 'The email or password provided is incorrect.' }] },
          { status: 401 },
        ),
      ),
  )

const signIn = async (email: string, password: string) => {
  refuse()
  fireEvent.change(emailField(), { target: { value: email } })
  fireEvent.change(passwordField(), { target: { value: password } })
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  return screen.findByRole('alert')
}

describe('the two tabs', () => {
  it('opens on Sign in by default, with the sign-in form and Forgot password?', () => {
    render(<AuthPanel />)
    expect(screen.getByRole('tablist').textContent).toBe('Sign inCreate an account')
    expect(selected('Sign in')).toBe(true)
    expect(selected('Create an account')).toBe(false)
    expect(screen.getByRole('tabpanel', { name: 'Sign in' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Forgot password?' }).getAttribute('href')).toBe(
      '/forgot-password',
    )
    // The old "Sign up" link is gone, and no on-screen text says "Sign up".
    expect(screen.queryByText(/sign up/i)).toBeNull()
  })

  it('opens on Create an account where /signup lands, with the sign-up form', () => {
    render(<AuthPanel initialTab="create" />)
    expect(selected('Create an account')).toBe(true)
    expect(selected('Sign in')).toBe(false)
    expect(screen.getByRole('tabpanel', { name: 'Create an account' })).toBeTruthy()
    expect(screen.getByLabelText('Display name')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create an account' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Forgot password?' })).toBeNull()
  })

  it('only the selected tab can take Tab focus', () => {
    render(<AuthPanel />)
    expect(tab('Sign in').tabIndex).toBe(0)
    expect(tab('Create an account').tabIndex).toBe(-1)
  })

  it('Left and Right arrows move between the tabs, wrap, and take focus with them', () => {
    render(<AuthPanel />)
    tab('Sign in').focus()
    for (const [key, to] of [
      ['ArrowRight', 'Create an account'],
      ['ArrowRight', 'Sign in'],
      ['ArrowLeft', 'Create an account'],
      ['ArrowLeft', 'Sign in'],
    ] as const) {
      fireEvent.keyDown(document.activeElement!, { key })
      expect(selected(to), `${key} → ${to}`).toBe(true)
      expect(document.activeElement).toBe(tab(to))
    }
  })

  it('carries the typed email across a switch, both ways, but never the password', () => {
    render(<AuthPanel />)
    fireEvent.change(emailField(), { target: { value: 'amina@example.com' } })
    fireEvent.change(passwordField(), { target: { value: 'secret-one' } })
    fireEvent.click(tab('Create an account'))
    expect(emailField().value).toBe('amina@example.com')
    expect(passwordField().value).toBe('')

    fireEvent.change(emailField(), { target: { value: 'amina.k@example.com' } })
    fireEvent.change(passwordField(), { target: { value: 'secret-two' } })
    fireEvent.click(tab('Sign in'))
    expect(emailField().value).toBe('amina.k@example.com')
    expect(passwordField().value).toBe('')
  })

  it('shows the no-email approval note on the Create an account tab of an offline site', () => {
    render(<AuthPanel emailEnabled={false} />)
    expect(screen.queryByText(/This site does not send email/i)).toBeNull()
    fireEvent.click(tab('Create an account'))
    expect(screen.getByText(/This site does not send email/i).textContent).toMatch(
      /Site Administrator approves your account/i,
    )
  })
})

describe('a failed sign-in', () => {
  it('is calm, points to Create an account, and keeps the email when followed', async () => {
    render(<AuthPanel />)
    const alert = await signIn('amina@example.com', 'wrong password')
    expect(alert.className).toBe('login-failed')
    expect(alert.querySelector('strong')?.textContent).toBe(SIGN_IN_FAILED)
    expect(alert.textContent).toBe(
      'We couldn’t sign you in with that email and password. Check them and try again.' +
        'New here? Create an account.',
    )
    expect(alert.textContent).not.toMatch(/invalid/i)

    fireEvent.click(screen.getByRole('button', { name: 'Create an account' }))
    expect(selected('Create an account')).toBe(true)
    expect(document.activeElement).toBe(tab('Create an account'))
    expect(emailField().value).toBe('amina@example.com')
    expect(passwordField().value).toBe('')
  })

  it('reads the same whether or not the email has an account', async () => {
    // Several addresses, registered-looking and not: the client never sees which, so the words
    // cannot differ, and the form makes no other request to find out.
    const texts = []
    for (const email of ['teacher@school.example', 'nobody-here@example.com', 'A@B.CO']) {
      render(<AuthPanel />)
      texts.push((await signIn(email, 'not-the-password')).textContent)
      expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
      expect(vi.mocked(fetch).mock.calls[0][0]).toBe('/api/users/login')
      cleanup()
    }
    expect(new Set(texts).size).toBe(1)
  })

  it('other refusals keep their own plain message, with no Create an account link', async () => {
    render(<AuthPanel emailEnabled={false} />)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({}, { status: 403 })))
    fireEvent.change(emailField(), { target: { value: 'amina@example.com' } })
    fireEvent.change(passwordField(), { target: { value: 'right password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    const alert = await screen.findByRole('alert')
    expect(alert.className).toBe('form-error')
    expect(alert.textContent).toMatch(/waiting for approval/i)
    expect(screen.queryByRole('button', { name: 'Create an account' })).toBeNull()
  })
})
