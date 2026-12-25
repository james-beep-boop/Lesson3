'use client'

import { useState, type FormEvent } from 'react'
import { COPIED_SCHOOL_CODE_MISSING } from '@/lib/aresSchoolCode'
import { responseErrorMessage } from '@/lib/wireError'
import { LoginForm, SIGN_IN_IDLE } from '../../(frontend)/login/LoginForm'
import styles from './copiedServer.module.css'

const JSON_HEADERS = { 'Content-Type': 'application/json' }

export function CopiedServerActions({
  path,
  schoolName,
  hasSchoolCode,
  decision,
  session,
}: {
  path: string
  schoolName: string
  hasSchoolCode: boolean
  decision: string
  session: 'siteAdmin' | 'teacher' | 'signedOut'
}) {
  const [showSignIn, setShowSignIn] = useState(false)
  const [showCode, setShowCode] = useState(false)
  const [email, setEmail] = useState('')
  const [signIn, setSignIn] = useState(SIGN_IN_IDLE)
  const [busy, setBusy] = useState<'keep' | 'start-fresh' | 'logout' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const locked = busy !== null || signIn.pending !== null

  const resolve = async (
    action: 'keep' | 'start-fresh' | 'logout',
    code?: FormDataEntryValue | null,
  ) => {
    setError(null)
    setBusy(action)
    try {
      const response = await fetch(
        action === 'logout' ? '/api/users/logout' : `/api/copied-server/${action}`,
        {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({ decision, schoolCode: code }),
        },
      )
      if (response.ok) {
        window.location.replace(action === 'logout' ? path : action === 'keep' ? '/' : '/login')
      } else if (action === 'start-fresh' && [400, 429].includes(response.status)) {
        setError(
          await responseErrorMessage(
            response,
            'The server could not finish. Reload this page and try again.',
          ),
        )
      } else if (response.status === 503 && action === 'start-fresh') {
        setError('The backup did not finish. Check that backups are set up and try again.')
      } else if (response.status === 409) {
        setError(
          'The server is busy or the school details changed. Wait a moment, then reload this page.',
        )
      } else {
        setError('The server could not finish. Reload this page and try again.')
      }
    } catch {
      setError('Could not reach the server. Reload this page to check what happened.')
    } finally {
      setBusy(null)
    }
  }
  const startFresh = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void resolve('start-fresh', new FormData(event.currentTarget).get('schoolCode'))
  }

  return (
    <>
      <section className={styles.option} aria-labelledby="keep-school-heading">
        <h2 id="keep-school-heading">Yes, this is {schoolName}. Keep everything</h2>
        <p>A Site administrator from this school must sign in to keep its records.</p>
        {session === 'siteAdmin' && (
          <button
            type="button"
            className="btn btn--primary"
            disabled={locked}
            onClick={() => void resolve('keep')}
          >
            Keep everything
          </button>
        )}
        {session === 'teacher' && (
          <button
            type="button"
            className="btn"
            disabled={locked}
            onClick={() => void resolve('logout')}
          >
            Sign out to switch accounts
          </button>
        )}
        {session === 'signedOut' &&
          (showSignIn ? (
            <LoginForm
              next={path}
              initialEmail={email}
              onEmailChange={setEmail}
              status={signIn}
              onStatus={setSignIn}
            />
          ) : (
            <button
              type="button"
              className="btn btn--primary"
              disabled={locked}
              onClick={() => setShowSignIn(true)}
            >
              Sign in
            </button>
          ))}
      </section>
      <section className={styles.option} aria-labelledby="different-school-heading">
        <h2 id="different-school-heading">No, this is a different school. Start fresh</h2>
        <p>
          The server will take a backup first. Then it will remove this school’s accounts, changes
          to teaching materials, drafts, discussions and messages. It will keep the ARES teaching
          materials.
        </p>
        {hasSchoolCode ? (
          showCode ? (
            <form method="post" className="login-form" onSubmit={startFresh}>
              <label>
                Type this school&apos;s ARES school code (for example ARES-S0035).
                <input
                  name="schoolCode"
                  aria-describedby="school-code-help"
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={24}
                  required
                  disabled={locked}
                />
              </label>
              <p id="school-code-help">
                You can find it in the ARES school list or on the school&apos;s ARES server.
              </p>
              <button
                type="submit"
                className="btn"
                disabled={locked}
                aria-busy={busy === 'start-fresh'}
              >
                {busy === 'start-fresh' ? 'Taking a backup…' : 'Back up and start fresh'}
              </button>
            </form>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={locked}
              onClick={() => setShowCode(true)}
            >
              Start fresh
            </button>
          )
        ) : (
          <p>{COPIED_SCHOOL_CODE_MISSING}</p>
        )}
      </section>
      {error && (
        <p className={`inline-error ${styles.error}`} role="alert">
          {error}
        </p>
      )}
    </>
  )
}
