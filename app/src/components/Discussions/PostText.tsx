import React from 'react'

import LinkedText from '@/components/LinkedText'
import { paragraphsOf } from '@/lib/discussionText'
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
