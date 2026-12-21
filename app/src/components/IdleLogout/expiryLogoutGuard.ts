/**
 * A sign-in renewed by ARES Classroom Manager is not ended by this tab's old deadline (issue 1088;
 * docs/CLASSROOM-MANAGER-API.md §4.4). Client-only; installed by `IdleLogout`.
 *
 * Classroom Manager renews the shared `payload-token` cookie from its own server. This Manage tab
 * cannot see that: its deadline is the one from the last renewal IT saw. Two things post a logout
 * when that old deadline passes, and either would end the renewed sign-in in BOTH apps:
 *   - Payload's own AuthProvider timer (and its tab-sync "expired" message), which we cannot change;
 *   - `IdleLogout`'s backstop.
 * Both send `POST <api>/<users>/logout` through the global `fetch` (installed @payloadcms/ui 3.85
 * `providers/Auth/index.js` → `utilities/api.js`; pinned in `tests/unit/expiryLogoutGuard.spec.ts`).
 *
 * ⚑ So the guard sits on that one request. A logout sent AT OR AFTER the tab's last known deadline
 * is an expiry, not a person pressing Log out (an explicit Log out happens while the sign-in is
 * still running, before the deadline, and passes straight through). For an expiry it first asks
 * Payload's `GET <api>/<users>/me` when the cookie really ends. If that is later, the sign-in is
 * alive and in use elsewhere in this browser: the logout is NOT sent, and this tab shows Payload's
 * signed-out page while Classroom Manager keeps working; opening Manage again finds the live
 * sign-in. Any other answer, or none, sends the logout as before: never signed in by mistake.
 */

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
  return url.origin === window.location.origin && url.pathname.replace(/\/$/, '') === path
}

/**
 * Wrap the global `fetch` (what Payload's request helper calls) so an expiry logout (see above) is sent only when the sign-in was not renewed
 * elsewhere. `deadline` answers the tab's last known deadline (ms), or undefined before one is known.
 * Returns the function that takes the wrapper off again.
 */
export function installExpiryLogoutGuard({
  logoutPath,
  meUrl,
  deadline,
}: {
  logoutPath: string
  meUrl: string
  deadline: () => number | undefined
}): () => void {
  const original = globalThis.fetch
  const guarded: typeof fetch = async (input, init) => {
    const known = deadline()
    if (known !== undefined && Date.now() >= known && isLogoutPost(input, init, logoutPath)) {
      if (await sessionEndingAfter(original, meUrl, known)) {
        // Not sent: the sign-in was renewed by Classroom Manager and is still in use.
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
