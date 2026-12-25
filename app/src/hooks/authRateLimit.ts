/**
 * Auth-operation rate limiting (SPEC §11 "rate limiting on expensive endpoints (generation,
 * auth)"; audit 2026-07-04). `login` and `forgot-password` are Payload-INTERNAL operations, not
 * custom endpoints, so the existing per-endpoint limiter calls can't cover them — but both
 * operations run the collection's `beforeOperation` hooks before doing any work (verified in
 * installed source: auth/operations/login.js + forgotPassword.js), so this hook is the seam.
 *
 * What it bounds, and why:
 *  - LOGIN, per client and per client+requested identifier. No anonymous caller can spend another
 *    client's account or aggregate budget. The HTTP endpoint and settings reauthentication also
 *    bound in-flight password work. Native account-wide lockout is disabled.
 *  - FORGOT-PASSWORD, per target address + global. Each request sends REAL outbound mail with no
 *    authentication required — the same egress class the email-a-doc caps guard — so it gets the
 *    same two-tier shape (per-recipient + site ceiling).
 *  - SIGNUP (open self-registration, 2026-07-09): an UNAUTHENTICATED users create. Per requested
 *    email + a site-global daily ceiling on new accounts. These caps also bound the verification
 *    emails signup sends (auth.verify, added later the same day): one per create, so the signup
 *    budget IS the verification-mail budget — no separate bucket needed.
 *
 * Existence-oracle safety: budgets are keyed by the REQUESTED identifier whether or not an account
 * exists, and the 429 text names only the request rate — so neither the limit nor its message
 * reveals whether an address is registered.
 *
 * Local-API note: trusted in-process login scripts use a local, target-scoped client key. HTTP
 * reauthentication forwards the server-owned request token and retains the actual client's limits.
 */
import type { CollectionBeforeOperationHook } from 'payload'
import { APIError } from 'payload'

import { isStaffUser } from '../access/staffUser'
import { consumeRateLimit, type Bucket } from '../lib/rateLimit'
import { loginClient } from '../lib/loginProtection'
import { createHash } from 'node:crypto'

/** The auth data shape both operations carry (email-only login — loginWithUsername is off). */
type AuthArgs = { data?: { email?: unknown } }

/** One throttled surface per row: its two buckets and its user-facing 429 texts. `retryAfterSec`
 *  only surfaces for login (the short-window case where "wait Ns" is actionable). */
const THROTTLED = {
  login: {
    buckets: ['login', 'loginClient'],
    message: (retryAfterSec: number) =>
      `Too many sign-in attempts — please wait ${retryAfterSec}s and try again.`,
    globalMessage: (retryAfterSec: number) =>
      `Too many sign-in attempts — please wait ${retryAfterSec}s and try again.`,
  },
  forgotPassword: {
    buckets: ['forgotPassword', 'forgotPasswordGlobal'],
    message: () => 'Too many password-reset requests for this address — please try again tomorrow.',
    globalMessage: () => 'Too many password-reset requests — please try again tomorrow.',
  },
  signup: {
    buckets: ['signup', 'signupGlobal'],
    message: () => 'Too many sign-up attempts for this address — please try again tomorrow.',
    globalMessage: () => 'Sign-ups are temporarily paused — please try again tomorrow.',
  },
} as const satisfies Record<
  string,
  {
    buckets: readonly [Bucket, Bucket]
    message: (retryAfterSec: number) => string
    globalMessage: (retryAfterSec: number) => string
  }
>

/**
 * The `req.context` key marking a forgot-password operation as the ADMIN reset-link path, which has
 * already paid its own `adminResetLink` toll and must not also consume the public budgets.
 *
 * Exported so the one endpoint allowed to set it and the hook that honours it share a spelling —
 * a literal repeated in two files is a silent carve-out failure waiting to happen (it would fail
 * OPEN, throttling the admin path, which is the safer direction but still wrong).
 */
export const ADMIN_RESET_LINK_CONTEXT = 'adminResetLink' as const

/**
 * The operator-only recovery script runs outside an HTTP request, so it has no Site Administrator
 * session with which to pay the `adminResetLink` toll. Shell access to the deployment is the stronger
 * authority in that break-glass path; this server-created context flag lets exactly that Local-API
 * call avoid a public forgot-password budget that may itself be exhausted.
 *
 * Like `ADMIN_RESET_LINK_CONTEXT`, this value is never accepted from a request body, header or query
 * parameter. Keep the two names separate: the admin allowance means "an authenticated administrator
 * paid the endpoint cap", while this one means "an operator is running the documented CLI tool".
 */
export const OPERATOR_RESET_LINK_CONTEXT = 'operatorResetLink' as const

/**
 * Run `work` with the admin reset-link allowance in effect, and take it away again afterwards.
 *
 * ⚑ THE ALLOWANCE IS SCOPED, not set-and-forget. The first version assigned
 * `req.context[ADMIN_RESET_LINK_CONTEXT] = true` in the endpoint and never cleared it, so the
 * exemption covered the remainder of the request. Only one operation follows today, which makes that
 * a maintenance hazard rather than a defect — but it is one maintained by a comment, and the next
 * write added to that handler would silently inherit an unlimited public forgot-password budget with
 * nothing failing.
 *
 * Restoring the previous value in a `finally` makes the narrow scope structural, and puts the
 * mechanism in the module that OWNS the limiter rather than in the endpoint that benefits from it.
 */
