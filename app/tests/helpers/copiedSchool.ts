import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { readCopiedSchool } from '../../src/lib/copiedServer'
import { drizzleOf } from './db'

export const SCHOOL_NAME = 'Kisumu School'
export const SCHOOL_CODE = 'ARES-S80437'
const HARDWARE = 'mac:02:00:00:00:00:01'
export const COPIED_HARDWARE = 'mac:02:00:00:00:00:02'
export const COPIED_SCHOOL_GUESS_BUCKET = 'copiedSchoolStartFresh'

export async function flagCopiedSchool(payload: Payload, setupBy: number) {
  const original = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
  const db = drizzleOf(payload)
  const clearGuesses = () =>
    db.execute(
      sql`DELETE FROM rate_limit_counters WHERE bucket_key = ${COPIED_SCHOOL_GUESS_BUCKET}`,
    )
  await clearGuesses()
  await db.execute(sql`
    UPDATE system_settings SET hardware_id = ${HARDWARE}, copied_hardware_id = ${COPIED_HARDWARE},
      school_name = ${SCHOOL_NAME}, school_address = 'http://ares.local:3001',
      ares_school_code = ${SCHOOL_CODE}, setup_by = ${setupBy},
      setup_at = '2026-12-12T10:00:00Z' WHERE id = ${original.id}
  `)
  const school = await readCopiedSchool(db, payload.secret)
  if (!school) throw new Error('Could not set the copied school fixture')

  return {
    school,
    restore: async () => {
      await db.execute(sql`
        UPDATE system_settings SET hardware_id = ${original.hardwareId ?? null},
          copied_hardware_id = ${original.copiedHardwareId ?? null},
          installation_id = ${original.installationId ?? null},
          school_name = ${original.schoolName ?? null}, school_address = ${original.schoolAddress ?? null},
          ares_school_code = ${original.aresSchoolCode ?? null},
          setup_by = ${original.setupBy ?? null}, setup_at = ${original.setupAt ?? null}
        WHERE id = ${original.id}
      `)
      await clearGuesses()
    },
  }
}
