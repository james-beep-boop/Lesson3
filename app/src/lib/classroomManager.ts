/**
 * One sign-in for Lesson3 and Classroom Navigator (issue 1088; the contract is
 * `docs/CLASSROOM-MANAGER-API.md` §3 and §4). Client-safe and pure: the sign-in page, the account
 * menu and the server redirect share these.
 *
 * Classroom Navigator is at `/cbe/` on port 80 of the same server. A browser shares a sign-in
 * cookie between apps on the same host name whatever the port, so Lesson3 always sends people to
 * Classroom Navigator on the scheme and host name THEY used, without Lesson3's port.
 *
 * ⚑ NO OTHER RETURN ADDRESS. `?then=classroom` is a word, not an address: nothing from the query or
 * a body ever becomes part of the place a person is sent. The only input is the request's own scheme
 * and host, and the path is fixed. So a fake link cannot send a teacher somewhere else after they
 * type their password (contract §4.2).
 */
import type { User } from '../payload-types'
import { isHttpsServerUrl } from './publicPosture'

/** Where Classroom Navigator lives on the school server. */
const CLASSROOM_MANAGER_PATH = '/cbe/'

/** `?then=` value that requests Classroom Navigator (contract §4.2). */
const THEN_CLASSROOM = 'classroom'

/**
 * The one address that sends a signed-in person on to Classroom Navigator: the sign-in page, which
 * redirects to {@link classroomManagerUrl} on the host the browser used. The sign-in and
 * account-menu buttons both go through it, so the rules (setting on, account set up) are checked by
 * the server each time.
 */
export const CLASSROOM_MANAGER_HOP = `/login?then=${THEN_CLASSROOM}`

/**
 * "Who is this?" below Payload's `/api` (contract §4.3, `endpoints/classroomMe.ts`). Also let through
 * the choose-password gate (`app/(payload)/api/[...slug]/route.ts`), so an account that must still
 * choose a password gets the contract's 401 rather than a redirect to an HTML page.
 */
export const CLASSROOM_ME_PATH = '/v1/classroom/me'
export const CLASSROOM_STAFF_PATH = '/v1/classroom/staff'
export const CLASSROOM_KEY_PATH = '/v1/classroom/key'

const classroomRoot = '/v1/classroom'
export const CLASSROOM_CURRENT_PATH = `${classroomRoot}/current`
export const CLASSROOM_DOCUMENT_PATH = `${classroomRoot}/units/:unitId/documents/:document`
export const CLASSROOM_PRESENTATION_PATH = `${classroomRoot}/lessons/:lessonId/presentation`
export const CLASSROOM_AIDS_PATH = `${classroomRoot}/lessons/:lessonId/aids`
export const CLASSROOM_MY_NOTES_PATH = `${classroomRoot}/lessons/:lessonId/my-notes`

/** Notes for later sent by Classroom Navigator (contract §6a, `endpoints/classroomFeedbackNotes.ts`). */
export const CLASSROOM_FEEDBACK_NOTES_PATH = `${classroomRoot}/lessons/:lessonId/feedback-notes`

const pathPattern = (path: string) => new RegExp(`^/api${path.replace(/:\w+/g, '[^/]+')}$`)
const feedbackNotesPath = pathPattern(CLASSROOM_FEEDBACK_NOTES_PATH)
const contentPaths = [
  CLASSROOM_CURRENT_PATH,
  CLASSROOM_DOCUMENT_PATH,
  CLASSROOM_PRESENTATION_PATH,
  CLASSROOM_AIDS_PATH,
  CLASSROOM_MY_NOTES_PATH,
].map(pathPattern)

const staffApiPath = `/api${CLASSROOM_STAFF_PATH}`
const staffDetailPath = new RegExp(`^${staffApiPath}/[^/]+$`)

function isClassroomStaffGet(method: string, path: string): boolean {
  return method === 'GET' && (path === staffApiPath || staffDetailPath.test(path))
}

/** The school key's Payload auth collection, and so the first word of its header (contract §7). */
export const CLASSROOM_KEYS_SLUG = 'classroom-keys'

/** Does this request carry a school key, good or bad? Every header Payload's strategy reads does. */
export const isClassroomKeyRequest = (headers: Pick<Headers, 'get'>): boolean =>
  headers.get('authorization')?.startsWith(`${CLASSROOM_KEYS_SLUG} `) === true

/**
 * ⚑ THE ONLY ADDRESSES A SCHOOL KEY MAY CALL (contract §5 and §8). The REST gate
 * (`app/(payload)/api/[...slug]/route.ts`) and `proxy.ts` answer 401 to a key anywhere else, before
 * any endpoint runs. A new address goes here AND wraps its handler in `classroomRead`
 * (`endpoints/classroomAccess.ts`), which decides who may read it. A teacher's own notes (§6) and
 * sending a note for later (§6a, the one POST) are listed only so that those endpoints can answer a
 * good key with the contract's 403 `teacher_only`.
 */
