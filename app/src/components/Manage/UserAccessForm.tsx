'use client'

import { useState, type FormEvent } from 'react'
import { ASSIGNMENT_ROLES, assignmentAction, type AssignmentRole } from '@/lib/assignmentRoles'
import type { GridColumn, GridRow } from '@/lib/teachingGrid'
import type { UserSearchDocument } from '@/lib/userSearchContract'
import { personLabel } from '@/lib/widgetUser'
import { TeachingGridTable } from '../TeachingGrid'
import { ComputerOnlyNote } from './ComputerOnlyNote'

const phoneText = { subjectAdmin: 'Admin', editor: 'Edit', '': '–' } as const

export type AccessGrid = {
  rows: GridRow[]
  columns: GridColumn[]
  administrators: Record<number, { id: number; name: string }[]>
}

export type AccessChange = {
  action: string
  data: { subjectGradeId: number } | { enabled: boolean }
}

export function UserAccessForm({
  grid,
  user,
  busy,
  onSave,
  onNewSignInCode,
  newSignInCodeBusy = false,
}: {
  grid: AccessGrid
  user: UserSearchDocument
  busy: boolean
  onSave: (changes: AccessChange[]) => Promise<void>
  /** Set only when the row can make a new sign-in code (the owner decides in `UsersPanel`). */
  onNewSignInCode?: () => void
  newSignInCodeBusy?: boolean
}) {
  const { rows, columns, administrators } = grid
  const [choices, setChoices] = useState<Partial<Record<number, AssignmentRole | ''>>>({})
  const [siteAdminChoice, setSiteAdminChoice] = useState<boolean | null>(null)
  const siteAdmin = siteAdminChoice ?? user.siteAdmin
  const canChangeCells = !user.siteAdmin || !siteAdmin
  const pending = user.firstSignInPending === true
  const firstName = user.name.trim().split(/\s+/)[0]
  const savedRoles = (id: number) =>
    user.grants.filter((grant) => grant.subjectGradeId === id).map((grant) => grant.role)
  const savedChoice = (id: number) => {
    const roles = savedRoles(id)
    return roles.includes('subjectAdmin')
      ? 'subjectAdmin'
      : roles.includes('editor')
        ? 'editor'
        : ''
  }
  const changedCells = (canChangeCells ? rows : []).flatMap(({ name, cells }) =>
    columns.flatMap(({ grade }) => {
      const id = cells[grade]?.id
      if (id === undefined) return []
      const choice = choices[id]
      return choice === undefined || choice === savedChoice(id) ? [] : [{ id, grade, name, choice }]
    }),
  )

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || pending) return
    const changes: AccessChange[] = []
    const siteAdminChange = { action: 'set-site-admin', data: { enabled: siteAdmin } }
    if (siteAdmin !== user.siteAdmin) {
      const verb = siteAdmin ? 'Grant Site Administrator to' : 'Remove Site Administrator from'
      if (!window.confirm(`${verb} ${personLabel(user)}?`)) return
    }
    // The server refuses subject-grade changes for someone who currently has the global role.
    if (user.siteAdmin && !siteAdmin) changes.push(siteAdminChange)
    for (const { id, choice } of changedCells) {
      const roles = savedRoles(id)
      // Promotion is one request. The appointment replaces the editing access in the same step, so
      // a refused or lost request leaves the person with the access they had. Unassigning first
      // would leave them with none if the appointment then failed.
      const appointsOverEditing = choice === 'subjectAdmin' && roles.includes('editor')
      for (const role of ASSIGNMENT_ROLES) {
        if (role !== choice && roles.includes(role) && !appointsOverEditing) {
          changes.push({ action: assignmentAction('unassign', role), data: { subjectGradeId: id } })
        }
      }
      if (choice && !roles.includes(choice)) {
        changes.push({ action: assignmentAction('assign', choice), data: { subjectGradeId: id } })
      }
    }
    if (!user.siteAdmin && siteAdmin) changes.push(siteAdminChange)
    if (!changes.length) return

    await onSave(changes)
    // Reset even when the request was refused without changing this person's timestamp.
    setChoices({})
    setSiteAdminChoice(null)
  }

  return (
    <form className="lp-users__access" onSubmit={(event) => void save(event)}>
      <h3>Access</h3>
      {/* Until the first sign-in there is nothing to give access to, so no grid, checkbox or Save
          access: switched-off menus looked like working ones (issue 981). */}
      {pending ? (
        <div className="lp-manage__desc lp-users__pending">
          <p>
            <strong>{firstName} hasn&apos;t signed in yet.</strong>
          </p>
          <p>
            Give them their sign-in code first. After they sign in and choose a password, you can
            give access here.
          </p>
          {onNewSignInCode && (
            <button type="button" className="btn" disabled={busy} onClick={onNewSignInCode}>
              {newSignInCodeBusy ? 'Creating code…' : 'New sign-in code'}
            </button>
          )}
        </div>
      ) : (
        <>
          <p>
            Every person can read and download all lesson plans.{' '}
            <span className="computer-only">
              Choose where {firstName} can also edit, or administer a subject and grade.
            </span>
          </p>
          {!canChangeCells && (
            <p className="computer-only">
              Untick Site administrator to set access for individual subjects and grades.
            </p>
          )}
          <fieldset className="teaching-grid__fieldset" disabled={busy}>
            <TeachingGridTable
              label="Access by subject and grade"
              className="lp-users__access-grid"
              rows={rows}
              columns={columns}
              readOnly="phone"
              renderReadOnlyCell={({ cells }, grade) => {
                const cell = cells[grade]
                return cell ? phoneText[savedChoice(cell.id)] : null
              }}
              renderCell={({ cells, name }, grade) => {
                const cell = cells[grade]
                if (!cell) return null
                const { id } = cell
                const choice = choices[id] ?? savedChoice(id)
                return (
                  <select
                    aria-label={`${name}, Grade ${grade}`}
                    className="lp-manage__select"
                    value={choice}
                    disabled={!canChangeCells}
                    onChange={(event) =>
                      setChoices((current) => ({
                        ...current,
                        [id]: event.target.value as AssignmentRole | '',
                      }))
                    }
                  >
                    <option value="">—</option>
                    <option value="editor">Can edit</option>
                    <option value="subjectAdmin">Administers</option>
                  </select>
                )
              }}
            />
            <ComputerOnlyNote />
            <div className="computer-only" aria-live="polite">
              {changedCells
                .filter(({ choice }) => choice === 'subjectAdmin')
                .flatMap(({ id, name, grade }) => {
                  const others = (administrators[id] ?? []).filter((admin) => admin.id !== user.id)
                  if (!others.length) return []
                  return (
                    <p key={id}>
                      {name} Grade {grade} already has{' '}
                      {others.length === 1 ? 'an administrator' : 'administrators'},{' '}
                      {others.map((admin) => admin.name).join(', ')}. Saving makes {firstName} its
                      administrator instead.
                    </p>
                  )
                })}
            </div>
            <div className="lp-users__actions lp-users__access-actions computer-only">
              <label>
                <input
                  type="checkbox"
                  checked={siteAdmin}
                  onChange={(event) => setSiteAdminChoice(event.target.checked)}
                />{' '}
                Site administrator <span>(can do everything in Manage)</span>
              </label>
              <button
                type="submit"
                className="btn btn--primary"
                disabled={!changedCells.length && siteAdmin === user.siteAdmin}
              >
                Save access
              </button>
            </div>
          </fieldset>
        </>
      )}
    </form>
  )
}
