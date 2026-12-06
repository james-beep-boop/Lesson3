import React from 'react'

import { requireUser } from '@/lib/session'

/**
 * The catalogue (`/`) sits in its own route group so its `loading.tsx` covers this page only, not
 * every page in the App (issue 631).
 *
 * ⚑ The sign-in check is here, OUTSIDE the loading boundary, on purpose. Inside it, Next has already
 * sent the page with status 200 when `redirect('/login')` runs, so a signed-out visitor would get a
 * 200 page that redirects in the browser instead of a real redirect.
 */
export default async function CatalogueLayout({ children }: { children: React.ReactNode }) {
  await requireUser()
  return children
}
