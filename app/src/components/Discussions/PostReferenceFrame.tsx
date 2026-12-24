import React from 'react'

import type { PostReferenceView } from '@/lib/discussionPages'
import { VersionUnavailable } from '../LessonReference'
import NewTabLink from '../NewTabLink'

/**
 * What a post is about, framed under its text (owner decision 2026-12-24): its name, what it is, and
 * buttons to open it and to compare its changes. The addresses are the ones `LessonReference` links to
 * in Messages, and they open a new tab for the same reason. The changes are not shown in the page: long
 * documents would be unwieldy.
 */
export default function PostReferenceFrame({ reference }: { reference: PostReferenceView }) {
  const { name, detail, presentation, lessonHref, compareHref } = reference
  return (
    <div className="disc-frame" role="group" aria-label={`About ${name}`}>
      <div className="disc-frame__text">
        <p className="disc-frame__name">{name}</p>
        <p className="disc-frame__detail">
          {detail} {!lessonHref && <VersionUnavailable />}
        </p>
      </div>
      {lessonHref && (
        <div className="disc-frame__actions">
          <NewTabLink
            className="btn"
            href={lessonHref}
            name={presentation ? 'Open presentation' : 'Open lesson plan'}
          />
          {compareHref && <NewTabLink className="btn" href={compareHref} name="Compare changes" />}
        </div>
      )}
    </div>
  )
}