export async function withAdminResetLinkAllowance<T>(
  req: { context?: Record<string, unknown> },
  work: () => Promise<T>,
): Promise<T> {
  // ⚑ MUTATE IN PLACE; do not replace `req.context`. Assigning a fresh object works today only
  // because Payload happens to read the property off `req` later — anything that captured the
  // ORIGINAL context object earlier in the request would be left holding a detached copy, and the
  // allowance would be invisible to it. Preserving object identity removes that coupling entirely.
  req.context ??= {}
  const had = Object.prototype.hasOwnProperty.call(req.context, ADMIN_RESET_LINK_CONTEXT)
  const previous = req.context[ADMIN_RESET_LINK_CONTEXT]
  req.context[ADMIN_RESET_LINK_CONTEXT] = true
  try {
    return await work()
  } finally {
    if (had) req.context[ADMIN_RESET_LINK_CONTEXT] = previous
    else delete req.context[ADMIN_RESET_LINK_CONTEXT]
  }
}

export const rateLimitAuthOperations: CollectionBeforeOperationHook = async ({
  args,
  operation,
  overrideAccess,
  req,
}) => {
  /**
   * Which throttled unauthenticated surface is this? Open self-registration (2026-07-09) joins
   * login/forgot-password: an UNAUTHENTICATED, UNTRUSTED create is a signup.
   *
   * ⚑ `overrideAccess` IS THE TRUST AXIS FOR CREATE, and using it is what closed #324 (2026-09-19).
   * An earlier version of this comment said no such axis existed — true of `login`/`forgotPassword`,
   * false of `create`. Verified in installed Payload source: `buildBeforeOperation` passes
   * `overrideAccess` to every `beforeOperation` hook and `BeforeOperationArg` documents it. The split
   * falls exactly where trust does — the REST handler (`collections/endpoints/create.js`) never
   * forwards it, so `POST /api/users` is falsy and stays counted, while `registerFirstUserOperation`
   * and trusted Local-API callers pass `true`.
   *
   * ⚑ IT CANNOT BE FORGED FROM THE WIRE. `overrideAccess` is an operation argument set in-process by
   * the caller; no request body, header or query parameter reaches it. That is the same property
   * that makes `req.context` a safe carrier below — do not replace this with anything a client can
   * influence, and do not "simplify" it to `req.user`, which would exempt every signed-in caller.
   *
   * This also subsumes the `/first-register` path carve-out that lived here (#336): that request
   * carries `overrideAccess: true`, so it is uncounted without the rate limiter needing to know any
   * URL Payload owns.
   */
  const kind =
    operation === 'login' || operation === 'forgotPassword'
      ? operation
      : // ⚑ A non-staff login (a future student) creating a staff account is a signup like any other.
        operation === 'create' && !isStaffUser(req.user) && !overrideAccess
        ? ('signup' as const)
        : null
  if (!kind) return args

  /**
   * ⚑ THE ADMIN RESET-LINK CARVE-OUT (D5a-i). A Site Administrator minting a hand-delivered reset
   * link runs `forgotPasswordOperation`, which fires this hook — so without this it would consume the
   * PUBLIC per-address and site-global daily budgets, and exhausting those would disable the only
   * account-recovery path a no-email deployment has.
   *
   * ⚑ THIS IS A CARVE-OUT, NOT A BYPASS, and the difference is the whole design. The cheap
   * implementations are wrong in the same way: testing `req.user` here would exempt EVERY
   * authenticated caller, so any signed-in Teacher could drive unlimited forgot-password operations.
   * Instead the flag is set by ONE endpoint, only after BOTH (a) the caller was authorized as a Site
   * Admin and (b) that endpoint's own `adminResetLink` cap was consumed. It is therefore not "an
   * authenticated request" that is exempt, it is "a request that already paid an admin-scoped toll".
   *
   * ⚑ `req.context` IS THE SAFE CARRIER precisely because it is server-side only — Payload builds it
   * per request and no request body, header or query parameter can populate it. A client cannot
   * forge this. That property is what makes the carve-out sound; do not move it to a header.
   *
   * Two tests, not one: the admin path is not throttled by the public budget, AND the ordinary public
   * `POST /forgot-password` still is. The second is what catches this quietly becoming a bypass.
   */
  if (
    kind === 'forgotPassword' &&
    (req.context?.[ADMIN_RESET_LINK_CONTEXT] === true ||
      req.context?.[OPERATOR_RESET_LINK_CONTEXT] === true)
  )
    return args

  // Key by the lowercased target so case games don't mint fresh budgets (same rule as the email
  // recipient cap). A missing/garbage email still consumes a bucket ('invalid') — probing with
  // malformed bodies is not free — and the operation itself then rejects it.
  const raw = (args as AuthArgs).data?.email
  const target = typeof raw === 'string' && raw.trim() !== '' ? raw.trim().toLowerCase() : 'invalid'

  const { buckets, message, globalMessage } = THROTTLED[kind]
  if (kind === 'login') {
    const client = loginClient(req, target)
    // Charge the client first: varying addresses after exhaustion must not mint unlimited rows.
    const clientHit = await consumeRateLimit(req, 'loginClient', client)
    if (!clientHit.ok) throw new APIError(message(clientHit.retryAfterSec), 429)
    const targetHit = await consumeRateLimit(
      req,
      'login',
      `${client}:${createHash('sha256').update(target).digest('hex')}`,
    )
    if (!targetHit.ok) throw new APIError(message(targetHit.retryAfterSec), 429)
    return args
  }
  const targetHit = await consumeRateLimit(req, buckets[0], target)
  if (!targetHit.ok) throw new APIError(message(targetHit.retryAfterSec), 429)
  const globalHit = await consumeRateLimit(req, buckets[1], 'all')
  if (!globalHit.ok) throw new APIError(globalMessage(globalHit.retryAfterSec), 429)

  return args
}
