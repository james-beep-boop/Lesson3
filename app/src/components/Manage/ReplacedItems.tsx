'use client'

/**
 * Manage → Replaced plans and presentations (issue 770; Site administrators only, and shown only
 * when there is something in it). The imported versions an upload replaced, kept out of sight for a
 * year. Delete now and Empty ask for the Site administrator's password again; the server deletes
 * through the normal delete, so each version also sits in Recently deleted.
 */
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { API_BASE } from '../../lib/apiBase'
import type { ReplacedItem } from '../../lib/replacedItems'
import { caughtErrorMessage, passwordFailureMessage } from '../../lib/wireError'
import { ListTable, type ListColumn } from '../ListTable'
import { daysLeftColumn, subjectGradeColumn, titleColumn } from './heldItemColumns'

const replacedOnFormat = new Intl.DateTimeFormat('en-KE', {
  dateStyle: 'medium',
  timeZone: 'Africa/Nairobi',
})

const kindLabel: Record<ReplacedItem['kind'], string> = {
  'lesson-bundle-versions': 'Lesson plan',
  'deck-versions': 'Presentation',
}
const what = (item: ReplacedItem) => `${kindLabel[item.kind]}, version ${item.version}`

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
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const key = (item: ReplacedItem) => `${item.kind}/${item.id}`
  const visible = items.filter((item) => !gone.includes(key(item)))

  async function remove(path: string, busyKey: string, done: () => void, fallback: string) {
    setBusy(busyKey)
    setError('')
    setNotice('')
    try {
      const response = await fetch(`${API_BASE}/replaced-items/${path}`, {
        credentials: 'same-origin',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => undefined)
        throw new Error(passwordFailureMessage(response.status, body, fallback))
      }
      setPassword('')
      done()
      router.refresh()
    } catch (cause) {
      setError(caughtErrorMessage(cause, fallback))
    } finally {
      setBusy(null)
    }
  }

  const noPassword = !password.trim()
  return (
    <>
      <p className="lp-manage__desc">
        When an upload replaces a lesson plan or presentation, the old Official is kept here for a
        year, out of sight. Saved versions people made are not here: they stay where they were.
        Deleting one here also puts it in Recently deleted.
      </p>
      {notice && (
        <p className="inline-success" role="status">
          {notice}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {visible.length === 0 ? (
        <p>Nothing replaced is being kept.</p>
      ) : (
        <>
          <label>
            Enter your current password to delete
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          {/* No tick boxes: every delete checks the password again, and those checks are limited per
              hour. Empty deletes them all with one check. */}
          <ListTable
            label="Replaced plans and presentations"
            rows={visible}
            columns={columns}
            rowId={key}
            rowName={(item) => `${item.title} version ${item.version}`}
            initialSort={{ label: 'Replaced', descending: true }}
            rowActions={(item) => (
              <>
                <Link className="btn" href={item.href}>
                  Open
                </Link>
                <button
                  type="button"
                  className="btn"
                  disabled={busy !== null || noPassword}
                  aria-label={`Delete now ${item.title} version ${item.version}`}
                  onClick={() =>
                    void remove(
                      `${item.kind}/${item.id}/delete`,
                      key(item),
                      () => {
                        setGone((keys) => [...keys, key(item)])
                        setNotice(`Deleted “${item.title}” version ${item.version}.`)
                      },
                      'Could not delete this version. Try again.',
                    )
                  }
                >
                  {busy === key(item) ? 'Deleting…' : 'Delete now'}
                </button>
              </>
            )}
          />
          <button
            type="button"
            className="btn"
            disabled={busy !== null || noPassword}
            onClick={() =>
              void remove(
                'empty',
                'empty',
                () => {
                  setGone(items.map(key))
                  setNotice('Emptied. Everything that was here is in Recently deleted.')
                },
                'Could not empty the list. Try again.',
              )
            }
          >
            {busy === 'empty' ? 'Emptying…' : 'Empty'}
          </button>
        </>
      )}
    </>
  )
}
