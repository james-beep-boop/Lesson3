'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import FormField from '@/components/FormField'
import { TeachingGrid } from '@/components/TeachingGrid'
import { MAX_MESSAGE_LENGTH } from '@/lib/messageText'
import { canEditEveryOpenCell, type GridColumn, type GridRow } from '@/lib/teachingGrid'
import { caughtErrorMessage, responseErrorMessage } from '@/lib/wireError'

const failed = "Couldn't send your request. Please try again."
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
  const [writing, setWriting] = useState(false)
  const [messageBusy, setMessageBusy] = useState(false)
  const [messageSent, setMessageSent] = useState(false)
  const nothingToAsk = canEditEveryOpenCell(rows, columns)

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
    <>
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
            {nothingToAsk ? (
              <>
                <p>You can already edit everything on this site.</p>
                {/* Finishes the first-sign-in step, exactly like Skip for now. */}
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => void submit(true)}
                >
                  Continue
                </button>
              </>
            ) : (
              <>
                <button type="submit" className="btn btn--primary" disabled={!selected.size}>
                  Send editing requests ({selected.size})
                </button>
                <button
                  type="button"
                  className="teaching-grid__link"
                  onClick={() => void submit(true)}
                >
                  Skip for now
                </button>
              </>
            )}
            <button
              type="button"
              className="teaching-grid__link"
              aria-expanded={writing}
              disabled={messageBusy}
              onClick={() => {
                setMessageSent(false)
                setWriting(!writing)
              }}
            >
              Message the Site Administrator
            </button>
          </div>
        </fieldset>
        {sent && <p role="status">Request sent. You’ll get a Message when it’s approved.</p>}
        {error && <p role="alert">{error}</p>}
      </form>
      {writing && (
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
      {messageSent && <p role="status">Your message was sent to the Site Administrator.</p>}
    </>
  )
}
