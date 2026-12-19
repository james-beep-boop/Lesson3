'use client'

/**
 * Manage → Subjects and grades — a checkbox matrix that replaces the two-panel design (Subjects +
 * Subject grades). Rows are subjects; columns are grade numbers. A checked cell means a SubjectGrade
 * record exists. Checking creates one; unchecking deletes with a confirmation that names the cascade
 * (role assignments — see `deleteConsequences`). Lesson-plan guards are server-side: the server
 * refuses a delete that would orphan plans, and the refusal reaches the panel through the shared
 * error state below.
 *
 * The add-subject form sits ABOVE the grid: a subject is named first, then its grades are ticked.
 * Deleting a subject that still has grades ticked is refused here, before any confirmation or
 * request, with the boxes to untick named; the server's 409 covers API callers and races.
 *
 * Grade columns come from three sources:
 *   - Always: Grade 10, 11 and 12 (`OFFERED_GRADES`), so a new subject has its boxes at once.
 *   - Server: grade numbers present in the existing `grades` prop (i.e. actual SubjectGrade records).
 *   - Pending: grade numbers added locally via the "+ Grade" form but not yet represented by any
 *     SubjectGrade. Pending grades clear on page refresh; they persist while the panel is mounted so
 *     the user can check boxes immediately after adding the column.
 *
 * "+ Grade" offers only the Grade 1–12 columns not already shown, so it never offers 10–12 (those
 * are always shown); the collection enforces the same range on the server (SPEC §8, decided
 * 2026-10-14).
 */
import React, { useMemo, useState } from 'react'
import { Button } from '@payloadcms/ui'

import { deleteConsequences, type AssignmentCounts } from '../../lib/assignmentCounts'
import { GRADE_LEVELS } from '../../lib/gradeLevels'
import { OFFERED_GRADES } from '../../lib/substrand'
import { useTaxonomyActions, type TaxonomyActions } from './taxonomyActions'

export type { AssignmentCounts }

export interface SubjectRow {
  id: number
  name: string
  /** How many SubjectGrades belong to this subject — unused in the matrix display but kept so
   *  AdminDashboard's construction is unchanged. `guardSubjectDelete` refuses the delete when > 0
   *  and the server's 409 message names the count, so no client-side guard is needed. */
  subjectGradeCount: number
}

export interface SubjectGradeRow {
  id: number
  displayName: string
  subjectId: number
  grade: number
  assignments: AssignmentCounts
}

/** "Grade 10", "Grade 10 and Grade 11", "Grade 10, Grade 11 and Grade 12". */
function listGrades(grades: number[]): string {
  const names = grades.map((grade) => `Grade ${grade}`)
  if (names.length === 1) return names[0]
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** The refusal shown when a subject with ticked grades is chosen for delete. */
export function untickFirstMessage(subjectName: string, ticked: number[]): string {
  const untick =
    ticked.length === 1 ? `untick Grade ${ticked[0]} in its row` : 'untick all of its grade boxes'
  return `${subjectName} still has ${listGrades(ticked)} ticked. To delete ${subjectName}, first ${untick}. Then choose Delete again.`
}

function SubjectEntry({
  subject,
  gradePool,
  sgMap,
  subjectActions,
  gradeActions,
  anyBusy,
}: {
  subject: SubjectRow
  gradePool: number[]
  sgMap: Map<string, SubjectGradeRow>
  subjectActions: TaxonomyActions
  gradeActions: TaxonomyActions
  anyBusy: boolean
}) {
  const [name, setName] = useState(subject.name)
  const [observed, setObserved] = useState(subject.name)

  if (observed !== subject.name) {
    setObserved(subject.name)
    setName(subject.name)
  }

  const canSave = !anyBusy && name.trim() !== '' && name.trim() !== subject.name

  const save = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canSave) return
    void subjectActions.rename(subject.id, { name: name.trim() }, `Renamed to ${name.trim()}.`)
  }

  const remove = () => {
    // Refused before the confirmation and before any request: the server would refuse too, but
    // this names the boxes to untick.
    const ticked = gradePool.filter((grade) => sgMap.has(`${subject.id}:${grade}`))
    if (ticked.length > 0) {
      subjectActions.refuse(untickFirstMessage(subject.name, ticked))
      return
    }
    if (!window.confirm(`Delete ${subject.name}? This cannot be undone.`)) return
    void subjectActions.remove(subject.id, `Deleted ${subject.name}.`)
  }

  const toggleGrade = (grade: number) => {
    // A refusal about this subject's grade boxes is stale once a box changes.
    subjectActions.clearError()
    const existing = sgMap.get(`${subject.id}:${grade}`)
    if (existing) {
      if (!window.confirm(deleteConsequences(existing))) return
      void gradeActions.remove(existing.id, `Deleted ${existing.displayName}.`)
    } else {
      void gradeActions.create(
        { subject: subject.id, grade },
        `Added ${subject.name} Grade ${grade}.`,
      )
    }
  }

  return (
    <tr className="lp-sg__row">
      <td className="lp-sg__subject-td">
        <form className="lp-sg__rename" onSubmit={save}>
          <input
            className="lp-users__input lp-sg__name-input"
            value={name}
            disabled={anyBusy}
            onChange={(e) => setName(e.target.value)}
          />
          <Button
            className="lp-btn lp-btn--compact"
            buttonStyle="primary"
            size="small"
            type="submit"
            disabled={!canSave}
          >
            Save name
          </Button>
        </form>
      </td>
      {gradePool.map((grade) => (
        <td key={grade} className="lp-sg__check-td">
          <input
            type="checkbox"
            checked={sgMap.has(`${subject.id}:${grade}`)}
            disabled={anyBusy}
            aria-label={`${subject.name} Grade ${grade}`}
            onChange={() => toggleGrade(grade)}
          />
        </td>
      ))}
      {/* Empty cell under the "+ Grade" column header — keeps the grid intact. */}
      <td className="lp-sg__add-grade-td" />
      <td className="lp-sg__actions-td">
        <Button
          className="lp-btn lp-btn--compact"
          buttonStyle="error"
          size="small"
          type="button"
          disabled={anyBusy}
          aria-label={`Delete ${subject.name}`}
          onClick={remove}
        >
          Delete
        </Button>
      </td>
    </tr>
  )
}