export const isClassroomKeyAddress = (method: string, path: string): boolean =>
  isClassroomStaffGet(method, path) ||
  (method === 'GET' && contentPaths.some((pattern) => pattern.test(path))) ||
  (method === 'POST' && feedbackNotesPath.test(path))

/**
 * The calls Classroom Navigator's server makes with only the browser's `payload-token` cookie
 * (contract §4.3–§4.5 and making the school key, §7), as `METHOD path` below the site root.
 */
const CLASSROOM_SERVER_CALLS = new Set([
  `GET /api${CLASSROOM_ME_PATH}`,
  'POST /api/users/refresh-token',
  'POST /api/users/logout',
  `POST /api${CLASSROOM_KEY_PATH}`,
])

/**
 * ⚑ THE COOKIE-ONLY CALLS UNDER STRICT CSRF. With `SERVER_URL` set (an HTTPS school), Payload keeps
 * a cookie only when the request carries an allowed `Origin` or a `Sec-Fetch-Site` header
 * (installed payload `auth/extractJWT.js`). Classroom Navigator's server sends neither: it is not a
 * browser. So "who is this?" said 401, refresh failed and logout cleared nothing.
 *
 * For the listed calls and the addresses a key may call, a request with NEITHER header is passed on
 * as a same-origin one. Nothing else changes:
 * - A browser request always carries one of them: `Sec-Fetch-Site` on every request in current
 *   browsers, and `Origin` on every POST and cross-site fetch in older ones. Those reach Payload
 *   untouched and meet the same check as before.
 * - A caller with neither header must still hold a valid cookie and meet the endpoint's access check.
 * - Every other address keeps Payload's check as it is.
 * Without `SERVER_URL`, Payload keeps every cookie anyway, so this changes nothing there.
 */
export function classroomServerCall(request: Request, path: string): void {
  if (
    !CLASSROOM_SERVER_CALLS.has(`${request.method} ${path}`) &&
    !isClassroomKeyAddress(request.method, path)
  )
    return
  if (request.headers.has('origin') || request.headers.has('sec-fetch-site')) return
  // ⚑ SET ON THE REQUEST ITSELF, never copied into `new Request(request, …)`: Next.js hands route
  // handlers a Proxy around the request, and copying one throws ("Cannot read private member
  // #state"), which answered 500 to all three calls. Its `headers` is the one object Payload reads.
  request.headers.set('sec-fetch-site', 'same-origin')
}

/** The browser's remembered choice of app (contract §4.1: "remembers the last choice"). */
// The old word is kept on purpose: a new key would forget every browser's choice.
export const CLASSROOM_TICK_STORAGE_KEY = 'maandalio:goToClassroomManager'

/** Did the link ask for Classroom Navigator? Exactly the word, once; anything else is ignored. */
export const wantsClassroomManager = (then: unknown): boolean => then === THEN_CLASSROOM

/**
 * Has this person finished setting up their account? Not while they still have to choose a password
 * (an imported password) or are still on a sign-in sheet code. Until then the account-menu button is disabled,
 * the sign-in page does not send them on, and "who is this?" answers 401.
 */
export const readyForClassroomManager = (
  user: Pick<User, 'mustChangePassword' | 'firstSignInPending'>,
): boolean => user.mustChangePassword !== true && user.firstSignInPending !== true

/** A host as a browser sends it: a name or address and an optional port, nothing else. */
const HOST = /^[^/?#@\\\s]+$/

/**
 * Classroom Navigator's address on the scheme and host name of a request, without its port:
 * `http:` + `ares.local:3001` → `http://ares.local/cbe/`. Null for anything that is not a plain
 * http(s) scheme and host, so the caller falls back to Lesson3's own pages.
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
 * {@link classroomManagerUrl} for a request: its own `Host` header, and HTTPS exactly when this server's
 * `SERVER_URL` is https (`isHttpsServerUrl`, the same switch that makes the sign-in cookie `Secure`).
 *
 * ⚑ `X-Forwarded-Host` AND `X-Forwarded-Proto` ARE NEVER READ HERE. On the usual school server the
 * browser talks to Lesson3 directly, and Next.js keeps whatever a caller put in those headers
 * (it only fills them in when they are missing: installed next@16 `base-server.js`), so nothing
 * proves a proxy sent them. `Host` is the request's own address: a browser always sends the host
 * of the page it opens, so a link cannot change it. A school's HTTPS proxy must pass `Host` on
 * (docs/OPS.md, "Going public" step 1). With an https `SERVER_URL` the cookie is `Secure`, so
 * plain `http` would lose the sign-in anyway; without one, Lesson3 is served over plain http.
 */
export function classroomManagerUrlFor(
  headers: Pick<Headers, 'get'>,
  serverURL: string | undefined,
): string | null {
  return classroomManagerUrl(isHttpsServerUrl(serverURL) ? 'https:' : 'http:', headers.get('host'))
}
