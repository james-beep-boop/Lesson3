/**
 * One sign-in for Maandalio and ARES Classroom Manager (issue 1088; the contract is
 * `docs/CLASSROOM-MANAGER-API.md` §3 and §4). Client-safe and pure: the sign-in page, the account
 * menu and the server redirect share these.
 *
 * Classroom Manager is at `/cbe/` on port 80 of the same server. A browser shares a sign-in cookie
 * between apps on the same host name whatever the port, so Maandalio always sends people to
 * Classroom Manager on the scheme and host name THEY used, without Maandalio's port.
 *
 * ⚑ NO OTHER RETURN ADDRESS. `?then=classroom` is a word, not an address: nothing from the query or
 * a body ever becomes part of the place a person is sent. The only input is the request's own scheme
 * and host, and the path is fixed. So a fake link cannot send a teacher somewhere else after they
 * type their password (contract §4.2).
 */
import type { User } from '../payload-types'

/** Where Classroom Manager lives on the school server. */
const CLASSROOM_MANAGER_PATH = '/cbe/'

/** `?then=` value that ticks "Go to Classroom Manager after signing in" (contract §4.2). */
const THEN_CLASSROOM = 'classroom'

/**
 * The one address that sends a signed-in person on to Classroom Manager: the sign-in page, which
 * redirects to {@link classroomManagerUrl} on the host the browser used. The tick box and the
 * account-menu button both go through it, so the rules (setting on, account set up) are checked by
 * the server each time.
 */
export const CLASSROOM_MANAGER_HOP = `/login?then=${THEN_CLASSROOM}`

/**
 * "Who is this?" below Payload's `/api` (contract §4.3, `endpoints/classroomMe.ts`). Also let through
 * the choose-password gate (`app/(payload)/api/[...slug]/route.ts`), so an account that must still
 * choose a password gets the contract's 401 rather than a redirect to an HTML page.
 */
export const CLASSROOM_ME_PATH = '/v1/classroom/me'

/** The browser's remembered choice for the tick box (contract §4.1: "remembers the last choice"). */
export const CLASSROOM_TICK_STORAGE_KEY = 'maandalio:goToClassroomManager'

/** Did the link ask for Classroom Manager? Exactly the word, once; anything else is ignored. */
export const wantsClassroomManager = (then: unknown): boolean => then === THEN_CLASSROOM

/**
 * Has this person finished setting up their account? Not while they still have to choose a password
 * (an imported password) or are still on a sign-in sheet code. Until then the tick box and the button
 * are greyed out, the sign-in page does not send them on, and "who is this?" answers 401.
 */
export const readyForClassroomManager = (
  user: Pick<User, 'mustChangePassword' | 'firstSignInPending'>,
): boolean => user.mustChangePassword !== true && user.firstSignInPending !== true

/** A host as a browser sends it: a name or address and an optional port, nothing else. */
const HOST = /^[^/?#@\\\s]+$/

/**
 * Classroom Manager's address on the scheme and host name of a request, without its port:
 * `http:` + `ares.local:3001` → `http://ares.local/cbe/`. Null for anything that is not a plain
 * http(s) scheme and host, so the caller falls back to Maandalio's own pages.
 */
export function classroomManagerUrl(
  protocol: string,
  host: string | null | undefined,
): string | null {
  if (protocol !== 'http:' && protocol !== 'https:') return null
  if (!host || !HOST.test(host)) return null
  let url: URL
  try {
    url = new URL(`${protocol}//${host}/`)
  } catch {
    return null
  }
  if (url.username || url.password || !url.hostname) return null
  return `${url.protocol}//${url.hostname}${CLASSROOM_MANAGER_PATH}`
}

/**
 * {@link classroomManagerUrl} for a request's headers. Next.js fills `x-forwarded-proto` and
 * `x-forwarded-host` from the connection and `Host` when nothing in front of it did (installed
 * next@16 `base-server.js`), and keeps them when a school's HTTPS proxy sent them. Either way they
 * describe only the browser's own request, so they cannot send anyone else anywhere.
 */
export function classroomManagerUrlFor(headers: Pick<Headers, 'get'>): string | null {
  const first = (name: string) => headers.get(name)?.split(',')[0]?.trim() || null
  const protocol = first('x-forwarded-proto') === 'https' ? 'https:' : 'http:'
  return classroomManagerUrl(protocol, first('x-forwarded-host') ?? first('host'))
}
