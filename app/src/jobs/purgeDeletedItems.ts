import { rm } from 'node:fs/promises'
import { sql } from '@payloadcms/db-postgres'
import type { Payload, TaskConfig } from 'payload'

import { deletedItemsCutoff, supportingFilePath } from '../lib/deletedItems'
import { poolDb, rowsOf } from '../lib/txDb'
import { scheduleStatsHooks } from './scheduleStats'

export const PURGE_DELETED_ITEMS_SLUG = 'purgeDeletedItems'

export async function purgeDeletedItems(payload: Payload, cutoff = deletedItemsCutoff()) {
  const db = poolDb(payload)
  // Mark the items no longer restorable and hand off their file names in one committed statement.
  // A crash during unlink leaves retryable work, and a backup excludes files already due for unlink.
  const removed = rowsOf(
    await db.execute(sql`
    WITH expired AS (
      DELETE FROM recently_deleted WHERE deleted_at <= ${cutoff.toISOString()}
      RETURNING id
    ), queued AS (
      INSERT INTO recently_deleted_file_cleanup (filename)
      SELECT f.filename FROM recently_deleted_files f JOIN expired e ON e.id = f.item_id
      ON CONFLICT DO NOTHING
    )
    SELECT count(*) AS count FROM expired
  `),
  )

  const files = rowsOf(
    await db.execute(sql`
    SELECT filename FROM recently_deleted_file_cleanup ORDER BY filename
  `),
  )
  for (const { filename } of files) {
    // Uploads allocate new immutable names. An unexpected live or held reference must still win.
    const inUse = rowsOf(
      await db.execute(sql`
      SELECT filename FROM supporting_files WHERE filename = ${filename}
      UNION ALL SELECT filename FROM recently_deleted_files WHERE filename = ${filename}
    `),
    )
    if (inUse.length === 0) await rm(supportingFilePath(payload, filename), { force: true })
    await db.execute(sql`DELETE FROM recently_deleted_file_cleanup WHERE filename = ${filename}`)
  }
  return { removed: Number(removed[0]?.count), files: files.length }
}

export const purgeDeletedItemsTask: TaskConfig<{
  input: Record<string, never>
  output: { removed: number; files: number }
}> = {
  slug: PURGE_DELETED_ITEMS_SLUG,
  schedule: [{ cron: '0 45 3 * * *', queue: 'default', hooks: scheduleStatsHooks }],
  handler: async ({ req }) => ({ output: await purgeDeletedItems(req.payload) }),
}
