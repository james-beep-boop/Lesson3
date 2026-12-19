'use client'

/**
 * The Manage lists that read their rows when their panel is first opened (issue 958): each wraps the
 * existing list component in `usePanelRows`, so the list itself is unchanged.
 */
import React from 'react'

import { CandidateList, type CandidateRow } from '../AdminDashboard/CandidateList'
import type { ReplacedItem } from '../../lib/replacedItems'
import type { VersionSeries } from '../../lib/versionSeries'
import RemovedDocuments, { type RemovedDocument } from './RemovedDocuments'
import { ReplacedItems } from './ReplacedItems'
import { usePanelRows } from './usePanelRows'

/** "Delete individual versions": `GET /api/manage/version-cleanup`. */
export function CleanupVersions({
  series,
  collection,
  emptyText,
  searchLabel,
  renderKey,
  initial,
}: {
  series: 'plans' | 'presentations'
  collection: VersionSeries['versions']
  emptyText: string
  searchLabel: string
  renderKey: string
  initial?: CandidateRow[]
}) {
  const { rows, status } = usePanelRows<CandidateRow>({
    panel: `${series}.versions`,
    path: `/manage/version-cleanup?series=${series}`,
    renderKey,
    initial,
  })
  return (
    <>
      {status}
      {rows && (
        <CandidateList
          rows={rows}
          collection={collection}
          emptyText={emptyText}
          showAuthor
          showContinueEditing={false}
          searchLabel={searchLabel}
        />
      )}
    </>
  )
}

/** "Documents without a lesson", at the top of Presentations and of Supporting documents. */
export function LazyRemovedDocuments({
  collection,
  canDelete,
  renderKey,
  initial,
}: {
  collection: RemovedDocument['collection']
  canDelete?: boolean
  renderKey: string
  initial?: RemovedDocument[]
}) {
  const { rows, status } = usePanelRows<RemovedDocument>({
    panel: collection === 'decks' ? 'presentations' : 'other-files',
    path: `/manage/removed-documents?collection=${collection}`,
    renderKey,
    initial,
    // Usually there is nothing to show here, so no "Loading…" above the panel's other contents.
    quiet: true,
  })
  return (
    <>
      {status}
      {rows && <RemovedDocuments rows={rows} canDelete={canDelete} />}
    </>
  )
}

/** "Replaced plans and presentations": the existing `GET /api/replaced-items`. */
export function LazyReplacedItems({
  renderKey,
  initial,
}: {
  renderKey: string
  initial?: ReplacedItem[]
}) {
  const { rows, status } = usePanelRows<ReplacedItem>({
    panel: 'replaced',
    path: '/replaced-items',
    field: 'items',
    renderKey,
    initial,
  })
  return (
    <>
      {status}
      {rows && <ReplacedItems items={rows} />}
    </>
  )
}
