import { createHmac } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { poolDb, rowsOf, type DrizzleHandle } from './txDb'

export const COPIED_SERVER_PATH = '/copied-server'
const COPIED_SERVER_KEEP = '/api/copied-server/keep'
const COPIED_SERVER_START_FRESH = '/api/copied-server/start-fresh'

export async function isCopiedServer(payload: Payload): Promise<boolean> {
  const [row] = rowsOf(
    await poolDb(payload).execute(sql`SELECT EXISTS (
      SELECT 1 FROM system_settings WHERE copied_hardware_id IS NOT NULL
    ) AS pending`),
  )
  if (typeof row?.pending !== 'boolean') throw new Error('Could not check for a copied school')
  return row.pending
}

export async function readCopiedSchool(db: DrizzleHandle, secret: string, lock = false) {
  const rows = rowsOf(
    await db.execute(sql`SELECT id, school_name, ares_school_code, setup_at, setup_by,
      installation_id, hardware_id, copied_hardware_id
      FROM system_settings WHERE copied_hardware_id IS NOT NULL
      ${lock ? sql`FOR UPDATE` : sql``}`),
  )
  if (rows.length === 0) return null
  if (rows.length !== 1) throw new Error('More than one copied school is recorded')
  const row = rows[0]!
  const { installation_id, hardware_id, copied_hardware_id, ares_school_code } = row
  if (typeof installation_id !== 'string' || typeof copied_hardware_id !== 'string') {
    throw new Error('The copied school has no installation or hardware ID')
  }
  return {
    id: Number(row.id),
    schoolName: typeof row.school_name === 'string' ? row.school_name : null,
    schoolCode: typeof ares_school_code === 'string' ? ares_school_code : null,
    setupAt: row.setup_at,
    setupBy: row.setup_by == null ? null : Number(row.setup_by),
    installationId: installation_id,
    copiedHardwareId: copied_hardware_id,
    // Bind the form to this copy and school. Key the token so it cannot verify code guesses
    // outside the endpoint's attempt limit.
    decision: createHmac('sha256', secret)
      .update('copied-school:')
      .update(
        JSON.stringify([
          installation_id,
          hardware_id,
          copied_hardware_id,
          row.school_name,
          ares_school_code,
        ]),
      )
      .digest('hex'),
  }
}

export const copiedServerPostAllowed = (path: string): boolean =>
  path === COPIED_SERVER_KEEP ||
  path === COPIED_SERVER_START_FRESH ||
  path === '/api/users/login' ||
  path === '/api/users/logout'
