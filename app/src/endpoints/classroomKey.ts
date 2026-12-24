/**
 * Making and revoking Classroom Navigator's school key (issue 1090; contract
 * `docs/CLASSROOM-MANAGER-API.md` §7). Site Administrators only.
 *
 * | Route                                    | Does                                               |
 * |------------------------------------------|----------------------------------------------------|
 * | POST /api/v1/classroom/key               | makes or replaces the key; 201, the secret once    |
 * | POST /api/manage/classroom-key/revoke    | Manage → System: removes the key (password)        |
 *
 * | Case                                             | Make | Revoke |
 * |--------------------------------------------------|------|--------|
 * | not signed in                                    | 401  | 401    |
 * | not a Site Administrator                         | 403  | 403    |
 * | not from the server itself, or from another site | 403  | -      |
 * | no password / wrong password                     | -    | 400 / 401 |
 *
 * ⚑ THE PAYLOAD-FIRST GAP. Payload checks the key, stores it encrypted and hides it from reads, but its
 * own create route takes a secret the caller chose, keeps any number of keys and knows nothing of
 * "from this server" or "ask for the password". These two endpoints add only that.
 *
 * ⚑ ONE KEY. Both take the `classroomKey` lock, then remove every row, so two people pressing Connect
 * together leave the later key only. A replacement is a NEW row, which is how a request still running
 * with the old key is recognised (`classroomAccess.ts`). The secret is never logged.
 *
 * ⚑ THE RECORD OUTSIDE THE DATABASE (`lib/currentClassroomKey.ts`) IS WRITTEN BEFORE THE COMMIT, under
 * the lock. If it cannot be written nothing changes. If the commit then fails, no key works and the
 * caller is told it failed: never an old key that still works after a revoke.
 */
import { randomBytes } from 'node:crypto'

import { sql } from '@payloadcms/db-postgres'
import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'

import { CLASSROOM_KEY_PATH, CLASSROOM_KEYS_SLUG } from '../lib/classroomManager'
import { recordCurrentClassroomKey } from '../lib/currentClassroomKey'
import { CLASSROOM_APP_NAME } from '../lib/productName'
import { cameByServerOnlyPort } from '../lib/serverOnlyPort'
import { rowsOf, takeAdvisoryLock, txDb } from '../lib/txDb'
import { NO_STORE, notFromServer, siteAdministratorRule } from './classroomAccess'
import { reauthenticate } from './reauthenticate'
import {
  assertSiteAdmin,
  isSameOriginRequest,
  json,
  MAX_CONTROL_BODY_BYTES,
  readJsonBody,
  reassertSiteAdmin,
} from './respond'

const MAX_PASSWORD_LENGTH = 1024

/** Remove the school's key and run `next`, in one transaction, for someone who is still a Site Admin. */
async function replaceKey<T>(req: PayloadRequest, next: () => Promise<T>): Promise<T> {
  const shouldCommit = await initTransaction(req)
  try {
    await takeAdvisoryLock(req, 'classroomKey')
    // Waiting (or checking a password) can outlive the caller's rights.
    await reassertSiteAdmin(req)
    const db = await txDb(req, { requireTransaction: true })
    await db.execute(sql`DELETE FROM classroom_keys`)
    const result = await next()
    const [row] = rowsOf(await db.execute(sql`SELECT api_key_index FROM classroom_keys`))
    await recordCurrentClassroomKey(row ? String(row.api_key_index) : null)
    if (shouldCommit) await commitTransaction(req)
    return result
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}

export const classroomKeyEndpoints: Endpoint[] = [
  {
    path: CLASSROOM_KEY_PATH,
    method: 'post',
    handler: async (req) => {
      const denied = siteAdministratorRule(req)
      if (denied) return denied
      if (!cameByServerOnlyPort(req.headers) || !isSameOriginRequest(req)) return notFromServer()

      const key = randomBytes(32).toString('base64url')
      const { createdAt } = await replaceKey(req, () =>
        req.payload.create({
          collection: CLASSROOM_KEYS_SLUG,
          data: { enableAPIKey: true, apiKey: key },
          depth: 0,
          overrideAccess: true,
          req,
        }),
      )
      req.payload.logger.info({ userId: req.user?.id }, `${CLASSROOM_APP_NAME} school key made`)
      return json({ key, createdAt }, 201, NO_STORE)
    },
  },
  {
    path: '/manage/classroom-key/revoke',
    method: 'post',
    handler: async (req) => {
      assertSiteAdmin(req)
      const body = await readJsonBody<{ password?: unknown }>(req, MAX_CONTROL_BODY_BYTES)
      const password = body?.password
      if (typeof password !== 'string' || !password.trim() || password.length > MAX_PASSWORD_LENGTH)
        throw new APIError('Enter your password to revoke the school key.', 400)
      await reauthenticate(req, password)
      await replaceKey(req, async () => {})
      req.payload.logger.info({ userId: req.user?.id }, `${CLASSROOM_APP_NAME} school key revoked`)
      return json({ ok: true }, 200, NO_STORE)
    },
  },
]
