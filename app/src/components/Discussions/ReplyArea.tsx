'use client'

/**
 * The foot of a thread page: the reply box, or — straight after you posted — a confirmation with Back to
 * discussions and Add a reply (issue 755). Landing on your own post with an open reply box read as an
 * invitation to reply to yourself.
 *
 * `postedId` is the composer's `?posted=<id>` (`useComposer`), new for every post. It is taken out of the
 * address bar as soon as the page shows, so a reload, a copied link or Back opens the thread as usual.
 *
 * ⚑ DERIVED FROM THE PROP, NEVER KEYED OR SEEDED ON MOUNT (review of #755). Next.js keeps this component
 * mounted across renders of the same thread, so state seeded once went stale: Previous after posting kept
 * the confirmation over a page with no flag. Keying it on the thread's `lastSeq` instead remounted the
 * reply box whenever anyone's reply arrived on a refresh, losing an unfinished draft. So the only state is
 * which post's confirmation you dismissed; the reply box stays in one place in the tree and keeps its text.
 */
import React, { useEffect, useState } from 'react'
import Link from 'next/link'

import { POSTED_PARAM } from '@/lib/discussionPaging'
import ReplyComposer from './ReplyComposer'

export default function ReplyArea({
  postedId,
  ...composer
}: {
  /** The just-posted flag's value, or null when the page was opened any other way. */
  postedId: string | null
  authorId: number
  topicId: number
  joinedAtSeq: number
}) {
  const [dismissedFor, setDismissedFor] = useState<string | null>(null)

  useEffect(() => {
    if (postedId == null) return
    const url = new URL(window.location.href)
    url.searchParams.delete(POSTED_PARAM)
    // `null` state: Next.js syncs a plain replaceState into its router without fetching the page again.
    window.history.replaceState(null, '', url)
  }, [postedId])

  if (postedId == null || dismissedFor === postedId) {
    return <ReplyComposer {...composer} autoFocus={postedId != null} />
  }
  return (
    <section className="disc-compose" aria-label="Posted">
      <p className="inline-success" role="status">
        Your post is up.
      </p>
      <div className="disc-compose__actions">
        <Link className="btn btn--primary" href="/discuss">
          Back to discussions
        </Link>
        <button type="button" className="btn" onClick={() => setDismissedFor(postedId)}>
          Add a reply
        </button>
      </div>
    </section>
  )
}
