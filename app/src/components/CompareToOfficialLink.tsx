import React from 'react'

import { comparePath, planSeries, type VersionSeries } from '../lib/versionSeries'
import NewTabLink from './NewTabLink'

/**
 * The shared inspection step beside candidate-version deletion controls, and beside a presentation's
 * version controls in its editor.
 *
 * The editor lives in Payload's admin root while the comparison pages live in the frontend root, so
 * this is a plain anchor rather than `next/link`. It deliberately opens a new tab: the caller may be
 * deciding whether to delete a candidate, and closing the comparison must return them to the
 * unchanged Manage/editor context.
 */
export default function CompareToOfficialLink({
  series = planSeries,
  parentId,
  officialVersionId,
  candidateVersionId,
  className = 'btn',
}: {
  series?: VersionSeries
  /** The lesson plan's id, or the presentation's with `deckSeries`. */
  parentId: number
  officialVersionId: number
  candidateVersionId: number
  className?: string
}) {
  return (
    <NewTabLink
      className={className}
      href={`${comparePath(series, parentId)}?from=${officialVersionId}&to=${candidateVersionId}`}
      name="Compare to Official"
    />
  )
}
