'use client'

import React, { useState } from 'react'

import { signInHref } from '@/lib/signInReturn'
import { CLASSROOM_MANAGER_HOP } from '@/lib/classroomManager'
import { CHOOSE_PASSWORD_PATH } from '@/lib/initialPassword'
import PasswordInput from '@/components/PasswordInput'
import { ACCOUNT_DISABLED_CODE, readErrorCode } from '@/errors/AccountDisabled'
import type { CodeSignInAnswer } from '@/lib/teacherSignInContract'
import { ChoosePasswordForm } from './ChoosePasswordForm'
import AuthSubmit, { submitDestination, type AuthDestination } from '@/components/AuthSubmit'

/**
 * Bad credentials (401). ⚑ THE SAME WORDS whether or not the email has an
 * account: the login endpoint answers both with the same 401, and this message must not become the
 * way to find out who is registered (issue 672, DECISIONS 2026-12-08). It still points a new teacher
 * to Create an account, because that is who tries to sign in before having one.
 */
export const SIGN_IN_FAILED = 'We couldn’t sign you in with that email and password.'

/** The request did not get an answer about the credentials: a network or server failure. */
export const SIGN_IN_ERROR = 'Sign-in failed — please try again.'

/**
 * Where a sign-in attempt stands. Held by `AuthPanel`, not here, so switching tabs while the request
 * is pending does not lose its result: this form unmounts, the request carries on, and the answer is
 * still here when the teacher comes back to Sign in.
 */
export type SignInStatus = { pending: AuthDestination | null; error: string | null }
export const SIGN_IN_IDLE: SignInStatus = { pending: null, error: null }

/**
 * Which failure the reader is looking at. A named function rather than a nested ternary inside
 * `setError`, so the three-way choice is readable and unit-testable without a DOM.
 */
export function signInErrorMessage(
  code: string | undefined,
  status: number,
  emailEnabled = false,
): string {
  if (code === ACCOUNT_DISABLED_CODE) return 'This account is disabled — contact an administrator.'
  // ⚑ 403 NO LONGER HAS ONE CAUSE, which is why the code is checked first. This branch used to read
  // "the login op's ONLY 403 is UnverifiedEmail (bad credentials and lockout are 401, the throttle
  // 429)" and map every 403 to the verification message. That was correct while it held — the
  // `signInDisabled` gate (D13a) added a SECOND 403 to the same operation, which would have sent a
  // disabled user hunting for a verification email that does not exist.
  //
  // Still never message TEXT: the copy is i18n and shifts with Payload upgrades, while `data.code`
  // is a contract this repo owns and pins (`tests/unit/accountDisabledContract.spec.ts`).
  if (status === 429 || status === 503)
    return 'Sign-in is busy — please wait a moment and try again.'
  if (status === 403) {
    return emailEnabled
      ? 'This account isn’t confirmed yet. Open the link in your email. No email? Ask your Site Administrator to approve your account.'
      : 'This account is waiting for approval. Ask your school’s Site Administrator to approve it, then sign in.'
  }
  // Only 401 is "these credentials were not accepted". Anything else (a 500, a proxy's 502) is the
  // server failing, so it must not ask the teacher to recheck their password or offer a new account.
  if (status === 401) return SIGN_IN_FAILED
  return SIGN_IN_ERROR
}

/**
 * The name on the account when the sign-in answer says the password was a valid sign-in code
 * (issue 982); null for an ordinary session.
 */
export function codeSignInName(body: unknown): string | null {
  const name = (body as Partial<CodeSignInAnswer> | null)?.firstSignIn?.name
  return typeof name === 'string' ? name : null
}

/**
 * Where the browser goes after a sign-in that started a session. Both are this site's own sign-in
 * page, which then redirects on the server: to the checked `next` path or to Classroom Navigator on
 * the host the browser used (`login/page.tsx`).
 */
export const afterSignInHref = (next: string, toClassroom: boolean): string =>
  toClassroom ? CLASSROOM_MANAGER_HOP : signInHref(next)

