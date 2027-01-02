import React from 'react'
import Link from 'next/link'

import type { NoteView } from '@/lib/feedbackNotePages'
import { plural } from '@/lib/plural'
import DeleteNote from './DeleteNote'
import { LocalTime } from '../Manage/LocalTime'
import { PostReference, PostText } from './PostText'

function NoteRows({ notes }: { notes: NoteView[] }) {
  return (
    <ul className="disc-note-list">
      {notes.map((note) => (
        <li key={note.id} className="disc-note">
          {note.reference && <PostReference reference={note.reference} />}
          {note.text && <PostText text={note.text} />}
          <p className="disc-row__meta">
            {note.about && `${note.about} · `}
            <LocalTime at={note.writtenAt} />
            {note.original && ` · ${note.original}`}
          </p>
          <div className="disc-note__actions">
            {!note.posted && (
              <Link href={`/discuss/new?note=${note.id}`} className="btn btn--compact">
                Post to forum
              </Link>
            )}
            {note.posted && (
              <span>
                <strong>Posted</strong>
                {note.topicId != null && (
                  <>
                    {' · '}
                    <Link href={`/discuss/${note.topicId}`}>Open the discussion</Link>
                  </>
                )}
              </span>
            )}
            <DeleteNote id={note.id} posted={note.posted} />
          </div>
        </li>
      ))}
    </ul>
  )
}

/** The viewer's own notes for later (issue 1194), above the discussions. Nothing when there are none. */
export default function NotesForLater({
  waiting,
  posted,
}: {
  waiting: NoteView[]
  posted: NoteView[]
}) {
  if (waiting.length === 0 && posted.length === 0) return null
  return (
    <details id="notes-for-later" className="disc-notes" open>
      <summary className="disc-section-title">Notes for later ({waiting.length})</summary>
      {waiting.length > 0 && (
        <p className="disc-notice">
          <strong>You have {plural(waiting.length, 'note')} to review.</strong>{' '}
          {waiting.length === 1
            ? 'Add what is missing, then post it if it is useful, or delete it. Only you can see it until you post it.'
            : 'Add what is missing, then post the useful ones. Delete the rest. Only you can see a note until you post it.'}
        </p>
      )}
      <NoteRows notes={waiting} />
      {posted.length > 0 && (
        <details>
          <summary>Posted notes ({posted.length})</summary>
          <NoteRows notes={posted} />
        </details>
      )}
    </details>
  )
}
