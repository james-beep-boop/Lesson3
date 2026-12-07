'use client'

import { useState } from 'react'
import type { EditingTourGrant } from '@/lib/editingTour'
import Tour from './Tour'
import { EDITING_FINISH, editingSteps, TEACHER_FINISH, teacherSteps } from './tours'

/**
 * "Take the tour again" on the Guide (issue 634): the teacher tour for anyone signed in, followed, for
 * someone who may edit somewhere, by the editing-access tour as one sequence. It reads and writes no
 * storage, so replaying changes nothing about what shows automatically.
 */
export default function TakeTourAgain({
  name,
  forumEnabled,
  editingGrants,
  canEdit,
}: {
  name: string
  forumEnabled: boolean
  editingGrants: EditingTourGrant[]
  /** Already able to edit somewhere (an administrator, or a Teacher with editing access). */
  canEdit: boolean
}) {
  const [open, setOpen] = useState(false)
  const editing = editingGrants.length > 0
  return (
    <>
      <button type="button" className="tour-again" onClick={() => setOpen(true)}>
        Take the tour again
      </button>
      {open && (
        <Tour
          steps={[
            ...teacherSteps({ name, forumEnabled, canEdit }),
            ...(editing ? editingSteps(editingGrants) : []),
          ]}
          finishLabel={editing ? EDITING_FINISH : TEACHER_FINISH}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}
