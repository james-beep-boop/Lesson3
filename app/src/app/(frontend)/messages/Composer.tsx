'use client'

/**
 * Compose form for /messages — POSTs Payload's default REST (POST /api/messages; `sender` is
 * stamped server-side, creation is rate-limited). State-changing → JS-driven POST (CSRF-guarded
 * by the SameSite=Lax cookie), like FavoriteToggle. `about` (from the lesson page's ?plan=/
 * ?version= handoff) rides along as the optional lesson link; "clear" just drops the params.
 */
import React, { useState } from 'react'
import { useRouter } from 'next/navigation'

import SharingNotice from '@/components/Discussions/SharingNotice'
import FormField from '@/components/FormField'
import PageHeader from '@/components/PageHeader'
import { caughtErrorMessage } from '@/lib/wireError'
import { SEND_FAILED, sendMessage } from './sendMessage'

export default function Composer({
  roster,
  about,
  missingVersion,
  missingPresentation = false,
}: {
  roster: { id: number; name: string }[]
  about: {
    planId: number
    versionId: number | null
    /** Set when the message is about a presentation version instead (issue 654). */
    deckVersionId?: number | null
    title: string
  } | null
  missingVersion: boolean
  missingPresentation?: boolean
}) {
  const router = useRouter()
  const [recipient, setRecipient] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ kind: 'sent' | 'error'; text: string } | null>(null)
  // Collapsed by default (design track D5, critique §6): reading the inbox is the page's primary
  // job; composing is a secondary action behind one button. Arriving with a lesson handoff
  // (?plan=… from "Message a colleague") means compose intent, so the form opens ready.
  const [open, setOpen] = useState(about != null || missingVersion || missingPresentation)

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!recipient || !body.trim() || busy) return
    setBusy(true)
    setNote(null)
    try {
      await sendMessage({
        recipient: Number(recipient),
        body: body.trim(),
        lessonPlan: about?.planId,
        version: about?.versionId,
        deckVersion: about?.deckVersionId,
      })
      setBody('')
      setNote({ kind: 'sent', text: 'Message sent.' })
      router.refresh()
    } catch (err) {
      setNote({
        kind: 'error',
        text: caughtErrorMessage(err, SEND_FAILED),
      })
    }
    setBusy(false)
  }

  return (
    <>
      <PageHeader
        title="Messages"
        actions={
          !open && (
            <button
              type="button"
              className="btn"
              // Clear any stale send-status note from the previous open (CodeRabbit on #89).
              onClick={() => {
                setNote(null)
                setOpen(true)
              }}
            >
              New message
            </button>
          )
        }
      />
      <SharingNotice />
      {open && (
        <form className="msg-compose" onSubmit={onSubmit}>
          <h2>Send a message</h2>
          {missingVersion && (
            <p className="muted" role="status">
              The lesson version you came from is no longer available, so this message has no lesson
              reference.
            </p>
          )}
          {missingPresentation && (
            <p className="muted" role="status">
              The presentation you came from is no longer available, so this message has no
              presentation reference.
            </p>
          )}
          {about && (
            <p className="msg-compose__about">
              About: <strong>{about.title}</strong>{' '}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- existing plain link, kept as is; the rule flags every internal <a> since the [...missing] catch-all route (issue 631) */}
              <a href="/messages" className="msg-compose__clear">
                (clear)
              </a>
            </p>
          )}
          <FormField
            label="To"
            hint="Anyone with a repository account — everyone is listed by name."
          >
            {(ids) => (
              <select
                {...ids}
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                required
                disabled={busy}
              >
                <option value="" disabled>
                  Choose a recipient…
                </option>
                {roster.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            )}
          </FormField>
          <FormField label="Message">
            {(ids) => (
              <textarea
                {...ids}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={4}
                maxLength={5000}
                required
                disabled={busy}
                placeholder="Write a note…"
              />
            )}
          </FormField>
          <div className="msg-compose__actions">
            <button
              type="submit"
              className="btn btn--primary"
              disabled={busy || !recipient || !body.trim()}
              aria-busy={busy}
            >
              {busy ? 'Sending…' : 'Send'}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => setOpen(false)}>
              Close
            </button>
            {note && (
              <span
                className={note.kind === 'error' ? 'inline-error' : 'inline-success'}
                role="status"
              >
                {note.text}
              </span>
            )}
          </div>
        </form>
      )}
    </>
  )
}
