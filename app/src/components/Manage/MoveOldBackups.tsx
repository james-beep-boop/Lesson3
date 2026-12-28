'use client'

import React, { useState } from 'react'

import { API_BASE } from '../../lib/apiBase'
import type { MoveOldJobResult } from '../../lib/backupJobProtocol'
import type { RefusedPlace } from '../../lib/backupStatus'
import { caughtErrorMessage, passwordFailureMessage } from '../../lib/wireError'
import { PasswordConfirmModal } from './PasswordConfirmModal'

const FAILED = 'The old backups could not be moved. Try again.'
const messages: Record<MoveOldJobResult, string> = {
  moved: 'The old backups were moved aside. Make a new backup now.',
  'not-another':
    'The backups there now are not the ones this page is about. Nothing was moved. Make a new backup, then look at this page again.',
  'drive-missing': 'The USB drive is not connected. Plug it in and try again.',
  'move-failed':
    'The move stopped before it finished. No backup was deleted. Try again, or ask your technician.',
  'key-missing':
    'The school’s backup key file is missing from the server disk. Nothing was moved. Ask your technician.',
  'move-by-hand':
    'The server cannot move these backups by itself. Nothing was moved. Ask your technician.',
  refused: 'The server did not accept this. Reload the page and try again.',
  busy: 'A backup job is already running. Wait for it to finish, then try again.',
  unavailable: 'The server could not confirm the result. Reload this page before trying again.',
}

/**
 * Manage → Backups: clears a backup place that is refused because it is marked for another installation
 * (#1384). The old backups go to a dated folder on the same disk or drive; nothing is deleted.
 */
export function MoveOldBackups({ place, refusal }: RefusedPlace) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [moved, setMoved] = useState(false)

  const move = async (password: string) => {
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(`${API_BASE}/backup-control/move-old`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ place, refusal, password }),
        signal: AbortSignal.timeout(90_000),
      })
      const body: unknown = await response.json().catch(() => undefined)
      if (!response.ok) throw new Error(passwordFailureMessage(response.status, body, FAILED))
      const { result } = body as { result: MoveOldJobResult }
      if (result !== 'moved') throw new Error(messages[result] ?? FAILED)
      // No page refresh here: it would take this row, and the message with it. The next backup refreshes.
      setMoved(true)
      setOpen(false)
    } catch (cause) {
      setError(caughtErrorMessage(cause, FAILED))
    } finally {
      setBusy(false)
    }
  }

  if (moved) {
    return (
      <p className="inline-success" role="status">
        {messages.moved}
      </p>
    )
  }
  return (
    <div>
      <button
        type="button"
        className="btn btn--compact"
        onClick={() => {
          setError(null)
          setOpen(true)
        }}
      >
        Move old backups aside
      </button>
      {open && (
        <PasswordConfirmModal
          title="Move old backups aside"
          busy={busy}
          needsReload={false}
          error={error}
          submitLabel="Move old backups"
          reloadLabel="Reload"
          onClose={() => setOpen(false)}
          onConfirm={move}
        >
          <p>
            The backups on {place === 'disk' ? 'the server disk' : 'the USB drive'} are from another
            server or an earlier installation. They go into a folder with today’s date, on the same{' '}
            {place === 'disk' ? 'disk' : 'drive'}. Nothing is deleted. A technician can still
            restore them.
          </p>
          <p>After that, the next backup starts again in the usual place.</p>
        </PasswordConfirmModal>
      )}
    </div>
  )
}
