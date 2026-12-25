'use client'

/**
 * Marks the replies this thread page displayed as read (§16.4 "Mark-read"), after render — a POST, never
 * a write during the GET, following `messages/MarkShownRead`. The range is exactly what the page showed
 * (`markRangeFor`), and the server only advances over a range that follows on from the marker, so
 * opening a later page directly marks nothing that was skipped.
 *
 * After the write, ask the nav to check for unread discussions. The thread stays on the page the
 * reader opened. A failed write leaves the replies unread for the next visit.
 */
import { useEffect } from 'react'
import { DISCUSSION_READ_EVENT } from '../AppNav/NavigationFreshness'

export default function MarkThreadRead({
  topicId,
  fromSeq,
  throughSeq,
}: {
  topicId: number
  fromSeq: number
  throughSeq: number
}) {
  // A StrictMode remount fires it twice in development; harmless, since the marker only moves forward.
  useEffect(() => {
    void fetch(`/api/discussion-topics/${topicId}/mark-read`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromSeq, throughSeq }),
    })
      .then((response) => {
        if (response.ok) window.dispatchEvent(new Event(DISCUSSION_READ_EVENT))
      })
      .catch(() => {})
  }, [topicId, fromSeq, throughSeq])
  return null
}
