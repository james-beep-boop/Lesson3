'use client'

import React, { useState } from 'react'

import PasswordInput from '@/components/PasswordInput'
import { ARES_SCHOOL_CODE_HINT, normalizeAresSchoolCode } from '@/lib/aresSchoolCode'
import { EMAIL_ADDRESS_HINT, parseRecipientEmail } from '@/lib/emailAddress'
import { linkIsLoopback } from '@/lib/emailLinkBase'
import { MAX_SCHOOL_NAME_LENGTH } from '@/lib/schoolName'
import { normalizeSchoolAddress } from '@/lib/schoolAddress'

import styles from './schoolSetup.module.css'

/** The two kinds of school (issue 897). The choice decides which internet features appear. */
const SCHOOL_KINDS = [
  {
    online: false,
    title: 'Offline school setup',
    detail: 'No internet at the school, or only now and then',
  },
  {
    online: true,
    title: 'Online school setup',
    detail: 'The school has its own internet connection',
  },
] as const

/**
 * The server's reason for a 400: the plain sentences of `parseSetupBody`, or Payload's field
 * message. Other answers keep the general sentence, so no internal detail reaches the page.
 */
async function serverMessage(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as { errors?: { message?: unknown }[] }
    const message = body.errors?.[0]?.message
    return typeof message === 'string' && message.trim() && message.length <= 200
      ? message.trim()
      : null
  } catch {
    return null
  }
}

export function SchoolSetupForm() {
  // Asked first, before anything else; null until the technician taps one of the two buttons.
  const [online, setOnline] = useState<boolean | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [emailError, setEmailError] = useState(false)
  const validCode = normalizeAresSchoolCode(code)

  const onSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    setEmailError(false)
    const details = Object.fromEntries(new FormData(event.currentTarget))
    if (online === null) return
    if (!validCode) {
      setError(ARES_SCHOOL_CODE_HINT)
      return
    }
    // The browser accepts `name@school`; the server's check does not (Mark's v1.26 test).
    if (!parseRecipientEmail(details.email)) {
      setEmailError(true)
      return
    }
    if (details.password !== details.passwordAgain) {
      setError('Passwords do not match.')
      return
    }

    const origin = normalizeSchoolAddress(window.location.origin)
    const schoolAddress = origin && !linkIsLoopback(origin) ? origin : null

    setBusy(true)
    try {
      const response = await fetch('/api/users/first-register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        // The address this page is open at becomes the school address for teachers (issue 979),
        // unless it is a loopback one; the server checks it again.
        body: JSON.stringify({
          ...details,
          onlineSchool: online,
          ...(schoolAddress ? { schoolAddress } : {}),
        }),
      })
      if (response.ok) {
        window.location.replace('/setup')
        return
      }
      if (response.status === 403) {
        setError('This school is already set up. Reload this page to sign in.')
      } else {
        setError(
          (response.status === 400 && (await serverMessage(response))) ||
            'Could not set up the school. Check the details and try again.',
        )
      }
    } catch {
      setError('Could not reach the server. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={styles.setup} aria-labelledby="school-setup-heading">
      <h1 id="school-setup-heading" className="title-accent">
        Set up this school
      </h1>
      <p className={styles.lead}>
        This server is new. Fill this in once to set it up, on a phone or a computer. The steps take
        about 15 minutes. After that, if the lesson plans and presentations are not already in their
        final form, the server needs one to three hours to produce them. The server can be used
        during this background process.
      </p>
      {online === null && (
        <div className={styles.kinds}>
          {SCHOOL_KINDS.map((kind) => (
            <button
              key={kind.title}
              type="button"
              className={styles.kind}
              onClick={() => setOnline(kind.online)}
            >
              <strong>{kind.title}</strong>
              <span>{kind.detail}</span>
            </button>
          ))}
        </div>
      )}
      {/* Hidden, not removed, while the two choices show: Change keeps what was typed. */}
      <form className="login-form" method="post" onSubmit={onSubmit} hidden={online === null}>
        {online !== null && (
          <p className={styles.chosen}>
            {SCHOOL_KINDS.find((kind) => kind.online === online)?.title} ·{' '}
            <button
              type="button"
              className="link-button"
              disabled={busy}
              onClick={() => setOnline(null)}
            >
              Change
            </button>
          </p>
        )}
        <section className={styles.card} aria-labelledby="school-details-heading">
          <h2 id="school-details-heading">The school</h2>
          <div>
            <label htmlFor="setup-school-name">School name</label>
            <input
              id="setup-school-name"
              name="schoolName"
              autoComplete="organization"
              aria-describedby="setup-school-name-help"
              maxLength={MAX_SCHOOL_NAME_LENGTH}
              required
              disabled={busy}
            />
            <span id="setup-school-name-help">
              Shown on sign-in, in the account menu and under main page headings.
            </span>
          </div>
          <div>
            <label htmlFor="setup-school-code">ARES school code</label>
            <input
              id="setup-school-code"
              name="aresSchoolCode"
              placeholder="ARES-S0035"
              autoCapitalize="characters"
              spellCheck={false}
              aria-describedby="setup-code-help"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              required
              disabled={busy}
            />
            <span id="setup-code-help" role="status">
              {validCode
                ? `✓ Looks right (ARES-S and ${validCode.length - 6} numbers)`
                : ARES_SCHOOL_CODE_HINT}
            </span>
          </div>
        </section>
        <section className={styles.card} aria-labelledby="setup-admin-heading">
          <h2 id="setup-admin-heading">You, the first Site administrator</h2>
          <div>
            <label htmlFor="setup-admin-name">Your name</label>
            <input id="setup-admin-name" name="name" autoComplete="name" required disabled={busy} />
          </div>
          <div>
            <label htmlFor="setup-admin-email">Email address</label>
            <input
              id="setup-admin-email"
              name="email"
              type="email"
              autoComplete="username"
              aria-describedby={
                emailError ? 'setup-email-error setup-email-help' : 'setup-email-help'
              }
              aria-invalid={emailError || undefined}
              required
              disabled={busy}
            />
            {emailError && (
              <span id="setup-email-error" className="inline-error" role="alert">
                {EMAIL_ADDRESS_HINT}
              </span>
            )}
            <span id="setup-email-help">This is your sign-in name. No email is sent.</span>
          </div>
          <div>
            <label htmlFor="setup-password">Password</label>
            <PasswordInput
              id="setup-password"
              name="password"
              required
              minLength={8}
              maxLength={1024}
              autoComplete="new-password"
              disabled={busy}
            />
          </div>
          <div>
            <label htmlFor="setup-password-again">Password again</label>
            <PasswordInput
              id="setup-password-again"
              name="passwordAgain"
              required
              minLength={8}
              maxLength={1024}
              autoComplete="new-password"
              disabled={busy}
            />
          </div>
        </section>
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary" disabled={busy} aria-busy={busy}>
          {busy ? 'Setting up this school…' : 'Set up this school'}
        </button>
      </form>
    </section>
  )
}
