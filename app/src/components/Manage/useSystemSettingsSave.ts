'use client'

import { useRef, useState } from 'react'
import { useConfig } from '@payloadcms/ui'

import { apiBaseFrom } from '../../lib/apiBase'
import { passwordFailureMessage } from '../../lib/wireError'

/** What a Manage panel says when a rate limiter refuses a password prompt. */
const TOO_MANY_ATTEMPTS_MESSAGE = 'Too many attempts. Wait before trying again.'
const UNCONFIRMED_MESSAGE =
  'We could not confirm the Save. Reload to see the current settings before trying again.'

/**
 * A failure's reason without its retry instruction ("Please try again.", "— please try again
 * shortly."): after a 409 or a server fault Save stays disabled, so reloading is the only next step.
 */
const withoutRetry = (message: string): string =>
  message
    .replace(/(?:^|[.!?]\s+|\s*[—–-]\s*)(?:please\s+)?try again\b[^.!?]*[.!?]?\s*$/i, '')
    .replace(/[\s.!?,;:—–-]+$/, '') || 'The settings were not saved'

/**
 * How a failed save reads on every Manage → System panel. After a 409 or a server fault Save stays
 * disabled until a reload, so the message must say to reload whatever the body held (an empty or HTML
 * 409 reads as a server fault, and "try again" would mislead).
 */
const settingsFailure = (status: number, body: unknown): SaveFailure => {
  // A wrong password is the server's own 401 message; every other 401 means signed out.
  const fallback =
    status === 409
      ? 'Settings changed since you loaded them. Reload before saving.'
      : status === 429
        ? TOO_MANY_ATTEMPTS_MESSAGE
        : "Couldn't save the settings. Please try again."
  // A rate limiter's page is not a server fault: keep the wait guidance when it can't be read.
  const message = passwordFailureMessage(status, status === 429 ? (body ?? {}) : body, fallback)
  if (status !== 409 && status < 500) return { message, needsReload: false }
  return {
    needsReload: true,
    message: /reload/i.test(message)
      ? message
      : status === 409
        ? fallback
        : `${withoutRetry(message)}. Reload the settings before saving again.`,
  }
}

type SaveFailure = { message: string; needsReload: boolean }

/**
 * The one request behind every Manage → System change: POST `{changes, password, expectedUpdatedAt}`
 * to `/globals/system-settings/save`. It owns busy, the reload state, the error and the wording of a
 * failure. It takes the password as an argument for that one call and stores nothing; the prompt
 * clears its own copy once the call settles, whatever the outcome (`PasswordConfirmModal`). `onSaved`
 * gets the successful response and reads it as it needs; a throw there counts as an unconfirmed save.
 */
export function useSystemSettingsSave({
  onSaved,
}: {
  onSaved: (response: Response) => void | Promise<void>
}) {
  const { config } = useConfig()
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [needsReload, setNeedsReload] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (
    { changes, expectedUpdatedAt }: { changes: object; expectedUpdatedAt: string },
    password: string,
  ) => {
    if (inFlight.current || needsReload) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(`${apiBaseFrom(config)}/globals/system-settings/save`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ changes, password, expectedUpdatedAt }),
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => undefined)
        const outcome = settingsFailure(response.status, body)
        if (outcome.needsReload) setNeedsReload(true)
        setError(outcome.message)
        return
      }
      await onSaved(response)
    } catch {
      setNeedsReload(true)
      setError(UNCONFIRMED_MESSAGE)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return { save, busy, needsReload, error, clearError: () => setError(null) }
}
