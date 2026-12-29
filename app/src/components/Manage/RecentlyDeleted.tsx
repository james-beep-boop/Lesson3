'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { API_BASE } from '../../lib/apiBase'
import type { DeletedItem } from '../../lib/deletedItems'
import {
  aresUnitInUse,
  deletedItemsPeriod,
  deletedItemWhat,
  deletedSections,
} from '../../lib/deletedItemsCopy'
import { plural } from '../../lib/plural'
import { caughtErrorMessage, responseErrorMessage } from '../../lib/wireError'
import { ListTable, type ListColumn } from '../ListTable'
import { useDeletedItemsRetention } from './DeletedItemsRetention'
import { filterHeldItems, HeldListTools } from './HeldListTools'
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
  const visible = filterHeldItems(remaining, query)
  const restorable: DeletedItem[] = []
  const blocked = new Map<string, DeletedItem[]>()
  for (const item of visible) {
    const reason = refused[item.id] ?? item.conflict
    if (reason) {
      const rows = blocked.get(reason) ?? []
      rows.push(item)
      blocked.set(reason, rows)
    } else {
      restorable.push(item)
    }
  }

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
        : `Restored ${done} of ${plural(queue.length, 'item')}. The ones that could not be restored are at the bottom, under the reason.`,
    )
    if (done) router.refresh()
  }

  return (
    <>
      <p className="lp-manage__desc">Deleted items are kept here for {period}.</p>
      {remaining.length > 0 && (
        <HeldListTools
          searchLabel="Search recently deleted by title"
          query={query}
          onSearch={setQuery}
          shown={visible.length}
          total={remaining.length}
          action={{
            label: busy ?? `Restore everything (${restorable.length})`,
            disabled: busy !== null || restorable.length === 0,
            onClick: () => void restore(restorable),
          }}
        />
      )}
      {remaining.length === 0 && <p>Nothing deleted in the last {period}.</p>}
      {remaining.length > 0 && visible.length === 0 && <p>No titles match your search.</p>}
      {deletedSections.map(({ id, title }) => {
        const rows = restorable.filter(({ section }) => section === id)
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
      })}
      {[...blocked].map(([reason, rows]) => {
        const title = `Can't restore: ${reason.replace(/\.$/, '')}`
        return (
          <section key={reason} className="list-table__section">
            <h4>
              {title} ({rows.length})
            </h4>
            {reason === aresUnitInUse && (
              <p>To bring one back, first delete the newer lesson plan that uses its ARES unit.</p>
            )}
            <ListTable
              label={title}
              rows={rows}
              columns={columns}
              rowId={(item) => item.id}
              initialSort={{ label: 'When', descending: true }}
              muted
            />
          </section>
        )
      })}
      {/* Always here, so a screen reader announces it. */}
      <p role="status" className="list-table__summary">
        {summary}
      </p>
    </>
  )
}
