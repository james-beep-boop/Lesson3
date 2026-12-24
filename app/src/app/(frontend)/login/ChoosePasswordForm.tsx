'use client'

/**
 * Step 2 of signing in with a sign-in code on the sign-in page (issue 982). Step 1 checked the code
 * as a temporary password and started no session; this form redeems the same code through
 * `POST /api/users/first-sign-in`, which checks it again, sets the name and password and signs in.
 */
import React, { useState } from 'react'

import PasswordInput from '@/components/PasswordInput'
import { PASSWORDS_DIFFER } from '@/lib/initialPassword'
import {
  CODE_AS_PASSWORD,
  FIRST_SIGN_IN_FAILURE,
  MAX_TEACHER_NAME_LENGTH,
  passwordIsSignInCode,
} from '@/lib/teacherSignInContract'
import { firstSignInTeachingHref } from '@/lib/teachingGrid'
import AuthSubmit, { submitDestination, type AuthDestination } from '@/components/AuthSubmit'

const TRY_AGAIN = 'Could not sign in. Please wait and try again.'

export function ChoosePasswordForm({
  email,
  code,
  name,
  classroomEnabled = false,
  destination: preferredDestination,
}: {
  email: string
  code: string
  /** The name on the account, filled in and editable. */
  name: string
  classroomEnabled?: boolean
  destination?: AuthDestination
}) {
  const [pending, setPending] = useState<AuthDestination | null>(null)
  const busy = pending !== null
  const [error, setError] = useState('')

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const password = String(data.get('password') ?? '')
    if (password !== String(data.get('passwordAgain') ?? '')) {
      setError(PASSWORDS_DIFFER)
      return
    }
    if (passwordIsSignInCode(password, code)) {
      setError(CODE_AS_PASSWORD)
      return
    }
    const destination = submitDestination(event, classroomEnabled, preferredDestination)
    setPending(destination)
    setError('')
    try {
      const response = await fetch('/api/users/first-sign-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: String(data.get('name') ?? ''), email, code, password }),
      })
      if (response.ok) {
        window.location.replace(firstSignInTeachingHref(destination === 'classroom'))
        return
      }
      setError(response.status === 400 ? FIRST_SIGN_IN_FAILURE : TRY_AGAIN)
    } catch {
      setError(TRY_AGAIN)
    }
    setPending(null)
  }

  return (
    <form className="login-form" method="post" onSubmit={submit}>
      <h2 className="login-title">Choose your password</h2>
      <p className="login-subtitle">
        Your code worked. Choose your own password with at least 8 characters, not your code. You
        will use it to sign in from now on.
      </p>
      {/* Lets a password manager save the new password under this email. */}
      <input type="email" name="username" value={email} autoComplete="username" readOnly hidden />
      <label>
        Your name
        <input
          name="name"
          defaultValue={name}
          autoComplete="name"
          maxLength={MAX_TEACHER_NAME_LENGTH}
          required
          disabled={busy}
        />
      </label>
      <label>
        New password
        <PasswordInput
          name="password"
          autoComplete="new-password"
          minLength={8}
          required
          disabled={busy}
        />
      </label>
      <label>
        Confirm password
        <PasswordInput
          name="passwordAgain"
          autoComplete="new-password"
          minLength={8}
          required
          disabled={busy}
        />
      </label>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <AuthSubmit
        classroomEnabled={classroomEnabled}
        pending={pending}
        prompt="Confirm and go to:"
        label="Save and sign in"
        busyLabel="Saving…"
      />
    </form>
  )
}
