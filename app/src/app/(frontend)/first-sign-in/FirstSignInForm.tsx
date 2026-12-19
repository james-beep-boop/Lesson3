'use client'

import React, { useState } from 'react'
import PasswordInput from '@/components/PasswordInput'
import {
  CODE_AS_PASSWORD,
  FIRST_SIGN_IN_FAILURE,
  MAX_TEACHER_NAME_LENGTH,
  passwordIsSignInCode,
} from '@/lib/teacherSignInContract'
import { TEACHING_PATH } from '@/lib/teachingGrid'

export function FirstSignInForm() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(event.currentTarget))
    if (passwordIsSignInCode(String(data.password ?? ''), String(data.code ?? ''))) {
      setError(CODE_AS_PASSWORD)
      return
    }
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/users/first-sign-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
      if (response.ok) window.location.replace(`${TEACHING_PATH}?first=1`)
      else if (response.status === 400) setError(FIRST_SIGN_IN_FAILURE)
      else setError('Could not sign in. Please wait and try again.')
    } catch {
      setError('Could not sign in. Please wait and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="login-form" onSubmit={submit}>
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
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn btn--primary" disabled={busy} aria-busy={busy}>
        {busy ? 'Signing in…' : 'Confirm'}
      </button>
    </form>
  )
}
