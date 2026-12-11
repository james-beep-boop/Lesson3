'use client'

/**
 * Make Official, shared by the lesson page (lesson plans) and the version view's bar (presentations,
 * issue 740). One confirm, one request; the version series decides the URL.
 *
 * Promote always; the confirm only governs whether the previously-Official version is also deleted
 * (atomically, server-side). Cancel keeps it. When deleting, we also send WHICH version the user
 * consented to delete (the Official as the page rendered it) — the server 409s if the pointer moved
 * meanwhile, so a concurrent admin's promotion is never destroyed by stale consent.
 */
import { useEffect, useRef, useState } from 'react'

import { withUnsavedWarning } from './EditRecovery/unsavedWarning'
import { useRestoreAfterDelete } from './Manage/DeletedItemsRetention'
import { caughtErrorMessage, responseErrorMessage } from '../lib/wireError'
import type { VersionSeries } from '../lib/versionSeries'

export const MARK_OFFICIAL_FAILED = "Couldn't mark this version Official. Please try again."

/** The make-official request for a version of `series`. Pure; exported for the tests. */
export function makeOfficialUrl(
  series: VersionSeries,
  versionId: number | string,
  deletePrevious: boolean,
  officialVersionId: number | string | null,
): string {
  const expected = deletePrevious ? `&expectedPreviousOfficialId=${officialVersionId ?? ''}` : ''
  return `/api/${series.versions}/${versionId}/make-official?deletePrevious=${deletePrevious}${expected}`
}

export function useMakeOfficial({
  series,
  versionId,
  officialVersionId,
  onDone,
}: {
  series: VersionSeries
  versionId: number | string
  /** The Official version as rendered: the stale-consent anchor for delete-previous. */
  officialVersionId: number | string | null
  /** Runs after a successful promotion (each caller refreshes what it shows). */
  onDone: () => void
}) {
  const restoreAfterDelete = useRestoreAfterDelete()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The press this view still stands behind. Cleared when the version or its Official changes, or the
  // view goes away, so a confirmation that would open over a different version is never shown: its
  // "this version" and its delete-previous offer would be about what the user is no longer looking at.
  const livePress = useRef<object | null>(null)
  useEffect(
    () => () => {
      livePress.current = null
    },
    [versionId, officialVersionId],
  )

  const makeOfficial = async () => {
    // Held across the warning lookup, so a second click cannot open a second confirmation.
    setBusy(true)
    const press = {}
    livePress.current = press
    // The previous Official is the version the delete would remove; warn when unsaved work is kept on
    // it (SPEC §5). Advisory and fail-open — see `unsavedWorkWarning`.
    const question = `Make this the Official version.\n\nAlso delete the previously-Official version? (Cancel keeps it.) ${restoreAfterDelete}`
    const text =
      officialVersionId != null && String(officialVersionId) !== String(versionId)
        ? await withUnsavedWarning(question, officialVersionId, { collection: series.versions })
        : question
    if (livePress.current !== press) {
      setBusy(false)
      return
    }
    const deletePrevious = window.confirm(text)
    setError(null)
    try {
      const res = await fetch(
        makeOfficialUrl(series, versionId, deletePrevious, officialVersionId),
        { method: 'POST', credentials: 'same-origin' },
      )
      if (!res.ok) throw new Error(await responseErrorMessage(res, MARK_OFFICIAL_FAILED))
      onDone()
      setBusy(false)
    } catch (e) {
      setError(caughtErrorMessage(e, MARK_OFFICIAL_FAILED))
      setBusy(false)
    }
  }

  return { busy, error, makeOfficial }
}
