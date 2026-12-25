'use client'

import React from 'react'
import { catchError, type ErrorInfo } from 'next/error'

import Wordmark from '@/components/Brand/Wordmark'
import ServerErrorNotice from '@/components/ServerErrorNotice'

/**
 * Catches an error in the App's site shell, the header above all (issue 631). `(frontend)/error.tsx`
 * sits inside the root layout, so it cannot catch the layout's own work. Without this boundary a failed
 * header fell through to Next's bare "Application error" page.
 *
 * Scoped to the App's layout on purpose. An app-wide `global-error.tsx` would also replace the Payload
 * admin's error page, which must stay unchanged. `catchError` passes Next's own `notFound()` and
 * `redirect()` through untouched, and gives `retry()`.
 *
 * The header failed, so the fallback shows only the site name.
 */
function SiteShellError(_props: object, { retry }: ErrorInfo) {
  return (
    <>
      <header className="app-header suite-header">
        <span className="brand">
          <Wordmark />
        </span>
      </header>
      <main className="app-main">
        <ServerErrorNotice onRetry={retry} />
      </main>
    </>
  )
}

export default catchError(SiteShellError)
