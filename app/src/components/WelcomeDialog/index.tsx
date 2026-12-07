'use client'

import { useEffect, useState } from 'react'
import type { UserTypeLabel } from '@/access'
import type { EditingTourGrant } from '@/lib/editingTour'
import type { AdminWelcome } from '@/lib/gettingStarted'
import { editingTourSeenKey, welcomeDismissedKey } from '@/lib/welcomeDismissal'
import AdminWelcomeDialog from './AdminWelcomeDialog'
import Tour from './Tour'
import { EDITING_FINISH, editingSteps, TEACHER_FINISH, teacherSteps } from './tours'

type Due = { kind: 'teacher' } | { kind: 'editing'; grants: EditingTourGrant[] } | null

/**
 * Which tour this page load shows, if any (issue 634). The teacher tour comes first, once per account
 * on this browser; the editing-access tour waits for a later page load, and then names every
 * subject-grade it has not been shown for. Unreadable storage shows the teacher tour, as before.
 * `undefined` on the server, where the browser's storage is unknown: nothing is drawn there, so the
 * administrator's checklist cannot show ahead of a tour that is due.
 */
function dueTour(userId: number, grants: EditingTourGrant[]): Due | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    if (!localStorage.getItem(welcomeDismissedKey(userId))) return { kind: 'teacher' }
    const unseen = grants.filter((g) => !localStorage.getItem(editingTourSeenKey(userId, g.id)))
    return unseen.length ? { kind: 'editing', grants: unseen } : null
  } catch {
    return { kind: 'teacher' }
  }
}

/**
 * The welcome for a signed-in user (issues 634 and 642). Every user gets the teacher tour first, once per
 * account on this browser. An administrator's checklist (`checklist`, when one is due) follows it:
 * it waits until the tour closes, or shows at once when no tour is due. The two are never shown together.
 * The editing-access tour is for Teachers only; the layout never passes it to an administrator.
 *
 * Shown ONCE (operator, 2026-10-20): a tour is recorded as seen the moment it appears, not when it is
 * closed, so a reload never brings it back. Following a link inside closes it too (a link moves within
 * the same layout, which would otherwise carry the open dialog onto the next page).
 */
export default function WelcomeDialog({
  user,
  forumEnabled,
  showManage,
  typeLabel,
  editingGrants,
  canEdit,
  checklist,
}: {
  user: { id: number; name: string }
  forumEnabled: boolean
  /** The header shows Manage to this user; the tour's drawn top menu does too. */
  showManage: boolean
  /** The first line of this user's account menu, drawn on the Messages step. */
  typeLabel: UserTypeLabel
  /** The user's editing-access subject-grades; empty for a Teacher without editing access. */
  editingGrants: EditingTourGrant[]
  /** Already able to edit somewhere: step 7 of the teacher tour is left out (issue 642). */
  canEdit: boolean
  /** An administrator's checklist that is due, or null (every other user). */
  checklist: AdminWelcome | null
}) {
  const [due, setDue] = useState<Due | undefined>(() => dueTour(user.id, editingGrants))

  useEffect(() => {
    if (!due) return
    try {
      if (due.kind === 'teacher') localStorage.setItem(welcomeDismissedKey(user.id), '1')
      else for (const g of due.grants) localStorage.setItem(editingTourSeenKey(user.id, g.id), '1')
    } catch {
      // Storage quota or policy failure: it may show again next time; nothing else to do.
    }
  }, [due, user.id])

  if (due === undefined) return null
  const close = () => setDue(null)

  if (due) {
    return due.kind === 'teacher' ? (
      <Tour
        steps={teacherSteps({
          name: user.name,
          canEdit,
          header: { forumEnabled, showManage, typeLabel },
        })}
        finishLabel={TEACHER_FINISH}
        onClose={close}
      />
    ) : (
      <Tour steps={editingSteps(due.grants)} finishLabel={EDITING_FINISH} onClose={close} />
    )
  }
  return checklist ? <AdminWelcomeDialog name={user.name} welcome={checklist} /> : null
}
