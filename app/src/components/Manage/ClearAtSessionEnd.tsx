'use client'

/**
 * Takes Manage off the screen when the sign-in ends (SPEC §13: school computers are shared, and an
 * open Manage can show people's details, a password reset link or the backup recovery sheet), and
 * offers "Stay signed in" a minute before (David, 2026-12-22).
 *
 * Payload did both while Manage was its dashboard. `IdleLogout` still does it for the editors, but it
 * needs Payload's admin auth provider, which a frontend page does not have.
 *
 * At the deadline the page is hidden at once, and the server is asked: ARES Classroom Manager, or
 * another tab, may have renewed the shared sign-in. If this same person is still signed in the page
 * comes back as it was, typed text included. Any other answer, or none, removes it.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { sessionEndingAfter } from '@/components/IdleLogout/expiryLogoutGuard'
import Modal from '@/components/Modal'
import { API_BASE } from '@/lib/apiBase'
import { signInHref } from '@/lib/signInReturn'

/**
 * The repeated check. Browsers pause timers in hidden and sleeping tabs, so the poll catches up after
 * them; the wake-up timer below is what makes the reminder and the hiding land on time.
 */
export const CHECK_INTERVAL_MS = 1_000
export const REMINDER_MS = 60_000
const ANSWER_TIMEOUT_MS = 10_000

/** ⚑ The whole page, not only the panels: an open dialog is drawn outside them, on `<body>`. */
const hidePage = (hidden: boolean) => {
  document.body.style.visibility = hidden ? 'hidden' : ''
}

export default function ClearAtSessionEnd({
  userId,
  expiresAt,
  serverNow,
  children,
}: {
  userId: number
  /** When the sign-in ends unless it is renewed; null asks the server straight away. */
  expiresAt: string | null
  /** The server's clock (ms) when it made this page. School servers and phones can disagree by hours. */
  serverNow: number
  children: React.ReactNode
}) {
  const [ended, setEnded] = useState(false)
  const [reminding, setReminding] = useState(false)
  const [renewal, setRenewal] = useState<'idle' | 'busy' | 'failed'>('idle')
  /** When the sign-in ends, on the server's clock (ms). */
  const deadline = useRef(0)
  /** This device's clock minus the server's (ms), corrected by every answer. */
  const clockGap = useRef(0)
  /** The deadline already reminded about, so a closed reminder stays closed. */
  const remindedFor = useRef(0)

  const ask = useCallback<typeof fetch>(async (input, init) => {
    const response = await fetch(input, {
      ...init,
      signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
    })
    const now = Date.parse(response.headers.get('date') ?? '')
    if (Number.isFinite(now)) clockGap.current = Date.now() - now
    return response
  }, [])

  /** The server's answer about who is signed in, and until when (seconds). */
  const settle = useCallback(
    (session: { user: unknown; exp: number } | null) => {
      if (!session || (session.user as { id?: unknown } | null)?.id !== userId) {
        setEnded(true)
        return
      }
      deadline.current = session.exp * 1000
      setReminding(false)
      hidePage(false)
    },
    [userId],
  )

  useEffect(() => {
    deadline.current = expiresAt ? Date.parse(expiresAt) : 0
    clockGap.current = Date.now() - serverNow
    let asking = false
    let stopped = false
    /** The one-shot wake-up: the reminder's minute, then the deadline itself (not the next poll). */
    let wake = 0
    const check = async () => {
      if (asking) return
      const left = deadline.current - (Date.now() - clockGap.current)
      if (left > 0) {
        if (left <= REMINDER_MS && remindedFor.current !== deadline.current) {
          remindedFor.current = deadline.current
          setRenewal('idle')
          setReminding(true)
        }
        window.clearTimeout(wake)
        wake = window.setTimeout(() => void check(), left > REMINDER_MS ? left - REMINDER_MS : left)
        return
      }
      asking = true
      hidePage(true)
      const session = await sessionEndingAfter(ask, `${API_BASE}/users/me`, 0)
      asking = false
      if (!stopped) settle(session)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void check()
    }
    const interval = setInterval(check, CHECK_INTERVAL_MS)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', onVisibility)
    void check()
    return () => {
      stopped = true
      hidePage(false)
      window.clearTimeout(wake)
      clearInterval(interval)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [ask, expiresAt, serverNow, settle])

  // ⚑ The panels are removed first and the page is left second. Backup setup asks "Leave site?" while
  // its recovery sheet is open; that question would otherwise hold the page here unattended.
  useEffect(() => {
    if (ended) {
      window.location.replace(signInHref(`${window.location.pathname}${window.location.search}`))
    }
  }, [ended])

  async function staySignedIn() {
    setRenewal('busy')
    try {
      const response = await ask(`${API_BASE}/users/refresh-token`, {
        method: 'POST',
        credentials: 'same-origin',
      })
      if (!response.ok) throw new Error(`Renewing the sign-in answered ${response.status}`)
      settle(await response.json())
    } catch {
      setRenewal('failed')
    }
  }

  if (ended) return null
  return (
    <>
      {children}
      {/* One button: Enter or Space pressed while still typing can only keep the person signed in. */}
      {reminding && (
        <Modal
          title="Are you still there?"
          onClose={() => setReminding(false)}
          closeOnBackdrop={false}
        >
          <p>
            You will be signed out in less than a minute. Anything you have not saved will be lost.
          </p>
          {renewal === 'failed' && (
            <p className="inline-error" role="alert">
              That did not work. Please try again.
            </p>
          )}
          <div className="modal__actions">
            <button
              type="button"
              className="btn btn--primary"
              disabled={renewal === 'busy'}
              onClick={() => void staySignedIn()}
            >
              Stay signed in
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
