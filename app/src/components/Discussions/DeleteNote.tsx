'use client'

import React, { useState } from 'react'
import { useRouter } from 'next/navigation'

import { caughtErrorMessage, responseErrorMessage } from '@/lib/wireError'
import Modal from '../Modal'

const FAILED = 'The note could not be deleted. Try again.'

/** Delete one of your own notes for later, after a confirmation. Deleting twice is harmless. */
export default function DeleteNote({ id, posted }: { id: number; posted: boolean }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const remove = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/feedback-notes/${id}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        signal: AbortSignal.timeout(30_000),
      })
      // 404: it was already deleted, in another tab or by a request whose answer was lost.
      if (!res.ok && res.status !== 404) throw new Error(await responseErrorMessage(res, FAILED))
      setOpen(false)
      router.refresh()
    } catch (caught) {
      setError(caughtErrorMessage(caught, FAILED))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn btn--danger btn--compact"
        onClick={() => {
          setError(null)
          setOpen(true)
        }}
      >
        Delete
      </button>
      {open && (
        <Modal title="Delete this note" onClose={() => !busy && setOpen(false)}>
          <p className="modal__body">
            {posted && 'The discussion you posted from it stays. '}This cannot be undone.
          </p>
          {error && (
            <p className="inline-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal__actions modal__actions--pair">
            <button type="button" className="btn" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--danger"
              disabled={busy}
              aria-busy={busy}
              onClick={() => void remove()}
            >
              {busy ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
