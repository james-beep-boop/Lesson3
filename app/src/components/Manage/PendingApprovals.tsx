'use client'

import React, { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button, toast, useConfig } from '@payloadcms/ui'

import { apiBaseFrom } from '../../lib/apiBase'
import type { PendingAccount } from '../../lib/awaitingApproval'
import { TEACHING_GRADES, type GridRow, type PendingTeacher } from '../../lib/teachingGrid'
import { caughtErrorMessage, responseErrorMessage } from '../../lib/wireError'
import { personLabel } from '../../lib/widgetUser'
import { TeachingGrid } from '../TeachingGrid'
import { PersonIdentity } from './PersonIdentity'

const dateFormat = new Intl.DateTimeFormat('en-KE', {
  dateStyle: 'medium',
  timeZone: 'Africa/Nairobi',
})

type ApprovalRow = PendingTeacher & { account?: PendingAccount }
type Decision = {
  action: 'approve' | 'refuse'
  requestIds: number[]
  accountIds?: number[]
}

function requestLabel(count: number) {
  return `${count} ${count === 1 ? 'request' : 'requests'}`
}

function ReviewRequests({
  teacher,
  subjects,
  busy,
  decide,
}: {
  teacher: ApprovalRow
  subjects: { id: number; name: string }[] | null
  busy: boolean
  decide: (decision: Decision) => void
}) {
  const requestIds = teacher.requests.map(({ id }) => id)
  const [selected, setSelected] = useState(() => new Set(requestIds))
  const rows = new Map<number, GridRow>(
    subjects?.map(({ id, name }) => [id, { id, name, cells: {} }]),
  )
  const grades = new Set(subjects ? TEACHING_GRADES : [])
  for (const request of teacher.requests) {
    const { subjectId, subject, grade, id } = request
    const row = rows.get(subjectId) ?? { id: subjectId, name: subject, cells: {} }
    row.cells[grade] = { id, state: 'available' }
    rows.set(subjectId, row)
    grades.add(grade)
  }

  return (
    <fieldset className="teaching-grid__fieldset lp-pending-approvals__review" disabled={busy}>
      <legend className="visually-hidden">Requests from {teacher.name}</legend>
      <TeachingGrid
        rows={[...rows.values()].sort((a, b) => a.name.localeCompare(b.name))}
        columns={[...grades].sort((a, b) => a - b).map((grade) => ({ grade }))}
        selected={selected}
        toggle={(ids, checked) => {
          setSelected((prior) => {
            const next = new Set(prior)
            for (const id of ids) {
              if (checked) next.add(id)
              else next.delete(id)
            }
            return next
          })
        }}
        bulk
      />
      <div className="lp-pending-approvals__actions teaching-grid__actions">
        <Button
          className="lp-btn"
          buttonStyle="primary"
          disabled={busy || !selected.size}
          onClick={() =>
            decide({
              action: 'approve',
              requestIds: [...selected],
              accountIds: teacher.account ? [teacher.id] : [],
            })
          }
        >
          Approve {selected.size}
        </Button>
        <Button
          className="lp-btn"
          buttonStyle="secondary"
          disabled={busy}
          onClick={() => decide({ action: 'refuse', requestIds })}
        >
          Refuse all
        </Button>
      </div>
    </fieldset>
  )
}

