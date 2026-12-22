'use client'

/**
 * Takes Manage off the screen when the sign-in ends (SPEC §13: school computers are shared, and an
 * open Manage can show people's details, a password reset link or the backup recovery sheet).
 *
 * Payload did this while Manage was its dashboard. `IdleLogout` still does it for the editors, but it
 * needs Payload's admin auth provider, which a frontend page does not have.
 *
 * At the deadline the server is asked first: ARES Classroom Manager may have renewed the shared
 * sign-in. Anything but "this same person is still signed in" clears the page, no answer included.
 */
import React, { useEffect, useState } from 'react'

import { sessionEndingAfter } from '@/components/IdleLogout/expiryLogoutGuard'
import { API_BASE } from '@/lib/apiBase'
import { signInHref } from '@/lib/signInReturn'

/** A repeated check, not one timer: browsers pause timers in hidden and sleeping tabs. */
export const CHECK_INTERVAL_MS = 30_000
const ANSWER_TIMEOUT_MS = 10_000

const fetchWithTimeout: typeof fetch = (input, init) =>
  fetch(input, { ...init, signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS) })

export default function ClearAtSessionEnd({
  userId,
  expiresAt,
  children,
}: {
  userId: number
  /** When the sign-in ends unless it is renewed; null asks the server straight away. */
  expiresAt: string | null
  children: React.ReactNode
}) {
  const [ended, setEnded] = useState(false)

  useEffect(() => {
    let deadline = expiresAt ? Date.parse(expiresAt) : 0
    let asking = false
    let stopped = false
    const check = async () => {
      if (asking || Date.now() < deadline) return
      asking = true
      const session = await sessionEndingAfter(fetchWithTimeout, `${API_BASE}/users/me`, 0)
      asking = false
      if (stopped) return
      if (session && (session.user as { id?: unknown }).id === userId) deadline = session.exp * 1000
      else setEnded(true)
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
      clearInterval(interval)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [expiresAt, userId])

  // ⚑ The panels are removed first and the page is left second. Backup setup asks "Leave site?" while
  // its recovery sheet is open; that question would otherwise hold the sheet on screen unattended.
  useEffect(() => {
    if (ended) {
      window.location.replace(signInHref(`${window.location.pathname}${window.location.search}`))
    }
  }, [ended])

  return ended ? null : children
}
