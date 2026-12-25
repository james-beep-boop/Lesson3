import { notFound } from 'next/navigation'

/**
 * Any URL no other route matches lands here, so it gets the App's own not-found page
 * (`../not-found.tsx`, inside the site layout) with status 404. Without it, an unknown URL fell
 * through to Next's built-in page, because this app has two root layouts and no top-level
 * `app/not-found.tsx` (issue 631). `/admin/*` and `/api/*` are unaffected: their own routes are more
 * specific than this one, and files in `public/` are served before any route.
 */
export default function UnknownPage(): never {
  notFound()
}
