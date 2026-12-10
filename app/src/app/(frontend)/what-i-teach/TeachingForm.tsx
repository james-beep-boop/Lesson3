'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { TeachingGrid } from '@/components/TeachingGrid'
import type { GridColumn, GridRow } from '@/lib/teachingGrid'
import { caughtErrorMessage, responseErrorMessage } from '@/lib/wireError'

const failed = "Couldn't send your request. Please try again."

export function TeachingForm({
  rows,
  columns,
  next,
}: {
  rows: GridRow[]
  columns: GridColumn[]
  next: string | null
}) {
  const router = useRouter()
  const [selected, setSelected] = useState(new Set<number>())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)

  async function submit(skip: boolean) {
    if (busy) return
    setBusy(true)
    setError(null)
    setSent(false)
    try {
      const response = await fetch('/api/editing-access-requests/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ subjectGradeIds: skip ? [] : [...selected], skip }),
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok) throw new Error(await responseErrorMessage(response, failed))
      if (next || skip) {
        window.location.replace(next ?? '/')
        return
      }
      setSelected(new Set())
      setSent(true)
      router.refresh()
    } catch (cause) {
      setError(caughtErrorMessage(cause, failed))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (selected.size) void submit(false)
      }}
    >
      <fieldset className="teaching-grid__fieldset" disabled={busy}>
        <legend className="visually-hidden">Choose your subjects and grades</legend>
        {rows.length ? (
          <TeachingGrid
            rows={rows}
            columns={columns}
            selected={selected}
            toggle={([id], checked) => {
              setSelected((prior) => {
                const next = new Set(prior)
                if (checked) next.add(id)
                else next.delete(id)
                return next
              })
            }}
          />
        ) : (
          <p>Subjects will appear here when your school adds them.</p>
        )}
        <div className="teaching-grid__actions">
          <button type="submit" className="btn btn--primary" disabled={!selected.size}>
            Send request ({selected.size})
          </button>
          <button type="button" className="teaching-grid__link" onClick={() => void submit(true)}>
            {"I don't teach these. Skip"}
          </button>
        </div>
      </fieldset>
      {sent && <p role="status">Request sent. You’ll get a Message when it’s approved.</p>}
      {error && <p role="alert">{error}</p>}
    </form>
  )
}