export function SubjectsAndGradesPanel({
  subjects,
  grades,
}: {
  subjects: SubjectRow[]
  grades: SubjectGradeRow[]
}) {
  const subjectActions = useTaxonomyActions('subjects')
  const gradeActions = useTaxonomyActions('subject-grades')

  const [newSubjectName, setNewSubjectName] = useState('')
  const [newGradeStr, setNewGradeStr] = useState('')
  const [pendingGrades, setPendingGrades] = useState<number[]>([])

  const anyBusy = subjectActions.busy !== null || gradeActions.busy !== null

  const gradePool = useMemo(() => {
    const seen = new Set<number>([
      ...OFFERED_GRADES,
      ...grades.map((g) => g.grade),
      ...pendingGrades,
    ])
    return [...seen].sort((a, b) => a - b)
  }, [grades, pendingGrades])

  const sgMap = useMemo(() => {
    const m = new Map<string, SubjectGradeRow>()
    for (const g of grades) m.set(`${g.subjectId}:${g.grade}`, g)
    return m
  }, [grades])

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
        <p className="lp-manage__error" role="alert">
          {subjectActions.error}
        </p>
      )}
      {gradeActions.error && (
        <p className="lp-manage__error" role="alert">
          {gradeActions.error}
        </p>
      )}

      <form className="lp-sg__add-subject" aria-label="Add a subject" onSubmit={addSubject}>
        <label className="lp-taxonomy__field">
          <span>New subject name</span>
          <input
            className="lp-users__input"
            placeholder="For example, Biology"
            value={newSubjectName}
            disabled={anyBusy}
            onChange={(e) => setNewSubjectName(e.target.value)}
          />
        </label>
        <Button
          className="lp-btn"
          buttonStyle="primary"
          size="small"
          type="submit"
          disabled={!canAddSubject}
        >
          {subjectActions.busy === 'create' ? 'Adding…' : 'Add subject'}
        </Button>
      </form>
      <p className="lp-sg__hint">Add a subject. Then tick the grades it is taught in.</p>

      {subjects.length === 0 && grades.length === 0 && pendingGrades.length === 0 && (
        <p className="lp-manage__empty">No subjects or grades yet — add a subject to begin.</p>
      )}

      {/* Horizontal scroll on narrow viewports so the matrix does not collapse. */}
      <div className="lp-sg__scroll">
        <table className="lp-sg__table">
          <thead>
            <tr>
              <th className="lp-sg__subject-th" scope="col">
                Subject
              </th>
              {gradePool.map((grade) => (
                <th key={grade} className="lp-sg__grade-th" scope="col">
                  Grade {grade}
                </th>
              ))}
              <th className="lp-sg__add-grade-th" scope="col">
                <form className="lp-sg__add-grade" onSubmit={addGrade}>
                  <select
                    className="lp-manage__select"
                    aria-label="Grade to add"
                    value={newGradeStr}
                    disabled={anyBusy || addableGrades.length === 0}
                    onChange={(e) => setNewGradeStr(e.target.value)}
                  >
                    <option value="">Grade…</option>
                    {addableGrades.map((grade) => (
                      <option key={grade} value={grade}>
                        Grade {grade}
                      </option>
                    ))}
                  </select>
                  <Button
                    className="lp-btn lp-btn--compact"
                    buttonStyle="secondary"
                    size="small"
                    type="submit"
                    disabled={!canAddGrade}
                  >
                    + Grade
                  </Button>
                </form>
              </th>
              <th className="lp-sg__actions-th" scope="col" />
            </tr>
          </thead>
          <tbody>
            {subjects.map((subject) => (
              <SubjectEntry
                key={subject.id}
                subject={subject}
                gradePool={gradePool}
                sgMap={sgMap}
                subjectActions={subjectActions}
                gradeActions={gradeActions}
                anyBusy={anyBusy}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
