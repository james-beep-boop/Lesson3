'use client'

/**
 * The foot of a thread page: the reply box, or — straight after you posted — a confirmation with Back to
 * discussions and Add a reply (issue 755). Landing on your own post with an open reply box read as an
 * invitation to reply to yourself.
 *
 * "Just posted" is the composer's `?posted=1` (`useComposer`). It is taken out of the address bar as soon
 * as the page shows, so a reload, a copied link or Back opens the thread as usual, with the reply box.
 * The thread page keys this on `lastSeq`, so posting again from here shows the confirmation afresh.
 */
import React, { useEffect, useState } from 'react'
import Link from 'next/link'

import { POSTED_PARAM } from '@/lib/discussionPaging'
import ReplyComposer from './ReplyComposer'

export default function ReplyArea({
  justPosted,
  ...composer
}: {
  justPosted: boolean
  authorId: number
  topicId: number
  joinedAtSeq: number
}) {
  const [open, setOpen] = useState(!justPosted)

  useEffect(() => {
    if (!justPosted) return
    const url = new URL(window.location.href)
    url.searchParams.delete(POSTED_PARAM)
    // `null` state: Next.js syncs a plain replaceState into its router without fetching the page again.
    window.history.replaceState(null, '', url)
  }, [justPosted])

  if (open) return <ReplyComposer {...composer} autoFocus={justPosted} />
  return (
    <section className="disc-compose" aria-label="Posted">
      <p role="status">Your post is up.</p>
      <div className="disc-compose__actions">
        <Link className="btn btn--primary" href="/discuss">
          Back to discussions
        </Link>
        <button type="button" className="btn" onClick={() => setOpen(true)}>
          Add a reply
        </button>
      </div>
    </section>
  )
}
