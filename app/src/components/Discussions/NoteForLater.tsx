'use client'

/**
 * "Note for later" (issue 1194): a button that opens a small box to jot a private note about the slide or
 * lesson on screen, and leaves the teacher where they were. Used on the lesson plan page and in the
 * presentation editor's slide preview, so it carries both surfaces' button classes.
 */
import React, { useId, useReducer, useState } from 'react'
import Link from 'next/link'

import {
  classifyCreateStatus,
  composerReducer,
  fieldsLocked,
  initialComposerState,
  type ComposerEvent,
  type ComposerState,
} from '@/lib/discussionComposer'
import { MAX_NOTE_LENGTH, MAX_POST_TAGS, type PostTag } from '@/lib/discussionText'
import { plural } from '@/lib/plural'
import { caughtErrorMessage, wireErrorMessage } from '@/lib/wireError'
import { DISCUSSION_READ_EVENT } from '../AppNav/NavigationFreshness'
import Modal from '../Modal'
import type { ReferenceData } from './submitPost'
import TagButtons from './TagButtons'

const FAILED = 'The note could not be saved. Try again.'

/** What the note is about: one saved version, and its lesson or slide. */
type NoteTarget = Pick<ReferenceData, 'refVersion' | 'refDeckVersion' | 'refLesson' | 'refSlide'>

/**
 * One open box, one `clientNoteId`: the composer state mints it when the box opens. After a lost answer
 * the fields lock and Try again sends the same note, because the server returns the note saved first.
 */
function NoteBox({
  target,
  about,
  onSaved,
  onClose,
}: {
  target: NoteTarget
  about: string
  onSaved: (id: number) => void
  onClose: () => void
}) {
  const [state, dispatch] = useReducer(
    (s: ComposerState, e: ComposerEvent) => composerReducer(s, e),
    undefined,
    initialComposerState,
  )
  const [text, setText] = useState('')
  const [tags, setTags] = useState<PostTag[]>([])
  const textId = useId()
  const locked = fieldsLocked(state)
  const sending = state.phase === 'sending'

  const save = async () => {
    dispatch({ type: 'submit' })
    try {
      const res = await fetch('/api/feedback-notes', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...target, clientNoteId: state.key, tags, text: text.trim() }),
        signal: AbortSignal.timeout(30_000),
      })
      if (res.ok) return onSaved(((await res.json()) as { doc: { id: number } }).doc.id)
      const uncertain = classifyCreateStatus(res.status) === 'uncertain'
      dispatch({
        type: uncertain ? 'uncertain' : 'refused',
        message: await wireErrorMessage(res, FAILED),
      })
    } catch (error) {
      dispatch({ type: 'uncertain', message: caughtErrorMessage(error, FAILED) })
    }
  }

  return (
    <Modal title="Note for later" onClose={() => !sending && onClose()}>
      <div className="modal__form">
        <p className="modal__body">{about}.</p>
        <p className="modal__body">
          Only you can see these notes. They stay on this school&apos;s server.
        </p>
        <div className="modal__tags" role="group" aria-label={`Tags (up to ${MAX_POST_TAGS})`}>
          <TagButtons tags={tags} onChange={setTags} disabled={locked} />
        </div>
        <div className="modal__field">
          <label htmlFor={textId}>Note</label>
          <textarea
            id={textId}
            aria-describedby={`${textId}-hint`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={MAX_NOTE_LENGTH}
            readOnly={locked}
          />
          <span id={`${textId}-hint`}>
            Please don&apos;t write learners&apos; names or ID numbers.
          </span>
        </div>
        {state.message && (
          <p className="modal__error" role="alert">
            {state.message}
          </p>
        )}
        <div className="modal__actions modal__actions--pair">
          <button type="button" className="btn" disabled={sending} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary btn--style-primary"
            disabled={sending || (!text.trim() && tags.length === 0)}
            aria-busy={sending}
            onClick={() => void save()}
          >
            {sending ? 'Saving…' : state.phase === 'uncertain' ? 'Try again' : 'Save'}
          </button>
        </div>
      </div>
    </Modal>
  )
}

export default function NoteForLater({
  target,
  about,
  waiting,
}: {
  target: NoteTarget
  /** What the box says the note is about, such as "Lesson 3" or "Slide 5". */
  about: string
  /** The ids of the notes waiting on this lesson. Given, their count is shown with a link to them. */
  waiting?: number[]
}) {
  const [open, setOpen] = useState(false)
  // Saved here since the server last sent `waiting`. A page refresh sends a new list, which already has
  // them (or no longer does, once posted or deleted), so they are counted once.
  const [saved, setSaved] = useState<number[]>([])
  const [listed, setListed] = useState(waiting)
  if (waiting !== listed) {
    setListed(waiting)
    setSaved([])
  }
  const count = new Set([...(waiting ?? []), ...saved]).size
  return (
    <>
      <button
        type="button"
        className="btn btn--quiet btn--compact lp-btn--quiet lp-btn--compact"
        onClick={() => setOpen(true)}
      >
        Note for later
      </button>
      {saved.length > 0 && (
        <span role="status">
          Note saved.{waiting === undefined && ' It is under Notes for later on the Discuss page.'}
        </span>
      )}
      {waiting !== undefined && count > 0 && (
        <Link href="/discuss#notes-for-later">You have {plural(count, 'note')} on this lesson</Link>
      )}
      {open && (
        <NoteBox
          target={target}
          about={about}
          onClose={() => setOpen(false)}
          onSaved={(id) => {
            setOpen(false)
            setSaved((ids) => [...ids, id])
            // The number beside Discuss is one higher now: ask the nav to read it again.
            window.dispatchEvent(new Event(DISCUSSION_READ_EVENT))
          }}
        />
      )}
    </>
  )
}
