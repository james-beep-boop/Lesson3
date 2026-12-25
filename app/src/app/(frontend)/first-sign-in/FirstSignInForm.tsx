'use client'

import React, { useState } from 'react'
import PasswordInput from '@/components/PasswordInput'
import {
  CODE_AS_PASSWORD,
  FIRST_SIGN_IN_FAILURE,
  MAX_TEACHER_NAME_LENGTH,
  passwordIsSignInCode,
} from '@/lib/teacherSignInContract'
import { firstSignInTeachingHref } from '@/lib/teachingGrid'
import AuthSubmit, { submitDestination, type AuthDestination } from '@/components/AuthSubmit'

export function FirstSignInForm({ classroomEnabled = false }: { classroomEnabled?: boolean }) {
  const [pending, setPending] = useState<AuthDestination | null>(null)
  const busy = pending !== null
  const [error, setError] = useState('')

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = Object.fromEntries(new FormData(event.currentTarget))
    if (passwordIsSignInCode(String(data.password ?? ''), String(data.code ?? ''))) {
      setError(CODE_AS_PASSWORD)
      return
    }
    const destination = submitDestination(event, classroomEnabled)
    setPending(destination)
    setError('')
    try {
      const response = await fetch('/api/users/first-sign-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
      if (response.ok) {
        window.location.replace(firstSignInTeachingHref(destination === 'classroom'))
        return
      }
      setError(
        response.status === 400
          ? FIRST_SIGN_IN_FAILURE
          : 'Could not sign in. Please wait and try again.',
      )
    } catch {
      setError('Could not sign in. Please wait and try again.')
    }
    setPending(null)
  }

  return (
    <form className="login-form" method="post" onSubmit={submit}>
      <label>
        Name
        <input
          name="name"
          autoComplete="name"
          maxLength={MAX_TEACHER_NAME_LENGTH}
          required
          disabled={busy}
        />
      </label>
      <label>
        Email
        <input
          name="email"
          type="email"
          autoComplete="email"
          maxLength={254}
          required
          disabled={busy}
        />
      </label>
      <label>
        Code
        <input
          name="code"
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="XXXX-XXXX"
          required
          disabled={busy}
        />
      </label>
      <label>
        Password
        <PasswordInput
          name="password"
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
        label="Confirm"
        busyLabel="Signing in…"
      />
    </form>
  )
}
