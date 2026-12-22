'use client'

import { useState } from 'react'
import type { UserTypeLabel } from '@/access'
import type { EditingTourGrant } from '@/lib/editingTour'
import Tour from './Tour'
import { EDITING_FINISH, editingSteps, TEACHER_FINISH, teacherSteps } from './tours'

/**
 * The replay button on the Guide (issue 634): the teacher tour for anyone signed in, followed, for
 * someone who may edit somewhere, by the editing-access tour as one sequence. It reads and writes no
 * storage, so replaying changes nothing about what shows automatically.
 */
export default function TakeTourAgain({
  name,
  forumEnabled,
  classroomManager,
  showManage,
  typeLabel,
  editingGrants,
}: {
  name: string
  forumEnabled: boolean
  /** "Classroom Manager is installed on this server" is on, so the account menu shows its button. */
  classroomManager: boolean
  /** The header shows Manage to this user; the tour's drawn top menu does too. */
  showManage: boolean
  /** The first line of this user's account menu, drawn on the Messages step. */
  typeLabel: UserTypeLabel
  editingGrants: EditingTourGrant[]
}) {
  const [open, setOpen] = useState(false)
  const editing = editingGrants.length > 0
  return (
    <>
      <button type="button" className="btn btn--primary" onClick={() => setOpen(true)}>
        Take the Guided Tour Again
      </button>
      {open && (
        <Tour
          steps={[
            ...teacherSteps({
              name,
              header: { forumEnabled, classroomManager, showManage, typeLabel },
            }),
            ...(editing ? editingSteps(editingGrants) : []),
          ]}
          finishLabel={editing ? EDITING_FINISH : TEACHER_FINISH}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}
