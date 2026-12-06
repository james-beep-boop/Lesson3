'use client'

import React from 'react'

import ServerErrorNotice from '@/components/ServerErrorNotice'

/**
 * "Something went wrong" for an unexpected error in a reader page (issue 631), inside the site header.
 * An error in the header itself is caught by `SiteShellBoundary` in `layout.tsx` instead.
 */
export default function ErrorPage({
  retry,
}: {
  error: Error & { digest?: string }
  reset: () => void
  retry: () => void
}) {
  return <ServerErrorNotice onRetry={retry} />
}
