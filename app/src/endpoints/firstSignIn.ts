import { sql } from '@payloadcms/db-postgres'
import { randomBytes } from 'node:crypto'
import {
  headersWithCors,
  resetPasswordOperation,
  type Endpoint,
  type PayloadRequest,
} from 'payload'
import {
  email as validateEmail,
  generatePayloadCookie,
  password as validatePassword,
} from 'payload/shared'

import { loginClient, withLoginCapacity } from '../lib/loginProtection'
import { consumeRateLimit } from '../lib/rateLimit'
import { chargeTeacherCode, teacherSignInTransaction } from '../lib/teacherSignIn'
import {
  CODE_AS_PASSWORD,
  FIRST_SIGN_IN_FAILURE,
  MAX_TEACHER_NAME_LENGTH,
  passwordIsSignInCode,
} from '../lib/teacherSignInContract'
import { txDb } from '../lib/txDb'
import { countUsageOnCommit } from '../lib/usageCounts'
import { STAFF_COLLECTION } from '../access'
import { padResetCodeResponse } from './resetCode'
import { hasJsonContentType, json, MAX_CONTROL_BODY_BYTES, readJsonBody } from './respond'

const NO_STORE = { 'Cache-Control': 'no-store' }
const failure = () => json({ errors: [{ message: FIRST_SIGN_IN_FAILURE }] }, 400, NO_STORE)

export const firstSignInEndpoint: Endpoint = {
  path: '/first-sign-in',
  method: 'post',
  handler: async (req) => {
    const startedAt = Date.now()
    // Setting a session cookie through a cross-origin HTML form must fail.
    if (!hasJsonContentType(req.headers)) {
      await padResetCodeResponse(startedAt)
      return failure()
    }
    const body = await readJsonBody<{
      name?: unknown
      email?: unknown
      code?: unknown
      password?: unknown
    }>(req, MAX_CONTROL_BODY_BYTES)
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
    const code = typeof body?.code === 'string' ? body.code : ''
    const password = typeof body?.password === 'string' ? body.password : ''

    const budget = await consumeRateLimit(req, 'firstSignInClient', loginClient(req, email))
    if (!budget.ok) {
      return json({ errors: [{ message: 'Too many tries. Please wait and try again.' }] }, 429, {
        ...NO_STORE,
        'Retry-After': String(budget.retryAfterSec),
      })
    }

    // ⚑ THE CODE IS NEVER THE NEW PASSWORD (issue 982). Saved as the password, the printed code would
    // keep signing in on the normal sign-in page after it was used. Compared with the typed code only,
    // before any lookup or charge, so the answer says nothing about the account.
    if (passwordIsSignInCode(password, code)) {
      await padResetCodeResponse(startedAt)
      return json({ errors: [{ message: CODE_AS_PASSWORD }] }, 400, NO_STORE)
    }

    let token: string | null = null
    if (
      name &&
      name.length <= MAX_TEACHER_NAME_LENGTH &&
      !name.includes('\0') &&
      email.length <= 254 &&
      validateEmail(email, { req, required: true } as Parameters<typeof validateEmail>[1]) ===
        true &&
      code &&
      password.trim() &&
      validatePassword(password, {
        req,
        required: true,
        minLength: 8,
      } as Parameters<typeof validatePassword>[1]) === true
    ) {
      token = await withLoginCapacity(req, email, () => redeem(req, name, email, code, password), {
        perTarget: true,
      })
    }
    await padResetCodeResponse(startedAt)
    if (!token) return failure()

    const cookie = generatePayloadCookie({
      collectionAuthConfig: req.payload.collections.users.config.auth,
      cookiePrefix: req.payload.config.cookiePrefix,
      token,
    })
    return json(
      { ok: true },
      200,
      Object.fromEntries(
        headersWithCors({
          req,
          headers: new Headers({ ...NO_STORE, 'Set-Cookie': cookie }),
        }),
      ),
    )
  },
}

function redeem(
  req: PayloadRequest,
  name: string,
  email: string,
  code: string,
  password: string,
): Promise<string | null> {
  return teacherSignInTransaction(req, async () => {
    const db = await txDb(req, { requireTransaction: true })
    // A failure commits the charge; a successful redemption keeps the row lock until the session
    // is saved.
    const account = await chargeTeacherCode(db, req.payload.secret, email, code)
    if (!account) return null
    const id = account.id

    // Only this transaction can see the private token. Clear it before publishing the session.
    const privateToken = randomBytes(32).toString('hex')
    await db.execute(sql`
      UPDATE users
         SET name = ${name}, first_sign_in_pending = false, first_sign_in_hash = NULL,
             first_sign_in_nonce = NULL, first_sign_in_expires_at = NULL, first_sign_in_attempts = 0,
             reset_password_token = ${privateToken},
             reset_password_expiration = clock_timestamp() + interval '5 minutes'
       WHERE id = ${id}
    `)
    const { token } = await resetPasswordOperation({
      collection: req.payload.collections.users,
      data: { token: privateToken, password },
      depth: 0,
      req,
    })
    if (!token) throw new Error('Payload did not create a first sign-in session.')
    await db.execute(sql`
      UPDATE users SET reset_password_token = NULL, reset_password_expiration = NULL WHERE id = ${id}
    `)
    // Usage counts (issue 877): a sign-in, counted for the school only once the redemption commits.
    countUsageOnCommit(req, { id, collection: STAFF_COLLECTION }, 'sign-in', ['school'])
    return token
  })
}
