'use client'

import { useRef, useState } from 'react'
import { useConfig } from '@payloadcms/ui'

import { apiBaseFrom } from '../../lib/apiBase'

/** What a Manage panel says when a rate limiter refuses a password prompt. Shared so the wording agrees. */
export const TOO_MANY_ATTEMPTS_MESSAGE = 'Too many attempts. Wait before trying again.'

/** The message for a failed Save, and whether Save must wait for a reload before it can be tried again. */
export type SaveFailure = { message: string; needsReload: boolean }

/**
 * The one request behind every Manage → System change: POST `{changes, password, expectedUpdatedAt}`
 * to `/globals/system-settings/save`. It owns busy, the reload state and the error. It takes the password
 * as an argument for that one call and stores nothing; the prompt clears its own copy once the call
 * settles, whatever the outcome (`PasswordConfirmModal`). Each panel
 * words its own failures (`failure`) and its own lost-connection message (`unconfirmed`), because the
 * panels' copy differs. `onSaved` gets the successful response and reads it as it needs; a throw there
 * counts as an unconfirmed save.
 */
export function useSystemSettingsSave({
  failure,
  unconfirmed,
  onSaved,
}: {
  failure: (status: number, body: unknown) => SaveFailure
  unconfirmed: string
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
        const outcome = failure(response.status, body)
        if (outcome.needsReload) setNeedsReload(true)
        setError(outcome.message)
        return
      }
      await onSaved(response)
    } catch {
      setNeedsReload(true)
      setError(unconfirmed)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return { save, busy, needsReload, error, clearError: () => setError(null) }
}
