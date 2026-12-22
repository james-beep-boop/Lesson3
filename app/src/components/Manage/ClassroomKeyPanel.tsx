'use client'

import React, { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button, useConfig } from '@payloadcms/ui'

import { apiBaseFrom } from '../../lib/apiBase'
import { PRODUCT_NAME } from '../../lib/productName'
import { caughtErrorMessage, passwordFailureMessage } from '../../lib/wireError'
import { LocalTime } from './LocalTime'
import { PasswordConfirmModal } from './PasswordConfirmModal'
import type { ClassroomKeyState } from './readClassroomKey'

const FAILED = 'Could not revoke the school key. Try again.'

/**
 * Manage → System → Features: Classroom Manager's school key (issue 1090). It says whether there is
 * a key and when it was made, and revokes it after a password. The key is made from Classroom
 * Manager's own admin page, and its secret is never shown here.
 */
export function ClassroomKeyPanel({ initial }: { initial: ClassroomKeyState }) {
  const { config } = useConfig()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The date of the key just revoked, until the refreshed page says so itself.
  const [revoked, setRevoked] = useState<string | null>(null)
  const createdAt = typeof initial === 'object' ? initial.createdAt : null
  const connected = createdAt !== null && createdAt !== revoked

  const revoke = async (password: string) => {
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(`${apiBaseFrom(config)}/manage/classroom-key/revoke`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => undefined)
        throw new Error(passwordFailureMessage(response.status, body, FAILED))
      }
      setRevoked(createdAt)
      setOpen(false)
      router.refresh()
    } catch (cause) {
      setError(caughtErrorMessage(cause, FAILED))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="School key for Classroom Manager">
      <p className="lp-manage__desc">
        <strong>School key for Classroom Manager.</strong> Classroom Manager uses this key to read
        Official lessons and the staff list when nobody is signed in. It cannot change anything.
      </p>
      {initial === 'unavailable' ? (
        <p role="alert">The school key could not be read. Reload this page.</p>
      ) : connected ? (
        <>
          <p className="lp-manage__desc">
            There is a key. It was made on <LocalTime at={createdAt} />.
          </p>
          <Button
            className="lp-btn lp-btn--compact"
            buttonStyle="secondary"
            size="small"
            type="button"
            onClick={() => {
              setError(null)
              setOpen(true)
            }}
          >
            Revoke key
          </Button>
        </>
      ) : (
        <p className="lp-manage__desc" role="status">
          {revoked ? 'The key is revoked and no longer works.' : 'There is no key.'} To make a new
          one, open the admin page in Classroom Manager and press Connect to {PRODUCT_NAME}.
        </p>
      )}
      {open && (
        <PasswordConfirmModal
          title="Revoke the school key"
          busy={busy}
          needsReload={false}
          error={error}
          submitLabel="Revoke key"
          reloadLabel="Reload"
          onClose={() => setOpen(false)}
          onConfirm={revoke}
        >
          <p>
            Classroom Manager stops reading lessons and the staff list at once, until a Site
            Administrator presses Connect to {PRODUCT_NAME} there again. Teachers can still sign in.
          </p>
        </PasswordConfirmModal>
      )}
    </section>
  )
}
