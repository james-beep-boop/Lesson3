'use client'

import { useLayoutEffect, useRef, useState } from 'react'

import PageHeader from '@/components/PageHeader'
import FormField from '@/components/FormField'
import { TeachingGrid } from '@/components/TeachingGrid'
import { MAX_MESSAGE_LENGTH } from '@/lib/messageText'
import { PRODUCT_NAME } from '@/lib/productName'
import type { GridColumn, GridRow } from '@/lib/teachingGrid'
import { caughtErrorMessage, responseErrorMessage } from '@/lib/wireError'

const saveFailed = "Couldn't save what you teach. Please try again."
const requestFailed = "Couldn't send your request. Please try again."
const messageFailed = "Couldn't send the message. Please try again."

/** Message the Site Administrator (#856): a short note for a subject or grade that isn't listed.
 * The server sends it to every Site Administrator; the caller never chooses the recipients.
 * `busy` lives in the parent so its toggle stays disabled while a send is pending: closing and
 * reopening mid-send would let the earlier send's success close a new, unsent draft. */
function SiteAdminMessage({
  busy,
  setBusy,
  close,
  sent,
}: {
  busy: boolean
  setBusy: (busy: boolean) => void
  close: () => void
  sent: () => void
}) {
  const [body, setBody] = useState('')
  const [error, setError] = useState<string | null>(null)

  async function send() {
    if (busy || !body.trim()) return
    setBusy(true)
    setError(null)
    try {
      const response = await fetch('/api/messages/to-site-administrators', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ body: body.trim() }),
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok) throw new Error(await responseErrorMessage(response, messageFailed))
      sent()
    } catch (cause) {
      setError(caughtErrorMessage(cause, messageFailed))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="msg-reply">
      <FormField
        label="Message to the Site Administrator"
        hint="Say which subject or grade you teach that isn't on the list."
      >
        {(ids) => (
          <textarea
            {...ids}
            className="msg-reply__body"
            value={body}
            onChange={(event) => setBody(event.target.value)}
            rows={3}
            maxLength={MAX_MESSAGE_LENGTH}
            disabled={busy}
            autoFocus
          />
        )}
      </FormField>
      <div className="msg-reply__actions">
        <button
          type="button"
          className="btn btn--primary"
          disabled={busy || !body.trim()}
          aria-busy={busy}
          onClick={() => void send()}
        >
          {busy ? 'Sending…' : 'Send message'}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={close}>
          Cancel
        </button>
        {error && (
          <span role="alert" className="inline-error">
            {error}
          </span>
        )}
      </div>
    </div>
  )
}

export function TeachingForm({
  rows,
  columns,
  userId,
  teaches,
  next,
}: {
  rows: GridRow[]
  columns: GridColumn[]
  userId: number
  teaches: number[]
  next: string
}) {
  const [selected, setSelected] = useState(() => new Set(teaches))
  const [requestRows, setRequestRows] = useState<GridRow[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [writing, setWriting] = useState(false)
  const [messageBusy, setMessageBusy] = useState(false)
  const [messageSent, setMessageSent] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)

  useLayoutEffect(() => {
    if (requestRows) heading.current?.focus()
  }, [requestRows])

  const requestColumns = requestRows
    ? columns.filter(({ grade }) => requestRows.some(({ cells }) => cells[grade]))
    : columns

  async function submit(action: 'save' | 'skip' | 'request') {
    if (busy) return
    const requesting = action === 'request'
    const failed = requesting ? requestFailed : saveFailed
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(
        requesting ? '/api/editing-access-requests/submit' : `/api/users/${userId}/teaches`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(
            action === 'skip' ? { skip: true } : { subjectGradeIds: [...selected] },
          ),
          signal: AbortSignal.timeout(30_000),
        },
      )
      if (!response.ok) throw new Error(await responseErrorMessage(response, failed))
      if (action === 'save') {
        const { canAsk }: { canAsk: number[] } = await response.json()
        const eligible = new Set(canAsk)
        const filtered = rows.flatMap((row) => {
          const cells = Object.fromEntries(
            columns.flatMap(({ grade, comingLater }) => {
              const cell = row.cells[grade]
              return cell && !comingLater && selected.has(cell.id) && eligible.has(cell.id)
                ? [[grade, cell]]
                : []
            }),
          )
          return Object.keys(cells).length ? [{ ...row, cells }] : []
        })
        if (filtered.length) {
          setSelected(new Set())
          setRequestRows(filtered)
          return
        }
      }
      window.location.replace(next)
    } catch (cause) {
      setError(caughtErrorMessage(cause, failed))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <PageHeader
        title={requestRows ? 'Would you also like to help edit?' : 'What do you teach?'}
        titleRef={heading}
      />
      {requestRows ? (
        <p>
          This is optional. Teachers with editing access can improve the words in lesson plans and
          presentations. Your subject administrator decides.{' '}
          <strong>You can use all the lesson plans either way.</strong>
        </p>
      ) : (
        <p>
          Tick the subjects and grades you teach. {PRODUCT_NAME} will show these lesson plans first.
          You can still see every subject.
        </p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!requestRows || selected.size) void submit(requestRows ? 'request' : 'save')
        }}
      >
        <fieldset className="teaching-grid__fieldset" disabled={busy}>
          <legend className="visually-hidden">
            {requestRows
              ? 'Choose where to ask for editing access'
              : 'Choose your subjects and grades'}
          </legend>
          {rows.length ? (
            <TeachingGrid
              rows={requestRows ?? rows}
              columns={requestColumns}
              label={requestRows ? 'Subjects you can ask to help edit' : undefined}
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
            <button
              type="submit"
              className="btn btn--primary"
              disabled={!!requestRows && !selected.size}
            >
              {requestRows ? `Ask for editing access (${selected.size})` : 'Save'}
            </button>
            {requestRows ? (
              <button
                type="button"
                className="link-button link-button--tall"
                onClick={() => window.location.replace(next)}
              >
                No thanks
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="link-button link-button--tall"
                  onClick={() => void submit('skip')}
                >
                  Skip for now
                </button>
                <button
                  type="button"
                  className="link-button link-button--tall"
                  aria-expanded={writing}
                  disabled={messageBusy}
                  onClick={() => {
                    setMessageSent(false)
                    setWriting(!writing)
                  }}
                >
                  Message the Site Administrator
                </button>
              </>
            )}
          </div>
        </fieldset>
        {error && <p role="alert">{error}</p>}
      </form>
      {!requestRows && writing && (
        <SiteAdminMessage
          busy={messageBusy}
          setBusy={setMessageBusy}
          close={() => setWriting(false)}
          sent={() => {
            setWriting(false)
            setMessageSent(true)
          }}
        />
      )}
      {!requestRows && messageSent && (
        <p className="inline-success" role="status">
          Your message was sent to the Site Administrator.
        </p>
      )}
    </section>
  )
}
