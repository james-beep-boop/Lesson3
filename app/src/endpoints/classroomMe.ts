/**
 * GET /api/v1/classroom/me — "Who is this?" for ARES Classroom Manager (issue 1088; contract
 * `docs/CLASSROOM-MANAGER-API.md` §4.3). Classroom Manager's server passes on the browser's
 * `payload-token` cookie and gets back exactly five fields, or `401 {"error":"not_signed_in"}`.
 *
 * ⚑ WHY NOT PAYLOAD'S OWN `GET /api/users/me` (the Payload-first gap). It answers 200 with `user: null`
 * when nobody is signed in, where the contract needs a 401 that Classroom Manager treats the same way
 * every time. When someone is signed in it returns the whole account as that person may read it —
 * roles, assignments, the numeric id, teaching subjects, tour state — plus `exp`, `collection`,
 * `strategy` and the session token itself. A `v1` contract cannot follow every field Lesson3 adds
 * to its users, and a token has no business leaving Maandalio. So this endpoint uses Payload's
 * sign-in check (the request's `req.user`, from Payload's own JWT strategy, which also refuses a
 * signed-out or deleted session) and answers with a fixed, narrow shape.
 *
 * ⚑ 401 FOR EVERY KIND OF "NO". Signed out, expired, a session that was ended, a login from another
 * auth collection (`staffUser`), a disabled or unconfirmed account, and an account that has not
 * finished setting up (`readyForClassroomManager`: it must still choose a password, which Maandalio's
 * own pages insist on first). Classroom Manager shows its Sign in button for all of them, and that
 * button brings the person to Maandalio's pages, which deal with each case.
 */
import type { Endpoint, PayloadRequest } from 'payload'

import { isSiteAdmin } from '../access'
import { staffUser } from '../access/staffUser'
import { CLASSROOM_ME_PATH, readyForClassroomManager } from '../lib/classroomManager'
import type { User } from '../payload-types'
import { json } from './respond'

const NO_STORE = { 'Cache-Control': 'no-store' }

/** Exactly the contract's fields (§4.3): nothing is added without a `v2`. */
interface ClassroomMe {
  /** The person's permanent worldwide id (`uid`), never the local numeric id. */
  id: string
  name: string
  email: string
  siteAdministrator: boolean
  /** When this sign-in ends unless it is renewed (`POST /api/users/refresh-token`), ISO 8601. */
  sessionExpiresAt: string
}

const notSignedIn = () => json({ error: 'not_signed_in' }, 401, NO_STORE)

/** The end of the session this request signed in with; null when it cannot be found. */
function sessionExpiry(user: User & { _sid?: unknown }): string | null {
  const session = user.sessions?.find((s) => s.id === user._sid)
  const expiresAt = session ? Date.parse(session.expiresAt) : NaN
  return Number.isFinite(expiresAt) ? new Date(expiresAt).toISOString() : null
}

export const classroomMeEndpoint: Endpoint = {
  path: CLASSROOM_ME_PATH,
  method: 'get',
  handler: async (req: PayloadRequest): Promise<Response> => {
    const user = staffUser(req.user) as (User & { _sid?: unknown }) | null
    if (!user || user.signInDisabled === true || user._verified !== true) return notSignedIn()
    if (!readyForClassroomManager(user)) return notSignedIn()
    // Payload's JWT strategy only signs a request in when the token's session is on the account
    // (`auth/strategies/jwt.js`), so a missing one here means the sign-in is not a session at all.
    const sessionExpiresAt = sessionExpiry(user)
    if (!sessionExpiresAt) return notSignedIn()
    // Every account has a uid (NOT NULL in the database); a missing one is a fault, not a "no".
    if (typeof user.uid !== 'string' || !user.uid) throw new Error('Signed-in account has no uid')
    const body: ClassroomMe = {
      id: user.uid,
      name: user.name,
      email: user.email,
      siteAdministrator: isSiteAdmin(user),
      sessionExpiresAt,
    }
    return json(body, 200, NO_STORE)
  },
}
