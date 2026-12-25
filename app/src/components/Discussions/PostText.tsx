import React from 'react'

import LinkedText from '@/components/LinkedText'
import { paragraphsOf } from '@/lib/discussionText'
import { formatKenyaDateTime } from '@/lib/formatDate'
export { default as PostReference } from '../LessonReference'

/** A post's text: plain paragraphs (`\n` separates them), with links and labels by `LinkedText`. */
export function PostText({
  text,
  offlineAddresses,
}: {
  text: string
  offlineAddresses?: string[]
}) {
  return (
    <div className="disc-post__text">
      {paragraphsOf(text).map((line, i) => (
        <p key={i}>
          <LinkedText text={line} offlineAddresses={offlineAddresses} />
        </p>
      ))}
    </div>
  )
}

/** "3 Oct 2026, 14:05" — the Messages format, so the two surfaces read alike. */
export const postTime = formatKenyaDateTime
