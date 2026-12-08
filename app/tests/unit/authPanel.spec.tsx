// @vitest-environment jsdom
/**
 * The sign-in box's two tabs, Sign in | Create an account (issue 672). A new teacher tried to sign
 * in before having an account and was told only "Invalid email or password"; now both choices are
 * tabs, and a failed sign-in points to Create an account without saying whether the email has one.
 */
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))

import { AuthPanel } from '@/app/(frontend)/login/AuthPanel'
import { SIGN_IN_ERROR, SIGN_IN_FAILED } from '@/app/(frontend)/login/LoginForm'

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

  it('each tab controls its own panel, and only the selected one is shown', () => {
    const { container } = render(<AuthPanel />)
    for (const name of ['Sign in', 'Create an account']) {
      const panel = container.querySelector(`#${tab(name).getAttribute('aria-controls')}`)!
      expect(panel.getAttribute('role'), name).toBe('tabpanel')
      expect(panel.getAttribute('aria-labelledby'), name).toBe(tab(name).id)
      expect((panel as HTMLElement).hidden, name).toBe(!selected(name))
    }
    expect(screen.getAllByLabelText('Email')).toHaveLength(1)
    fireEvent.click(tab('Create an account'))
    const create = container.querySelector(
      `#${tab('Create an account').getAttribute('aria-controls')}`,
    )
    expect((create as HTMLElement).hidden).toBe(false)
    expect(create!.contains(screen.getByLabelText('Display name'))).toBe(true)
    expect(screen.getAllByLabelText('Email')).toHaveLength(1)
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

  it('a server failure gets a plain retry message, with no Create an account link', async () => {
    for (const status of [500, 502, 400]) {
      render(<AuthPanel />)
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({}, { status })))
      fireEvent.change(emailField(), { target: { value: 'amina@example.com' } })
      fireEvent.change(passwordField(), { target: { value: 'right password' } })
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
      const alert = await screen.findByRole('alert')
      expect(alert.className, `${status}`).toBe('form-error')
      expect(alert.textContent, `${status}`).toBe(SIGN_IN_ERROR)
      expect(screen.queryByRole('button', { name: 'Create an account' }), `${status}`).toBeNull()
      cleanup()
    }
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

/** A fetch that answers only when told to, so a tab switch can happen while it is pending. */
const pending = () => {
  let answer!: (res: Response) => void
  vi.stubGlobal(
    'fetch',
    vi.fn().mockReturnValue(new Promise<Response>((resolve) => (answer = resolve))),
  )
  return (res: Response) => act(async () => answer(res))
}

const submitSignUp = () => {
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Amina' } })
  fireEvent.change(emailField(), { target: { value: 'amina@example.com' } })
  fireEvent.change(passwordField(), { target: { value: 'correct horse' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create an account' }))
}

describe('switching tabs while a request is pending keeps what it came to', () => {
  it('an account created meanwhile shows its instructions on coming back', async () => {
    for (const emailEnabled of [true, false]) {
      render(<AuthPanel initialTab="create" emailEnabled={emailEnabled} />)
      const answer = pending()
      submitSignUp()
      fireEvent.click(tab('Sign in'))
      fireEvent.change(emailField(), { target: { value: 'someone.else@example.com' } })
      await answer(Response.json({ doc: { id: 7 } }, { status: 201 }))
      fireEvent.click(tab('Create an account'))
      const done = screen.getByRole('status')
      // The address the account was made for, not whatever was typed on the other tab since.
      expect(done.textContent).toMatch(/amina@example\.com/)
      expect(done.textContent).toMatch(emailEnabled ? /verification link/ : /approve it/)
      expect(screen.queryByLabelText('Display name')).toBeNull()
      cleanup()
    }
  })

  it('shows a sign-up that is still pending as busy, not as a fresh form', async () => {
    render(<AuthPanel initialTab="create" />)
    const answer = pending()
    submitSignUp()
    fireEvent.click(tab('Sign in'))
    fireEvent.click(tab('Create an account'))
    expect(screen.getByRole('button', { name: 'Creating account…' })).toBeTruthy()
    await answer(Response.json({ doc: { id: 7 } }, { status: 201 }))
    expect(screen.getByRole('status').textContent).toMatch(/Account created/)
  })

  it('a sign-up refused meanwhile shows its error on coming back', async () => {
    render(<AuthPanel initialTab="create" />)
    const answer = pending()
    submitSignUp()
    fireEvent.click(tab('Sign in'))
    await answer(Response.json({ errors: [{ message: 'Too many.' }] }, { status: 429 }))
    fireEvent.click(tab('Create an account'))
    expect(screen.getByRole('alert').textContent).toBe('Too many.')
  })

  it('a sign-in refused meanwhile shows its message on coming back', async () => {
    render(<AuthPanel />)
    const answer = pending()
    fireEvent.change(emailField(), { target: { value: 'amina@example.com' } })
    fireEvent.change(passwordField(), { target: { value: 'wrong password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    fireEvent.click(tab('Create an account'))
    await answer(Response.json({}, { status: 401 }))
    fireEvent.click(tab('Sign in'))
    expect(screen.getByRole('alert').querySelector('strong')?.textContent).toBe(SIGN_IN_FAILED)
  })
})
