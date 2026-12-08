/**
 * The message matrix §7 locks in for BOTH consumers of the `beforeLogin` seam.
 *
 * ⚑ THE POINT IS THAT THERE ARE TWO CONSUMERS. `beforeLogin` runs in `login` AND, inline, in
 * `resetPassword` — so adding `AccountDisabledError` changed the failure vocabulary of two forms, and
 * review round 6 caught the plan updating only one of them. Both are asserted here, in one file, so
 * the pair stays visible.
 *
 * ⚑ AND THE ASSERTIONS ARE ABOUT DISAMBIGUATION, not copy. Two of the three login outcomes are HTTP
 * 403, which is exactly why all three are pinned: a regression that collapsed them would still return
 * the right status and still render a plausible sentence. What must not happen is a disabled user
 * being sent to look for a verification email that does not exist, or a user with a good reset link
 * being told it is broken.
 *
 * No DOM: both branches are pure functions of (code, status), which is why they were extracted from
 * inside `setError`.
 */
import { describe, it, expect } from 'vitest'

import { ACCOUNT_DISABLED_CODE } from '../../src/errors/AccountDisabled'
import {
  SIGN_IN_ERROR,
  SIGN_IN_FAILED,
  signInErrorMessage,
} from '../../src/app/(frontend)/login/LoginForm'
import { resetErrorMessage } from '../../src/app/(frontend)/reset-password/ResetPasswordForm'

describe('login — all three outcomes', () => {
  it('a DISABLED account with correct credentials names the reason', () => {
    // 403 + the code. Before the code existed this fell into the verification branch below.
    expect(signInErrorMessage(ACCOUNT_DISABLED_CODE, 403)).toMatch(/disabled/i)
    expect(signInErrorMessage(ACCOUNT_DISABLED_CODE, 403)).toMatch(/administrator/i)
  })

  it('an UNVERIFIED account still gets the verification message', () => {
    // 403 with no code — the original meaning of this status on the login op.
    expect(signInErrorMessage(undefined, 403)).toMatch(/verified/i)
  })

  it('on a site WITHOUT email, an unverified account is sent to its administrator, not a mailbox', () => {
    // No SMTP (an offline school server): no link was ever emailed, so naming one strands the user.
    const msg = signInErrorMessage(undefined, 403, false)
    expect(msg).toMatch(/waiting for approval/i)
    expect(msg).toMatch(/Site Administrator/)
    expect(msg).not.toMatch(/email/i)
    // A disabled account is still named as disabled, whatever the site's email.
    expect(signInErrorMessage(ACCOUNT_DISABLED_CODE, 403, false)).toMatch(/disabled/i)
  })

  it('BAD CREDENTIALS get the kind generic message (issue 672)', () => {
    // 401. Deliberately generic: it must not reveal whether the address is registered. The form
    // shows it with "Check them and try again" and a way to Create an account.
    const msg = signInErrorMessage(undefined, 401)
    expect(msg).toBe('We couldn’t sign you in with that email and password.')
    expect(msg).toBe(SIGN_IN_FAILED)
    expect(msg).not.toMatch(/disabled|verified/i)
    // Without email too: the words never depend on the site, or on anything about the account.
    expect(signInErrorMessage(undefined, 401, false)).toBe(SIGN_IN_FAILED)
  })

  it('throttling and capacity exhaustion ask the user to retry without blaming their password', () => {
    for (const status of [429, 503]) {
      const msg = signInErrorMessage(undefined, status)
      expect(msg).toMatch(/busy.*try again/i)
      expect(msg).not.toMatch(/invalid|password/i)
    }
  })

  it('the disabled branch wins over the status branch, not the other way round', () => {
    // Order matters: both conditions are true for a disabled account, and checking status first
    // would silently produce the verification message.
    expect(signInErrorMessage(ACCOUNT_DISABLED_CODE, 403)).not.toMatch(/verified/i)
  })

  it('an unknown code falls back rather than showing something empty', () => {
    expect(signInErrorMessage('SOME_FUTURE_CODE', 401)).toBe(SIGN_IN_FAILED)
  })

  it('a server failure is not blamed on the credentials, and offers no new account', () => {
    // Only 401 means "these credentials were not accepted". A 500 or a proxy's 502 says nothing about
    // them, so it must not send an existing teacher to recheck a good password or create an account.
    for (const status of [400, 404, 500, 502, 504]) {
      expect(signInErrorMessage(undefined, status), `${status}`).toBe(SIGN_IN_ERROR)
      expect(signInErrorMessage('SOME_FUTURE_CODE', status, false), `${status}`).toBe(SIGN_IN_ERROR)
    }
    expect(SIGN_IN_ERROR).not.toMatch(/password|account/i)
  })
})

describe('reset-password — both outcomes', () => {
  it('a valid token on a DISABLED account names the reason', () => {
    expect(resetErrorMessage(ACCOUNT_DISABLED_CODE)).toMatch(/disabled/i)
  })

  it('an invalid or expired token keeps the generic expiry message', () => {
    // The direction that matters in reverse: a bogus token must NOT learn that any account is
    // disabled, so the absence of the code has to fall through to the generic string.
    const msg = resetErrorMessage(undefined)
    expect(msg).toMatch(/invalid or has expired/i)
    expect(msg).not.toMatch(/disabled/i)
  })
})
