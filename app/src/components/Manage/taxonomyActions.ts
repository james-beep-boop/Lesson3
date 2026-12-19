'use client'

/**
 * The write layer shared by Manage → Subjects and Manage → Subject grades.
 *
 * ⚑ THE REQUESTS ARE SHARED; THE FIELDS ARE NOT. The two panels look alike — list, search, create,
 * rename, delete — but their forms genuinely differ (one text field against a relationship, an
 * integer, and a derived read-only title), and a component parameterised over that difference would
 * be a render-prop shell that is harder to read than either panel. What is worth sharing is the part
 * where a mistake is expensive and invisible: how a write is issued, how a busy state is held, and —
 * above all — how a REFUSAL reaches the screen.
 *
 * ⚑ SURFACING THE SERVER'S MESSAGE IS THE POINT OF THIS PR, not a detail of it. Both collections
 * already refuse destructive nonsense with actionable text: `guardSubjectDelete` and
 * `guardSubjectGradeDelete` throw 409s naming what still references the row, and the duplicate
 * `beforeValidate` throws a 400 reading "Grade N already exists for that subject." Those messages
 * exist and were, until now, only reachable through Payload's native table. A panel that swallowed
 * them into "Delete failed" would leave the guards technically working and practically useless —
 * which is why every path here routes through `responseErrorMessage`, and why the design doc specifies
 * "surface the existing 409 guard messages rather than implementing new guards".
 */
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast, useConfig } from '@payloadcms/ui'

import { apiBaseFrom } from '../../lib/apiBase'
import { caughtErrorMessage, responseErrorMessage } from '../../lib/wireError'

type TaxonomyCollection = 'subjects' | 'subject-grades'

/**
 * ⚑ A CLOSED UNION, not `string`. Both panels compare `busy === 'create'` to show "Adding…", and
 * against `string` a typo on either side compiles fine and silently loses the label — a defect no
 * review can see. (Introducing this immediately caught one: the sibling panel still said 'Create'.)
 */
export type TaxonomyOperation = 'create' | 'save' | 'delete'

export interface TaxonomyActions {
  /** The in-flight operation, or null. Drives every control's disabled state. */
  busy: TaxonomyOperation | null
  /** The last refusal, kept in-panel so a 409 is readable next to the row it refers to. */
  error: string | null
  create: (data: Record<string, unknown>, success: string) => Promise<boolean>
  rename: (id: number, data: Record<string, unknown>, success: string) => Promise<boolean>
  remove: (id: number, success: string) => Promise<boolean>
  /** Shows a refusal the panel finds before any request (no request is made), in the same place. */
  refuse: (message: string) => void
  /** Clears the shown error, for when the thing it refers to has changed (a grade box ticked). */
  clearError: () => void
}

export function useTaxonomyActions(collection: TaxonomyCollection): TaxonomyActions {
  const router = useRouter()
  const { config } = useConfig()
  const apiBase = apiBaseFrom(config)
  const [busy, setBusy] = useState<TaxonomyOperation | null>(null)
  const [error, setError] = useState<string | null>(null)

  /**
   * Returns whether it succeeded rather than throwing, because every caller needs to know: a create
   * form clears itself on success and KEEPS the typed values on failure. Retyping a rejected value to
   * read its message again is how a refusal becomes indistinguishable from a broken page.
   *
   * ⚑ PLAIN FUNCTIONS, not `useCallback`. The memoised version was ceremony twice over: `run`
   * depended on `busy`, which flips twice per write, so every write re-created it and the three
   * actions built on it; and the hook returns a fresh object literal anyway, which neither panel
   * memoises and neither row component is `React.memo`'d against. It paid for memoisation and
   * collected none of it.
   */
  const run = async (
    operation: TaxonomyOperation,
    request: () => Promise<Response>,
    success: string,
    fallback: string,
  ): Promise<boolean> => {
    if (busy) return false
    setBusy(operation)
    setError(null)
    try {
      const response = await request()
      if (!response.ok) throw new Error(await responseErrorMessage(response, fallback))
      toast.success(success)
      // The lists are server-loaded (D11: only Users is lazy), so a refresh is what re-renders them —
      // and it also re-renders the OTHER panel, which matters here: renaming a subject rewrites every
      // one of its subject-grades' display names through `refreshSubjectGradeTitles`.
      router.refresh()
      return true
    } catch (caught) {
      const message = caughtErrorMessage(caught, fallback)
      setError(message)
      toast.error(message)
      return false
    } finally {
      setBusy(null)
    }
  }

  const send = (path: string, method: string, data?: Record<string, unknown>) =>
    fetch(`${apiBase}/${collection}${path}`, {
      method,
      credentials: 'include',
      ...(data
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
        : {}),
      signal: AbortSignal.timeout(15_000),
    })

  return {
    busy,
    error,
    create: (data, success) =>
      run('create', () => send('', 'POST', data), success, "Couldn't create it. Please try again."),
    rename: (id, data, success) =>
      run(
        'save',
        () => send(`/${id}`, 'PATCH', data),
        success,
        "Couldn't save your changes. Please try again.",
      ),
    remove: (id, success) =>
      run(
        'delete',
        () => send(`/${id}`, 'DELETE'),
        success,
        "Couldn't delete it. Please try again.",
      ),
    refuse: (message) => setError(message),
    clearError: () => setError(null),
  }
}
