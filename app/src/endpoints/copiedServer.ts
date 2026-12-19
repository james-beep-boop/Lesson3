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

import { normalizeAresSchoolCode } from '../lib/aresSchoolCode'
import { clearCopiedSchool, lockSchoolForBackup } from '../lib/clearCopiedSchool'
import { backupCopiedSchool } from '../lib/copiedSchoolBackup'
import { readCopiedSchool } from '../lib/copiedServer'
import { remintInstallationIdentity } from '../lib/identity/resetIdentity'
import { rowsOf, tryAdvisoryLock, txDb } from '../lib/txDb'
import {
  assertSiteAdmin,
  hasJsonContentType,
  json,
  MAX_CONTROL_BODY_BYTES,
  readJsonBody,
  reassertSiteAdmin,
} from './respond'

function checkConfirmation(
  school: Awaited<ReturnType<typeof readCopiedSchool>>,
  body: { schoolCode?: unknown; decision?: unknown } | null,
  startFresh: boolean,
) {
  if (!school) throw new APIError('This server is no longer waiting for a decision.', 409)
  if (
    startFresh &&
    (!school.schoolCode || normalizeAresSchoolCode(body?.schoolCode) !== school.schoolCode)
  ) {
    throw new APIError('Type the ARES school code shown on this page.', 400)
  }
  if (school.decision !== body?.decision) {
    throw new APIError('The school details changed. Reload this page and check them again.', 409)
  }
  return school
}

// The dependency is passed explicitly so integration tests can record a snapshot or fail,
// while exercising the same locks, deletes and transaction as the HTTP endpoint.
export async function resolveCopiedServer(
  req: PayloadRequest,
  startFresh: boolean,
  takeBackup = backupCopiedSchool,
): Promise<Response> {
  if (!startFresh) assertSiteAdmin(req)
  const fetchSite = req.headers.get('sec-fetch-site')
  const origin = req.headers.get('origin')
  // On plain school HTTP, browsers may omit Fetch Metadata. Next's internal request URL can
  // use the container's host and port, so use the browser-facing Host for that fallback.
  const sameOrigin = fetchSite
    ? fetchSite === 'same-origin'
    : !origin ||
      origin === `${req.protocol}//${req.headers.get('host')}` ||
      origin === req.payload.config.serverURL
  if (!sameOrigin || !hasJsonContentType(req.headers)) {
    throw new APIError('Open this page on the school server to make a decision.', 400)
  }
  const body = (await readJsonBody(req, MAX_CONTROL_BODY_BYTES)) as {
    schoolCode?: unknown
    decision?: unknown
  } | null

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
    if (startFresh) {
      checkConfirmation(await readCopiedSchool(db), body, true)
      await lockSchoolForBackup(db)
    }
    // The boot service writes the hardware flag directly. Read it after taking the database lock.
    const school = checkConfirmation(await readCopiedSchool(db, !startFresh), body, startFresh)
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