export function LoginForm({
  emailEnabled = false,
  next = '/',
  classroomEnabled = false,
  classroomRequested = false,
  initialEmail = '',
  onEmailChange,
  onCreateAccount,
  status,
  onStatus,
}: {
  emailEnabled?: boolean
  /** Where to go once signed in: a checked path of this site (`lib/signInReturn.ts`). */
  next?: string
  classroomEnabled?: boolean
  classroomRequested?: boolean
  /** The email typed on the other tab (`AuthPanel`), carried over. */
  initialEmail?: string
  onEmailChange: (email: string) => void
  /** Switches to the Create an account tab; offered in the failed-sign-in message. */
  onCreateAccount?: () => void
  status: SignInStatus
  onStatus: (status: SignInStatus) => void
}) {
  const [email, setEmail] = useState(initialEmail)
  const [password, setPassword] = useState('')
  // Set when the password was a valid sign-in code: the form becomes "Choose your password".
  const [codeStep, setCodeStep] = useState<{
    email: string
    code: string
    name: string
    destination: AuthDestination
  } | null>(null)
  const { pending, error } = status
  const busy = pending !== null

  const onSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (busy) return
    const destination = submitDestination(
      e,
      classroomEnabled,
      classroomRequested ? 'classroom' : undefined,
    )
    onStatus({ pending: destination, error: null })
    try {
      const res = await fetch('/api/users/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email, password }),
      })
      if (!res.ok) {
        // ⚑ 403 NO LONGER HAS ONE CAUSE. This branch used to read "the login op's ONLY 403 is
        // UnverifiedEmail (bad credentials and lockout are 401, the throttle 429)" and map every 403
        // to the verification message. That reasoning was correct while it held — and the
        // `signInDisabled` gate (D13a) broke it by adding a SECOND 403 to the same operation, which
        // would have sent a disabled user hunting for a verification email that does not exist.
        //
        // So: check the machine-readable code FIRST, then fall back to the old status rule. Still
        // never message text — the copy is i18n and shifts with Payload upgrades; `data.code` is a
        // contract this repo owns and pins (`tests/unit/accountDisabledContract.spec.ts`).
        onStatus({
          pending: null,
          error: signInErrorMessage(await readErrorCode(res), res.status, emailEnabled),
        })
        return
      }
      // A sign-in code started no session; the teacher chooses a password next.
      const answer = (await res.json().catch(() => null)) as {
        user?: { mustChangePassword?: boolean }
      } | null
      const name = codeSignInName(answer)
      if (name !== null) {
        setCodeStep({ email, code: password, name, destination })
        onStatus(SIGN_IN_IDLE)
        return
      }
      // ONE document navigation, not `router.replace('/')` + `router.refresh()` — that pair rendered
      // the catalogue TWICE, and dropping just the `refresh()` would land a logged-out header.
      // `replace`, not `assign`: keeps Back off /login. See DECISIONS.md 2026-08-03.
      const toClassroom = destination === 'classroom'
      // The shared session gate would send this account to a bare /choose-password.
      window.location.replace(
        toClassroom && answer?.user?.mustChangePassword === true
          ? `${CHOOSE_PASSWORD_PATH}?then=classroom`
          : afterSignInHref(next, toClassroom),
      )
    } catch {
      onStatus({ pending: null, error: SIGN_IN_ERROR })
    }
  }

  if (codeStep) return <ChoosePasswordForm {...codeStep} classroomEnabled={classroomEnabled} />

  return (
    <form className="login-form" method="post" onSubmit={onSubmit}>
      <label>
        Email
        <input
          type="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value)
            onEmailChange(e.target.value)
          }}
          required
          autoComplete="username"
          disabled={busy}
        />
      </label>
      <label>
        Password
        <PasswordInput
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          autoComplete="current-password"
          disabled={busy}
        />
      </label>
      {error === SIGN_IN_FAILED ? (
        <div className="login-failed" role="alert">
          <p>
            <strong>{SIGN_IN_FAILED}</strong> Check them and try again.
          </p>
          {onCreateAccount && (
            <p>
              New here?{' '}
              <span className="auth-switch-line">
                <button
                  type="button"
                  className="link-button link-button--touch"
                  onClick={onCreateAccount}
                >
                  Create an account
                </button>
                .
              </span>
            </p>
          )}
        </div>
      ) : (
        error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )
      )}
      <AuthSubmit
        classroomEnabled={classroomEnabled}
        pending={pending}
        prompt="Sign in and go to:"
        label="Sign in"
        busyLabel="Signing in…"
      />
    </form>
  )
}
