'use client'

/**
 * "Request editing access" (teacher-first T3): shown to viewers WITHOUT edit rights on a lesson's
 * subject-grade. One click messages the right admins server-side (the roster is names-only, so
 * the teacher never needs to know who they are). The server enforces one request per
 * subject-grade per day — a repeat click surfaces its friendly 429 message.
 *
 * `requested`: the teacher already has a pending request for this subject-grade (from What I teach
 * or an earlier click), so the page shows a disabled "Editing access requested" instead (issue 729).
 * Once that request is approved or refused the page passes false and the button returns.
 */
import React, { useState } from 'react'
import { caughtErrorMessage, responseErrorMessage } from '../lib/wireError'

const SEND_FAILED = "Couldn't send the request. Please try again."

export default function RequestEditingButton({
  planId,
  requested = false,
}: {
  planId: number | string
  requested?: boolean
}) {
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle')
  const [error, setError] = useState<string | null>(null)

  const onClick = async () => {
    if (state !== 'idle') return
    setState('sending')
    setError(null)
    try {
      const res = await fetch(`/api/lesson-plans/${planId}/request-editing`, {
        method: 'POST',
        credentials: 'same-origin',
      })
      if (!res.ok) throw new Error(await responseErrorMessage(res, SEND_FAILED))
      setState('sent')
    } catch (e) {
      setError(caughtErrorMessage(e, SEND_FAILED))
      setState('idle')
    }
  }

  if (requested) {
    return (
      <button type="button" className="btn request-editing-btn" disabled>
        Editing access requested
      </button>
    )
  }
  if (state === 'sent') {
    return <span className="muted">Request sent — an administrator will be in touch.</span>
  }
  return (
    <>
      {/* `request-editing-btn` exists so phones in portrait can drop this button (operator decision
          2026-11-10, rule in styles.css): requesting access is a one-off, and a phone is too small
          to edit on, so PDF and Share get the row. */}
      <button
        type="button"
        className="btn request-editing-btn"
        disabled={state === 'sending'}
        aria-busy={state === 'sending'}
        onClick={onClick}
      >
        {state === 'sending' ? 'Sending…' : 'Request editing access'}
      </button>
      {error && (
        <span role="alert" className="inline-error">
          {error}
        </span>
      )}
    </>
  )
}
