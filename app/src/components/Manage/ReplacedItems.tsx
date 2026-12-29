'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { API_BASE } from '../../lib/apiBase'
import type { ReplacedItem } from '../../lib/replacedItems'
import { MAX_REPLACED_DELETE_ITEMS } from '../../lib/replacedItemsLimits'
import { plural } from '../../lib/plural'
import { caughtErrorMessage, passwordFailureMessage } from '../../lib/wireError'
import { ListTable, SelectionBar, type ListColumn } from '../ListTable'
import { filterHeldItems, HeldListTools } from './HeldListTools'
import { daysLeftColumn, subjectGradeColumn, titleColumn } from './heldItemColumns'

const replacedOnFormat = new Intl.DateTimeFormat('en-KE', {
  dateStyle: 'medium',
  timeZone: 'Africa/Nairobi',
})

const sections = [
  { kind: 'lesson-bundle-versions', title: 'Lesson plans' },
  { kind: 'deck-versions', title: 'Presentations' },
] as const
const what = (item: ReplacedItem) => `Version ${item.version}`
const key = (item: ReplacedItem) => `${item.kind}/${item.id}`

const columns: ListColumn<ReplacedItem>[] = [
  titleColumn,
  subjectGradeColumn,
  { label: 'What', render: what, sortBy: what },
  {
    label: 'Replaced',
    render: (item) => (
      <>
        <span className="phone-only">Replaced on </span>
        <time dateTime={item.replacedAt}>{replacedOnFormat.format(new Date(item.replacedAt))}</time>
      </>
    ),
    sortBy: (item) => Date.parse(item.replacedAt),
  },
  daysLeftColumn,
]

export function ReplacedItems({ items }: { items: ReplacedItem[] }) {
  const router = useRouter()
  const [password, setPassword] = useState('')
  const [gone, setGone] = useState<string[]>([])
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const remaining = items.filter((item) => !gone.includes(key(item)))
  const visible = filterHeldItems(remaining, query)
  const selected = visible.filter((item) => ticked.has(key(item)))

  async function remove(chosen?: ReplacedItem[]) {
    const fallback = 'Could not delete the replaced versions. Try again.'
    setBusy('Deleting…')
    setError('')
    setNotice('')
    try {
      const response = await fetch(`${API_BASE}/replaced-items/${chosen ? 'delete' : 'empty'}`, {
        credentials: 'same-origin',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          chosen ? { password, items: chosen.map(({ kind, id }) => ({ kind, id })) } : { password },
        ),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => undefined)
        throw new Error(passwordFailureMessage(response.status, body, fallback))
      }
      const { deleted } = (await response.json()) as { deleted: number }
      setPassword('')
      setGone((keys) => [...keys, ...(chosen ?? remaining).map(key)])
      setTicked(new Set())
      setNotice(`Deleted ${plural(deleted, 'item')}.`)
      router.refresh()
    } catch (cause) {
      setError(caughtErrorMessage(cause, fallback))
    } finally {
      setBusy(null)
    }
  }

  const deleteDisabled = busy !== null || !password.trim()
  const aboveLimit = selected.length > MAX_REPLACED_DELETE_ITEMS
  return (
    <>
      <p className="lp-manage__desc">
        When an upload replaces a lesson plan or presentation, the old Official is kept here for a
        year, out of sight. Saved versions people made are not here: they stay where they were.
        Anything you delete here goes to Recently deleted for 30 days, so you can still bring it
        back.
      </p>
      {notice && (
        <p className="inline-success" role="status">
          {notice}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {remaining.length === 0 ? (
        <p>Nothing replaced is being kept.</p>
      ) : (
        <>
          <HeldListTools
            searchLabel="Search replaced items by title"
            query={query}
            onSearch={setQuery}
            shown={visible.length}
            total={remaining.length}
            action={{
              label: busy ?? `Delete everything (${remaining.length})`,
              disabled: deleteDisabled,
              danger: true,
              onClick: () => void remove(),
            }}
          />
          <label className="list-table__password">
            Enter your current password to delete
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          {visible.length === 0 && <p>No titles match your search.</p>}
          {sections.map(({ kind, title }) => {
            const rows = visible.filter((item) => item.kind === kind)
            return (
              rows.length > 0 && (
                <section key={kind} className="list-table__section">
                  <h4>
                    {title} ({rows.length})
                  </h4>
                  <ListTable
                    label={title}
                    rows={rows}
                    columns={columns}
                    rowId={key}
                    rowName={(item) => `${item.title} version ${item.version}`}
                    initialSort={{ label: 'Replaced', descending: true }}
                    selection={{ ticked, onChange: setTicked, busy }}
                    rowActions={(item) => (
                      <Link className="btn" href={item.href}>
                        Open
                      </Link>
                    )}
                  />
                </section>
              )
            )
          })}
          {selected.length > 0 && (
            <>
              <SelectionBar
                summary={`${selected.length} selected`}
                busy={busy}
                actionLabel={`Delete selected (${selected.length})`}
                danger
                disabled={deleteDisabled || aboveLimit}
                onClear={() => setTicked(new Set())}
                onAction={() => void remove(selected)}
              />
              {aboveLimit && <p>Choose up to {MAX_REPLACED_DELETE_ITEMS} items at a time.</p>}
            </>
          )}
        </>
      )}
    </>
  )
}
