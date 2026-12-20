'use client'

/**
 * Make Official, shared by the lesson page (lesson plans) and the version view's bar (presentations,
 * issue 740). One confirm, one request; the version series decides the URL.
 *
 * Making a version Official never deletes anything (issue 1052): the previous Official stays as an
 * ordinary version, and Cancel does nothing.
 */
import { useState } from 'react'

import { caughtErrorMessage, responseErrorMessage } from '../lib/wireError'
import type { VersionSeries } from '../lib/versionSeries'

const MARK_OFFICIAL_FAILED = "Couldn't mark this version Official. Please try again."

export function useMakeOfficial({
  series,
  versionId,
  onDone,
}: {
  series: VersionSeries
  versionId: number | string
  /** Runs after a successful promotion (each caller refreshes what it shows). */
  onDone: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const makeOfficial = async () => {
    if (!window.confirm('Make this the Official version?')) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/${series.versions}/${versionId}/make-official`, {
        method: 'POST',
        credentials: 'same-origin',
      })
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
