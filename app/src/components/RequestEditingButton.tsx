'use client'

/**
 * "Ask for editing access": shown to viewers without edit rights on a lesson's
 * subject-grade. One click messages the right admins server-side (the roster is names-only, so
 * the teacher never needs to know who they are). The server enforces one request per
 * subject-grade per day — a repeat click surfaces its friendly 429 message.
 *
 * `requested`: the teacher already has a pending request for this subject-grade (from What I teach
 * or an earlier click), so the page shows "Editing access requested" (issue 729).
 * After a refusal the page offers the action again.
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

  const done = requested || state === 'sent'
  return (
    <p className="lesson-editing-request muted">
      <span className="inline-success" role="status">
        {done ? 'Editing access requested' : ''}
      </span>
      {!done && (
        <>
          Want to help improve this lesson plan?{' '}
          <button
            type="button"
            className="lesson-editing-request__action"
            disabled={state === 'sending'}
            aria-busy={state === 'sending'}
            onClick={onClick}
          >
            {state === 'sending' ? 'Sending…' : 'Ask for editing access'}
          </button>
        </>
      )}
      {error && (
        <span role="alert" className="inline-error">
          {error}
        </span>
      )}
    </p>
  )
}
