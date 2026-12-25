'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { API_BASE } from '../../lib/apiBase'
import type { DeletedItem } from '../../lib/deletedItems'
import { deletedItemsPeriod, deletedItemWhat, deletedSections } from '../../lib/deletedItemsCopy'
import { plural } from '../../lib/plural'
import { caughtErrorMessage, responseErrorMessage } from '../../lib/wireError'
import { ListTable, type ListColumn } from '../ListTable'
import { useDeletedItemsRetention } from './DeletedItemsRetention'
import { filterDeletedItems } from './filterDeletedItems'
import { daysLeftColumn, subjectGradeColumn, titleColumn } from './heldItemColumns'

const deletedAtFormat = new Intl.DateTimeFormat('en-KE', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Africa/Nairobi',
})

const columns: ListColumn<DeletedItem>[] = [
  titleColumn,
  subjectGradeColumn,
  {
    label: 'What',
    render: (item) => (
      <>
        {deletedItemWhat(item)}
        {item.wasOfficial && (
          <>
            {' '}
            <span className="official-tag">Official</span>
          </>
        )}
      </>
    ),
    sortBy: deletedItemWhat,
  },
  {
    label: 'Deleted by',
    render: (item) => (
      <>
        <span className="phone-only">Deleted by </span>
        {item.deletedBy || 'Unknown'}
      </>
    ),
    sortBy: (item) => item.deletedBy || 'Unknown',
  },
  {
    label: 'When',
    render: (item) => (
      <time dateTime={item.deletedAt}>{deletedAtFormat.format(new Date(item.deletedAt))}</time>
    ),
    sortBy: (item) => Date.parse(item.deletedAt),
  },
  daysLeftColumn,
]

const isVersion = ({ kind }: DeletedItem) =>
  kind === 'lesson-bundle-versions' || kind === 'deck-versions'

export function RecentlyDeleted({ items }: { items: DeletedItem[] }) {
  const period = deletedItemsPeriod(useDeletedItemsRetention())
  const router = useRouter()
  const [restored, setRestored] = useState<string[]>([])
  // Kept until the page is opened again: another restore says nothing about these.
  const [refused, setRefused] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [summary, setSummary] = useState('')
  const [query, setQuery] = useState('')
  const remaining = items.filter((item) => !restored.includes(item.id))
  const visible = filterDeletedItems(remaining, query)
  const reasonFor = ({ id, conflict }: DeletedItem) => refused[id] ?? conflict ?? undefined
  const restorable = visible.filter((item) => !reasonFor(item))

  async function restore(chosen: DeletedItem[]) {
    // Newest first, whatever the table's order: a plan was deleted after the versions and files that
    // need it back before they can be restored.
    const queue = items.filter((item) => chosen.includes(item))
    const fallback = 'Something went wrong. Open this page again to retry.'
    let done = 0
    setSummary('')
    for (const [index, { id }] of queue.entries()) {
      setBusy(`Restoring ${index + 1} of ${queue.length}…`)
      try {
        const response = await fetch(`${API_BASE}/recently-deleted/${id}/restore`, {
          credentials: 'same-origin',
          method: 'POST',
        })
        if (!response.ok) throw new Error(await responseErrorMessage(response, fallback))
        done += 1
        setRestored((ids) => [...ids, id])
      } catch (cause) {
        const reason = caughtErrorMessage(cause, fallback)
        setRefused((reasons) => ({ ...reasons, [id]: reason }))
      }
    }
    setBusy(null)
    setSummary(
      done === queue.length
        ? `Restored ${plural(done, 'item')}.`
        : `Restored ${done} of ${plural(queue.length, 'item')}. The reason is under each title that could not be restored.`,
    )
    if (done) router.refresh()
  }

  return (
    <>
      <p className="lp-manage__desc">Deleted items are kept here for {period}.</p>
      {remaining.length > 0 && (
        <div className="list-table__tools">
          <input
            type="search"
            className="lp-admin-list__search"
            aria-label="Search recently deleted by title"
            placeholder="Search by title"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <span aria-live="polite">
            {visible.length} of {remaining.length}
          </span>
          <button
            type="button"
            className="btn"
            disabled={busy !== null || restorable.length === 0}
            onClick={() => void restore(restorable)}
          >
            {busy ?? `Restore everything (${restorable.length})`}
          </button>
        </div>
      )}
      {remaining.length === 0 ? (
        <p>Nothing deleted in the last {period}.</p>
      ) : visible.length === 0 ? (
        <p>No titles match your search.</p>
      ) : (
        deletedSections.map(({ id, title }) => {
          const rows = visible.filter(({ section }) => section === id)
          return (
            rows.length > 0 && (
              <section key={id} className="list-table__section">
                <h4>
                  {title} ({rows.length})
                </h4>
                <ListTable
                  label={title}
                  rows={rows}
                  columns={columns}
                  rowId={(item) => item.id}
                  // "deleted": the lists to delete from, on this same page, have "Select <title>".
                  rowName={(item) =>
                    `deleted ${item.title}${isVersion(item) ? ` version ${item.version}` : ''}`
                  }
                  disabledReason={(item) => {
                    const reason = reasonFor(item)
                    return reason && `Can't restore: ${reason}`
                  }}
                  initialSort={{ label: 'When', descending: true }}
                  selection={{
                    actionLabel: (count) => `Restore selected (${count})`,
                    onAction: (chosen) => void restore(chosen),
                    busy,
                  }}
                />
              </section>
            )
          )
        })
      )}
      {/* Always here, so a screen reader announces it. Below the tables: reasons are on their rows. */}
      <p role="status" className="list-table__summary">
        {summary}
      </p>
    </>
  )
}
