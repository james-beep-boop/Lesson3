'use client'

import { useState, type ComponentProps } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import type { UserTypeLabel } from '@/access'
import type { EditingTourGrant } from '@/lib/editingTour'
import { TEACHING_PATH } from '@/lib/teachingGrid'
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
 * Records a tour as seen. Called when the tour closes (issue 671), never when it appears: a reload
 * part-way through brings it back from step 1.
 */
function markSeen(userId: number, due: NonNullable<Due>) {
  try {
    if (due.kind === 'teacher') localStorage.setItem(welcomeDismissedKey(userId), '1')
    else for (const g of due.grants) localStorage.setItem(editingTourSeenKey(userId, g.id), '1')
  } catch {
    // Storage quota or policy failure: it may show again next time; nothing else to do.
  }
}

/**
 * The welcome for a signed-in user (issues 634 and 642). Every user gets the teacher tour first, once per
 * account on this browser. An administrator's checklist (`checklist`, when one is due) follows it:
 * it waits until the tour closes, or shows at once when no tour is due. The two are never shown together.
 * The editing-access tour is for Teachers only; the layout never passes it to an administrator.
 *
 * A tour counts as seen once it is finished, skipped, left with Escape, or left by following a link inside
 * it (issue 671, superseding the 2026-10-20 "seen on appearance" rule). A click outside does not close it.
 * Following a link closes it too (a link moves within the same layout, which would otherwise carry the
 * open dialog onto the next page).
 */
export default function WelcomeDialog(props: ComponentProps<typeof Welcome>) {
  // The layout stays mounted across client navigation, so without this key a tour left open at step 3 would
  // stay there after browser Back to another page. A new page starts it again from step 1 (issue 671), the
  // same as a reload; the key is the route AppMain keys on.
  const pathname = usePathname()
  const location = `${pathname}?${useSearchParams()}`
  if (pathname === TEACHING_PATH) return null
  return <Welcome key={location} {...props} />
}

function Welcome({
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

  if (due === undefined) return null
  const close = () => {
    if (due) markSeen(user.id, due)
    setDue(null)
  }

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
