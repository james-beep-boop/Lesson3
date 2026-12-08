/**
 * Back to where you were after signing in (issue 654). A link to a private page (an emailed
 * presentation link, a forwarded lesson link) reaches a signed-out reader as Sign in; without this,
 * signing in always opened the catalogue and the link was lost.
 *
 * `/login?next=<path>` carries the page, query and `#fragment` included. Client-safe and pure.
 */

/**
 * The path to return to, or null when `value` is not one of this site's own paths. Only a path that
 * starts with exactly one `/` is accepted: `//host` and `/\host` are other sites to a browser, and a
 * full URL is never followed, so `next` cannot send anyone off the site. Control characters are
 * refused as well, and `/login` itself would only loop.
 */
export function safeReturnPath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return null
  if (/[\u0000-\u001f\u007f]/.test(value)) return null
  if (/^\/login(?:[/?#]|$)/.test(value)) return null
  return value
}

/** The sign-in page, returning to `path` (one of this site's paths) once signed in. */
export const signInHref = (path: string): string =>
  safeReturnPath(path) ? `/login?next=${encodeURIComponent(path)}` : '/login'
