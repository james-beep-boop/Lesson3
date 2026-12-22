'use client'

import { useConfig } from '@payloadcms/ui'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { apiBaseFrom } from '../../lib/apiBase'
import type { DeletedItem } from '../../lib/deletedItems'
import { deletedItemsPeriod } from '../../lib/deletedItemsCopy'
import { caughtErrorMessage, responseErrorMessage } from '../../lib/wireError'
import { useDeletedItemsRetention } from './DeletedItemsRetention'
import { filterDeletedItems } from './filterDeletedItems'

const deletedAtFormat = new Intl.DateTimeFormat('en-KE', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Africa/Nairobi',
})

const kindLabel: Record<DeletedItem['kind'], string> = {
  'lesson-plans': 'Lesson plan',
  'lesson-bundle-versions': 'Lesson plan version',
  decks: 'Presentation',
  'deck-versions': 'Presentation version',
  'supporting-files': 'Supporting file',
}

export function RecentlyDeleted({ items }: { items: DeletedItem[] }) {
  const retentionDays = useDeletedItemsRetention()
  const { config } = useConfig()
  const router = useRouter()
  const [restored, setRestored] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const remaining = items.filter((item) => !restored.includes(item.id))
  const visible = filterDeletedItems(remaining, query)

  async function restore(item: DeletedItem) {
    setBusy(item.id)
    setError('')
    setNotice('')
    const fallback = 'Could not restore this item. Try again.'
    try {
      const response = await fetch(`${apiBaseFrom(config)}/recently-deleted/${item.id}/restore`, {
        credentials: 'same-origin',
        method: 'POST',
      })
      if (!response.ok) throw new Error(await responseErrorMessage(response, fallback))
      setRestored((ids) => [...ids, item.id])
      setNotice(`Restored “${item.title}”.`)
      router.refresh()
    } catch (cause) {
      setError(caughtErrorMessage(cause, fallback))
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {remaining.length > 0 && (
        <div>
          <input
            type="search"
            className="lp-admin-list__search"
            aria-label="Search recently deleted by title"
            placeholder="Search by title"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />{' '}
          <span aria-live="polite">
            {visible.length} of {remaining.length}
          </span>
        </div>
      )}
      {remaining.length === 0 ? (
        <p>Nothing deleted in the last {deletedItemsPeriod(retentionDays)}.</p>
      ) : visible.length === 0 ? (
        <p>No titles match your search.</p>
      ) : (
        <ul className="lp-manage__list">
          {visible.map((item) => (
            <li key={item.id}>
              <div>
                <strong>{item.title}</strong> · {kindLabel[item.kind]}
                {item.version &&
                  ` · ${item.kind === 'lesson-plans' || item.kind === 'decks' ? 'Official version' : 'Version'} ${item.version}`}
              </div>
              <p>
                Deleted by {item.deletedBy || 'Unknown'} on{' '}
                <time dateTime={item.deletedAt}>
                  {deletedAtFormat.format(new Date(item.deletedAt))}
                </time>
                {' · '}
                {item.daysLeft} {item.daysLeft === 1 ? 'day' : 'days'} left
              </p>
              <button
                type="button"
                className="btn lp-btn"
                disabled={busy !== null}
                aria-label={`Restore ${item.title}${item.version ? ` version ${item.version}` : ''}`}
                onClick={() => void restore(item)}
              >
                {busy === item.id ? 'Restoring…' : 'Restore'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
