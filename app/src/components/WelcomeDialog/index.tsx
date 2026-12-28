'use client'

import { useEffect, useState, type ComponentProps } from 'react'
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

/** Tours finished or skipped: the teacher tour, and the editing-access tour per subject-grade. */
export interface ToursSeen {
  teacher: boolean
  subjectGradeIds: number[]
}

/**
 * What the account remembers (issue 730), plus what this page has saved to it since the layout drew
 * those props: the layout is not drawn again on client navigation, so its props go stale.
 */
interface Remembered {
  account: ToursSeen
  savedHere: Set<string>
}

const TEACHER = 'teacher'
const seenOn = ({ account, savedHere }: Remembered, id: number | typeof TEACHER) =>
  id === TEACHER
    ? account.teacher || savedHere.has(TEACHER)
    : account.subjectGradeIds.includes(id) || savedHere.has(String(id))

/**
 * What this browser remembers: written by every browser before issue 730, and still written beside the
 * account so a save that failed is retried on the next page load. Unreadable storage remembers nothing.
 */
function browserSeen(userId: number, grants: EditingTourGrant[]): ToursSeen {
  try {
    return {
      teacher: Boolean(localStorage.getItem(welcomeDismissedKey(userId))),
      subjectGradeIds: grants
        .filter((g) => localStorage.getItem(editingTourSeenKey(userId, g.id)))
        .map((g) => g.id),
    }
  } catch {
    return { teacher: false, subjectGradeIds: [] }
  }
}

/**
 * Saves to the account whatever in `seen` it does not have yet, once per page (issue 730). A failed save
 * is left to the browser's copy, which the next page load saves again.
 */
function saveToAccount(userId: number, remembered: Remembered, seen: ToursSeen) {
  const teacher = seen.teacher && !seenOn(remembered, TEACHER)
  const subjectGradeIds = seen.subjectGradeIds.filter((id) => !seenOn(remembered, id))
  if (!teacher && subjectGradeIds.length === 0) return
  if (teacher) remembered.savedHere.add(TEACHER)
  for (const id of subjectGradeIds) remembered.savedHere.add(String(id))
  fetch(`/api/users/${userId}/tour-seen`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(teacher ? { teacher } : {}), subjectGradeIds }),
  }).catch(() => {
    // Offline: the browser's copy is saved on the next page load.
  })
}

/**
 * Which tour this page load shows, if any (issue 634). The teacher tour comes first, once per account;
 * the editing-access tour waits for a later page load, and then names every subject-grade it has not
 * been shown for. A tour counts as seen when the account or this browser remembers it (issue 730).
 * `undefined` on the server, where the browser's storage is unknown: nothing is drawn there.
 */
function dueTour(
  userId: number,
  grants: EditingTourGrant[],
  remembered: Remembered,
): Due | undefined {
  if (typeof window === 'undefined') return undefined
  const browser = browserSeen(userId, grants)
  if (!browser.teacher && !seenOn(remembered, TEACHER)) return { kind: 'teacher' }
  const unseen = grants.filter(
    (g) => !browser.subjectGradeIds.includes(g.id) && !seenOn(remembered, g.id),
  )
  return unseen.length ? { kind: 'editing', grants: unseen } : null
}

/**
 * Records a tour as seen, on the account and in this browser. Called when the tour closes (issue 671),
 * never when it appears: a reload part-way through brings it back from step 1.
 */
function markSeen(userId: number, due: NonNullable<Due>, remembered: Remembered) {
  const seen: ToursSeen =
    due.kind === 'teacher'
      ? { teacher: true, subjectGradeIds: [] }
      : { teacher: false, subjectGradeIds: due.grants.map((g) => g.id) }
  try {
    if (seen.teacher) localStorage.setItem(welcomeDismissedKey(userId), '1')
    for (const id of seen.subjectGradeIds) localStorage.setItem(editingTourSeenKey(userId, id), '1')
  } catch {
    // Storage quota or policy failure: the account still remembers it.
  }
  saveToAccount(userId, remembered, seen)
}

