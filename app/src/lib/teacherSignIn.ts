import { sql } from '@payloadcms/db-postgres'
import { randomUUID } from 'node:crypto'
import { commitTransaction, initTransaction, killTransaction, type PayloadRequest } from 'payload'

import { positiveIntEnv } from './env'
import {
  hashResetCode,
  newResetCode,
  normalizeResetCode,
  RESET_CODE_MAX_ATTEMPTS,
  resetCodeMatches,
} from './resetCode'
import type { TeacherCode } from './teacherSignInContract'
import { type DrizzleHandle, poolTransaction, rowsOf } from './txDb'

const TTL_DAYS = positiveIntEnv('SIGNIN_CODE_TTL_DAYS', 14)

export const newTeacherCodeExpiry = (): string =>
  new Date(Date.now() + TTL_DAYS * 86_400_000).toISOString()

// The issuance token is a nonce. It is never accepted as a credential by the reset endpoint.
// Including the address also makes a sheet obsolete when the administrator changes that address.
const teacherCodeBinding = (nonce: string, email: string): string =>
  `first-sign-in:${nonce}:${email}`

export async function issueTeacherCode(
  db: DrizzleHandle,
  secret: string,
  user: Omit<TeacherCode, 'code'>,
  expiresAt: string,
  previous?: { hash: string; nonce: string },
): Promise<TeacherCode> {
  // A fresh nonce changes the hash but can still generate the same characters on the sheet.
  // Exclude the previous code so the old slip stops working even if the generator repeats it.
  let code: string
  let normalized: string
  do {
    code = newResetCode()
    normalized = code.replace('-', '')
  } while (
    previous &&
    resetCodeMatches(
      secret,
      user.id,
      teacherCodeBinding(previous.nonce, user.email),
      normalized,
      previous.hash,
    )
  )
  const nonce = randomUUID()
  const hash = hashResetCode(secret, user.id, teacherCodeBinding(nonce, user.email), normalized)
  const result = await db.execute(sql`
    UPDATE users
       SET first_sign_in_hash = ${hash}, first_sign_in_nonce = ${nonce},
           first_sign_in_expires_at = ${expiresAt}, first_sign_in_attempts = 0
     WHERE id = ${user.id} AND first_sign_in_pending IS TRUE
    RETURNING id
  `)
  if (rowsOf(result).length !== 1) throw new Error('Could not save the first sign-in code.')
  return { ...user, code }
}

/**
 * Charges one try to the live first sign-in code for `email`, then checks `typed` against it.
 * Returns the account only when the code matches and the account holds no role or assignment.
 *
 * ⚑ THE TRY IS CHARGED BEFORE THE CODE IS COMPARED, in one UPDATE that also refuses an expired or
 * exhausted code, so concurrent guesses cannot share one try. Inside a transaction the UPDATE also
 * holds the row lock until commit. Used by the first sign-in redemption and by the sign-in page,
 * where the code works as a one-time temporary password (issue 982).
 */
export async function chargeTeacherCode(
  db: DrizzleHandle,
  secret: string,
  email: string,
  typed: string,
): Promise<{ id: number; name: string; hash: string } | null> {
  const [row] = rowsOf(
    await db.execute(sql`
    UPDATE users
       SET first_sign_in_attempts = first_sign_in_attempts + 1
     WHERE email = ${email} AND first_sign_in_pending IS TRUE
       AND first_sign_in_hash IS NOT NULL AND first_sign_in_nonce IS NOT NULL
       AND first_sign_in_expires_at > clock_timestamp()
       AND first_sign_in_attempts < ${RESET_CODE_MAX_ATTEMPTS}
       AND sign_in_disabled IS NOT TRUE AND _verified IS TRUE
    RETURNING id, name, first_sign_in_hash, first_sign_in_nonce
  `),
  )
  if (!row) return null
  const id = Number(row.id)
  const hash = String(row.first_sign_in_hash)
  const normalized = normalizeResetCode(typed)
  if (
    !normalized ||
    !resetCodeMatches(
      secret,
      id,
      teacherCodeBinding(String(row.first_sign_in_nonce), email),
      normalized,
      hash,
    )
  )
    return null

  // Read grants after the charge. A code posted for a Teacher must never open an account
  // that has since been given administrator or editing access.
  const [grants] = rowsOf(
    await db.execute(sql`
    SELECT (EXISTS (SELECT FROM users_roles WHERE parent_id = ${id})
         OR EXISTS (SELECT FROM users_assignments WHERE _parent_id = ${id})) AS elevated
  `),
  )
  if (grants.elevated) return null
  return { id, name: typeof row.name === 'string' ? row.name : '', hash }
}

/**
 * The sign-in page's check of a code-shaped password as a first sign-in code (issue 982). Returns
 * the account only for a correct code; it starts no session and sets nothing but the try count.
 *
 * ⚑ A CORRECT CODE GETS ITS TRY BACK, IN THE SAME TRANSACTION AS THE CHARGE. Only a correct code is
 * refunded, so a guesser still has five tries; without the refund, a teacher who mistyped four times
 * and then got it right could not finish choosing a password. One transaction, so the charge and the
 * refund commit together: if the refund fails, the charge rolls back with it and the request fails
 * loudly, rather than leaving a correct code with one try fewer (or none). A wrong code commits its
 * charge. The UPDATE in `chargeTeacherCode` holds the row lock until the commit, so concurrent
 * guesses still cannot share a try.
 */
export function checkTeacherCodeAsPassword(
  payload: { db: unknown; secret: string },
  email: string,
  typed: string,
): Promise<{ id: number; name: string } | null> {
  return poolTransaction(payload, async (tx) => {
    const account = await chargeTeacherCode(tx, payload.secret, email, typed)
    if (!account) return null
    await tx.execute(sql`
      UPDATE users SET first_sign_in_attempts = GREATEST(first_sign_in_attempts - 1, 0)
       WHERE id = ${account.id} AND first_sign_in_hash = ${account.hash}
    `)
    return { id: account.id, name: account.name }
  })
}

export async function teacherSignInTransaction<T>(
  req: PayloadRequest,
  work: () => Promise<T>,
): Promise<T> {
  const shouldCommit = await initTransaction(req)
  try {
    const result = await work()
    if (shouldCommit) await commitTransaction(req)
    return result
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}
