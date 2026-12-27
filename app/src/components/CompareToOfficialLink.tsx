import React from 'react'

import { comparePath, planSeries, type VersionSeries } from '../lib/versionSeries'
import NewTabLink from './NewTabLink'

interface OfficialComparison {
  series?: VersionSeries
  /** The lesson plan's id, or the presentation's with `deckSeries`. */
  parentId: number
  officialVersionId: number
  candidateVersionId: number
}

/** The comparison opened by this link, and by the presentation editor's More menu while editing. */
export const compareToOfficialHref = ({
  series = planSeries,
  parentId,
  officialVersionId,
  candidateVersionId,
}: OfficialComparison): string =>
  `${comparePath(series, parentId)}?from=${officialVersionId}&to=${candidateVersionId}`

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
  className = 'btn',
  ...comparison
}: OfficialComparison & { className?: string }) {
  return (
    <NewTabLink
      className={className}
      href={compareToOfficialHref(comparison)}
      name="Compare to Official"
    />
  )
}
