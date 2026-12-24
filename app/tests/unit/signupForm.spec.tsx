// @vitest-environment jsdom
/**
 * What a teacher is told when signing up (2026-10-19). On a site that sends email, a verification
 * link is on its way; on an email-less site (an offline school server) no link will ever arrive, so
 * the form must say BEFORE and AFTER signing up that a Site Administrator approves the account.
 * Since issue 672 the form is the Create an account tab of the sign-in box, so it is rendered there.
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

const SignupForm = ({ emailEnabled }: { emailEnabled: boolean }) => (
  <AuthPanel initialTab="create" emailEnabled={emailEnabled} />
)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const signUp = async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ doc: { id: 7 } })))
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Amina' } })
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'amina@example.com' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create an account' }))
  return screen.findByRole('status')
}

describe('sign-up with emailed confirmation', () => {
  it('explains the link and gives a way forward if the email does not arrive', async () => {
    render(<SignupForm emailEnabled />)
    const note = screen.getByText(/email you a link to confirm your account/i)
    expect(note.tagName).toBe('P')
    expect(document.querySelectorAll('.login-form .login-note')).toHaveLength(1)
    expect(note.textContent).toBe(
      'After you sign up, we will email you a link to confirm your account. Open it before signing in.',
    )
    const done = await signUp()
    expect(done.textContent).toMatch(/send a verification link to amina@example\.com/i)
    expect(done.textContent).toContain(
      'No email? Ask your Site Administrator to approve your account.',
    )
  })
})

describe('sign-up with administrator approval', () => {
  it('explains administrator approval before the teacher signs up', () => {
    render(<SignupForm emailEnabled={false} />)
    const first = screen.getByText(
      "After you sign up, your school's Site Administrator approves your account.",
    )
    const second = screen.getByText(
      'Use an email address you will remember. You will need it to sign in.',
    )
    expect(first.tagName).toBe('P')
    expect(second.tagName).toBe('P')
  })

  it('confirms the account and names who approves it, never an email that cannot arrive', async () => {
    render(<SignupForm emailEnabled={false} />)
    const done = await signUp()
    expect(done.textContent).toMatch(/Account created for amina@example\.com/i)
    // Only the finished part is green; what still has to happen is not.
    expect(done.querySelector('.inline-success')?.textContent).toBe(
      'Account created for amina@example.com.',
    )
    expect(done.textContent).toMatch(/Site Administrator needs to approve it/i)
    expect(done.textContent).toContain('Let them know you have signed up.')
    expect(done.textContent).not.toMatch(/emailed|verification link|inbox/i)
  })
})

describe('an email that may already have an account', () => {
  it('switches to the Sign in tab with the email kept, rather than linking to another page', async () => {
    render(<SignupForm emailEnabled />)
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { errors: [{ message: 'A user with the given email is already registered.' }] },
            { status: 400 },
          ),
        ),
    )
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Amina' } })
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'amina@example.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create an account' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/may already exist/i)
    expect(alert.querySelector('a')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'try signing in instead' }))
    expect(screen.getByRole('tab', { name: 'Sign in' }).getAttribute('aria-selected')).toBe('true')
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('amina@example.com')
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('')
  })
})