export function PendingApprovals({
  accounts,
  teachers,
  subjects,
}: {
  accounts: PendingAccount[]
  teachers: PendingTeacher[]
  subjects: { id: number; name: string }[] | null
}) {
  const router = useRouter()
  const { config } = useConfig()
  const [selected, setSelected] = useState<number[]>([])
  const [opened, setOpened] = useState<number | null>(null)
  const [busy, startApproval] = useTransition()
  const [error, setError] = useState<string | null>(null)

  const byId = new Map<number, ApprovalRow>(
    accounts.map((account) => [account.id, { ...account, account, requests: [] }]),
  )
  for (const teacher of teachers) {
    byId.set(teacher.id, { ...teacher, account: byId.get(teacher.id)?.account })
  }
  const rows = [...byId.values()]
  const selectedRows = rows.filter(({ id }) => selected.includes(id))

  function decide(decision: Decision, closeDetails: boolean) {
    if (busy) return
    setError(null)
    const { action, requestIds, accountIds = [] } = decision
    const failed =
      action === 'approve'
        ? "Couldn't approve your selection. Please try again."
        : "Couldn't refuse the requests. Please try again."
    startApproval(async () => {
      try {
        const response = await fetch(`${apiBaseFrom(config)}/editing-access-requests/decide`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(decision),
          signal: AbortSignal.timeout(30_000),
        })
        if (!response.ok) {
          if ([403, 404, 409].includes(response.status)) router.refresh()
          throw new Error(await responseErrorMessage(response, failed))
        }
        setSelected([])
        if (closeDetails) setOpened(null)
        if (requestIds.length) {
          const result = action === 'approve' ? 'approved' : 'refused'
          toast.success(`${requestLabel(requestIds.length)} ${result}.`)
        } else {
          toast.success(
            accountIds.length === 1
              ? 'Account approved.'
              : `${accountIds.length} accounts approved.`,
          )
        }
        router.refresh()
      } catch (cause) {
        setError(caughtErrorMessage(cause, failed))
      }
    })
  }

  function approveRows(approved: ApprovalRow[]) {
    decide(
      {
        action: 'approve',
        requestIds: approved.flatMap(({ requests }) => requests.map(({ id }) => id)),
        accountIds: approved.flatMap(({ id, account }) => (account ? [id] : [])),
      },
      true,
    )
  }

  return (
    <section className="lp-pending-approvals" aria-labelledby="pending-approvals" aria-busy={busy}>
      <h3 id="pending-approvals">Pending approvals</h3>
      <ul className="lp-pending-approvals__list">
        {rows.map((teacher) => {
          const { id, name, email, account, requests } = teacher
          const summary = [
            account && 'New account',
            requests.length > 0 && requestLabel(requests.length),
          ]
            .filter(Boolean)
            .join(', ')
          return (
            <li key={id}>
              <div className="lp-pending-approvals__row">
                <label className="teaching-grid__check">
                  <input
                    type="checkbox"
                    aria-label={personLabel(teacher)}
                    checked={selected.includes(id)}
                    disabled={busy}
                    onChange={({ target: { checked } }) =>
                      setSelected((prior) =>
                        checked ? [...prior, id] : prior.filter((selectedId) => selectedId !== id),
                      )
                    }
                  />
                </label>
                <PersonIdentity name={name} email={email} />
                <div className="lp-pending-approvals__date">
                  <div>{summary}</div>
                  {account && (
                    <div>
                      Signed up{' '}
                      <time dateTime={account.createdAt}>
                        {dateFormat.format(new Date(account.createdAt))}
                      </time>
                    </div>
                  )}
                </div>
                {requests.length > 0 && (
                  <button
                    type="button"
                    className="teaching-grid__link lp-pending-approvals__open"
                    aria-expanded={opened === id}
                    aria-label={`Review requests from ${name}`}
                    onClick={() => setOpened(opened === id ? null : id)}
                  >
                    Review requests
                  </button>
                )}
              </div>
              {opened === id && requests.length > 0 && (
                <ReviewRequests
                  key={requests.map(({ id }) => id).join(',')}
                  teacher={teacher}
                  subjects={subjects}
                  busy={busy}
                  decide={(decision) => decide(decision, false)}
                />
              )}
            </li>
          )
        })}
      </ul>
      <div className="lp-pending-approvals__actions">
        <Button
          className="lp-btn"
          buttonStyle="primary"
          disabled={busy || selectedRows.length === 0}
          onClick={() => approveRows(selectedRows)}
        >
          Approve selected
        </Button>
        <Button
          className="lp-btn"
          buttonStyle="secondary"
          disabled={busy}
          onClick={() => approveRows(rows)}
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
