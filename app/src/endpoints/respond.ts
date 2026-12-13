/**
 * The custom endpoints' shared HTTP edges: how a response goes out (`json`) and how an untrusted
 * request body comes in (`assertDeclaredBodyWithin`, `readJsonBody`) — one definition instead of a
 * copy per endpoints file.
 */
import { APIError, type PayloadRequest } from 'payload'

import { isSiteAdmin, isStaffUser } from '../access'
import type { User } from '../payload-types'

/**
 * The 401-then-403 gate every Site-Admin endpoint opens with.
 *
 * ⚑ ORDER IS THE POINT, not the brevity: an unauthenticated caller must get 401, and only a
 * SIGNED-IN non-admin 403 — swapping them tells an anonymous prober that the route exists and is
 * admin-only. Three files had hand-rolled this before it was extracted (`uploadBundles`, `recovery`,
 * `userAdminActions`) and had already produced three different 403 bodies, each pinned by its own
 * wire test.
 *
 * `access/index.ts` cannot supply this: `isSiteAdmin` is a plain predicate and `siteAdminOnly` is a
 * Payload `Access` function returning a boolean. Neither THROWS, which is what an endpoint needs.
 */
export function assertSiteAdmin(req: PayloadRequest): void {
  if (!isStaffUser(req.user)) throw new APIError('Unauthorized', 401)
  if (!isSiteAdmin(req.user as User)) throw new APIError('Forbidden', 403)
}

/**
 * Re-read the caller's account inside the transaction, refuse if gone, disabled or unverified, and make
 * `req.user` carry its CURRENT authority — for endpoints that wait on a lock (or verify a password)
 * before writing. Call it AFTER the last lock that can wait.
 *
 * `req.user` is the snapshot authentication took. A demotion, disable or deletion committed while the
 * request waited does not conflict with any lock it holds, so only a re-read after the wait can see it
 * (#374, #376; audit 2026-10-17, which found the same race in `userAdminActions` and
 * `userAssignments`).
 *
 * ⚑ THE AUTHORITY FIELDS ARE REPLACED IN PLACE — roles, assignments, sign-in and verification — rather
 * than `req.user` being swapped for the fetched document. The authenticated object also carries
 * request-scoped keys (`collection`, the auth strategy) that Payload's own access paths read, and a
 * plain `findByID` result has none of them. Everything that later asks `req.user` — collection and
 * field access, `enforceAssignmentScope`, a write passed `user: req.user` — then sees the account as
 * it is now. Returns that refreshed caller.
 */
export async function refreshCaller(req: PayloadRequest): Promise<User> {
  if (!isStaffUser(req.user)) throw new APIError('Unauthorized', 401)
  const caller = req.user as User
  const fresh = await req.payload.findByID({
    collection: 'users',
    id: caller.id,
    depth: 0,
    overrideAccess: true,
    disableErrors: true,
    req,
  })
  if (!fresh || fresh.signInDisabled || !fresh._verified) throw new APIError('Forbidden', 403)
  // JWT authentication also requires the session identified by `_sid` to exist. Logging out or
  // resetting a password can revoke it without changing any account-status or permission fields.
  // Trusted Local API callers without an authenticated session retain their existing contract.
  const sid = (req.user as User & { _sid?: string })._sid
  if (sid && !fresh.sessions?.some((session) => session.id === sid)) {
    throw new APIError('Forbidden', 403)
  }
  caller.roles = fresh.roles
  caller.assignments = fresh.assignments
  caller.signInDisabled = fresh.signInDisabled
  caller._verified = fresh._verified
  return caller
}

/**
 * {@link refreshCaller}, then refuse unless the caller is STILL a Site Administrator — the second half
 * of `assertSiteAdmin`, for Site-Admin-only endpoints that wait before their trusted write.
 */
export async function reassertSiteAdmin(req: PayloadRequest): Promise<void> {
  if (!isSiteAdmin(await refreshCaller(req))) throw new APIError('Forbidden', 403)
}

/**
 * The `expectedUpdatedAt` optimistic-concurrency token, parsed and validated.
 *
 * ⚑ ONE ACCEPTANCE RULE for every endpoint that guards an authorization write. `userAssignments` and
 * `userAdminActions` each defined this independently; nothing pinned the rule, so loosening one —
 * accepting an epoch number from a future client, say — would have made two authorization endpoints
 * silently disagree about what consent looks like. The caller supplies the message because the
 * actionable half ("reload before changing roles" vs "…this account") is genuinely per-endpoint.
 */
