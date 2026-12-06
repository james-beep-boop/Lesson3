'use client'

import React from 'react'
import Link from 'next/link'

import PageHeader from '@/components/PageHeader'

/**
 * The App's "Something went wrong" content (issue 631), shared by `(frontend)/error.tsx` (a failed
 * page) and `SiteShellBoundary` (a failed site header). It never shows the error's message, stack or
 * digest: the server already logs the error (Next's own log, and `onRequestError` in
 * `src/instrumentation.ts`).
 *
 * `onRetry` must be Next's `retry()`, not `reset()`: `reset()` only clears the boundary and replays
 * the same failed server render, while `retry()` also fetches a fresh one.
 */
export default function ServerErrorNotice({ onRetry }: { onRetry: () => void }) {
  return (
    <section>
      <PageHeader title="Something went wrong on our side." />
      <p>Please try again. If it keeps happening, tell your site administrator.</p>
      <div className="status-page__actions">
        <button type="button" className="btn btn--primary" onClick={() => onRetry()}>
          Try again
        </button>
        <Link className="btn" href="/">
          Back to lesson plans
        </Link>
      </div>
    </section>
  )
}
