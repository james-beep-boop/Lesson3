'use client'

import { useConfig } from '@payloadcms/ui'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { deletedItemsPeriod } from '@/lib/deletedItemsCopy'
import { responseErrorMessage } from '@/lib/wireError'
import { useDeletedItemsRetention } from './DeletedItemsRetention'

export type RemovedDocument = {
  id: number
  title: string
  collection: 'decks' | 'supporting-files'
  planId: number
  planTitle: string
  lessonRemoved: boolean
  lessons: { number: number; title: string }[]
}

export default function RemovedDocuments({
  rows,
  canDeletePresentations,
}: {
  rows: RemovedDocument[]
  canDeletePresentations: boolean
}) {
  if (!rows.length) return <p className="lp-manage__empty">No documents need a lesson.</p>
  return (
    <>
      <p className="lp-manage__desc">
        Choose a lesson in the Official version to reattach a presentation or document.
      </p>
      <ul className="lp-manage__list">
        {rows.map((row) => (
          <DocumentRow
            key={`${row.collection}:${row.id}`}
            row={row}
            canDelete={row.collection !== 'decks' || canDeletePresentations}
          />
        ))}
      </ul>
    </>
  )
}

function DocumentRow({ row, canDelete }: { row: RemovedDocument; canDelete: boolean }) {
  const retention = deletedItemsPeriod(useDeletedItemsRetention())
  const { config } = useConfig()
  const router = useRouter()
  const [number, setNumber] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function change(method: 'post' | 'delete') {
    if (
      method === 'delete' &&
      !window.confirm(`Delete “${row.title}”? It goes to Recently deleted for ${retention}.`)
    )
      return
    setBusy(true)
    setMessage('')
    try {
      const api = `${config.serverURL || ''}${config.routes.api}`
      const response = await fetch(
        `${api}/${row.collection}/${row.id}/removed-lesson?plan=${row.planId}`,
        {
          method,
          credentials: 'same-origin',
          ...(method === 'post'
            ? {
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ lessonNumber: Number(number) }),
              }
            : {}),
        },
      )
      if (!response.ok)
        throw new Error(await responseErrorMessage(response, 'Could not update this document.'))
      router.refresh()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not update this document.')
      setBusy(false)
    }
  }
  return (
    <li className="lp-document-cleanup__unlinked">
      <div>
        {row.title} · {row.planTitle}
      </div>
      <p>{row.lessonRemoved ? 'Lesson removed' : 'Lesson no longer matches'}</p>
      {row.lessons.length > 0 && (
        <>
          <label>
            Choose a lesson for {row.title}{' '}
            <select
              value={number}
              onChange={(event) => setNumber(event.target.value)}
              disabled={busy}
            >
              <option value="">Choose a lesson</option>
              {row.lessons.map((lesson) => (
                <option key={lesson.number} value={lesson.number}>
                  Lesson {lesson.number} · {lesson.title}
                </option>
              ))}
            </select>
          </label>{' '}
          <button
            type="button"
            className="btn lp-btn"
            disabled={!number || busy}
            onClick={() => void change('post')}
          >
            Reattach
          </button>{' '}
        </>
      )}
      {canDelete && (
        <button
          type="button"
          className="btn lp-btn"
          disabled={busy}
          onClick={() => void change('delete')}
        >
          Delete
        </button>
      )}
      {message && <p role="alert">{message}</p>}
    </li>
  )
}
