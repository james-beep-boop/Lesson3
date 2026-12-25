import React from 'react'
import Link from 'next/link'

import type { PresentationVersionSummary } from '../lib/personalFavorites'
import { compareVersionOrder } from '../lib/semver'

export default function NewerOfficialPresentationNotice({
  favorite,
  official,
  href,
  className,
}: {
  favorite: PresentationVersionSummary
  official?: PresentationVersionSummary
  href: string
  className?: string
}) {
  if (!official || compareVersionOrder(official, favorite) <= 0) return null
  return (
    <p className={className}>
      A newer Official version ({official.semver}) has come out since your favourite (
      {favorite.semver}). <Link href={href}>Open the Official version</Link>
    </p>
  )
}
