'use client'

import React, { useId, useRef, useState } from 'react'

import { deleteConsequences, type AssignmentCounts } from '../../lib/assignmentCounts'
import { GRADE_LEVELS } from '../../lib/gradeLevels'
import { OFFERED_GRADES } from '../../lib/substrand'
import { listGrades, type GridRow } from '../../lib/teachingGrid'
import { GridCheck, TeachingGridTable } from '../TeachingGrid'
import { ComputerOnlyNote } from './ComputerOnlyNote'
import { useTaxonomyActions } from './taxonomyActions'

export type { AssignmentCounts }

export interface SubjectRow {
  id: number
  name: string
  /** How many SubjectGrades belong to this subject — unused in the matrix display but kept so
   *  AdminDashboard's construction is unchanged. The panel checks the ticked cells before asking
   *  for confirmation; the server's 409 guard also protects API callers and races. */
  subjectGradeCount: number
}

export interface SubjectGradeRow {
  id: number
  displayName: string
  subjectId: number
  grade: number
  assignments: AssignmentCounts
}

/** The refusal shown when a subject with ticked grades is chosen for delete. */
export function untickFirstMessage(subjectName: string, ticked: number[]): string {
  const untick =
    ticked.length === 1 ? `untick Grade ${ticked[0]} in its row` : 'untick all of its grade boxes'
  return `${subjectName} still has ${listGrades(ticked)} ticked. To delete ${subjectName}, first ${untick}. Then choose Delete again.`
}

