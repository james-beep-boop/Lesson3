'use client'

import React, { useId, useState } from 'react'

import Modal from '../Modal'

/**
 * The password prompt behind every Manage → System save. The caller says what is being saved (the
 * children, shown above the field) and passes `onConfirm`, which receives the typed password. The
 * password is kept only until `onConfirm` settles, then cleared whatever the outcome, so a wrong
 * password is retyped and a closed prompt keeps nothing. After a 409 or a server fault the only
 * action is reloading, so Save becomes Reload.
 */
export function PasswordConfirmModal({
  title,
  busy,
  needsReload,
  error,
  submitLabel,
  reloadLabel,
  onClose,
  onConfirm,
  children,
}: {
  title: string
  busy: boolean
  needsReload: boolean
  error: string | null
  submitLabel: string
  reloadLabel: string
  onClose: () => void
  onConfirm: (password: string) => Promise<void>
  children: React.ReactNode
}) {
  const passwordId = useId()
  const [password, setPassword] = useState('')

  const close = () => {
    if (!busy) onClose()
  }

  const submit = async () => {
    try {
      await onConfirm(password)
    } finally {
      setPassword('')
    }
  }

  return (
    <Modal title={title} onClose={close}>
      <form
        className="modal__form"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        {children}
        <label className="modal__field" htmlFor={passwordId}>
          Your password
          <input
            id={passwordId}
            type="password"
            autoComplete="current-password"
            value={password}
            disabled={busy || needsReload}
            onChange={(event) => setPassword(event.target.value)}
            required
            maxLength={1024}
          />
        </label>
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal__actions modal__actions--pair">
          <button type="button" className="btn" disabled={busy} onClick={close}>
            Cancel
          </button>
          {needsReload ? (
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => window.location.reload()}
            >
              {reloadLabel}
            </button>
          ) : (
            <button
              type="submit"
              className="btn btn--primary"
              disabled={busy || !password}
              aria-busy={busy}
            >
              {busy ? 'Saving…' : submitLabel}
            </button>
          )}
        </div>
      </form>
    </Modal>
  )
}
