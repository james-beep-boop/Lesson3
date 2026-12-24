import React from 'react'
import type { ReferenceView } from '@/lib/lessonReference'
import NewTabLink from './NewTabLink'

/** Said in place of the links when the referenced version is gone (`lessonHref` is null). */
export const VersionUnavailable = () => (
  <span className="muted">(this version is no longer available)</span>
)

/**
 * A reference on one line, in Messages and in notes for later. A forum post shows its reference in a
 * frame instead (`Discussions/PostReferenceFrame.tsx`), from the same `ReferenceView`.
 *
 * The stored label survives deletion. An unavailable version gets text, never an Official link.
 * A presentation reference (issue 654) reads "Presentation:" and has no Compare changes.
 *
 * Both links open a new tab (operator decision 2026-10-22), like the URLs in post text: a reader
 * following a reference keeps their place in the thread or message.
 */
export default function LessonReference({
  reference,
  className = 'disc-ref',
}: {
  reference: ReferenceView
  className?: string
}) {
  return (
    <p className={`lesson-reference ${className}`}>
      <span className="muted">{reference.presentation ? 'Presentation:' : 'Lesson:'}</span>{' '}
      {reference.lessonHref ? (
        <NewTabLink href={reference.lessonHref} name={reference.label} />
      ) : (
        <span>
          {reference.label} <VersionUnavailable />
        </span>
      )}
      {reference.compareHref && (
        <>
          {' · '}
          <NewTabLink href={reference.compareHref} name="Compare changes" />
        </>
      )}
    </p>
  )
}
