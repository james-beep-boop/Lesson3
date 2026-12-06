'use client'

import React from 'react'
import Link from 'next/link'

import PageHeader from '@/components/PageHeader'

/**
 * "Something went wrong" for an unexpected error in a reader page (issue 631). Shown inside the site
 * header. It never shows the error's message, stack or digest: the server already logs the error
 * (Next's own log, and `onRequestError` in `src/instrumentation.ts`). An error in the root layout
 * itself, the site header included, is caught by `src/app/global-error.tsx` instead.
 */
export default function ErrorPage({
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <section className="status-page">
      <PageHeader title="Something went wrong on our side." />
      <p>Please try again. If it keeps happening, tell your site administrator.</p>
      <div className="status-page__actions">
        <button type="button" className="btn btn--primary" onClick={() => reset()}>
          Try again
        </button>
        <Link className="btn" href="/">
          Back to lesson plans
        </Link>
      </div>
    </section>
  )
}
