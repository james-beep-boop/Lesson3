/**
 * A sign-in renewed by Classroom Navigator is not ended by this tab's old deadline (issue 1088;
 * docs/CLASSROOM-MANAGER-API.md §4.4). Client-only; installed by `IdleLogout`.
 *
 * Classroom Navigator renews the shared `payload-token` cookie from its own server. This Manage tab
 * cannot see that: its deadline is the one from the last renewal IT saw. Two things post a logout
 * when that old deadline passes, and either would end the renewed sign-in in BOTH apps:
 *   - Payload's own AuthProvider timer (and its tab-sync "expired" message), which we cannot change;
 *   - `IdleLogout`'s backstop.
 * Both send `POST <api>/<users>/logout` through the global `fetch` (installed @payloadcms/ui 3.85
 * `providers/Auth/index.js` → `utilities/api.js`; pinned in `tests/unit/expiryLogoutGuard.spec.tsx`).
 *
 * ⚑ So the guard sits on that one request. It holds back only an EXPIRY: a logout that is not
 * explicit, sent at or after the tab's last known deadline. It then first asks Payload's
 * `GET <api>/<users>/me` when the cookie really ends. If that is later, the sign-in is alive and in
 * use elsewhere in this browser: the logout is NOT sent, and this tab shows Payload's signed-out page
 * while Classroom Navigator keeps working; opening Manage again finds the live sign-in. Any other
 * answer, or none, sends the logout as before: never signed in by mistake.
 *
 * ⚑ An EXPLICIT Log out is always sent, deadline or not. The time cannot tell them apart: a person
 * who comes back to a tab after its old deadline and presses Log out must still end the sign-in,
 * or on a shared school computer the next person is signed in as them, in both apps. So a
 * logout is explicit when it says so:
 *   - the avatar menu's Log Out (`UserMenu`) sends {@link EXPLICIT_LOGOUT_HEADER};
 *   - every Log out Payload itself offers (its nav link, the "Stay logged in" box, the
 *     not-allowed page) opens Payload's logout page, whose `LogoutClient` posts the logout from
 *     there; a logout sent while that page is open is explicit. (Its expiry page,
 *     `logout-inactivity`, is a different path and never posts one.) Pinned in the unit spec.
 * Anything else that may post a logout, Payload's expiry timer and tab-sync included, counts as
 * an expiry.
 */

/**
 * Sent by the avatar menu's Log Out: "a person pressed Log out", never held back. Payload ignores
 * it; only this guard reads it.
 */
export const EXPLICIT_LOGOUT_HEADER = 'x-explicit-logout'

/** A signed-in answer from Payload's `/me`, in the shape Payload's `setUser` takes. */
interface MeSession {
  user: unknown
  exp: number
  token?: string
}

/**
 * Payload's `GET <api>/<users>/me` when the cookie it carries ends after `deadlineMs`; otherwise
 * (signed out, the same or an earlier end, an error or no answer) null.
 */
export async function sessionEndingAfter(
  fetchImpl: typeof fetch,
  meUrl: string,
  deadlineMs: number,
): Promise<MeSession | null> {
  try {
    const response = await fetchImpl(meUrl, { credentials: 'include', cache: 'no-store' })
    if (!response.ok) return null
    const session = (await response.json()) as { user?: unknown; exp?: unknown } | null
    const exp = session?.exp
    if (!session?.user || typeof exp !== 'number' || exp * 1000 <= deadlineMs) return null
    return session as MeSession
  } catch {
    return null
  }
}

function isLogoutPost(input: RequestInfo | URL, init: RequestInit | undefined, path: string) {
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
  if (method.toUpperCase() !== 'POST') return false
  const raw = input instanceof Request ? input.url : String(input)
  const url = new URL(raw, window.location.href)
  return url.origin === window.location.origin && url.pathname.replace(/\/$/, '') === stripped(path)
}

const stripped = (path: string) => path.replace(/\/$/, '')

/** A person asked for this logout (see the top of this file). */
function isExplicit(input: RequestInfo | URL, init: RequestInit | undefined, logoutPage: string) {
  if (stripped(window.location.pathname) === stripped(logoutPage)) return true
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  )
  return headers.has(EXPLICIT_LOGOUT_HEADER)
}

/**
 * Wrap the global `fetch` (what Payload's request helper calls) so an expiry logout (see above) is
 * sent only when the sign-in was not renewed elsewhere; an explicit one is always sent. `deadline`
 * answers the tab's last known deadline (ms), or undefined before one is known; `logoutPage` is
 * Payload's admin logout page (`<admin>/logout`). Returns the function that takes the wrapper off.
 */
export function installExpiryLogoutGuard({
  logoutPath,
  logoutPage,
  meUrl,
  deadline,
}: {
  logoutPath: string
  logoutPage: string
  meUrl: string
  deadline: () => number | undefined
}): () => void {
  const original = globalThis.fetch
  const guarded: typeof fetch = async (input, init) => {
    const known = deadline()
    if (
      known !== undefined &&
      Date.now() >= known &&
      isLogoutPost(input, init, logoutPath) &&
      !isExplicit(input, init, logoutPage)
    ) {
      if (await sessionEndingAfter(original, meUrl, known)) {
        // Not sent: an expiry, and the sign-in was renewed by Classroom Navigator and is in use.
        return new Response(null, { status: 204 })
      }
    }
    return original(input, init)
  }
  globalThis.fetch = guarded
  return () => {
    if (globalThis.fetch === guarded) globalThis.fetch = original
  }
}
