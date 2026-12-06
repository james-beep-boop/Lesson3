import React from 'react'
import Link from 'next/link'

import PageHeader from '@/components/PageHeader'
import { getSession } from '@/lib/session'

/**
 * The App's "not found" page (issue 631): unknown URLs (via `[...missing]`) and every `notFound()`
 * in the reader pages. Status 404.
 *
 * ⚑ The words are the same whether the item is missing or merely not visible to this reader, and for
 * signed-out visitors too, so the page never tells anyone that a private item exists. Only the button
 * differs: a signed-out visitor is offered Sign in.
 */
export default async function NotFound() {
  const { user } = await getSession()
  return (
    <section className="status-page">
      <PageHeader title="We can't find that page." />
      <p>The link may be wrong, or the lesson plan may have been removed.</p>
      <div className="status-page__actions">
        {user ? (
          <Link className="btn btn--primary" href="/">
            Back to lesson plans
          </Link>
        ) : (
          <Link className="btn btn--primary" href="/login">
            Sign in
          </Link>
        )}
      </div>
    </section>
  )
}
