import { APIError, headersWithCors, loginOperation, type Endpoint } from 'payload'
import { generatePayloadCookie } from 'payload/shared'
import { readBoundedBody, readJsonBody, json } from './respond'
import { lockInitialPasswordLogin } from './choosePassword'
import { padResetCodeResponse } from './resetCode'
import { withLoginCapacity } from '../lib/loginProtection'
import { normalizeResetCode } from '../lib/resetCode'
import { checkTeacherCodeAsPassword, teacherSignInTransaction } from '../lib/teacherSignIn'
import type { CodeSignInAnswer } from '../lib/teacherSignInContract'

const MAX_LOGIN_BODY_BYTES = 16 * 1024

/** Payload's answer to an email and password that do not sign in (`AuthenticationError`). */
const wrongCredentials = (error: unknown) => (error as { status?: unknown })?.status === 401

/** Shadows only the HTTP handler; Payload still verifies passwords, sessions, fields and cookies. */
export const protectedLoginEndpoint: Endpoint = {
  path: '/login',
  method: 'post',
  handler: async (req) => {
    let body: { email?: unknown; password?: unknown } | null = null
    const contentType = req.headers.get('content-type')
    if (contentType?.startsWith('multipart/form-data')) {
      // Payload's native admin form sends JSON in a multipart `_payload` field.
      // Parse that field without invoking upload handling on a password-only endpoint.
      try {
        const bytes = await readBoundedBody(req, MAX_LOGIN_BODY_BYTES)
        const form = await new Response(bytes, {
          headers: { 'Content-Type': contentType },
        }).formData()
        const encoded = form.get('_payload')
        if (typeof encoded === 'string') body = JSON.parse(encoded)
      } catch (error) {
        if (error instanceof APIError) throw error
        throw new APIError('Enter your email and password.', 400)
      }
    } else {
      body = await readJsonBody(req, MAX_LOGIN_BODY_BYTES)
    }
    if (
      typeof body?.email !== 'string' ||
      typeof body.password !== 'string' ||
      !body.email.trim() ||
      !body.password.trim()
    ) {
      throw new APIError('Enter your email and password.', 400)
    }
    const email = body.email
    const password = body.password
    const collection = req.payload.collections.users
    // ⚑ SAME FAILURE, SAME TIMING (issue 982). One start time, taken before any credential work, and
    // one floor for every refused pair: a wrong password, a refused code, an unknown email. Payload
    // hashes the password only for an account that has one, and a code-shaped password also costs a
    // code check, so without this common floor the clock would show which branch ran.
    const startedAt = Date.now()
    const outcome = await withLoginCapacity(req, email, async () => {
      const rawDepth = req.searchParams.get('depth')
      try {
        const session = await teacherSignInTransaction(req, async () => {
          await lockInitialPasswordLogin(req, email.trim().toLowerCase())
          return loginOperation({
            collection,
            data: { email, password },
            req,
            depth: rawDepth && /^\d+$/.test(rawDepth) ? Math.min(Number(rawDepth), 10) : undefined,
          })
        })
        return { kind: 'session', session } as const
      } catch (error) {
        // Payload's rate budget (`rateLimitAuthOperations`) has already charged this attempt. A 429
        // or any other refusal that is not about the credentials is passed on untouched.
        if (!wrongCredentials(error)) throw error
        // ⚑ A SIGN-IN CODE IS ALSO A ONE-TIME TEMPORARY PASSWORD (issue 982, DECISIONS 2026-12-19).
        // Only after Payload refused the pair, and only for a password shaped like a code, so a real
        // password that looks like a code still signs in above.
        const account =
          normalizeResetCode(password) === null
            ? null
            : await checkTeacherCodeAsPassword(req.payload, email.trim().toLowerCase(), password)
        return account
          ? ({ kind: 'code', account } as const)
          : ({ kind: 'refused', error } as const)
      }
    })

    if (outcome.kind !== 'session') {
      // Waited outside the capacity slot. A refused pair throws Payload's own wrong-password error.
      await padResetCodeResponse(startedAt)
      if (outcome.kind === 'refused') throw outcome.error
      // No session: the page asks for a password, then redeems the code through first sign-in.
      const answer: CodeSignInAnswer = { firstSignIn: { name: outcome.account.name } }
      return json(
        answer,
        200,
        Object.fromEntries(
          headersWithCors({ headers: new Headers({ 'Cache-Control': 'no-store' }), req }),
        ),
      )
    }

    const result = outcome.session
    if (!result.token) throw new Error('Payload login returned no session token')
    const cookie = generatePayloadCookie({
      collectionAuthConfig: collection.config.auth,
      cookiePrefix: req.payload.config.cookiePrefix ?? 'payload',
      token: result.token,
    })
    if (collection.config.auth.removeTokenFromResponses) delete result.token
    return json(
      { message: req.t('authentication:passed'), ...result },
      200,
      Object.fromEntries(
        headersWithCors({
          headers: new Headers({ 'Set-Cookie': cookie, 'Cache-Control': 'no-store' }),
          req,
        }),
      ),
    )
  },
}
