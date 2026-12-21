'use client'

/**
 * Rows for a Manage panel that reads them only once it is opened (issue 958).
 *
 * On big-school data Manage took 3.2 s for a Site Administrator, almost all of it reading rows for
 * panels that were closed. Such a panel now reads its rows from a small GET when it is open:
 *
 *   - `initial` is what the server read because the page arrived with the panel open (`?open=`).
 *     Those rows are shown straight away, with no request.
 *   - `renderKey` is new on every server render of Manage. Everything else on the page is re-read by
 *     `router.refresh()` after a change (a deleted version, a reattached document), so rows from this
 *     hook are re-read too: at once while the panel is open, or when it is next opened.
 *   - The old rows stay on screen while new ones load, so the list below keeps its search text.
 *
 * The component that uses this stays mounted when its panel closes (the ⚑ in `Accordion.tsx`).
 */
import { useConfig } from '@payloadcms/ui'
import React, { useEffect, useState } from 'react'

import { apiBaseFrom } from '@/lib/apiBase'
import { caughtErrorMessage, responseErrorMessage } from '@/lib/wireError'
import { usePanelOpen } from './Accordion'
import type { PanelId } from './panelState'

const LOAD_FAILED = "Couldn't load this list. Please try again."

export function usePanelRows<T>({
  panel,
  path,
  field = 'rows',
  renderKey,
  initial,
  quiet = false,
}: {
  /** The panel whose opening loads the rows. */
  panel: PanelId
  /** API path after `/api`, with its query. */
  path: string
  /** The response field holding the rows. */
  field?: 'rows' | 'items'
  renderKey: string
  initial?: T[]
  /** No "Loading…" line; a failure is still shown. */
  quiet?: boolean
}): { rows: T[] | undefined; status: React.ReactNode; current: boolean } {
  const open = usePanelOpen(panel)
  const { config } = useConfig()
  const url = `${apiBaseFrom(config)}${path}`
  const [data, setData] = useState<{ key: string | null; rows?: T[]; error?: string }>(() =>
    initial ? { key: renderKey, rows: initial } : { key: null },
  )
  const [attempt, setAttempt] = useState(0)
  // Rows the server read for this render win. Adjusted during render, as `useOpenPanels` does, so
  // there is no render with the old rows.
  if (initial && data.key !== renderKey) setData({ key: renderKey, rows: initial })
  const stale = data.key !== renderKey

  useEffect(() => {
    if (!open || !stale) return
    const controller = new AbortController()
    fetch(url, { credentials: 'include', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(await responseErrorMessage(response, LOAD_FAILED))
        const body = (await response.json()) as Record<string, T[]>
        setData({ key: renderKey, rows: body[field] })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setData((current) => ({ ...current, error: caughtErrorMessage(error, LOAD_FAILED) }))
      })
    return () => controller.abort()
  }, [attempt, field, open, renderKey, stale, url])

  const status = data.error ? (
    <p className="lp-manage__error" role="alert">
      {data.error}{' '}
      <button
        type="button"
        className="btn lp-btn"
        onClick={() => {
          setData((current) => ({ ...current, error: undefined }))
          setAttempt((n) => n + 1)
        }}
      >
        Try again
      </button>
    </p>
  ) : open && !quiet && data.rows === undefined ? (
    <p className="lp-manage__desc" role="status">
      Loading…
    </p>
  ) : null
  return { rows: data.rows, status, current: !stale }
}
