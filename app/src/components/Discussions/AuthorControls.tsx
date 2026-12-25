'use client'

import React, { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'

import FormField from '@/components/FormField'
import { MAX_BODY_LENGTH, MAX_TITLE_LENGTH, WITHDRAWN_TEXT } from '@/lib/discussionText'
import { caughtErrorMessage, responseErrorMessage } from '@/lib/wireError'
import Modal from '../Modal'
import { POST_HINT } from './ComposerParts'

/**
 * Edit and Withdraw, on your own post (issue 1235). The server decides both again
 * (endpoints/discussionAuthor.ts); here Edit only disappears when its time is up. A dialog already open
 * then stays, so the text in it can still be copied after the server refuses it.
 *
 * `editMsLeft` is time left, not a clock time: a school computer's clock is often wrong.
 */
export default function AuthorControls({
  kind,
  id,
  title: savedTitle = '',
  body: savedBody,
  editMsLeft,
}: {
  kind: 'topic' | 'reply'
  id: number
  /** A topic's title. */
  title?: string
  body: string
  editMsLeft: number
}) {
  const router = useRouter()
  const [action, setAction] = useState<'edit' | 'withdraw' | null>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [timeUp, setTimeUp] = useState(false)
  const topic = kind === 'topic'
  const noun = topic ? 'post' : 'reply'
  const editing = action === 'edit'

  useEffect(() => {
    if (editMsLeft === 0) return
    const timer = setTimeout(() => setTimeUp(true), editMsLeft)
    return () => clearTimeout(timer)
  }, [editMsLeft])

  const start = (next: 'edit' | 'withdraw') => {
    setTitle(savedTitle)
    setBody(savedBody)
    setError(null)
    setAction(next)
  }

  const data = { ...(topic ? { title: title.trim() } : {}), body: body.trim() }
  const canSave =
    !!data.body &&
    (!topic || !!data.title) &&
    (data.body !== savedBody || (topic && data.title !== savedTitle))

  const send = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy || !action) return
    setBusy(true)
    setError(null)
    const failed = `The ${noun} could not be ${editing ? 'changed' : 'withdrawn'}. Try again.`
    try {
      const res = await fetch(`/api/discussion-${topic ? 'topics' : 'replies'}/${id}/${action}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editing ? data : {}),
        signal: AbortSignal.timeout(30_000),
      })
      // 409: the text is already gone, in another tab, by a request whose answer was lost, or by the
      // administrator. The page then shows what is true.
      if (!res.ok && res.status !== 409) throw new Error(await responseErrorMessage(res, failed))
      setAction(null)
      router.refresh()
    } catch (caught) {
      setError(caughtErrorMessage(caught, failed))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {editMsLeft > 0 && !timeUp && (
        <button
          type="button"
          className="btn btn--quiet btn--compact"
          aria-label={`Edit your ${noun}`}
          onClick={() => start('edit')}
        >
          Edit
        </button>
      )}
      <button
        type="button"
        className="btn btn--quiet btn--compact"
        aria-label={`Withdraw your ${noun}`}
        onClick={() => start('withdraw')}
      >
        Withdraw
      </button>
      {action && (
        <Modal
          title={`${editing ? 'Edit' : 'Withdraw'} your ${noun}`}
          onClose={() => !busy && setAction(null)}
          closeOnBackdrop={!editing}
        >
          <form className="modal__form" onSubmit={(event) => void send(event)}>
            {editing ? (
              <>
                {topic && (
                  <FormField label="Title">
                    {(ids) => (
                      <input
                        {...ids}
                        type="text"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        maxLength={MAX_TITLE_LENGTH}
                        required
                        readOnly={busy}
                      />
                    )}
                  </FormField>
                )}
                <FormField label={topic ? 'Post' : 'Reply'} hint={POST_HINT}>
                  {(ids) => (
                    <textarea
                      {...ids}
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                      rows={8}
                      maxLength={MAX_BODY_LENGTH}
                      required
                      readOnly={busy}
                    />
                  )}
                </FormField>
              </>
            ) : (
              <p className="modal__body">
                Everyone will see “{WITHDRAWN_TEXT}” instead of your{' '}
                {topic ? 'title and post' : 'reply'}. Replies from others stay. This cannot be
                undone. Existing backups keep the text until they age out.
              </p>
            )}
            {error && (
              <p className="inline-error" role="alert">
                {error}
              </p>
            )}
            <div className="modal__actions modal__actions--pair">
              <button type="button" className="btn" disabled={busy} onClick={() => setAction(null)}>
                Cancel
              </button>
              <button
                type="submit"
                className={editing ? 'btn btn--primary' : 'btn btn--danger'}
                disabled={busy || (editing && !canSave)}
                aria-busy={busy}
              >
                {busy ? 'Working…' : editing ? 'Save' : 'Withdraw'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