export function requireExpectedUpdatedAt(value: unknown, message: string): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new APIError(message, 400)
  }
  return value
}

/**
 * `extraHeaders` is optional and additive — existing callers are unaffected. It exists for responses
 * that must not be cached: `userAdminActions` returns a live reset token and account status, which
 * belong in no shared or browser cache (D5a-iii). Merged after the content type, so a caller could
 * override it deliberately, and spelled as a plain record so a caller cannot forget the base header.
 */
export const json = (
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  })

/**
 * Cheap pre-parse rejection for an honestly declared oversized request. This is defense in depth,
 * not the hard boundary: an absent/false Content-Length or chunked body must be stopped by the
 * public reverse proxy (docs/OPS.md).
 */
export function assertDeclaredBodyWithin(
  req: Pick<PayloadRequest, 'headers'>,
  maxBytes: number,
  message: string,
): void {
  const declaredLength = Number(req.headers?.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new APIError(message, 413)
  }
}

/**
 * The ceiling for a CONTROL body: a fixed-shape object of a handful of scalars that names an entity
 * and, sometimes, the state the caller believes it is acting on (`{ to }`, `{ subjectGradeId,
 * expectedUpdatedAt }`). Nothing user-authored, nothing list-shaped — those endpoints size their own
 * ceiling against their own worst case, as `MAX_MARK_READ_BODY_BYTES` and `MAX_RECOVERY_BODY_BYTES`
 * do.
 *
 * ⚑ Shared deliberately, and NOT in contradiction of `recoveryParse.ts`'s "do not couple the
 * duplicate literal" note. That note refuses to couple two 4 MB constants that were derived
 * INDEPENDENTLY, for different payload classes, and are free to diverge. These call sites are one
 * payload class with one rationale, so a shared constant is what keeps them honest — the next
 * control endpoint should inherit the number, not re-guess it.
 *
 * 16 KiB against a legitimate worst case in the low hundreds of bytes. `forgotPassword.ts` arrived at
 * the same figure for the same shape before this existed; it is left holding its own copy under the
 * don't-refactor-stable-code rule, not because its case differs.
 */
export const MAX_CONTROL_BODY_BYTES = 16 * 1024

export const hasJsonContentType = (headers: Headers): boolean =>
  headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() === 'application/json'

/**
 * Read a JSON request body with a declared-size ceiling — the DEFAULT way an endpoint should touch
 * `req.json()`, and the reason this exists rather than four hand-rolled copies.
 *
 * ⚑ THE GUARD IS THE POINT, AND IT IS ONLY A DEFAULT IF IT IS UNAVOIDABLE. Every ceiling in this repo
 * was opt-in until now: an author had to know to call `assertDeclaredBodyWithin`, and the two most
 * recent JSON endpoints (`emailVersion`, `userAssignments`) simply did not — for a year, and through
 * an audit. `markMessagesRead.ts` even carried a hand-written survey of which siblings were guarded,
 * and that survey was WRONG when it was written. Folding the ceiling into the read is what makes
 * "no request may make the process allocate an unbounded body" hold by construction for the next
 * endpoint, whose author will reach for the obvious reader (`docs/NEXT-SESSION.md`).
 *
 * ⚑ AN OVERSIZED BODY MUST NEVER BE READ. `assertDeclaredBodyWithin` runs BEFORE `req.json()`, so a
 * 413 costs nothing; a 413 returned after the parse would have spent exactly the memory the guard
 * exists to refuse while looking correct from the outside. The unit specs assert the body reader was
 * never called, not merely the status.
 *
 * Returns `null` — never throws — for a body that is absent, unparseable, or on a request with no
 * `json()` at all. That is deliberate: the caller's own field checks then produce a 400 that NAMES
 * the missing field, which is a better answer than "Invalid JSON body". `recoveryParse.ts` and
 * `forgotPassword.ts` want the stricter contract and keep their own reads; both are already guarded,
 * so nothing is left unbounded by that choice.
 *
 * `try`/`catch` rather than `.catch()`: a `json()` that throws SYNCHRONOUSLY would escape a rejection
 * handler, and the three hand-rolled copies this replaces all had that hole.
 */
export async function readJsonBody<T>(
  req: Pick<PayloadRequest, 'headers' | 'json'>,
  maxBytes: number,
  message = 'Request body too large',
): Promise<T | null> {
  assertDeclaredBodyWithin(req, maxBytes, message)
  if (typeof req.json !== 'function') return null
  try {
    return ((await req.json()) ?? null) as T | null
  } catch {
    return null
  }
}
