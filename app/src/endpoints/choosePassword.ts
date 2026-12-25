import { sql } from '@payloadcms/db-postgres'
import { APIError, loginOperation, type Endpoint, type PayloadRequest } from 'payload'

import { staffUser } from '../access/staffUser'
import { takeAdminCountLock } from '../hooks/userRoles'
import {
  CHOOSE_PASSWORD_ENDPOINT,
  INITIAL_PASSWORD_ERROR,
  PASSWORDS_DIFFER,
  SAME_PASSWORD_ERROR,
  WRITE_PASSWORD_CHANGE_FLAG,
  isValidInitialPassword,
} from '../lib/initialPassword'
import { withLoginCapacity } from '../lib/loginProtection'
import { teacherSignInTransaction } from '../lib/teacherSignIn'
import { lockRows, txDb } from '../lib/txDb'
import { NOT_A_SIGN_IN } from '../lib/usageCounts'
import { hasJsonContentType, json, readJsonBody } from './respond'

/** Native login writes its user snapshot with the session. Wait before it reads a pending user. */
export async function lockInitialPasswordLogin(req: PayloadRequest, email: string) {
  const db = await txDb(req, { requireTransaction: true })
  await db.execute(sql`
    SELECT id FROM users WHERE email = ${email} AND must_change_password IS TRUE FOR UPDATE
  `)
}

async function refuseCurrentPassword(req: PayloadRequest, email: string, password: string) {
  // Payload has no public compare-password function. Run native login inside the save transaction.
  // A match rejects the save and rolls back the unused session. A mismatch issues no session.
  req.context[NOT_A_SIGN_IN] = true
  try {
    await loginOperation({
      collection: req.payload.collections.users,
      data: { email, password },
      depth: 0,
      req,
    })
  } catch (error) {
    if ((error as { status?: unknown })?.status === 401) return
    throw error
  }
  throw new APIError(SAME_PASSWORD_ERROR, 400)
}

export const choosePasswordEndpoint: Endpoint = {
  path: CHOOSE_PASSWORD_ENDPOINT,
  method: 'post',
  handler: async (req) => {
    const caller = staffUser(req.user)
    const sid = (req.user as { _sid?: string } | null)?._sid
    if (!caller || !sid) throw new APIError('Unauthorized', 401)
    if (!caller.mustChangePassword)
      throw new APIError('You have already chosen your password.', 403)
    if (!hasJsonContentType(req.headers))
      throw new APIError('Open Choose your password to continue.', 400)
    const body = await readJsonBody<{ password?: unknown; confirmPassword?: unknown }>(
      req,
      16 * 1024,
    )
    const password = body?.password
    if (typeof password !== 'string' || !isValidInitialPassword(password)) {
      throw new APIError(INITIAL_PASSWORD_ERROR, 400)
    }
    if (password !== body?.confirmPassword) throw new APIError(PASSWORDS_DIFFER, 400)

    await withLoginCapacity(req, caller.email, () =>
      teacherSignInTransaction(req, async () => {
        await takeAdminCountLock(req)
        await lockRows(req, 'users', [caller.id])
        const fresh = await req.payload.findByID({
          collection: 'users',
          id: caller.id,
          depth: 0,
          req,
          overrideAccess: true,
          disableErrors: true,
        })
        if (
          !fresh ||
          fresh.signInDisabled ||
          !fresh._verified ||
          !fresh.mustChangePassword ||
          !fresh.sessions?.some(
            ({ id, expiresAt }) => id === sid && Date.parse(expiresAt) > Date.now(),
          )
        ) {
          throw new APIError('Please sign in again to choose your password.', 403)
        }
        await refuseCurrentPassword(req, fresh.email, password)
        // Native update hashes the password and revokes other sessions, keeping the current one.
        try {
          await req.payload.update({
            collection: 'users',
            id: caller.id,
            depth: 0,
            req,
            overrideAccess: true,
            context: { [WRITE_PASSWORD_CHANGE_FLAG]: false },
            data: { password, mustChangePassword: false },
          })
        } catch {
          throw new APIError('Could not save your password. Please try again.', 500)
        }
      }),
    )
    return json({ saved: true }, 200, { 'Cache-Control': 'no-store' })
  },
}
