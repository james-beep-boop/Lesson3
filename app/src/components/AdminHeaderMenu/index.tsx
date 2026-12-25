import React from 'react'

import { isSiteAdmin } from '../../access'
import { AppNav } from '../AppNav'
import Wordmark from '../Brand/Wordmark'
import type { User } from '../../payload-types'

/**
 * Admin top-right nav (admin.components.header) — renders the SAME {@link AppNav} as the frontend
 * header, so the two surfaces are identical: Lessons · [Manage] · Guide · avatar dropdown. Payload's
 * own nav logout is hidden in custom.scss so logout lives only in the avatar dropdown, everywhere.
 *
 * Rendered at the top of the admin template with `serverProps` (incl. the signed-in `user`).
 */
export default function AdminHeaderMenu({ user }: { user?: User | null }) {
  if (!user) return null
  return (
    <>
      {/* On other Payload pages, the document API tab is shown only to Site Administrators. */}
      {!isSiteAdmin(user) && (
        <style
          dangerouslySetInnerHTML={{
            __html: '.doc-tab[href$="/api"]{display:none!important}',
          }}
        />
      )}
      <header className="lp-admin-header suite-header">
        {/* Same brand wordmark as the frontend header (design track D2 — the editing surface
            previously had the nav links but no product identity). Plain <a>: cross-surface nav. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" className="brand">
          <Wordmark />
        </a>
        <AppNav user={user} />
      </header>
    </>
  )
}
