'use client'

/**
 * Edit affordances on the lesson-plan detail page (Stage 2b, working-copy model). Shown to anyone
 * with editing access for the plan's subject-grade (a Teacher with editing access, a Subject Admin
 * or a Site Admin). Make Official is offered only when `canMakeOfficial` says so (Subject/Site
 * Admins). Both are state-changing POSTs (CSRF-guarded by the SameSite=Lax cookie), so they're
 * JS-driven, not plain links.
 *
 *   - Edit         → open this version in the admin editor with edit intent (`?edit=1`), landing
 *                    unlocked; "Save" writes a new candidate. No fork-on-open — a DB row is only
 *                    created on Save (Stage 2 model).
 *   - Make Official → the shared `useMakeOfficial` (POST …/make-official) → refresh so the new
 *                    Official is reflected.
 */
import React, { useState } from 'react'
import { useRouter } from 'next/navigation'

import Modal from '@/components/Modal'
import { useMakeOfficial } from '@/components/useMakeOfficial'
import { editVersionHref } from '@/lib/editVersionHref'
import { planSeries } from '@/lib/versionSeries'
import {
  editingAvailableAtWidth,
  EDITING_WIDER_SCREEN_BODY,
  EDITING_WIDER_SCREEN_TITLE,
} from '@/lib/editingViewport'

export default function EditActions({
  versionId,
  canMakeOfficial,
  officialVersionId,
  hasDraft = false,
  canApprove = false,
  imported = false,
  approved = false,
  showClassroomNotice = false,
}: {
  versionId: number
  canMakeOfficial: boolean
  canApprove?: boolean
  imported?: boolean
  approved?: boolean
  showClassroomNotice?: boolean
  /** The signed-in user has a draft on this version: Edit reads "Continue editing" (SPEC §5). */
  hasDraft?: boolean
  /** The plan's Official version id as rendered — drives the "is this one already Official?"
   *  display. */
  officialVersionId: number | null
}) {
  const isOfficial = officialVersionId != null && versionId === officialVersionId
  const router = useRouter()
  const { busy, error, makeOfficial, changeApproval, confirmation } = useMakeOfficial({
    series: planSeries,
    canApprove,
    imported,
    showClassroomNotice,
    versionId,
    onDone: () => router.refresh(),
  })
  const [tooNarrow, setTooNarrow] = useState(false)

  // Edit opens the admin editor for THIS version with edit intent (`?edit=1`), so the form lands
  // unlocked — LessonControls honours the param instead of the read-only default. No fork-on-open —
  // Save creates the candidate. (Server access still gates the actual write via save-as-new.)
  // Carry the lesson the reader was on (the jump nav sets `#lesson-<n>`) as `?lesson=<n>` so the
  // editor's in-form jump nav opens at that same lesson.
  //
  // Below the width threshold Edit stays VISIBLE and explains itself instead of navigating. The
  // check runs at PRESS time, not render time: reading `window` during render would break SSR and
  // desync on hydration, and a resize between paint and click would make a render-time answer stale.
  const onEdit = () => {
    if (!editingAvailableAtWidth(window.innerWidth)) {
      setTooNarrow(true)
      return
    }
    const m = /^#lesson-(\d+)$/.exec(window.location.hash)
    router.push(editVersionHref({ versionId, lesson: m?.[1] }))
  }

  // A fragment, not a wrapper: the buttons must be DIRECT children
  // of the .export-bar flex row to pick up its gap — a wrapping span left them flush together.
  return (
    <>
      {/* Edit renders at EVERY width. Below the threshold it opens the dialog below rather than
          navigating — honest about why, and discoverable for someone who knows the button from a
          desktop. (Not a repeat of the pre-#155 bug, where Edit appeared to work and silently did
          not: this never claims to enter edit mode.) The editor still self-guards on mount, so a
          hand-typed `?edit=1` lands read-only regardless. Make Official stays at all widths — a
          small confirm-gated action, not content editing. */}
      <button type="button" className="btn" disabled={busy} onClick={onEdit}>
        {hasDraft ? 'Continue editing' : 'Edit'}
      </button>
      {tooNarrow && (
        <Modal
          title={EDITING_WIDER_SCREEN_TITLE}
          className="modal--plain"
          onClose={() => setTooNarrow(false)}
        >
          <p className="modal__body">{EDITING_WIDER_SCREEN_BODY}</p>
          <div className="modal__actions">
            {/* Acknowledgement, not a primary action — see the note beside the admin twin. */}
            <button type="button" className="btn" onClick={() => setTooNarrow(false)}>
              Got it
            </button>
          </div>
        </Modal>
      )}
      {canMakeOfficial && !isOfficial && (
        <button type="button" className="btn" disabled={busy} onClick={() => void makeOfficial()}>
          {busy ? 'Updating…' : 'Make Official'}
        </button>
      )}
      {canApprove && isOfficial && (
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void changeApproval(approved)}
        >
          {approved ? 'Remove curation approval' : 'Add curation approval'}
        </button>
      )}
      {confirmation}
      {error && (
        <span role="alert" className="inline-error">
          {error}
        </span>
      )}
    </>
  )
}
