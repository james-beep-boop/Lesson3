'use client'

import React, { useState } from 'react'
import PasswordInput from '@/components/PasswordInput'
import {
  CHOOSE_PASSWORD_ENDPOINT,
  INITIAL_PASSWORD_ERROR,
  MAX_PASSWORD_LENGTH,
  PASSWORDS_DIFFER,
  isValidInitialPassword,
} from '@/lib/initialPassword'
import { caughtErrorMessage, responseErrorMessage } from '@/lib/wireError'
import AuthSubmit, { submitDestination, type AuthDestination } from '@/components/AuthSubmit'
import { CLASSROOM_MANAGER_HOP } from '@/lib/classroomManager'

export function InitialPasswordForm({
  email,
  classroomEnabled = false,
  classroomRequested = false,
}: {
  email: string
  classroomEnabled?: boolean
  classroomRequested?: boolean
}) {
  const [pending, setPending] = useState<AuthDestination | null>(null)
  const [signingOut, setSigningOut] = useState(false)
  const busy = pending !== null || signingOut
  const [error, setError] = useState('')

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const password = String(data.get('password') ?? '')
    const confirmPassword = String(data.get('confirmPassword') ?? '')
    if (!isValidInitialPassword(password)) {
      setError(INITIAL_PASSWORD_ERROR)
      return
    }
    if (password !== confirmPassword) {
      setError(PASSWORDS_DIFFER)
      return
    }
    const destination = submitDestination(
      event,
      classroomEnabled,
      classroomRequested ? 'classroom' : undefined,
    )
    setPending(destination)
    setError('')
    try {
      const response = await fetch(`/api/users${CHOOSE_PASSWORD_ENDPOINT}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, confirmPassword }),
      })
      if (response.ok) {
        window.location.replace(destination === 'classroom' ? CLASSROOM_MANAGER_HOP : '/login')
        return
      }
      setError(
        await responseErrorMessage(response, 'Could not save your password. Please try again.'),
      )
    } catch (caught) {
      setError(caughtErrorMessage(caught, 'Could not save your password. Please try again.'))
    }
    setPending(null)
  }

  async function signOut() {
    setSigningOut(true)
    setError('')
    try {
      const response = await fetch('/api/users/logout', { method: 'POST' })
      if (response.ok || response.status === 400 || response.status === 401) {
        window.location.replace('/login')
        return
      }
      setError(await responseErrorMessage(response, 'Could not sign out. Please try again.'))
    } catch (caught) {
      setError(caughtErrorMessage(caught, 'Could not sign out. Please try again.'))
    }
    setSigningOut(false)
  }

  return (
    <form className="login-form" method="post" onSubmit={save}>
      <h1 className="login-title">Choose your password</h1>
      <p className="login-subtitle">
        Choose a different password with at least 8 characters. You will use it to sign in from now
        on.
      </p>
      <input type="email" name="username" value={email} autoComplete="username" readOnly hidden />
      <label>
        New password
        <PasswordInput
          name="password"
          autoComplete="new-password"
          minLength={8}
          maxLength={MAX_PASSWORD_LENGTH}
          required
          disabled={busy}
        />
      </label>
      <label>
        Confirm password
        <PasswordInput
          name="confirmPassword"
          autoComplete="new-password"
          minLength={8}
          maxLength={MAX_PASSWORD_LENGTH}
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
        disabled={busy}
        prompt="Confirm and go to:"
        label="Save password"
        busyLabel="Working…"
      />
      <button type="button" className="btn" onClick={() => void signOut()} disabled={busy}>
        Sign out
      </button>
    </form>
  )
}
