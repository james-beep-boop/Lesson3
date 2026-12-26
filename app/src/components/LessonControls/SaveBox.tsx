'use client'

import React, { useId, useState } from 'react'

import { MAX_NOTE_LENGTH, MAX_POST_TAGS, type PostTag } from '@/lib/discussionText'
import TagButtons from '../Discussions/TagButtons'
import Modal from '../Modal'

/** Why the teacher changed it. Both parts are optional. */
export interface SaveReason {
  tags: PostTag[]
  note: string
}

/** "You changed slides 5 and 7.", or null when the changed parts are not known. */
function changedSentence(part: string, changed: number[] | null): string | null {
  if (!changed?.length) return null
  const numbers = new Intl.ListFormat('en-GB').format(changed.map(String))
  return `You changed ${part}${changed.length > 1 ? 's' : ''} ${numbers}.`
}

/**
 * The box **Save as new version** opens (issue 1295): what changed, the number the new version should
 * get, and an optional reason. Laid out like the box for a note for later. The editor owns the save, so
 * a failed one leaves this box open with its `error`, and the reason stays in it.
 */
export default function SaveBox({
  part,
  changed,
  nextSemver,
  saving,
  error,
  onSave,
  onClose,
}: {
  /** What the editor calls one changed part: "slide". */
  part: string
  changed: number[] | null
  nextSemver: string | null
  saving: boolean
  error: string | null
  onSave: (reason: SaveReason) => void
  onClose: () => void
}) {
  const [tags, setTags] = useState<PostTag[]>([])
  const [note, setNote] = useState('')
  const id = useId()
  const about = [
    changedSentence(part, changed),
    // "Should": a colleague can save first, and the save takes its number under its own lock.
    nextSemver && `This should make version ${nextSemver}.`,
  ].filter(Boolean)
  return (
    <Modal title="Save as new version" onClose={() => !saving && onClose()}>
      <div className="modal__form">
        {about.length > 0 && <p className="modal__body">{about.join(' ')}</p>}
        <p className="modal__body">
          <strong>Why did you change it?</strong> (optional)
        </p>
        <div
          className="modal__tags"
          role="group"
          aria-label={`Why did you change it? (up to ${MAX_POST_TAGS})`}
        >
          <TagButtons tags={tags} onChange={setTags} disabled={saving} />
        </div>
        <div className="modal__field">
          <label htmlFor={`${id}-note`}>Note (optional)</label>
          <textarea
            id={`${id}-note`}
            aria-describedby={`${id}-hint`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            maxLength={MAX_NOTE_LENGTH}
            readOnly={saving}
          />
          <span id={`${id}-hint`}>Please don&apos;t write students&apos; names or ID numbers.</span>
        </div>
        {error && (
          <p className="modal__error" role="alert">
            {error}
          </p>
        )}
        <div className="modal__actions modal__actions--pair">
          <button type="button" className="btn" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary btn--style-primary"
            disabled={saving}
            aria-busy={saving}
            onClick={() => onSave({ tags, note })}
          >
            {saving ? 'Saving…' : 'Save as new version'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