export function SubjectsAndGradesPanel({
  subjects,
  grades,
  gradesWithPlans,
}: {
  subjects: SubjectRow[]
  grades: SubjectGradeRow[]
  gradesWithPlans: readonly number[]
}) {
  const subjectActions = useTaxonomyActions('subjects')
  const gradeActions = useTaxonomyActions('subject-grades')

  const [newSubjectName, setNewSubjectName] = useState('')
  const [newGradeStr, setNewGradeStr] = useState('')
  const [pendingGrades, setPendingGrades] = useState<number[]>([])

  const anyBusy = subjectActions.busy !== null || gradeActions.busy !== null

  const [edit, setEdit] = useState<{ id: number; name: string } | null>(null)
  const restoreEditFocus = useRef<number | null>(null)
  const renameFormId = useId()
  // Grades added here first become records when a subject's box is ticked.
  const gradePool = [
    ...new Set([...OFFERED_GRADES, ...grades.map(({ grade }) => grade), ...pendingGrades]),
  ].sort((a, b) => a - b)
  const columns = gradePool.map((grade) => ({
    grade,
    comingLater: !gradesWithPlans.includes(grade),
  }))
  const later = columns.filter(({ comingLater }) => comingLater).map(({ grade }) => grade)
  const gradesBySubject = new Map<number, Record<number, SubjectGradeRow>>()
  for (const grade of grades) {
    const cells = gradesBySubject.get(grade.subjectId) ?? {}
    cells[grade.grade] = grade
    gradesBySubject.set(grade.subjectId, cells)
  }
  const rows: GridRow[] = subjects.map(({ id, name }) => ({
    id,
    name,
    cells: gradesBySubject.get(id) ?? {},
  }))

  const editingSubject = rows.find(({ id }) => id === edit?.id)
  const name = edit?.name.trim()
  const canSave = !anyBusy && Boolean(name && editingSubject && name !== editingSubject.name)

  const finishEdit = (id: number) => {
    restoreEditFocus.current = id
    setEdit(null)
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canSave || !editingSubject || !name) return
    if (await subjectActions.rename(editingSubject.id, { name }, `Renamed to ${name}.`)) {
      finishEdit(editingSubject.id)
    }
  }

  const remove = async (row: GridRow) => {
    const ticked = gradePool.filter((grade) => row.cells[grade])
    if (ticked.length) {
      subjectActions.refuse(untickFirstMessage(row.name, ticked))
      return
    }
    if (!window.confirm(`Delete ${row.name}? This cannot be undone.`)) return
    if (await subjectActions.remove(row.id, `Deleted ${row.name}.`)) setEdit(null)
  }

  const toggleGrade = (row: GridRow, grade: number) => {
    subjectActions.clearError()
    const existing = gradesBySubject.get(row.id)?.[grade]
    if (existing) {
      if (!window.confirm(deleteConsequences(existing))) return
      void gradeActions.remove(existing.id, `Deleted ${existing.displayName}.`)
    } else {
      void gradeActions.create({ subject: row.id, grade }, `Added ${row.name} Grade ${grade}.`)
    }
  }

  const addableGrades = GRADE_LEVELS.filter((grade) => !gradePool.includes(grade))
  const newGradeValue = Number(newGradeStr)
  const canAddGrade = !anyBusy && addableGrades.includes(newGradeValue)

  const addGrade = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canAddGrade) return
    setPendingGrades((prev) => [...prev, newGradeValue])
    setNewGradeStr('')
  }

  const canAddSubject = !anyBusy && newSubjectName.trim() !== ''

  const addSubject = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canAddSubject) return
    const name = newSubjectName.trim()
    if (await subjectActions.create({ name }, `Added ${name}.`)) {
      setNewSubjectName('')
    }
  }

  return (
    <div className="lp-sg">
      {subjectActions.error && (
        <p className="inline-error" role="alert">
          {subjectActions.error}
        </p>
      )}
      {gradeActions.error && (
        <p className="inline-error" role="alert">
          {gradeActions.error}
        </p>
      )}

      <p className="lp-sg__hint computer-only">
        Tick the grades each subject is taught in.
        {later.length > 0 &&
          ` ${listGrades(later)} ${later.length === 1 ? 'is' : 'are'} grey until ${later.length === 1 ? 'its' : 'their'} lesson plans arrive.`}
      </p>

      <TeachingGridTable
        label="Subjects and grades"
        rows={rows}
        columns={columns}
        readOnly="phone"
        renderCell={(row, grade) => (
          <GridCheck
            label={`${row.name} Grade ${grade}`}
            checked={Boolean(row.cells[grade])}
            disabled={anyBusy}
            onChange={() => toggleGrade(row, grade)}
          />
        )}
        renderReadOnlyCell={(row, grade) => (row.cells[grade] ? '✓' : '–')}
        renderSubject={(row) =>
          edit?.id === row.id && (
            <form id={renameFormId} onSubmit={(e) => void save(e)}>
              <input
                className="lp-users__input lp-sg__name-input"
                aria-label="Subject name"
                autoFocus
                value={edit.name}
                disabled={anyBusy}
                onChange={(e) => setEdit({ id: row.id, name: e.target.value })}
              />
            </form>
          )
        }
        renderRowAction={(row) =>
          edit?.id !== row.id && (
            <button
              type="button"
              className="link-button link-button--touch"
              aria-label={`Edit ${row.name}`}
              disabled={anyBusy}
              ref={(button) => {
                if (button && !button.disabled && restoreEditFocus.current === row.id) {
                  restoreEditFocus.current = null
                  button.focus()
                }
              }}
              onClick={() => {
                subjectActions.clearError()
                setEdit({ id: row.id, name: row.name })
              }}
            >
              Edit
            </button>
          )
        }
        renderRowDetails={(row) =>
          edit?.id === row.id && (
            <div className="lp-sg__edit-actions">
              <button
                type="submit"
                form={renameFormId}
                className="btn btn--primary btn--compact"
                disabled={!canSave}
              >
                Save name
              </button>
              <button
                type="button"
                className="btn btn--compact"
                disabled={anyBusy}
                onClick={() => {
                  subjectActions.clearError()
                  finishEdit(row.id)
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--danger btn--compact"
                disabled={anyBusy}
                onClick={() => void remove(row)}
              >
                Delete {row.name}
              </button>
            </div>
          )
        }
      />

      {subjects.length === 0 && <p className="lp-manage__empty">No subjects yet.</p>}
      <div className="lp-sg__add computer-only">
        <form aria-label="Add a subject" onSubmit={addSubject}>
          <label className="lp-taxonomy__field">
            <span>New subject</span>
            <input
              className="lp-users__input"
              placeholder="For example, Biology"
              value={newSubjectName}
              disabled={anyBusy}
              onChange={(e) => setNewSubjectName(e.target.value)}
            />
          </label>
          <button type="submit" className="btn btn--primary" disabled={!canAddSubject}>
            {subjectActions.busy === 'create' ? 'Adding…' : 'Add subject'}
          </button>
        </form>
        <form onSubmit={addGrade}>
          <label className="lp-taxonomy__field">
            <span>New grade</span>
            <select
              className="lp-manage__select"
              value={newGradeStr}
              disabled={anyBusy || addableGrades.length === 0}
              onChange={(e) => setNewGradeStr(e.target.value)}
            >
              <option value="">Choose a grade</option>
              {addableGrades.map((grade) => (
                <option key={grade} value={grade}>
                  Grade {grade}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn" disabled={!canAddGrade}>
            Add grade
          </button>
        </form>
      </div>
      <ComputerOnlyNote />
    </div>
  )
}
