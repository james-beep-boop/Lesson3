'use client'

import { useEffect, useState } from 'react'
import type { EditingTourGrant } from '@/lib/editingTour'
import { editingTourSeenKey, welcomeDismissedKey } from '@/lib/welcomeDismissal'
import Tour from './Tour'
import { EDITING_FINISH, editingSteps, TEACHER_FINISH, teacherSteps } from './tours'

type Due = { kind: 'teacher' } | { kind: 'editing'; grants: EditingTourGrant[] } | null

/**
 * Which tour this page load shows, if any (issue 634). The teacher tour comes first, once per account
 * on this browser; the editing-access tour waits for a later page load, and then names every
 * subject-grade it has not been shown for. Unreadable storage shows the teacher tour, as before.
 */
function dueTour(userId: number, grants: EditingTourGrant[]): Due {
  if (typeof window === 'undefined') return null
  try {
    if (!localStorage.getItem(welcomeDismissedKey(userId))) return { kind: 'teacher' }
    const unseen = grants.filter((g) => !localStorage.getItem(editingTourSeenKey(userId, g.id)))
    return unseen.length ? { kind: 'editing', grants: unseen } : null
  } catch {
    return { kind: 'teacher' }
  }
}

/**
 * The welcome tours for a Teacher, with or without editing access. Administrators keep their own
 * checklist dialogs and never get this (the layout leaves it out for them).
 *
 * Shown ONCE (operator, 2026-10-20): a tour is recorded as seen the moment it appears, not when it is
 * closed, so a reload never brings it back. Following a link inside closes it too (a link moves within
 * the same layout, which would otherwise carry the open dialog onto the next page).
 */
export default function WelcomeDialog({
  user,
  forumEnabled,
  editingGrants,
}: {
  user: { id: number; name: string }
  forumEnabled: boolean
  /** The user's editing-access subject-grades; empty for a Teacher without editing access. */
  editingGrants: EditingTourGrant[]
}) {
  const [due, setDue] = useState<Due>(() => dueTour(user.id, editingGrants))

  useEffect(() => {
    if (!due) return
    try {
      if (due.kind === 'teacher') localStorage.setItem(welcomeDismissedKey(user.id), '1')
      else for (const g of due.grants) localStorage.setItem(editingTourSeenKey(user.id, g.id), '1')
    } catch {
      // Storage quota or policy failure: it may show again next time; nothing else to do.
    }
  }, [due, user.id])

  if (!due) return null
  const close = () => setDue(null)

  return due.kind === 'teacher' ? (
    <Tour
      steps={teacherSteps({ name: user.name, forumEnabled })}
      finishLabel={TEACHER_FINISH}
      onClose={close}
    />
  ) : (
    <Tour steps={editingSteps(due.grants)} finishLabel={EDITING_FINISH} onClose={close} />
  )
}
