import React from 'react'

import { linkify } from '@/lib/discussionText'
import { isOutsideAddress } from '@/lib/outsideLink'

/**
 * Text a teacher typed, with http(s) URLs as links (§16.4 "Links in text"): discussion posts and
 * messages. Every piece renders as a React text node or an `<a>` — never as HTML — so nothing a teacher
 * types can become markup. Links open in a new tab, without a referrer or a handle back to this page.
 *
 * `offlineAddresses` is set on an Offline school (issue 897): this server's own addresses. A link to
 * anywhere else then carries a "needs internet" label.
 *
 * `lessonPaths` also links a bare `/lessons/<n>`, the short form messages have always accepted.
 */
export default function LinkedText({
  text,
  offlineAddresses,
  lessonPaths = false,
}: {
  text: string
  offlineAddresses?: string[]
  lessonPaths?: boolean
}) {
  return linkify(text).map((seg, i) => (
    <React.Fragment key={i}>
      {seg.kind === 'link' ? (
        <>
          <a href={seg.href} target="_blank" rel="noopener noreferrer">
            {seg.text}
          </a>
          {offlineAddresses && isOutsideAddress(seg.href, offlineAddresses) && (
            <>
              {' '}
              <span className="needs-internet">needs internet</span>
            </>
          )}
        </>
      ) : lessonPaths ? (
        linkLessonPaths(seg.text)
      ) : (
        seg.text
      )}
    </React.Fragment>
  ))
}

const linkLessonPaths = (text: string) =>
  text.split(/(\/lessons\/\d+\b)/g).map((part, i) =>
    /^\/lessons\/\d+$/.test(part) ? (
      <a key={i} href={part}>
        {part}
      </a>
    ) : (
      part
    ),
  )
