import React from 'react'
import Link from 'next/link'

import PageHeader from '@/components/PageHeader'
import SignInLink from '@/components/SignInLink'
import { getSession } from '@/lib/session'

/**
 * The App's "not found" page (issue 631). `what` is the thing the address names: a lesson plan under
 * `/lessons/<id>`, else a page (issue 1236). Status 404.
 *
 * ⚑ The words depend only on the address. They are the same whether the item is missing or merely not
 * visible to this reader, and for signed-out visitors too, so the page never tells anyone that a
 * private item exists. Only the button differs: a signed-out visitor is offered Sign in, which comes
 * back to this address once signed in.
 */
export default async function NotFoundPage({ what }: { what: 'page' | 'lesson plan' }) {
  const { user } = await getSession()
  return (
    <section>
      <PageHeader title="We can't find that page." />
      <p>The link may be wrong, or the {what} may have been removed.</p>
      <div className="status-page__actions">
        {user ? (
          <Link className="btn btn--primary" href="/">
            Back to lesson plans
          </Link>
        ) : (
          // Signing in returns to this page, so a link to a private page still leads there.
          <SignInLink className="btn btn--primary">Sign in</SignInLink>
        )}
      </div>
    </section>
  )
}
