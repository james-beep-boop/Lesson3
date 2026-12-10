import { sql } from '@payloadcms/db-postgres'
import { randomUUID } from 'node:crypto'
import { commitTransaction, initTransaction, killTransaction, type PayloadRequest } from 'payload'

import { positiveIntEnv } from './env'
import { hashResetCode, newResetCode, resetCodeMatches } from './resetCode'
import type { TeacherCode } from './teacherSignInContract'
import { type DrizzleHandle, rowsOf } from './txDb'

const TTL_DAYS = positiveIntEnv('SIGNIN_CODE_TTL_DAYS', 14)

export const newTeacherCodeExpiry = (): string =>
  new Date(Date.now() + TTL_DAYS * 86_400_000).toISOString()

// The issuance token is a nonce. It is never accepted as a credential by the reset endpoint.
// Including the address also makes a sheet obsolete when the administrator changes that address.
export const teacherCodeBinding = (nonce: string, email: string): string =>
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
