'use client'

import React, { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button, toast, useConfig } from '@payloadcms/ui'

import { apiBaseFrom } from '../../lib/apiBase'
import type { PendingAccount } from '../../lib/awaitingApproval'
import { caughtErrorMessage, responseErrorMessage } from '../../lib/wireError'
import { personLabel } from '../../lib/widgetUser'
import { PersonIdentity } from './PersonIdentity'

const dateFormat = new Intl.DateTimeFormat('en-KE', {
  dateStyle: 'medium',
  timeZone: 'Africa/Nairobi',
})
const approvalFailed = "Couldn't approve the accounts. Please try again."

export function PendingApprovals({ accounts }: { accounts: PendingAccount[] }) {
  const router = useRouter()
  const { config } = useConfig()
  const [selected, setSelected] = useState<number[]>([])
  const [busy, startApproval] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const selectedIds = accounts.filter(({ id }) => selected.includes(id)).map(({ id }) => id)

  const approve = (ids: number[]) => {
    if (busy || ids.length === 0) return
    setError(null)
    startApproval(async () => {
      try {
        const response = await fetch(`${apiBaseFrom(config)}/users/approve-accounts`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids }),
          signal: AbortSignal.timeout(30_000),
        })
        if (!response.ok) {
          if (response.status === 404) router.refresh()
          throw new Error(await responseErrorMessage(response, approvalFailed))
        }
        setSelected([])
        toast.success(ids.length === 1 ? 'Account approved.' : `${ids.length} accounts approved.`)
        router.refresh()
      } catch (cause) {
        setError(caughtErrorMessage(cause, approvalFailed))
      }
    })
  }

  return (
    <section className="lp-pending-approvals" aria-labelledby="pending-approvals" aria-busy={busy}>
      <h3 id="pending-approvals">Pending approvals</h3>
      <ul className="lp-pending-approvals__list">
        {accounts.map((account) => (
          <li key={account.id}>
            <label className="lp-pending-approvals__row">
              <input
                type="checkbox"
                aria-label={personLabel(account)}
                checked={selected.includes(account.id)}
                disabled={busy}
                onChange={({ target: { checked } }) =>
                  setSelected((prior) =>
                    checked ? [...prior, account.id] : prior.filter((id) => id !== account.id),
                  )
                }
              />
              <PersonIdentity name={account.name} email={account.email} />
              <span className="lp-pending-approvals__date">
                Signed up{' '}
                <time dateTime={account.createdAt}>
                  {dateFormat.format(new Date(account.createdAt))}
                </time>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="lp-pending-approvals__actions">
        <Button
          className="lp-btn"
          buttonStyle="primary"
          disabled={busy || selectedIds.length === 0}
          onClick={() => approve(selectedIds)}
        >
          Approve selected
        </Button>
        <Button
          className="lp-btn"
          buttonStyle="secondary"
          disabled={busy}
          onClick={() => approve(accounts.map(({ id }) => id))}
        >
          Approve all
        </Button>
      </div>
      {error && (
        <p className="lp-manage__error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