/**
 * The welcome for a signed-in user (issues 634 and 642). Every user gets the teacher tour, once per account
 * on any device (issue 730). An administrator's checklist (`checklist`, when one is due) comes before it
 * (owner decision 2026-12-28, superseding issue 642's order): it welcomes them, and the tour covered it.
 * The tour follows when the checklist is put off, or on the page its other button opens. The two are never
 * shown together, and closing the checklist does not count the tour as seen.
 * The editing-access tour is for Teachers only; the layout never passes it to an administrator.
 *
 * A tour counts as seen once it is finished, skipped, left with Escape, or left by following a link inside
 * it (issue 671, superseding the 2026-10-20 "seen on appearance" rule). A click outside does not close it.
 * Following a link closes it too (a link moves within the same layout, which would otherwise carry the
 * open dialog onto the next page).
 */
export default function WelcomeDialog({
  toursSeen,
  ...props
}: Omit<ComponentProps<typeof Welcome>, 'remembered' | 'onRemindLater'> & {
  /** What the account remembers, read by the layout (issue 730). */
  toursSeen: ToursSeen
}) {
  // Kept while the layout stays mounted, across client navigation (see `Remembered`).
  const [savedHere] = useState(() => new Set<string>())
  // Above the `key` below: opening a box on Manage changes the address, which would bring back a
  // checklist the administrator had just put off.
  const [remindLater, setRemindLater] = useState(false)
  const remembered: Remembered = { account: toursSeen, savedHere }
  const { id: userId } = props.user
  const grants = props.editingGrants
  // A browser that remembers a tour the account does not, from before issue 730, saves it once.
  useEffect(() => {
    saveToAccount(userId, { account: toursSeen, savedHere }, browserSeen(userId, grants))
  }, [userId, grants, toursSeen, savedHere])

  // The layout stays mounted across client navigation, so without this key a tour left open at step 3 would
  // stay there after browser Back to another page. A new page starts it again from step 1 (issue 671), the
  // same as a reload; the key is the route AppMain keys on.
  const pathname = usePathname()
  const location = `${pathname}?${useSearchParams()}`
  if (pathname === TEACHING_PATH || pathname === '/setup') return null
  return (
    <Welcome
      key={location}
      {...props}
      checklist={remindLater ? null : props.checklist}
      onRemindLater={() => setRemindLater(true)}
      remembered={remembered}
    />
  )
}

function Welcome({
  user,
  forumEnabled,
  classroomManager,
  showManage,
  typeLabel,
  editingGrants,

  checklist,
  onRemindLater,
  remembered,
}: {
  user: { id: number; name: string }
  forumEnabled: boolean
  /** "Classroom Navigator is installed on this server" is on, so the account menu shows its button. */
  classroomManager: boolean
  /** The header shows Manage to this user; the tour's drawn top menu does too. */
  showManage: boolean
  /** The first line of this user's account menu, drawn on the Messages step. */
  typeLabel: UserTypeLabel
  /** The user's editing-access subject-grades; empty for a Teacher without editing access. */
  editingGrants: EditingTourGrant[]

  /** An administrator's checklist that is due, or null (every other user). */
  checklist: AdminWelcome | null
  onRemindLater: () => void
  remembered: Remembered
}) {
  const [due, setDue] = useState<Due | undefined>(() => dueTour(user.id, editingGrants, remembered))

  if (due === undefined) return null
  const close = () => {
    if (due) markSeen(user.id, due, remembered)
    setDue(null)
  }

  if (checklist) {
    return <AdminWelcomeDialog name={user.name} welcome={checklist} onRemindLater={onRemindLater} />
  }
  if (due) {
    return due.kind === 'teacher' ? (
      <Tour
        steps={teacherSteps({
          name: user.name,

          header: { forumEnabled, classroomManager, showManage, typeLabel },
        })}
        finishLabel={TEACHER_FINISH}
        onClose={close}
      />
    ) : (
      <Tour steps={editingSteps(due.grants)} finishLabel={EDITING_FINISH} onClose={close} />
    )
  }
  return null
}
