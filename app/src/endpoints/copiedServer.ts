import { sql } from '@payloadcms/db-postgres'
import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'
import { generateExpiredPayloadCookie } from 'payload/shared'

import { COPIED_SCHOOL_CODE_MISSING, normalizeAresSchoolCode } from '../lib/aresSchoolCode'
import { clearCopiedSchool, lockSchoolForBackup } from '../lib/clearCopiedSchool'
import { backupCopiedSchool } from '../lib/copiedSchoolBackup'
import { readCopiedSchool } from '../lib/copiedServer'
import { remintInstallationIdentity } from '../lib/identity/resetIdentity'
import { rowsOf, tryAdvisoryLock, txDb, type DrizzleHandle } from '../lib/txDb'
import {
  assertSiteAdmin,
  hasJsonContentType,
  isSameOriginRequest,
  json,
  MAX_CONTROL_BODY_BYTES,
  readJsonBody,
  reassertSiteAdmin,
} from './respond'

type DecisionBody = { schoolCode?: unknown; decision?: unknown }

function checkConfirmation(
  school: Awaited<ReturnType<typeof readCopiedSchool>>,
  decision: unknown,
) {
  if (!school) throw new APIError('This server is no longer waiting for a decision.', 409)
  if (school.decision !== decision) {
    throw new APIError('The school details changed. Reload this page and check them again.', 409)
  }
  return school
}

const GUESS_LIMIT = 5
const GUESS_WAIT_MS = 15 * 60 * 1000
const GUESS_BUCKET = 'copiedSchoolStartFresh'
const databaseTimeMs = sql`floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint`

// The existing fixed-window limiter charges every request and can reopen right after a boundary.
// Reuse its shared table, with a 15-minute wait from the last wrong code. The systemSettings
// advisory lock serializes the check, charge and decision across all callers.
async function rejectWrongSchoolCode(
  db: DrizzleHandle,
  schoolCode: string | null,
  submittedCode: unknown,
): Promise<Response | null> {
  const noStore = { 'Cache-Control': 'no-store' }
  if (!schoolCode) return json({ errors: [{ message: COPIED_SCHOOL_CODE_MISSING }] }, 400, noStore)

  const [budget] = rowsOf(
    await db.execute(sql`
      SELECT count, ceil((window_start + ${GUESS_WAIT_MS} - ${databaseTimeMs}) / 1000.0)::int
        AS retry_after
      FROM rate_limit_counters
      WHERE bucket_key = ${GUESS_BUCKET} AND window_start > ${databaseTimeMs} - ${GUESS_WAIT_MS}
    `),
  )
  const guesses = Number(budget?.count ?? 0)
  if (budget && guesses >= GUESS_LIMIT) {
    const seconds = Number(budget.retry_after)
    const minutes = Math.ceil(seconds / 60)
    const wait = minutes === 1 ? '1 minute' : `${minutes} minutes`
    return json(
      { errors: [{ message: `Too many wrong codes. Wait ${wait} and try again.` }] },
      429,
      { ...noStore, 'Retry-After': String(seconds) },
    )
  }
  if (normalizeAresSchoolCode(submittedCode) === schoolCode) return null

  await db.execute(sql`
    INSERT INTO rate_limit_counters (bucket_key, window_start, count)
    VALUES (${GUESS_BUCKET}, ${databaseTimeMs}, ${guesses + 1})
    ON CONFLICT (bucket_key) DO UPDATE SET window_start = EXCLUDED.window_start, count = EXCLUDED.count
  `)
  return json(
    { errors: [{ message: "That is not this school's ARES school code." }] },
    400,
    noStore,
  )
}

// The dependency is passed explicitly so integration tests can record a snapshot or fail,
// while exercising the same locks, deletes and transaction as the HTTP endpoint.
export async function resolveCopiedServer(
  req: PayloadRequest,
  startFresh: boolean,
  takeBackup = backupCopiedSchool,
): Promise<Response> {
  if (!startFresh) assertSiteAdmin(req)
  if (!isSameOriginRequest(req) || !hasJsonContentType(req.headers)) {
    throw new APIError('Open this page on the school server to make a decision.', 400)
  }
  const body = await readJsonBody<DecisionBody>(req, MAX_CONTROL_BODY_BYTES)

  if (!(await initTransaction(req))) throw new Error('School confirmation requires a transaction')
  try {
    // This lock order matches user mutations. Never wait behind a backup on a second request.
    if (
      (!startFresh && !(await tryAdvisoryLock(req, 'adminCount'))) ||
      !(await tryAdvisoryLock(req, 'systemSettings'))
    ) {
      throw new APIError('The server is busy. Wait a moment and try again.', 409)
    }
    const db = await txDb(req, { requireTransaction: true })
    const { secret } = req.payload
    if (startFresh) {
      const school = checkConfirmation(await readCopiedSchool(db, secret), body?.decision)
      const rejection = await rejectWrongSchoolCode(db, school.schoolCode, body?.schoolCode)
      if (rejection) {
        await commitTransaction(req)
        return rejection
      }
      await lockSchoolForBackup(db)
    }
    // The boot service writes the hardware flag directly. Read it after taking the database lock.
    // The decision token also binds the school code checked above.
    const school = checkConfirmation(
      await readCopiedSchool(db, secret, !startFresh),
      body?.decision,
    )
    if (startFresh) {
      try {
        // pg_dump must import the snapshot from this transaction. Matching installation and
        // hardware IDs alone would also match a database copied from this very server.
        const [row] = rowsOf(await db.execute(sql`SELECT pg_export_snapshot() AS snapshot_id`))
        if (typeof row?.snapshot_id !== 'string')
          throw new Error('Could not export the backup snapshot')
        await takeBackup(school.installationId, school.copiedHardwareId, row.snapshot_id)
      } catch {
        throw new APIError(
          'The backup did not finish. Check that backups are set up and try again.',
          503,
          undefined,
          true,
        )
      }
      await clearCopiedSchool(db)
      await remintInstallationIdentity(req)
      await db.execute(sql`
        UPDATE system_settings SET school_name = NULL, school_address = NULL, ares_school_code = NULL,
          setup_at = NULL, setup_by = NULL, setup_finished_at = NULL,
          setup_materials_job_id = NULL, setup_materials_skipped = NULL,
          setup_preparation = NULL, setup_teachers_added = NULL, getting_started_finished = false,
          getting_started_panel_hidden = false, getting_started_download = false,
          getting_started_subject_admins = false, getting_started_discussions = false
        WHERE id = ${school.id}
      `)
    } else {
      await reassertSiteAdmin(req)
    }
    await db.execute(sql`
      UPDATE system_settings SET hardware_id = copied_hardware_id, copied_hardware_id = NULL,
        updated_at = now() WHERE id = ${school.id}
    `)
    const headers: Record<string, string> = { 'Cache-Control': 'no-store' }
    if (startFresh) {
      headers['Set-Cookie'] = generateExpiredPayloadCookie({
        collectionAuthConfig: req.payload.collections.users.config.auth,
        cookiePrefix: req.payload.config.cookiePrefix ?? 'payload',
      })
    }
    await commitTransaction(req)
    return json({ ok: true }, 200, headers)
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}

export const copiedServerEndpoints: Endpoint[] = [
  {
    path: '/copied-server/keep',
    method: 'post',
    handler: (req) => resolveCopiedServer(req, false),
  },
  {
    path: '/copied-server/start-fresh',
    method: 'post',
    handler: (req) => resolveCopiedServer(req, true),
  },
]
