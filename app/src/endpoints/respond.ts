/**
 * The custom endpoints' shared HTTP edges: how a response goes out (`json`) and how an untrusted
 * request body comes in (`readBoundedBody`, `readJsonBody`) — one definition instead of a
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
 * admin-only.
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
 * Cheap rejection before opening the stream. Readers must enforce the actual byte limit even
 * when Content-Length is absent or inaccurate.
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
 * Host controls accept requests from the browser-facing school origin. On plain school HTTP,
 * browsers may omit Fetch Metadata. Next's internal request URL can use the container's host and
 * port, so use the browser-facing Host for that fallback.
 */
export function isSameOriginRequest(req: PayloadRequest): boolean {
  const site = req.headers.get('sec-fetch-site')
  const origin = req.headers.get('origin')
  return site
    ? site === 'same-origin'
    : !origin ||
        origin === `${req.protocol}//${req.headers.get('host')}` ||
        origin === req.payload.config.serverURL
}

/** Buffer up to maxBytes and refuse the first chunk that would exceed it. */
export async function readBoundedBody(
  req: Pick<PayloadRequest, 'headers' | 'body' | 'bodyUsed'>,
  maxBytes: number,
  message = 'Request body too large',
): Promise<Uint8Array<ArrayBuffer>> {
  assertDeclaredBodyWithin(req, maxBytes, message)
  // Request.json() and Request.formData() reject used bodies. Keep that guarantee so a prior
  // reader cannot leave a suffix that the byte limit would mistake for the whole body.
  if (req.bodyUsed) throw new TypeError('Request body has already been read')
  const reader = req.body?.getReader()
  if (!reader) return new Uint8Array(0)

  try {
    const bytes = new Uint8Array(maxBytes)
    let size = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return bytes.subarray(0, size)
      // Cancelling Next's Node request stream can destroy the socket before the 413 is sent.
      if (size + value.byteLength > maxBytes) throw new APIError(message, 413)
      bytes.set(value, size)
      size += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
}

/**
 * Read JSON with a required byte ceiling. Folding the check into the read keeps new endpoints
 * guarded by default (DECISIONS 2026-08-16).
 *
 * An unreadable or unparseable body returns null so callers can name the missing field.
 * Callers with a strict JSON contract can supply a 400 message for those failures, and `emptyBody`
 * when sending no bytes at all is allowed.
 */
export async function readJsonBody<T>(
  req: Pick<PayloadRequest, 'headers' | 'body' | 'bodyUsed'>,
  maxBytes: number,
  message = 'Request body too large',
  invalidJsonMessage?: string,
  emptyBody?: T,
): Promise<T | null> {
  try {
    const bytes = await readBoundedBody(req, maxBytes, message)
    if (bytes.length === 0 && emptyBody !== undefined) return emptyBody
    return JSON.parse(new TextDecoder().decode(bytes)) as T | null
  } catch (error) {
    if (error instanceof APIError) throw error
    if (invalidJsonMessage) throw new APIError(invalidJsonMessage, 400)
    return null
  }
}
