import { APIError, headersWithCors, loginOperation, type Endpoint } from 'payload'
import { generatePayloadCookie } from 'payload/shared'
import { assertDeclaredBodyWithin, readJsonBody, json } from './respond'
import { padResetCodeResponse } from './resetCode'
import { withLoginCapacity } from '../lib/loginProtection'
import { normalizeResetCode } from '../lib/resetCode'
import { chargeTeacherCode, refundTeacherCodeTry } from '../lib/teacherSignIn'
import type { CodeSignInAnswer } from '../lib/teacherSignInContract'
import { poolDb } from '../lib/txDb'

/** Payload's answer to an email and password that do not sign in (`AuthenticationError`). */
const wrongCredentials = (error: unknown) => (error as { status?: unknown })?.status === 401

/** Shadows only the HTTP handler; Payload still verifies passwords, sessions, fields and cookies. */
export const protectedLoginEndpoint: Endpoint = {
  path: '/login',
  method: 'post',
  handler: async (req) => {
    assertDeclaredBodyWithin(req, 16 * 1024, 'Request body too large')
    let body: { email?: unknown; password?: unknown } | null = null
    if (req.headers.get('content-type')?.startsWith('multipart/form-data')) {
      // Payload's native admin form sends JSON in a multipart `_payload` field.
      // Parse that field without invoking upload handling on a password-only endpoint.
      try {
        const encoded = (await req.formData?.())?.get('_payload')
        if (typeof encoded === 'string') body = JSON.parse(encoded)
      } catch {
        throw new APIError('Enter your email and password.', 400)
      }
    } else {
      body = await readJsonBody(req, 16 * 1024)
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
    const outcome = await withLoginCapacity(req, email, async () => {
      const rawDepth = req.searchParams.get('depth')
      try {
        const session = await loginOperation({
          collection,
          data: { email, password },
          req,
          depth: rawDepth && /^\d+$/.test(rawDepth) ? Math.min(Number(rawDepth), 10) : undefined,
        })
        return { kind: 'session', session } as const
      } catch (error) {
        // ⚑ A SIGN-IN CODE IS ALSO A ONE-TIME TEMPORARY PASSWORD (issue 982, DECISIONS
        // 2026-12-19). Only after Payload refused the pair, and only for a password shaped like a
        // code, so a real password that looks like a code still signs in above. Payload's rate
        // budget (`rateLimitAuthOperations`) has already charged this attempt, and a 429 or any
        // other refusal is not a 401, so it is passed on untouched.
        if (normalizeResetCode(password) === null || !wrongCredentials(error)) throw error
        const checkedAt = Date.now()
        const db = poolDb(req.payload)
        const account = await chargeTeacherCode(
          db,
          req.payload.secret,
          email.trim().toLowerCase(),
          password,
        )
        if (account) await refundTeacherCodeTry(db, account)
        return { kind: 'code', account, error, checkedAt } as const
      }
    })

    if (outcome.kind === 'code') {
      // ⚑ SAME FAILURE, SAME TIMING. Every code-shaped attempt that reached the check waits for the
      // same floor, outside the capacity slot, and a refused one throws Payload's own wrong-password
      // error, so no answer shows whether the account exists or holds a code.
      const { account, error, checkedAt } = outcome
      await padResetCodeResponse(checkedAt)
      if (!account) throw error
      // No session: the page asks for a password, then redeems the code through first sign-in.
      const answer: CodeSignInAnswer = { firstSignIn: { name: account.name } }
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
